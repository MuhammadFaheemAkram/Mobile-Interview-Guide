---
title: Sync
summary: "One numbered list of changes on the server, and one number on the phone. Deletes, versions, conflicts, gaps, the first sync, and how to start fresh without losing work."
level: senior
tags: [system-design, sync, offline, conflicts, postgres]
checked: 2026-12-23
---

## Overview

A hotel manager deletes an old supplier on a phone, and it's gone from the website too. On Friday, somebody takes the tablet from the stock room, still sees the supplier, and corrects its phone number. A minute later, the supplier is back on every screen.

```text
GET /changes?after=40    200  []
PUT /suppliers/s_12      201  Created
```

The server had really removed the row. So it had nothing to tell the tablet, and the edit looked like a new supplier.

Sync is how two copies of the same data agree again, after both have changed while they couldn't talk.

One idea carries it: **the server writes every change into one numbered list, and each phone remembers how far it has read.** That number is the cursor. "Give me everything after 5" answers a phone that was away for a second and one that was away for a week, with the same call.

Everything else on this page protects that sentence. Deletes must be in the list too. The numbers must appear in the right order. And a change that a user made offline must not be overwritten while we read.

From the phone to the server, changes use an outbox: a local table of unsent changes, saved in the same transaction as the change itself. [Safe Retries](/system-design/building-blocks/safe-retries) covers how to send it.

## The numbered list

```mermaid
flowchart TB
  subgraph APP["App"]
    UI["Screen"] --> DB["Local database"]
    DB <--> SYNC["Sync"]
  end
  subgraph SRV["Server"]
    API["Sync API"] --> PG["Rows with numbers"]
  end
  SYNC -->|1| API
  SYNC -->|2| API
```

1. **Push:** unsent changes from the outbox, each with its own id and the version it was based on.
2. **Pull:** "everything after 5". The answer has the changes and the next cursor.

Each record carries two numbers, and candidates mix them up.

| Number | Counts | Answers |
| --- | --- | --- |
| Version | Edits of this one record | "Did somebody change it since I read it?" |
| Change number | Changes of the whole account | "What have I not seen yet?" |

You don't need a separate log table. It's enough that each row holds the number of its **latest** change:

```sql
CREATE TABLE account (
  id          bigint PRIMARY KEY,
  last_change bigint NOT NULL DEFAULT 0
);
CREATE TABLE note (
  account_id bigint  NOT NULL REFERENCES account,
  id         text    NOT NULL,      -- in real life: the phone's UUID
  title      text,
  version    int     NOT NULL DEFAULT 1,
  deleted    boolean NOT NULL DEFAULT false,
  change     bigint  NOT NULL,      -- its place in the list
  PRIMARY KEY (account_id, id),
  UNIQUE (account_id, change)
);
INSERT INTO account VALUES (1, 2);
INSERT INTO note VALUES (1, 'milk', 'Buy milk', 1, false, 1),
                        (1, 'rent', 'Pay rent', 1, false, 2);
```

Now one edit and one delete. Both take the next number of the account:

```sql
WITH next AS (
  UPDATE account SET last_change = last_change + 1
  WHERE id = 1 RETURNING last_change
)
UPDATE note SET title = 'Buy oat milk', version = version + 1,
                change = (SELECT last_change FROM next)
WHERE account_id = 1 AND id = 'milk' AND version = 1;

WITH next AS (
  UPDATE account SET last_change = last_change + 1
  WHERE id = 1 RETURNING last_change
)
UPDATE note SET title = NULL, deleted = true, version = version + 1,
                change = (SELECT last_change FROM next)
WHERE account_id = 1 AND id = 'rent' AND version = 1;

-- A phone that has read up to 2 asks for the rest:
SELECT change, id, title, deleted FROM note
WHERE account_id = 1 AND change > 2 ORDER BY change LIMIT 200;
-- -> 3|milk|Buy oat milk|f
-- -> 4|rent||t
```

Three details in this code are worth saying aloud.

**The delete is a row.** It's called a **tombstone**: "rent is gone". If you really delete the row, it's simply missing from the answer. A phone that was offline can't see something that is missing, so it shows "Pay rent" for ever.

**The edit names its version.** `AND version = 1` means "only if nobody was faster". If no row changes, the server rolls back and answers `409` with its current copy.

**The number comes from a locked row.** The `UPDATE` on `account` makes two writers of one account wait for each other. So the numbers become visible in order.

That last one prevents a famous bug. Imagine that the number comes from a Postgres sequence, or that you use `updated_at`. Writer A takes 41 and is slow. Writer B takes 42 and commits. A phone reads, sees 42, and saves it as its cursor. Then A commits 41. No phone will ever ask for 41 again.

The next cursor needs the same care. It is the number of the last row **in this page**. If the server reads the account's counter in a second query instead, a change can commit between the two queries, and the phone jumps over it.

> [!NOTE]
> With this short form, holes are normal. A note that was edited five times appears once, with its last number. So a jump doesn't prove that something was lost. In the [chat case](/system-design/app-and-server-cases/chat-app), each device has a full log without holes, and there a jump does prove it. Know which kind you have before you write "if the number jumps".

## One round on the phone

A round is always the same: **push first, then pull, page by page, one round at a time.** Many things may start a round: the app opens, the network returns, the user saves something, a push arrives. If a round is running, a new trigger only asks for one more round after it.

The heart is a small function that applies a page:

```typescript
type Note = { id: string; title: string; version: number };
type Change = Note & { deleted?: boolean };

class LocalStore {
  notes = new Map<string, Note>();
  unsent = new Set<string>(); // ids that still wait in the outbox
  cursor = 0;

  // In the app, this whole method is one database transaction.
  applyPage(changes: Change[], next: number) {
    for (const { deleted, ...note } of changes) {
      if (this.unsent.has(note.id)) continue; // the push settles it
      if (deleted) this.notes.delete(note.id);
      else this.notes.set(note.id, note);
    }
    this.cursor = next;
  }

  // The server said "your cursor is too old". This is the full list.
  startFresh(all: Note[], next: number) {
    const listed = new Set(all.map((note) => note.id));
    for (const id of this.notes.keys()) {
      if (!listed.has(id) && !this.unsent.has(id)) this.notes.delete(id);
    }
    this.applyPage(all, next);
  }

  show() {
    const titles = [...this.notes.values()].map((note) => note.title);
    return `${titles.join(", ")} (cursor ${this.cursor})`;
  }
}
```

**The page and the cursor are saved together.** Save the cursor first, and a crash skips a page for ever. Save the data first, and a crash only repeats a page. Together is best, and it costs nothing.

**A record with an unsent edit is skipped.** Otherwise the server's older text replaces what the user just typed. Nothing is lost by skipping: the edit was based on an old version, so its push gets `409` together with the server's copy, and we settle it there. The [offline-first case](/system-design/app-and-server-cases/offline-first-app) goes one step further: it keeps the server's copy and my edits in two separate tables, so nothing has to be skipped.

**Two unsent edits of one record go one after the other.** The second one waits for the first answer, and is then based on the version in it. If both go out with the same base, the user gets a conflict with themselves. The record stays in `unsent` until the last edit is answered.

The test: Ana edits note `c` offline. Others delete `b` and change `c`. Later, her cursor is too old.

```typescript
const phone = new LocalStore();
phone.applyPage([
  { id: "a", title: "Buy milk", version: 1 },
  { id: "b", title: "Pay rent", version: 1 },
  { id: "c", title: "Call Ben", version: 1 },
], 3);

phone.notes.set("c", { id: "c", title: "Call Ben at 6", version: 1 });
phone.unsent.add("c");
phone.applyPage([
  { id: "b", title: "", version: 2, deleted: true },
  { id: "c", title: "Call Ben today", version: 2 },
], 5);
console.log(phone.show()); // -> Buy milk, Call Ben at 6 (cursor 5)

phone.startFresh([{ id: "d", title: "New note", version: 1 }], 900);
console.log(phone.show()); // -> Call Ben at 6, New note (cursor 900)
```

## Two people, one record

Ana and Ben both edit version 7. Ana's edit arrives first and makes version 8. Ben's edit still says "based on 7", and the server answers:

```http
PATCH /v1/notes/n_12
{"base_version": 7, "title": "Lunch at 1"}

409 Conflict
{"current": {"version": 8, "title": "Lunch at 12", "place": "Cafe Roma"}}
```

The version finds the conflict. It doesn't solve it. The rule is a product decision, and it differs per field:

| Data | Rule | What the user notices |
| --- | --- | --- |
| Different fields changed | Keep both | Nothing |
| A setting, a title | The last one to arrive wins | Rarely anything |
| A long text | Keep both versions, or merge | "We saved a second copy" |
| Stock, price, status | The server decides | A message that explains it |

To merge by field, the phone needs three things: the copy it started from, its own edit, and the server's copy. So save the starting copy with the outbox row. Without it, you can't tell "Ben changed the place" from "Ben's copy is just old".

After the merge, the phone sends a **new** edit, based on version 8, with a new id. The old one was answered, so its id is used up. Remove the old outbox row and add the new one in one transaction, or a crash between the two loses the edit.

Watch both cases, two different fields and then the same one:

```play
offline-edits-meet
```

When many people type in the same text at once, versions stop being enough. That is [Shared Editing](/system-design/more-cases/shared-editing).

## The first sync, and starting fresh

A new phone has no cursor. Reading the list from number 1 would work, but it's slow, so the server sends the current state instead. The order of the steps matters:

1. Read the account's current change number. Say it is 900.
2. Send all records, in pages, newest first.
3. Pull everything after 900.

Do step 1 **first**. While the pages are loading, somebody edits a record that you already sent. That edit gets number 901, and step 3 brings it. If you read the number at the end, you never hear of the edit.

Ask for each page as "after this record", not as "from row 400". If a record on an earlier page is deleted meanwhile, all rows move up by one, and "from row 400" skips a record that nobody will send again.

The user shouldn't wait for all of it. The first page is enough for a screen. Older things can load on scroll.

**Starting fresh** is the same thing for a phone with an old cursor. Tombstones can't stay for ever, so the server keeps them for a fixed time, for example 90 days. (Keep the ids of accepted edits just as long, or a late retry is applied twice.) A phone that comes back after 100 days would miss deletes without knowing it. So the server remembers the highest number among the tombstones it has removed, and refuses any cursor below it:

```http
GET /v1/sync?cursor=5
410 Gone
{"code": "cursor_too_old"}
```

The phone then loads the full state, and removes local records that the server no longer lists. It **keeps unsent edits**. If one of them belongs to a record that was deleted, a rule decides: bring the record back, or tell the user. The server must not bring it back by accident, so an edit of an id that it doesn't know never creates a record. Wiping the database and loading it again is easy to write, and it deletes the work of the one user who was offline the longest.

## One cursor, or one for each collection?

| | One per account | One per collection |
| --- | --- | --- |
| The phone keeps | One number | A number per chat, project or folder |
| A change in a shared thing | Is written once per member | Is written once |
| Good for | Personal data, small groups | Large groups, partial loading |

With one cursor for everything, the app is simple, and one call says it all. The server pays: a change in a project with 200 members goes into 200 lists.

With a cursor per collection, the server writes once. The phone first asks which collections have moved, and then reads each of those. It can also skip a project that nobody opened.

Whichever you choose, the cursor lives **on the device**, next to the data it describes. A person with a phone and a tablet has two positions. If the server kept one position per person, the tablet would move it forward, and the phone would miss things.

> [!SENIOR]
> Think about lost access. Ben is removed from a project. The project's changes no longer reach him, and neither does the news that he was removed. So his own list needs an entry: "remove project 9 from this device". Bring this up unasked. It is a privacy question as much as a sync question.

## In a design round

> "The server gives every change of an account the next number, inside the same transaction. The phone keeps a cursor and asks for everything after it. Deletes are in the list as tombstones. The phone saves a page and the new cursor together, and doesn't touch records with unsent edits. Edits carry the version they were based on, so the server can say 409. If a phone was away longer than we keep tombstones, we answer 410, and it starts fresh but keeps its unsent work."

Where it comes back:

- [Chat App](/system-design/app-and-server-cases/chat-app): one list per device, with messages, edits and receipts in it.
- [Offline-First App](/system-design/app-and-server-cases/offline-first-app): the whole case is this page plus the conflict rules.
- [File Sync](/system-design/more-cases/file-sync): the same list, but the content travels separately.
- [Shared Editing](/system-design/more-cases/shared-editing): the list holds small operations instead of whole records.

For the code on your platform, start from [Work offline and sync later](/compare/work-offline).

## Pitfalls and interview traps

> [!TRAP]
> **"Give me everything where `updated_at` is newer than my last sync."** Two rows can have the same time, and a slow transaction can commit a row with a time that you have already passed. It works in every test, and loses a record once a week in production.

> [!TRAP]
> **Using the phone's clock as the cursor.** A phone that is five minutes ahead skips five minutes of changes. The cursor always comes from the server, and the phone sends it back unchanged.

> [!TRAP]
> **Deleting rows for real.** The delete works on the phone that did it and on the website. On the tablet in the drawer, the note lives on. When its owner edits it there, it even comes back.

> [!TRAP]
> **"Last write wins" as the whole answer.** Which write is last, the one typed last or the one that arrived last? And who tells the person whose text has disappeared? It's a fine rule for a theme colour. For text, say what happens to the losing edit.

## Interview questions

### Q1. A phone was offline for three days. What exactly happens when it comes back?

It sends first, then it reads. The outbox goes out in order, each entry with its own id and the version it was based on. The server accepts most of them, and answers `409` where somebody else was faster.

Then the phone asks for everything after its cursor, page by page. Each page is saved together with the new cursor, so a crash in the middle only means that it goes on from there. Records with unsent edits are left alone. The screen shows local data the whole time, so the user can already work. I'd show a small "updating" sign, not a blocking spinner.

### Q2. Why is a change number better than a timestamp for finding what's new?

Because "newer than 10:02" isn't a safe question. Two changes can have the same time. And a transaction that started at 10:01 can commit at 10:03, after I already read past it. I never see that row.

A change number has no such hole if it's given out under a lock on the account. The next writer gets its number only after the first one has committed. So everything up to 42 is visible when I see 42. The price is that writers of one account wait for each other for a few milliseconds. For one person's data, nobody notices.

### Q3. How does a phone learn that something was deleted?

The server tells it. A deleted record stays as a tombstone: its id, a flag, a version and a new change number. The phone gets it like any other change and removes its copy.

I empty the content of the tombstone, so private text really is gone, and I keep the id for a fixed time, such as 90 days. After that, a phone with an older cursor gets "start fresh". It loads the full list and removes what isn't in it. So the time I keep tombstones and the oldest cursor I accept are one setting, not two.

### Q4. What is the difference between a cursor and a version?

A version belongs to one record and says how many times it was changed. The phone sends it with an edit, so the server can see that the edit was based on old data.

A cursor belongs to a reader and a whole list. It says how far this device has read. I need both. With only versions, the phone would have to ask about every record to find the changed ones. With only a cursor, two people could overwrite each other without a warning. In an interview I say it in one line: the version protects a write, the cursor drives a read.

### Q5. Why does the phone push before it pulls?

So that the pull already contains the result. My edit gets its version and its number, and the pull brings the final state, perhaps with small corrections by the server.

If I pull first, I receive newer copies of records that I have edited. I must not write them over the edit, so I have to put them aside, and then push, and then look again. It can be done, and some systems do it. Push first has fewer states. In both cases I still need the rule that a record with an unsent edit isn't overwritten, because the user can type while the pull is running.

### Q6. The server answers 409. What should the app do, and what should the user see?

First, no blind retry. The same edit would get the same answer.

The app compares three copies: the one it started from, its own, and the server's. If the two sides changed different fields, it combines them, sends a new edit based on the new version, and the user sees nothing. If both changed the same field, a rule decides. For a title, the later one may win. For a long text I keep both and say so. Only for rare and valuable things do I ask the user, because people don't enjoy choosing between two versions on a small screen, and they often choose wrong.

### Q7. How do you load an account with 50,000 records on a new phone?

I don't load it all before the first screen. The server notes its current change number, then sends the newest records first. After one page, the user has something to look at.

The rest arrives in the background, in pages that can continue after a break, and very old things only when somebody scrolls or searches. When the pages are done, the phone pulls everything after the number from the start, so edits that were made during the loading aren't missed. If the first load is a common case, the server can prepare the state as one compressed file and hand out a link to it.

### Q8. Two triggers start a sync at the same moment. What can go wrong?

Two runs read the same outbox row and send it twice. Or an older page is applied after a newer one, and the cursor moves back.

The unique id of each edit protects the server from the first problem. But I'd rather not have it at all, so there is one runner. A trigger during a run doesn't start a second one. It sets a flag, and the runner goes once more at the end. On some platforms, background work runs apart from the app and shares no memory with it. There, the lock has to be in the database, for example a row that says "I'm syncing until 10:05".

### Q9. How do you test sync, when the bugs only appear in strange orders?

I make the strange orders on purpose. A fake server in memory can lose the answer after it saved, send a page twice, answer `409` or `410`, or fail in the middle of a page.

Then I let a test do random things on two fake phones: edit, delete, go offline, crash after any step. At the end everybody goes online and syncs until nothing moves. One check covers everything: both phones and the server hold the same records, and no edit has disappeared without a rule that says so. When it fails, I keep the random seed, and I have a bug that I can repeat.

### Q10. What do you watch in production to know that sync is healthy?

Four numbers. The age of the oldest unsent change on each phone, because that is work that would be lost with the phone. The share of `409` answers, because a jump means that a release sends wrong versions. The share of "start fresh" answers, because they are expensive and should be rare. And the time from an edit on one device to its arrival on another.

I send the first one from the app, with every sync call. The server can't see it by itself. A user whose oldest change is four days old is a support case that I'd like to find before they do.

### Q11. When is all of this too much?

When people only read. A catalogue or a timetable needs a copy and an ETag. There is no outbox, no version and no conflict.

Also when offline work isn't wanted. For a bank transfer, I'd say "you need a connection for this", because a payment that goes out three hours later is worse than none. I ask the interviewer one question to find out: "What must a user be able to change without a network?" If the answer is "nothing", I leave sync out and spend the time on something harder.

## Recap

- The server numbers every change. The phone keeps one number and asks for what comes after it.
- A version protects a write. A cursor drives a read.
- Give out the number under a lock on the account, or a slow transaction is missed for ever.
- A delete is a change with a tombstone.
- Save a page and its cursor in one transaction.
- Push first, then pull. Never overwrite a record that has an unsent edit.
- `409` finds a conflict. The rule that solves it is a product decision per field.
- First sync: read the change number first, then the records, then what came after that number.
- "Start fresh" replaces what the server knows, and keeps what only the phone knows.
- The cursor lives on the device, next to the data.
