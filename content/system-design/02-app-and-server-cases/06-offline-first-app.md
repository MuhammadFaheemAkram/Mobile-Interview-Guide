---
title: Offline-First App
summary: "Technicians work all day without a network, while the office changes the same jobs. Nothing they type may be lost, however long the phone was away."
level: senior
tags: [system-design, offline, sync, conflicts, outbox]
question: "Design an app for field technicians. They fill in job reports all day without a network, take photos, and the office changes the same jobs in the meantime."
joins:
  ios: system-design/design-offline-first-notes-app
  android: system-design/design-offline-first-notes-app
  flutter: system-design/design-offline-first-field-app
  react-native: system-design/design-offline-first-field-service-app
checked: 2026-12-23
---

## Overview

> "Design an app for field technicians. They fill in job reports all day without a network, take photos, and the office changes the same jobs in the meantime."

Sara is in a basement and types 14 May as the next visit. The office has just written 2 June in the same field. At 16:40, her phone finds a network. In one design it downloads first, and her date disappears. In another it uploads first, and the office's date disappears. Both show "Synced", and nobody is told.

Offline storage is the easy half. The hard half is the minute when the network comes back, and eight hours of work meet eight hours of changes from the office.

One idea decides this case: **keep what the server said and what I changed in two separate places**. The screen shows my changes on top of the server's copy. A download can then replace the server's copy and never touch my work. A change leaves the phone only when the server has given an answer about that one change.

The interviewer wants you to find the moments when an edit gets lost.

## Step 1: Requirements

| You ask | They answer | What it changes |
| --- | --- | --- |
| How long can a phone be away? | A day, sometimes three weeks | How long the server must remember things |
| Who else edits a job? | The office, all the time | Real conflicts, on single fields |
| Can one person use two devices? | Yes, a phone and a tablet | Every device syncs by itself |
| Can we force an update? | Yes, but not in the field | Old apps with unsent work will come back |
| Who decides in a conflict? | The office, for shared fields | Both values must be kept until then |

**What it does:** download the coming jobs, fill in forms, take photos and close a job, all offline. Show what is waiting and what needs a decision.

**How well:** every tap is saved in under 100 ms. No saved edit is ever dropped without a person knowing. After the network returns, reports arrive within a minute while the app is open.

**Out of scope:** route planning, the office's web app, invoices.

## Step 2: Estimates

My assumptions: 8,000 technicians, 8 jobs a day each, 60 changes and 30 photos per job.

| Number | How | What it decides |
| --- | --- | --- |
| 96 MB of photos a day on one phone | 8 jobs x 30 photos x 400 KB | Own queue, straight to file storage |
| 13 minutes to send them | 96 MB on a weak 1 Mbit/s link | Uploads must go on while the app is closed |
| 1.2 MB for the coming jobs | 30 jobs x 40 KB | Always download all of them. No choosing |
| 530 changes a second | 3.8 million a day, all between 16:00 and 18:00 | One Postgres can do it, with changes sent in batches |

Text is tiny and photos are huge. So they travel in two lanes.

## Step 3: The contract

| Call | What it is for |
| --- | --- |
| `GET /sync/changes?scope=tech_42&cursor=918272` | Everything new for this technician, removals too |
| `GET /sync/snapshot?scope=tech_42` | Start fresh, with a new cursor: a new phone, or a cursor that is too old |
| `POST /sync/changes` | Send up to 200 changes, get **one answer for each** |
| `POST /photos/{id}/address` | A short-lived address to upload one file |
| `POST /photos/{id}/complete` | "The file is there, please check it" |

```http
POST /v1/sync/changes
{"device": "d_7", "changes": [
  {"id": "0193-a1", "format": 3, "job": "j_81",
   "name": "pressure", "value": "2.4", "base": 8},
  {"id": "0193-a2", "format": 3, "job": "j_81",
   "name": "next_visit", "value": "14 May", "base": 8}]}

200 OK
{"answers": [
  {"id": "0193-a1", "status": "applied", "value": "2.4", "version": 9},
  {"id": "0193-a2", "status": "conflict", "value": "2 June", "version": 10}]}
```

Real ids are full UUIDs. Three numbers matter, as in the [chat case](/system-design/app-and-server-cases/chat-app). The phone makes the **change id** when the user saves. The server gives each field a **version**. The **cursor** says what this device has already heard. `base` is the version that the technician saw when they typed.

| Answer | What the phone does |
| --- | --- |
| `applied` | Remove the change from the outbox |
| `conflict` | Remove it, show the server's value, keep mine for a decision |
| `refused` | A rule says no. Show the server's value, move mine to "needs attention" |
| `try_later` | Keep it. Send other jobs in the meantime |

**Errors for the whole request.** No answer, 408, 429 or 5xx: send the same changes again with [the same ids](/system-design/building-blocks/safe-retries). 401: refresh the login once. If that is really rejected, ask the **same person** to sign in, and keep everything.

**What goes on the phone in the morning.** Two parts: my jobs for today and the next three days, with their sites and forms, and the parts list of my region. The app says "Ready for today" only when every job has all its pieces. A job without its form is useless in a basement.

**Change over time.** Every change carries its `format`. The server reads all formats that a phone may still hold.

> [!NOTE]
> The iOS and React Native pages of this guide find conflicts with a base version. The Android and Flutter pages give each field a hybrid clock, and the later edit of a field wins. Both work. I pick the base version, because the office wants to know that two people disagreed.

## Step 4: The drawing

```mermaid
flowchart TB
  subgraph APP["App"]
    UI["Screens"] --> DB["Local database"]
    DB <--> SYNC["Sync"]
    DB --> PQ["Photo queue"]
  end
  subgraph SRV["Server"]
    TAKE["Take in"] --> PG["Jobs and log"]
    GIVE["Give out"] --> PG
    FILES["Photo files"] --> PG
  end
  SYNC -->|1| TAKE
  SYNC -->|2| GIVE
  PQ -->|3| FILES
```

1. **Take in my changes**, oldest first, at most 200 at a time. Always before number 2.
2. **Give out everything after my cursor**, page by page. A push may say "look now", but nothing depends on it.
3. **Photo files**, one by one, straight to storage.

**Trace one job.** Sara types a pressure in a basement. The app saves a change in the outbox, and the screen shows it at once with a small "waiting" mark. She takes a photo. The file goes into the app's own folder, and the outbox gets a change: "photo p_9, this hash, belongs to question 7". She closes the job.

At 16:40 the phone finds a network. The changes go first, and the office sees "Job done, 0 of 30 photos". The server saves each change and writes it to the log of the technician who has the job. All of that person's devices read this log. When a job gets a new technician, the **whole** job goes into the new log, under the same lock on the job as an edit. Otherwise older changes never reach that phone. The photos follow. The phone may delete one only after the server has checked its hash.

One local rule: a page of downloads and its new cursor are saved in **one** transaction. If the cursor is saved first, a crash skips a page for ever.

## Step 5: Deep dives

### Two layers, so a download can't eat an edit

Many apps keep one row per field with a "dirty" mark. Then downloads, answers and edits all fight over that row. Two layers end the fight. (The basics are in [Sync](/system-design/building-blocks/sync).)

```typescript
type Cell = { value: string; version: number };
type Change = { id: number; key: string; value: string;
  base: number; sent: boolean };

class Phone {
  server = new Map<string, Cell>(); // layer 1: what the server said
  outbox: Change[] = []; // layer 2: what I changed
  decide = new Map<string, string>(); // my values that need a person
  private lastId = 0; // the real app uses UUIDs

  private mine = (key: string) => this.outbox.findLast((c) => c.key === key);
  show = (key: string) => (this.mine(key) ?? this.server.get(key))?.value;

  edit(key: string, value: string) {
    const last = this.mine(key);
    if (last && !last.sent) return void (last.value = value);
    const base = last?.base ?? this.server.get(key)?.version ?? 0;
    this.outbox.push({ id: ++this.lastId, key, value, base, sent: false });
  }

  nextBatch() {
    const batch = this.outbox.slice(0, 200);
    batch.forEach((c) => (c.sent = true)); // frozen from here on
    return batch.map((c) => ({ ...c }));
  }

  hear(key: string, now: Cell) { // from a download or an answer
    const known = this.server.get(key)?.version ?? 0;
    if (now.version > known) this.server.set(key, now);
  }

  answered(change: Change, status: "applied" | "conflict", now: Cell) {
    this.hear(change.key, now);
    if (status === "conflict") this.decide.set(change.key, change.value);
    this.outbox = this.outbox.filter((c) => c.id !== change.id);
  }
}
```

Now the worst afternoon. An answer is lost, Sara corrects her value, and the office writes in the same field:

```typescript
const phone = new Phone();
phone.hear("next_visit", { value: "", version: 8 });
phone.edit("next_visit", "12 May");
phone.nextBatch(); // sent and saved as version 9, but the answer is lost
phone.edit("next_visit", "14 May"); // she corrects it
phone.hear("next_visit", { value: "2 June", version: 10 }); // the office

const retry = phone.nextBatch();
console.log(phone.show("next_visit"), "|", ...retry.map((c) => c.value));
// -> 14 May | 12 May 14 May

phone.answered(retry[0], "applied", { value: "12 May", version: 9 });
phone.answered(retry[1], "conflict", { value: "2 June", version: 10 });
console.log(phone.show("next_visit"), "|", phone.decide.get("next_visit"));
// -> 2 June | 14 May
```

Four small rules saved both dates:

- **A sent change is frozen**, and `sent` is saved before the request goes out. The correction is a new change with a new id. Under the first id, the server would say "I know this one" and drop it.
- **`base` stays at what Sara saw**, version 8. Moving it to 10 would silently overwrite the office.
- **An answer removes one change by its id**, not everything for this field.
- **The server's copy never goes back** to a lower version, even when an answer is old.

The office then picks a value. Where Sara may decide herself, "use mine" is a new edit with base 10, because now she has seen the office's value.

### One answer per change

Sara sends 200 changes, and number 17 hits a bug on the server. If the batch is one transaction, all 200 fail, for ever. If the app skips number 17, it is gone. So each change gets its own transaction and its own answer.

```python
import json, sqlite3

db = sqlite3.connect(":memory:", isolation_level=None)
db.executescript("""
  CREATE TABLE field (job TEXT, name TEXT, value TEXT, version INT,
    device TEXT, PRIMARY KEY (job, name));
  CREATE TABLE received (id TEXT PRIMARY KEY, change TEXT, answer TEXT);
""")
TECHNICIAN_OWNS = {"pressure"}  # their reading beats the office

def apply(device, c):  # in Postgres: lock the job row first
    seen = db.execute("SELECT answer FROM received WHERE id = ?",
                      (c["id"],)).fetchone()
    if seen:  # a repeat gets the first answer
        return json.loads(seen[0])
    value, version, by = db.execute(
        "SELECT value, version, device FROM field WHERE job = ? AND name = ?",
        (c["job"], c["name"])).fetchone() or (None, 0, None)
    clash = (version > c["base"] and by != device and value != c["value"]
             and not (by == "office" and c["name"] in TECHNICIAN_OWNS))
    if not clash:
        value, version = c["value"], version + 1
        db.execute("INSERT OR REPLACE INTO field VALUES (?, ?, ?, ?, ?)",
                   (c["job"], c["name"], value, version, device))
    answer = {"status": "conflict" if clash else "applied",
              "value": value, "version": version}
    db.execute("INSERT INTO received VALUES (?, ?, ?)",
               (c["id"], json.dumps(c), json.dumps(answer)))
    return answer
```

`by != device` matters. Two edits by Sara's phone may both say base 8, and she is not in conflict with herself. `received` also keeps the change itself, so a losing value is safe on the server. When the office loses, its value stays in the job's log.

```python
def push(device, changes):
    answers, waiting = [], set()
    for c in changes:
        answer = {"status": "try_later"}
        if c["job"] not in waiting:
            db.execute("BEGIN IMMEDIATE")
            try:
                answer = apply(device, c)
                db.execute("COMMIT")
            except Exception:  # in real code: log it and alert
                db.execute("ROLLBACK")
                waiting.add(c["job"])  # keep the order inside this job
        answers.append(answer["status"])
    return answers

batch = [{"id": id, "job": job, "name": "notes", "value": text, "base": 0}
         for id, job, text in [("a1", "j1", "Leak"), ("a2", "j2", {"bad": 1}),
                               ("a3", "j2", "Valve"), ("a4", "j3", "Fine")]]
print(push("sara", batch))
# -> ['applied', 'try_later', 'try_later', 'applied']
```

Only job `j2` waits. The phone retries it more slowly each time, and sends other jobs first. If the whole request fails every time, the app halves the batch until the bad change is alone.

### The phone that comes back after three weeks

It has unsent work, an old app and an old login. The order of steps saves the work.

1. **Sign in, as the same person.** Nothing is wiped, and nobody else sends Sara's work under their own name.
2. **Send first, in the old format.** The server translates format 3. If it can't read a change at all, it saves the raw text for a person to look at. "Your app is too old" is never an answer to this call.
3. **Then download.** A job that went to somebody else arrives as a removal, also called a **tombstone**. The app saves that mark, and deletes its copy once no change or photo of the job is waiting. If the server's log no longer goes back this far, it answers `410 Gone`. Then the app loads a snapshot, replaces layer 1, and keeps layer 2.
4. **Then update the app.** The new version leaves waiting changes exactly as they were written.
5. **Photos last.** Old upload addresses have expired, so the app asks for new ones.

The server's memory must be longer than the longest absence. I keep the log, the tombstones and the `received` ids for 90 days. If the ids went after a week, a retry from this phone would count as new.

## Step 6: Wrap-up

| What goes wrong | What the user sees | Why nothing is lost |
| --- | --- | --- |
| The app dies while typing | The last saved value | Each field is saved on a pause, not on "Submit" |
| Office and technician differ | Both values, and a question | The server keeps both |
| The office cancels a finished job | "Done, office will check" | The work is accepted and marked for review |
| The disk is almost full | A warning before the camera opens | Unsent photos are never deleted |

**Ship it** to one region first. **Watch** the age of the oldest waiting change per phone. An average hides the one phone that has been stuck for nine days.

**What I gave up.** People must settle some conflicts. I'd change my mind if two people wrote long text together. Then I'd use a CRDT, a data type that merges by itself.

## What differs per platform

- **iOS:** the system decides when a background refresh runs. Hand photo files to a background `URLSession`, which goes on while the app is suspended. If the user force-quits the app, those uploads are cancelled, so queue them again at the next start.
- **Android:** WorkManager keeps the sync job through app death and a reboot. Take the outbox, cursor and device id out of Auto Backup. A new phone would restore them and send old changes again.
- **Flutter:** background work runs in a second isolate that shares no memory with the app. Two syncs can overlap, so the lock is a row in the database. Drift doesn't wrap a schema upgrade in a transaction, so do that yourself.
- **React Native:** an over-the-air update can be rolled back, and then older code meets a newer database. Over the air, only add tables and columns. Uploads are native code, because no JavaScript runs while the app is suspended.

## What each level covers

### Mid-level

- **Requirements:** Asks how long a phone can be offline and who else edits a job.
- **Contract:** Has one call to send changes and one that returns everything after a cursor.
- **Drawing:** Shows the local database on screen and never waits for the network.
- **Drawing:** Sends photos in their own queue, apart from the report.
- **Drawing:** Marks on screen what is still waiting to be sent.

### Senior

- **Estimates:** Finds that text is tiny and photos are huge, and splits them into two lanes.
- **Contract:** Gives every change its own id and its own answer.
- **Contract:** Sends the version that the user saw, so the server can find a conflict.
- **Drawing:** Saves each downloaded page and its cursor in one transaction.
- **Deep dives:** Keeps the server's copy and the user's changes apart, so a download can't overwrite an edit.
- **Deep dives:** Freezes a change when it is sent, and makes a later edit a new change.
- **Deep dives:** Lets one failing change wait without blocking other jobs or being dropped.
- **Wrap-up:** Accepts work on a cancelled job and marks it for review.

### Staff

- **Requirements:** Agrees with the business who decides for each field.
- **Estimates:** Plans for all phones sending in the same two hours.
- **Contract:** Accepts unsent work from old app versions before it asks for an update.
- **Deep dives:** Keeps the log, tombstones and change ids longer than the longest absence.
- **Wrap-up:** Watches the oldest waiting change per phone, not the average.

## Pitfalls and interview traps

> [!TRAP]
> **"We save failed requests and send them again later."** A saved request is tied to one version of the API and has no answer for a conflict. Save what the user changed, and build the request when you send.

> [!TRAP]
> **Emptying the outbox after a 200.** The user may have typed in the meantime, and some changes may have been refused. Remove changes one by one, by id, after reading each answer.

> [!TRAP]
> **"The newest edit wins", by the phone's clock.** One tablet with a wrong date then wins every conflict. Compare server versions, and save the phone's time only as information.

> [!TRAP]
> **An update or a logout that clears the database.** Here that deletes a week of inspections.

## Interview questions

### Q1. A technician corrects a value while the first one is still being sent. How do you make sure the correction arrives?

The first change is frozen when it leaves the phone. The correction becomes a second change with its own id, behind the first one.

If I edited the first change instead, two things could go wrong. The answer comes back, and the app removes the change with the correction in it. Or the answer is lost, and the retry carries the new value under the old id, which the server knows and ignores. Both lose an edit without an error. The price is one extra row.

### Q2. The office cancels a job while a technician, offline, completes it. What does the system do?

It accepts the completion and marks the job for review. The visit happened, and no rule can undo it.

The technician then sees "Cancelled at 14:10, your report was received". The office decides about the invoice. If the technician had only started, the app shows a banner and lets them finish their notes. I'd agree this rule with the business before I write code.

### Q3. One change out of 300 makes the server fail every time. What happens to the other 299?

They go through. Each change has its own transaction and its own answer, so the bad one gets "try later". Later changes of the same job wait behind it, because their order may matter.

The bad change is retried with growing pauses. After a day the technician sees it on the sync screen, and support gets an alert with its id. No retry limit ever deletes it. When the server is fixed, the next retry works.

### Q4. How does a phone learn that a job was deleted or given to somebody else?

The server writes a removal into the technician's log, a tombstone with the job's id and a reason. The phone gets it like any other change.

If the server just stopped sending the job, the phone couldn't tell "deleted" from "nothing new", and the job would stay for ever. The phone first sends what is waiting for that job, then removes its copy. If an edit arrives for something deleted, the server doesn't create it again, but it keeps the text for a person.

### Q5. A phone was in a drawer for three weeks and has unsent reports. What is your order of steps?

Sign in, send, download, update, in that order. The same person signs in, and nothing is wiped. The old app sends its changes in the old format, and the server accepts it.

Then it downloads what it missed, or a snapshot if the log is gone. Only then may the app ask for an update. An "update now" screen may block new jobs, but never the sending of old ones.

### Q6. How can a phone skip a change even though it always asks for everything after its cursor?

Two transactions on the server get numbers 499 and 500, and number 500 commits first. The phone sees 500 and moves its cursor there. Then 499 commits, and nobody ever asks for it.

The fix is to give out the number under a lock that is held until the commit. I keep one counter per technician and add one to it in the same transaction as the change. Writes for one technician wait for each other for a moment. A plain database sequence has this hole, and a test with one user never finds it.

### Q7. When would you use a hybrid logical clock instead of a base version?

When "the later edit wins" is the right rule and nobody needs to be asked, like the colour of a note.

The clock joins the phone's time with a counter, and it moves forward whenever the phone sees a later time. So an edit made after seeing another one always counts as later, even on a phone with a slow clock. The server must refuse times far in the future. A base version answers another question: "did this person see the current value?" For reports I want that one, because a silent winner leads to an argument with a customer.

### Q8. The job shows "done" in the office, but half of its photos are missing. Is that a bug?

No, it's the design. The report is a few kilobytes and arrives in seconds. The photos need minutes. The change for each photo carries its id and hash, so the office sees "14 of 30 photos arrived".

It becomes a problem when it lasts, so I'd alert when a photo is missing after two days. The server checks the hash of each file before it says "I have it". Until then the phone keeps the file, even when space is short.

### Q9. How would you test that sync never loses an edit?

With a simulation. A fake server and three fake phones run in one test, with a random but repeatable order of steps: edit, go offline, lose an answer, kill the app, download, update.

At the end everybody syncs, and I check three things. All devices show the same. Every edit was applied, waits for a person, or lost by a written rule and is in the log. No change was applied twice. This finds the orders that I didn't think of.

## Recap

- Two layers: the server's copy, and my changes on top. A download only replaces the first.
- The outbox holds changes with a phone-made id, not saved HTTP requests.
- A change is frozen when it is sent. A later edit is a new change.
- Every change gets its own answer. A bad one holds back its own job only, and is never dropped.
- Send first, then download. Save a page and its cursor together.
- Removals travel as tombstones. The server remembers them longer than the longest absence.
- Reports and photos use two lanes. Delete a photo only after its hash was checked.
- Old apps may always send their old work.
