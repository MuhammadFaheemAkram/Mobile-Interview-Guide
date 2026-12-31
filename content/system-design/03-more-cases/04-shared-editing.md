---
title: Shared Editing
summary: "Several people type in one document, also offline. Every edit was made against a version that may be old when it arrives, and the design is the answer to that one fact."
level: senior
tags: [system-design, collaboration, crdt, operational-transform, realtime]
question: "Design a document that several people can type in at the same time, like Google Docs. It has to keep working when one of them is on a train."
checked: 2026-12-23
---

## Overview

> "Design a document that several people can type in at the same time, like Google Docs. It has to keep working when one of them is on a train."

Ana types "pm" at position 9. While that travels, Ben adds a word at the start. When Ana's edit arrives, position 9 is somewhere else.

That is the whole problem: **every edit was made against a version that may be old by the time it arrives.** Nobody can lock the text, because typing must feel instant. So the edit has to be adjusted, or it has to be written in a way that never needs adjusting. The first is called operational transformation (OT), the second a CRDT (conflict-free replicated data type).

The interviewer is testing two things. Can you explain one of them with a small example? And do you know when neither is needed?

## Step 1: Requirements

| You ask | They answer | What it changes |
| --- | --- | --- |
| What is in the document? | Text with simple formatting | Edits on characters, not on whole fields |
| How many people type at once? | Usually 2 or 3, at most 100 | One process can own a document |
| How fast must I see others? | Within a second | A live connection while it is open |
| How long can someone be offline? | A train ride, sometimes a weekend | Unsent edits are saved on the phone |
| Show who is where? | Yes, cursors and names | Data that may be lost |
| History and undo? | Yes, 30 days of history | Keep edits, not only the result |

**What it does:** open a document, type together, see each other's cursors, keep typing offline, undo my own changes, go back to an old version.

**How well:** my own letter appears in the next frame. Others see it within a second. When everybody is connected again, all screens show exactly the same text, and nobody's typing is lost.

**Out of scope:** comments, tables, images, end-to-end encryption.

## Step 2: Estimates

| Number | How | What it decides |
| --- | --- | --- |
| 300,000 open connections | 200,000 documents open at the peak x 1.5 people | About 15 gateways with 20,000 each |
| 60,000 messages a second | 1 in 10 types, sent twice a second | Collect letters for half a second. One message per letter would be 150,000 |
| 20,000 deliveries a second | 100 people type in one document, 200 edits a second to 99 others | This is why I cap editors. Readers get a slower stream |
| 600 KB of history for 15 KB of text | Five pages: 30,000 letters typed, 12,000 edits x 50 bytes | Never open a document from its history. Save a snapshot |
| 40 KB to open on a phone | 15 KB snapshot, at most 500 edits x 50 bytes | A snapshot every 500 edits keeps opening fast |

I assumed 5 letters a second for somebody who types, and as many corrections as final letters.

## Step 3: The contract

| Call | What it is for |
| --- | --- |
| `GET /docs/{id}` | The newest snapshot, its version, and the edits after it |
| `GET /docs/{id}/edits?after=812` | Catch up after being away |
| `WS /docs/{id}/live` | Edits in both directions, answers, cursors |
| `POST /docs/{id}/edits` | The same edits, when a socket won't open |

Every edit says which version its author was looking at:

```json
{"type": "edit", "id": "0193f1c2-9b1d", "base": 812,
 "ops": [{"at": 9, "insert": "pm"}]}

{"type": "ack", "id": "0193f1c2-9b1d", "version": 815}

{"type": "edit", "id": "0193f1c2-a40e", "version": 816, "by": "ben",
 "ops": [{"at": 0, "insert": "Let's "}]}
```

The app made its edit at 812, and the server gave it number 815. So 813 and 814 came in between, and somebody had to adjust it.

**Who makes what.** The app makes the edit id and saves it with the edit. Every retry has the same id, the same base and the same operations, even if the screen has moved on. The server makes the version: 1, 2, 3 for each document, without holes. A jump tells the app that it missed something.

Edits that come back carry their id. If the answer was lost, Ana's app meets its own edit when it catches up. It must take that as the missing answer. Otherwise "pm" is there twice.

**Errors.** No answer: send the same edit again. `403`: my access changed while I was typing (see Step 6). `410`: my base is older than the history you keep, so I must load a new snapshot.

**Change over time.** An old app will meet an operation it doesn't know, such as "insert table". It must not skip it, because all later positions would be wrong. So the app says at the start which kinds it understands. If the document needs more, it opens read-only.

> [!SENIOR]
> Skipping an unknown event is fine in a chat. Here it breaks the document.

## Step 4: The drawing

```mermaid
flowchart TB
  subgraph APP["App"]
    ED["Editor"] <--> DOC["Text, unsent edits"]
    DOC <--> SYNC["Sync"]
  end
  subgraph SRV["Server"]
    SESS["Session"] --> LOG["Edit log"]
    API["Open"] --> LOG
    LOG --> SNAP["Snapshots"]
    PRES["Cursors"]
  end
  SYNC <-->|1| SESS
  SYNC <-->|2| PRES
  SYNC -->|3| API
```

1. **Edits**, with their base version. Back come answers and the edits of others.
2. **Cursors and names**, in both directions. Never stored.
3. **Open and catch up**: a snapshot, or everything after my version.

The important box is the **session**: one process that owns one document while it is open. It handles one edit at a time, and that is what creates the order. A unique key on `(document, version)` in the log protects us if two processes ever believe they own the same document. Only one can write 815.

**Trace one edit.** Ana types "pm". Her app puts it in the text at once and saves it as an unsent edit. Sync sends it with base 812. The session adjusts it to 813 and 814, writes it to the log as 815, answers Ana, and sends 815 to Ben. Ben's app adjusts it to whatever he typed in the meantime, and his screen changes.

**Three piles in the app.** The text on the screen is always *confirmed text* + *one edit on its way* + *edits that wait*. The app sends the next edit only after the answer to the last one. An edit from outside is adjusted to both piles, and both piles to it. So a waiting edit always leaves with my newest version as its base. This is also the whole offline mode: on the train, the third pile just grows.

## Step 5: Deep dives

### The smallest tool that works

Most things that two people can edit are not text. Say this before you explain an algorithm.

| Tool | Good for | What it costs |
| --- | --- | --- |
| Lock: "Ben is editing" | Contracts, forms, drawings with one owner | Others wait. Needs a timeout for a dead phone |
| Last write per field | Title, status, colour, position of a box | One of two edits to the same field is gone |
| Server puts edits in order (OT) | Text, people mostly online | Every kind of edit needs rules, on both sides |
| CRDT | Text, long offline, or no central server | More data per letter, deleted ones included |

A task board needs row two. A whiteboard needs mostly row two, with an order number for what lies on top. Only the running text needs rows three or four.

Here people are mostly online and there is a server anyway, so I let the server put edits in order. In a real team I'd take a tested library or editor for this part, and spend our time on everything around it.

### The server puts edits in order

The rule is one function: rewrite my edit so that it still means the same after yours has happened.

```typescript
type Op = { at: number; insert?: string }; // no insert: delete 1 character

const apply = (text: string, op: Op | null) =>
  op === null ? text
    : text.slice(0, op.at) + (op.insert ?? "") +
      text.slice(op.insert === undefined ? op.at + 1 : op.at);

// `doneFirst` decides who stands left if both type at the same place.
function transform(op: Op, done: Op, doneFirst: boolean): Op | null {
  if (done.insert !== undefined) {
    const same = done.at === op.at && (doneFirst || op.insert === undefined);
    const moves = done.at < op.at || same;
    return moves ? { ...op, at: op.at + done.insert.length } : op;
  }
  if (done.at < op.at) return { ...op, at: op.at - 1 };
  const both = done.at === op.at && op.insert === undefined;
  return both ? null : op; // both deleted the same character
}

const text = "Meet at 5";
const ben: Op = { at: 0, insert: "Let's " }; // the server saw Ben first
const ana: Op = { at: 9, insert: "pm" };

console.log(apply(apply(text, ben), ana)); // Ana's edit, not adjusted
console.log(apply(apply(text, ben), transform(ana, ben, true))); // server
console.log(apply(apply(text, ana), transform(ben, ana, false))); // Ana
// -> Let's Meepmt at 5
// -> Let's Meet at 5pm
// -> Let's Meet at 5pm
```

The last two lines are the goal: the server and Ana's phone applied the edits in different orders and got the same text. The order from the server also settles ties. If both type at the same place, the edit with the lower version stands left, on every screen.

Now the price. With insert and delete there are four pairs of rules. Add bold, lists and tables, and the pairs multiply. The app and the server must agree on every one, so run the same tests on both sides. Add thousands of random runs with three people and lost answers.

### Edits that never need adjusting

A CRDT removes the problem instead of solving it. A position such as 9 can change its meaning. So give **every character its own id**, and say "after the character with id 4ana". That stays true whatever others type.

```typescript
type Char = { n: number; who: string; after: string; ch: string; gone?: true };
type Doc = Map<string, Char>; // id, such as "4ana" -> character

function type(doc: Doc, who: string, word: string, after = "") {
  for (const ch of word) {
    const n = 1 + Math.max(0, ...[...doc.values()].map((c) => c.n));
    doc.set(`${n}${who}`, { n, who, after, ch });
    after = `${n}${who}`;
  }
  return after; // the id of the last character
}
const erase = (doc: Doc, id: string) =>
  doc.set(id, { ...doc.get(id)!, gone: true }); // hidden, never removed

function merge(a: Doc, b: Doc): Doc {
  const all = new Map([...a, ...b]);
  for (const [id, c] of [...a, ...b]) if (c.gone) all.set(id, c);
  return all;
}
const read = (doc: Doc, after = ""): string =>
  [...doc.values()]
    .filter((c) => c.after === after)
    .sort((x, y) => y.n - x.n || (x.who < y.who ? 1 : -1)) // newest first
    .map((c) => (c.gone ? "" : c.ch) + read(doc, `${c.n}${c.who}`))
    .join("");
```

Ana and Ben lose the network. Both change the 5, and Ana adds "pm":

```typescript
const start: Doc = new Map();
const five = type(start, "ana", "at 5"); // the 5 is character "4ana"

const anas = new Map(start);
type(anas, "ana", "pm", five);
const bens = new Map(start);
erase(bens, five);
type(bens, "ben", "6", "3ana"); // after the space

console.log(read(anas), "|", read(bens));
console.log(read(merge(anas, bens)), "|", read(merge(bens, anas)));

erase(anas, five); // now Ana also replaces the 5, with a 7
type(anas, "ana", "7", "3ana");
console.log(read(merge(merge(bens, anas), anas)));
// -> at 5pm | at 6
// -> at 6pm | at 6pm
// -> at 76pm
```

Merging needs no order, no server and no version, and merging twice does no harm. That makes it a good fit for long offline work. Here `who` must be the device. If Ana's phone and tablet share a name, both can make "5ana", and a letter is lost.

It isn't free. Deleted characters stay as hidden marks, and each letter carries an id, so real libraries spend most of their effort on packing this small. And look at the last line. **Both methods promise that everybody sees the same text. Neither promises that the text makes sense.** For a sentence people fix it in seconds. For a price or a date, use a field and show the clash.

## Step 6: Wrap-up

| What goes wrong | What the user sees | Why nothing is lost |
| --- | --- | --- |
| The answer to an edit is lost | Nothing | Same id, same base, and the log knows the id |
| The app dies on the train | The text as it was | Unsent edits are saved before they are sent |
| The server process stops | "Reconnecting", typing continues | Another one loads the snapshot and the log |
| A cursor message is lost | A colleague's cursor jumps | Nothing worth keeping |
| A phone returns after two months | "You have changes from an old version" | They open as a separate copy to compare |

**When access changes while somebody types.** The server refuses the next edit. The app stops editing and keeps the unsent text. If the person may still read, they can save it as their own copy. If not, they get back only what they typed themselves, never the document.

**Ship it** with one editor and many readers first, because that needs no merging at all. Then two editors behind a flag. **Watch** the time until an edit is confirmed, and a checksum: now and then the app sends the hash of its confirmed text at a version, and the server compares.

**What I gave up.** With the server in charge, two phones on one Wi-Fi can't work together without it, and very long offline work is slow to merge, because each of my edits is adjusted to each of theirs. If the product promised that, I'd change my mind and take a CRDT library.

## On the phone

- **Type first, sync later.** A letter goes into the local text in the same frame. An edit from outside must never push my cursor to another word or break a word that the keyboard is still composing, as with Japanese input or autocorrect. Apply it after that.
- **Save unsent edits to disk** within about a second. The system can end the app without warning. Warn before a sign-out that would delete some.
- **Close the socket when the app leaves the screen.** On return, [as always](/system-design/building-blocks/real-time-and-push): connect first, then catch up from the last version, then send what waits.
- **Join waiting edits.** Two hours of typing should become a few edits, not 10,000.
- **Draw remote cursors in their own layer**, so they don't cause a new layout of the text.

## What each level covers

### Mid-level

- **Requirements:** Asks how many people type at once and whether offline typing is needed.
- **Contract:** Sends small edits instead of the whole document.
- **Drawing:** Shows my own typing at once and syncs in the background.
- **Drawing:** Uses a live connection while the document is open.
- **Deep dives:** Shows with an example why a position is wrong when another edit came first.
- **Wrap-up:** Lets people keep typing while the connection is down.

### Senior

- **Estimates:** Finds that the history is far larger than the text, and adds snapshots.
- **Contract:** Sends the base version and a saved id with every edit.
- **Contract:** Makes the server number the edits of each document without holes.
- **Drawing:** Gives each open document one owner that handles one edit at a time.
- **Drawing:** Keeps cursors out of storage and accepts that they get lost.
- **Deep dives:** Names when a lock or last write per field is enough.
- **Deep dives:** Explains one of OT and CRDT with a small example, and its price.
- **Wrap-up:** Says what happens to unsent text when access is removed.

### Staff

- **Requirements:** Sets a limit for people who type at once, and gives readers a cheaper path.
- **Estimates:** Shows that one busy document costs more than thousands of quiet ones.
- **Contract:** Opens a document read-only when the app doesn't know all its operations.
- **Deep dives:** Undoes only my own edits, and sends the undo as a new edit.
- **Wrap-up:** Compares checksums in production to catch screens that differ.

## Pitfalls and interview traps

> [!TRAP]
> **"We send the whole document on every change."** The last sender wins, and everything the other person typed in that second is gone. Send what changed, and what it was based on.

> [!TRAP]
> **"CRDTs solve conflicts."** They make all copies equal. Two people who replace the same number get both numbers. Say what the user will see, and choose fields where the meaning matters.

> [!TRAP]
> **Undo that takes back the last edit.** The last edit may be Ben's. Undo belongs to a person: it takes back my newest edit and leaves his.

> [!TRAP]
> **Cursors in the database.** 300,000 people who move a cursor would write more than all the typing. Keep cursors in memory, send the newest one a few times a second, and let old ones expire.

## Interview questions

### Q1. Two people type in the same document at the same moment. How do both end up with the same text?

Each edit carries the version its author was looking at. The server takes edits one at a time and gives each a number. If an edit was made at version 812 and the document is now at 814, the server first adjusts it to the two edits in between. For example, it moves the position to the right by six because somebody added six letters before it.

The app does the same in the other direction. It has already shown my own typing, so it adjusts incoming edits to that. Both sides use the same rules, so both arrive at the same text. Ties, such as typing at the same place, are settled by the server's order.

### Q2. Would you choose operational transformation or a CRDT?

I ask two questions. Is there always a server in the middle? How long do people work offline? With a server and people who are mostly online, letting the server put edits in order is natural. The document stays plain text, and history is a simple numbered list.

If people work offline for days, or devices sync directly with each other, I take a CRDT. Merging then needs no central order. The price is more data per letter, and more work to keep it small.

### Q3. When is a simple lock better than real-time merging?

When the thing being edited has one meaning that two people shouldn't shape at once, such as a contract clause, an invoice or a form with rules between its fields. A merge could give a result that neither person wanted. A lock says "Ben is editing, you can read", and everybody understands it.

It needs care, though. The lock expires after a minute without a sign of life, because phones disappear. And the server checks the lock on every save, not only when editing starts. It also doesn't work offline, since I can't take a lock on a train. If offline editing matters, I'd rather save both versions and let a person compare them.

### Q4. Ana types for an hour on a train. What happens when she is online again?

Her edits are on the phone, saved with ids and with the version she last knew. While offline, the app has joined them into a few larger ones.

On reconnect the app opens the connection first and then asks for everything after her version. It adjusts those edits to her unsent text, so her screen now shows both. Then it sends her edits one after the other and waits for each answer. If the connection breaks in the middle, it sends the same edit with the same id again, and the server knows it already. If others rewrote her paragraph in that hour, the letters merge, but the sentence may be strange. I'd mark the places that both changed.

### Q5. How does undo work when others are typing too?

Undo means "take back my last edit", not "take back the last edit in the document". So the app remembers my own edits. To undo one, it builds the opposite edit: a deletion for an insertion. It then adjusts that to everything the others did since, because the position has moved. My own later edits don't count, because I undid them first.

The result is sent as a new edit with a new number. Nothing is removed from the history, so everybody sees it like any other change. One case needs a decision: if I undo a word that Ben has already changed in part, I remove only the letters that were mine.

### Q6. Why keep both a log of edits and snapshots?

They answer different questions. The log is the truth: it gives the order, lets a device catch up, and holds the history. But it grows with every correction, so it's soon forty times larger than the text. Opening a document by replaying all of it would be slow, especially on a phone.

A snapshot is the text at one version. The app loads the newest one and at most a few hundred edits after it. Snapshots can be made in the background, and a missing one costs only time, because the log can rebuild it. After 30 days I delete old edits and keep one snapshot a day. That limits how old a base version may be.

### Q7. What do you do with the cursors and names of other people?

I treat them as data that may be lost. The app sends its newest position a few times a second at most, together with the version it belongs to. The server keeps it in memory and passes it on. Nothing goes to disk.

If a message is lost, the next one repairs it. If nothing comes for about 30 seconds, the cursor disappears. When text is added before a colleague's cursor, my app moves that cursor itself, with the same rules as for edits, so it doesn't jump between messages.

### Q8. The server process that owns a document dies. What happens?

The people in that document lose their connection, see "reconnecting", and keep typing. Their apps wait a short random time and connect again. The first one that arrives makes another process the owner. It loads the newest snapshot and the edits after it.

Two dangers remain. The old process may still be alive and only cut off. Then both could give out number 815, so the log has a unique key on document and version, and the second write fails. That process then reads the log again or stops. And an edit may have been saved without an answer. The app sends it again, and the new owner finds its id in the log. So I keep nothing in the old process that isn't in the log, apart from cursors.

### Q9. A company meeting has 5,000 people with the same document open. What changes?

Only a few of them type, so I split the roles. People who type get the normal path. Everybody else becomes a reader, and readers don't need every edit at once.

I collect the edits of one second and send them as one message through many gateways, so the owner of the document does the work once and not 5,000 times. Cursors are shown only for those who type. If a reader starts typing, the app moves them to the normal path, as long as we're under the limit of 100. When everyone opens the document at nine o'clock, the snapshot comes from a cache.

### Q10. How do you add formatting such as bold without breaking everything?

I don't put special characters into the text, because half of a pair could be deleted. A format is its own edit: "from here to there, bold is on". In OT the two ends move with the same rules as an insert. In a CRDT the ends are attached to the ids of characters.

Then there are product questions. If I make a word bold and Ben types in the middle of it, his letters should be bold. At the end of the word it's a matter of taste. If one person sets red and another sets blue, the later one wins, because colour is a field and not text.

## Recap

- Every edit was made against a version that may be old when it arrives. Send that version with it.
- OT: the server gives the order, and edits are rewritten so they keep their meaning.
- CRDT: every character has an id, so edits can merge in any order, and twice.
- Both make all screens equal. Neither makes the sentence sensible.
- A lock or last write per field is enough for most things that aren't text.
- One owner per open document, and a unique key on document and version.
- The screen shows confirmed text, one edit on its way, and edits that wait.
- History is far larger than the text. Open from a snapshot.
- Cursors live in memory and may be lost.
- Undo takes back my edit, as a new edit.
