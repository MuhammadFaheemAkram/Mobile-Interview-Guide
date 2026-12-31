---
title: File Sync
summary: "Dropbox or Google Drive on phones and laptops. The list of files and the content of files are two separate problems, and most of the design follows from keeping them apart."
level: senior
tags: [system-design, sync, files, uploads, storage]
question: "Design a file sync product like Dropbox: the same folders on my phone, my laptop and my colleague's laptop, also when one of them was offline."
checked: 2026-12-23
---

## Overview

> "Design a file sync product like Dropbox: the same folders on my phone, my laptop and my colleague's laptop, also when one of them was offline."

These are two problems with almost nothing in common.

**The list** is small, changes all the time, and has to be exactly right: names, folders, versions, who may see what. **The content** is huge, never changes once it is stored, and may arrive an hour later.

Keep them apart and each one becomes simple. The list is a change log that devices [read from a position](/system-design/building-blocks/sync). The content is a pile of blocks, each named by its hash. One step joins them: a file gets a new version only when all its blocks are safe.

The interviewer is testing whether you see this split, and what you do when two people changed the same file.

## Step 1: Requirements

| You ask | They answer | What it changes |
| --- | --- | --- |
| How big can a file be? | 50 GB | Uploads in blocks that can continue tomorrow |
| Must a phone hold everything? | No, only what I open or pin | The list is complete, the content comes on demand |
| Two people edit one file offline? | Never lose either one's work | A conflict copy, not "last one wins" |
| Can folders be shared? | Yes, up to 1,000 people | Each shared folder has its own log and permissions |
| How fast must others see a change? | Within 10 seconds when online | A hint from the server, then catch up |
| Old versions and undelete? | 30 days | Blocks stay after a file changes |

**What it does:** keep folders the same on all devices, upload and download in the background, share a folder, restore an old version.

**How well:** the file list opens in under a second, also offline. A cut connection costs at most one block. No edit is ever thrown away without a trace.

**Out of scope:** typing together in one document (that is [Shared Editing](/system-design/more-cases/shared-editing)), search inside files, end-to-end encryption.

## Step 2: Estimates

I assume 10 million people, 20 GB and 5,000 files each.

| Number | How | What it decides |
| --- | --- | --- |
| 1,200 list changes a second | 10 a day per person, about 5,000 at the peak | Postgres can take the list, split by shared folder |
| 200 PB of content | 10 million x 20 GB | Object storage. Content never passes through our own services |
| 2.5 MB of list on a phone | 5,000 files x 500 bytes | The phone keeps the whole list. Browsing never needs the network |
| 53 minutes for a 2 GB video | 5 Mbit/s upload, 500 blocks of 4 MB | It will be interrupted. Losing one block costs 6 seconds |
| 167,000 questions a second | 5 million open laptops asking every 30 seconds | Too much for "nothing new". The server tells them instead |

## Step 3: The contract

I call a tree of folders with one set of permissions a **space**. My own files are one space. Each shared folder is another.

| Call | What it is for |
| --- | --- |
| `GET /spaces/{id}/changes?after=5120` | What changed in the list since my cursor |
| `POST /spaces/{id}/blocks/missing` | "Which of these blocks do you need?" Answers with upload links |
| `PUT` to an upload link | One block, straight to object storage |
| `POST /spaces/{id}/commits` | Make it real: create, edit, move or delete |
| `GET /files/{id}/content?version=7` | The recipe of a file, with download links |
| `WS /events` | "Space 12 has news." Nothing more |

A commit names the version it started from:

```http
POST /v1/spaces/s_12/commits
Idempotency-Key: 0193f1c2-88a0-7d11-b0c4-1f6e02c9aa57
{"op": "edit", "file_id": "f_9", "base_version": 6,
 "blocks": ["9f2c...", "41d0...", "c7be..."]}

200 OK
{"version": 7, "cursor": 5121}
```

**Who makes what.** The phone makes the file id, so a new file can be moved and edited before it was ever online. The server makes the version of each file's content and the cursor of each space. The content makes its own name: a block is called by its SHA-256 hash.

**A path is not an id.** A file row holds `file_id`, `parent_id` and `name`. So a move or a rename changes one row and no blocks, even for a folder with 40 GB in it.

**Errors.** Timeout, 408, 429 or 5xx: send the same commit again with the same key. `409 blocks_missing`: upload those, then commit again. `409 version_conflict`: somebody was faster, see below. `403`: I lost access to this space.

**Change over time.** An old app must keep a file whose type it doesn't know and show it with a plain icon. If it meets a change it can't apply, it may never "repair" that by deleting the file, because the deletion would sync to everyone.

## Step 4: The drawing

```mermaid
flowchart TB
  subgraph APP["App"]
    UI["Files screen"] --> DB["Local list"]
    DB <--> SYNC["List sync"]
    DB <--> TX["Block transfer"]
  end
  subgraph SRV["Server"]
    HINT["Notifier"] <--> META["List service"]
    META --> PG["Postgres"]
    OBJ["Object storage"]
    META --> OBJ
  end
  SYNC <-->|1| HINT
  SYNC -->|2| META
  TX -->|3| OBJ
```

1. **A hint** towards the app: "space 12 has news". It carries no data.
2. **The list**: changes after my cursor, missing blocks, commits.
3. **The content**: blocks up and down, with links that work for a few minutes. The server checks that a block matches its name before a commit may use it.

**Trace one edit.** Ana saves a 40 MB presentation on her laptop. The app cuts it into 10 blocks, hashes them, and asks which ones are missing. The server needs one. The app uploads that block, then commits "file 9, based on version 6, these 10 blocks".

The list service locks the row of the space. In the same transaction, it checks that the blocks exist and that the file is still at 6, writes version 7, and adds row 5121 to the log. Without the lock, two commits could both see version 6, or 5122 could appear before 5121. The notifier tells every open device in that space.

Ben's laptop asks for changes after 5120, sees the new recipe, downloads the one block it doesn't have, builds the file next to the old one, and swaps them. Just before the swap, it checks that Ben hasn't changed the old file. If he has, his work becomes a conflict copy. His phone only updates the row: new size, new date, content still in the cloud.

The order is the promise. **Blocks first, then the commit.** If it breaks before the commit, nobody sees half a file. Unused blocks are cleaned up some days after anybody last asked for them.

## Step 5: Deep dives

### Upload only what is new

Cut a file into blocks, and name each block by the hash of its content. Three features come for free: a retry is harmless, a big upload continues where it stopped, and a small change sends little.

```typescript
import { createHash } from "node:crypto";

const BLOCK = 4; // 4 characters here, 4 MB in the real app
const name = (block: string) =>
  createHash("sha256").update(block).digest("hex");

const stored = new Map<string, string>(); // the server's block store

function upload(file: string) {
  const blocks = file.match(new RegExp(`.{1,${BLOCK}}`, "g")) ?? [];
  // POST /blocks/missing: "which of these names are new to you?"
  const missing = new Map(
    blocks.filter((b) => !stored.has(name(b))).map((b) => [name(b), b]),
  );
  // PUT: safe to repeat, because the name is the content
  missing.forEach((block, hash) => stored.set(hash, block));
  return { recipe: blocks.map(name), sent: missing.size, of: blocks.length };
}

const show = (what: string, r: { sent: number; of: number }) =>
  console.log(`${what}: sent ${r.sent} of ${r.of}`);

show("new file", upload("AAAABBBBCCCCDDDD"));
show("same file again", upload("AAAABBBBCCCCDDDD"));
show("one letter changed", upload("AAAABxBBCCCCDDDD"));
show("one letter added in front", upload("xAAAABBBBCCCCDDDD"));
// -> new file: sent 4 of 4
// -> same file again: sent 0 of 4
// -> one letter changed: sent 1 of 4
// -> one letter added in front: sent 5 of 5
```

The last line is the honest part. With blocks of a fixed size, one new byte at the start shifts everything. You can cut where the content itself says so (a rolling hash), and then only the blocks near the change differ. It costs more CPU and code. Photos and videos are rarely edited in place, so I start with fixed blocks of 4 MB. Dropbox's public API also hashes files in blocks of 4 MB.

> [!WARNING]
> Answer "do you have this block?" only for **this space**. If the answer covers all customers, anyone with the hash of a file learns that somebody stored it. A careless commit would even hand them the content.

### Two people, one file

Ana and Ben both start from version 6. Ana's commit arrives first. Ben's file can't be merged, because to us it is just bytes. So the server refuses, and Ben's app keeps his work as a second file.

```python
stored = {"b1", "b2", "b3", "b4"}  # names of the blocks we hold
files = {"f_9": {"version": 6, "recipe": ["b1", "b2"]}}
log = []  # the change log of this space; the cursor is a position in it


def commit(file_id, base, recipe):
    """One transaction, with the row of the space locked."""
    if missing := [b for b in recipe if b not in stored]:
        return 409, {"error": "blocks_missing", "blocks": missing}
    file = files.get(file_id, {"version": 0, "recipe": None})
    if file["recipe"] == recipe:
        return 200, {"version": file["version"]}  # nothing new
    if file["version"] != base:
        return 409, {"error": "version_conflict", "current": file["version"]}
    files[file_id] = {"version": base + 1, "recipe": recipe}
    log.append((file_id, base + 1))
    return 200, {"version": base + 1}


print("Ana ", commit("f_9", 6, ["b1", "b3"]))
print("Ben ", commit("f_9", 6, ["b1", "b4"]))  # he also started from 6
print("copy", commit("f_10", 0, ["b1", "b4"]))  # Ben's app, no new upload
print("log ", log)
# -> Ana  (200, {'version': 7})
# -> Ben  (409, {'error': 'version_conflict', 'current': 7})
# -> copy (200, {'version': 1})
# -> log  [('f_9', 7), ('f_10', 1)]
```

Ben now sees `Budget.xlsx` with Ana's work and `Budget (Ben's copy, 19 Dec).xlsx` with his. Ugly, and nothing is lost. The copy is a new request, so it gets a new idempotency key.

The other clashes need rules too, and I'd say them aloud:

- **Edit against delete:** the edit wins, and the file comes back. A deletion can be repeated, lost work can't. A folder delete carries the app's cursor, and files that changed after it stay.
- **Rename against edit:** keep both. A rename doesn't change the content version.
- **Two renames:** the later one wins. No work is lost, so no copy.
- **Folder A into B, while somebody moves B into A:** the server refuses the second one. Otherwise both folders hang in the air.
- **Two new files with one name:** both stay, and the second gets a number.

### A phone that lists files it doesn't have

The phone knows every file and holds few of them. Each row has one of three states: only in the cloud, a copy that may be removed, or "keep offline".

The row also holds two versions: the newest one, and the one my copy came from. **A commit names the second.** The list may already say 8 while I edit my copy of 7. If I named 8, I would overwrite Ana's work, and nobody would notice.

Tapping a cloud file downloads its blocks, checks each hash, and only then opens it. When space gets short, the app removes the copies that weren't opened for the longest time. **One kind of file is never removed: the one with changes that aren't uploaded yet.** That is the bug that costs you a customer.

Sharing uses the same split. Permissions belong to the space, so when Ben is removed, his next call gets `403`. His app drops that space and deletes its copies. Only files with unsent changes stay, moved to his own space. What he already copied elsewhere is out of our hands.

## Step 6: Wrap-up

| What goes wrong | What the user sees | Why nothing is lost |
| --- | --- | --- |
| The connection drops at 70% | "Waiting for network", still at 70% | Stored blocks aren't sent again |
| The answer to a commit is lost | Nothing | Same key, same answer |
| The hint never comes | The change shows a little later | The app also asks when it opens or reconnects, and every 15 minutes |
| A laptop was off for a year | A longer first sync | Its cursor is too old, so it loads the full list and compares |
| Somebody deletes a shared folder | It disappears for everyone | 30 days in the bin, blocks still there |

**Ship it** in this order: read-only list, downloads, uploads of new files, then edits with conflicts. **Watch** three numbers: time from save to "visible on the other device", conflict copies per thousand edits, and files stuck in the upload queue for over a day.

**Put a brake on mass deletion.** If one device wants to delete more than a few hundred files at once, stop and ask the person. A bug or a broken disk looks exactly like that.

**What I gave up.** Conflict copies push the work to the user. For office files used by teams all day, I'd change my mind and open them in a shared editor.

## On the phone

- **The system's own file browser wants your list.** On iOS that is a File Provider extension: the system shows files that have only metadata, and asks you for the content when one is opened. On Android it is a `DocumentsProvider`. Both ask for a stable id per file, so the contract above already fits.
- **Big uploads must outlive the app.** Hand the blocks as files to the system: a background `URLSession` on iOS, WorkManager or a user-initiated transfer job on Android. The [upload page for Flutter](/flutter/system-design/design-image-gallery-and-media-upload) shows the details for both.
- **Save progress after every block.** The next start asks the server what is missing, so even a lost note about progress is harmless.
- **Read and hash in pieces**, off the main thread. A 2 GB file doesn't fit in memory. If the file changed while you read it, start again.
- **Ask before you use mobile data** for anything larger than a few blocks.

## What each level covers

### Mid-level

- **Requirements:** Asks about the largest file, offline use and sharing.
- **Estimates:** Finds that content needs object storage, while the list fits a database.
- **Contract:** Has separate calls for the list of files and for their content.
- **Contract:** Uploads big files in blocks and continues after a cut.
- **Drawing:** Keeps the file list in a local database and shows it offline.
- **Deep dives:** Downloads content only when somebody opens a file.

### Senior

- **Requirements:** Asks what should happen when two people change one file offline.
- **Contract:** Reads list changes from a cursor, and names blocks by their hash.
- **Contract:** Sends the base version with every commit, so the server can see a conflict.
- **Drawing:** Commits a new version only after all its blocks are stored.
- **Drawing:** Sends blocks straight to object storage with links that expire soon.
- **Deep dives:** Keeps the second person's work as a conflict copy.
- **Deep dives:** Never removes a local file that still has unsent changes.
- **Wrap-up:** Explains what happens to a laptop that was off for a year.

### Staff

- **Estimates:** Shows that polling costs more than the real changes, and replaces it with a hint.
- **Contract:** Gives each shared folder its own log and its own permissions.
- **Deep dives:** Limits the "do you have this block?" answer to one space, and says why.
- **Wrap-up:** Puts a brake on mass deletion before it reaches every device.

## Pitfalls and interview traps

> [!TRAP]
> **"The app uploads the file to our API, and the API saves it."** Now the list and the content travel together. A rename uploads 2 GB, a cut connection starts from zero, and your servers copy bytes all day.

> [!TRAP]
> **Last one wins, by date.** The laptop with the wrong clock wins every time, and somebody's afternoon is gone without a message. Compare versions, not dates, and keep both files.

> [!TRAP]
> **The path as the key.** Rename a folder with 5,000 files, and every row changes. Another device sees 5,000 deletions and 5,000 new files, and starts to upload them. Use an id.

## Interview questions

### Q1. Why do you split a file sync product into metadata and content?

Because they need opposite things. The list of files is small, changes all the time, and must be exact and in order. That is a job for a transactional database and a change log. The content is huge and never changes once it's stored, so it belongs in object storage, and it may arrive late.

The split also gives the user something. The phone can hold the full list and show it offline, while it holds only a few files. A move changes one row and no bytes. The price is one extra step to join them: the commit, which may only happen when all blocks are there.

### Q2. A 5 GB upload is cut at 80 percent. What happens when the network returns?

The app asks the server which blocks of this file are missing, and sends only those. It doesn't need to remember where it stopped, because the server knows what it has.

This works because each block is named by the hash of its content. Sending one twice stores the same thing under the same name. Nothing was visible to other people in between, since the file only appears after the commit. The worst case is one block sent twice, about six seconds on a slow line. I also keep unused blocks for some days before the clean-up, so that an upload can continue after the weekend.

### Q3. Two people change the same spreadsheet offline. Walk me through what each of them sees.

The first one to come online commits version 7 and sees nothing special. The second one sends a commit based on version 6, and the server refuses it because the file is already at 7.

The second person's app then saves their work as a new file next to the original, with their name and the date in the title. Both people see both files, and I'd show a short message to the second person. I don't try to merge, because a spreadsheet is just bytes to us, and a wrong merge is worse than two files. If this happened often, I'd offer a real shared editor for these types.

### Q4. How does a laptop that was closed for two weeks catch up?

It has a cursor for each space, the position in the change log it read last. It asks for everything after that position, page by page, and applies each change to its local list. Then it downloads the content it wants to keep.

At the same time it has its own edits from those two weeks. Those go up with the version they were based on, so clashes become conflict copies. If the cursor is older than the log we keep, the server says so. Then the laptop loads the full list and compares it with its own. A file that isn't in the list counts as deleted only if it had been synced before and has no unsent changes.

### Q5. How do you delete a file safely when some devices are offline?

The deletion is a change like any other: a row in the log that says "file 9 is deleted". An offline device reads it later and removes its copy. If I just removed the row, that device would think it has a new file and upload it again.

The content stays for 30 days, so a person can undo it. If somebody edited the file offline in the meantime, the edit wins and the file returns, because lost work is worse than a file that comes back. And if one device suddenly deletes hundreds of files, I stop and ask, since that is more often a bug than a wish.

### Q6. Would you remove duplicates across all customers to save storage?

Not in anything the customer can observe. If my server says "I already have this block" for content that belongs to somebody else, a person can test whether a certain file exists anywhere in the product. If the commit then trusts the hash alone, they could even get the content by knowing its name.

So the public answer covers one space only. Inside storage I could still keep equal blocks once, as long as the upload always happens and nobody can see the difference. That saves disks but no upload time. It also gets in the way of encryption with a key per customer. I'd measure how much is really equal before I build it.

### Q7. How do permissions work when a folder is shared with 1,000 people?

The permission belongs to the space, not to each file. A shared folder is its own space with a list of members and roles, and its own change log. Adding a person is one row, and their devices then load its list and follow its log.

Every call checks membership on the server, and download links live for a few minutes. When somebody is removed, their next call is refused, and their app drops the space and its local copies. The cost of this model is moving things between spaces, which is really a copy and a delete.

### Q8. Moving a folder with 40 GB takes one second, but a move between two shared folders takes longer. Why?

Inside one space, a move changes the parent of one row. The files below still point to the same parent, and no block moves.

Between two spaces, people with different permissions are involved. Everything below the folder leaves one log and appears in another, so the server writes a deletion here and new rows there. The blocks can be linked instead of copied if storage allows it, but for a folder with thousands of files it's still a job that runs for some time. I'd run it on the server as one task with a status, not as thousands of calls from the phone.

### Q9. How do you check that sync is correct before you ship a new version of the app?

I test it with a simulator, not by hand. Three fake devices make random edits, moves and deletions, go offline at random moments, and get lost and repeated answers. At the end they all connect, and two things must be true: all lists are equal, and every piece of content that was ever saved is somewhere, in the file, in a copy or in the bin.

When a run fails, its random seed gives me the same run again. In production, devices sometimes compare a checksum of their list with the server. A difference is reported and repaired by loading the list again, never by deleting files.

### Q10. When would you not build it like this?

When files are small and few. For notes with a photo or two, I'd put the content in one upload per file and skip blocks. Blocks pay off when files are large, change a little, or travel over bad networks.

I'd also change it if everything had to be end-to-end encrypted. Then the server can't check hashes of the plain content, equal files from two people look different, and sharing means sharing keys. The split between list and content stays, but names have to be encrypted too. And if the product is really documents that people write together, file sync is the wrong tool from the start.

## Recap

- The list of files and the content of files are two problems. Solve them apart.
- The list is a change log per space. Each device keeps one cursor per space.
- A block is named by its hash, so a retry is harmless and a big upload continues.
- Blocks first, then the commit. Nobody ever sees half a file.
- A commit carries its base version. A wrong base means conflict, and a conflict means a second file.
- Files have ids, not paths. A move changes one row.
- A deletion is a change in the log. An edit beats a delete.
- The phone holds the whole list and only some of the content.
- Never remove a local file with unsent changes.
- A hint says "there is news". The data comes from the catch-up call.
