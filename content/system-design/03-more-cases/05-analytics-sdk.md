---
title: Analytics SDK
summary: "A library that lives in other companies' apps. It must never crash, slow or drain them, and its events arrive late, twice and with a wrong clock."
level: senior
tags: [system-design, sdk, analytics, api-design, privacy]
question: "Design an analytics SDK that other companies put into their mobile apps, and the server that receives the events."
checked: 2026-12-23
---

## Overview

> "Design an analytics SDK that other companies put into their mobile apps, and the server that receives the events."

You are a guest in somebody else's app. The host never asked for your code to run. They wanted a dashboard. If your SDK crashes, their app crashes, and their users write the bad reviews.

So one rule decides every trade-off: **when it's you or the host, you lose**. Drop an event before you block a thread. Switch yourself off before you crash again.

The server gets the other half of the problem. Events come hours late, some come twice, and the phones' clocks are wrong. You also can't fix a bug quickly, because the host decides when to update.

The interviewer tests whether you can design for people you will never meet, and for versions that you can't take back.

## Step 1: Requirements

| You ask | They answer | What it changes |
| --- | --- | --- |
| Who installs it? | 300 companies, on iOS and Android | The public functions are a contract for years |
| How fresh must dashboards be? | 5 minutes | Batches, no live connection |
| May we lose events? | Under 1%, but never harm the app | A queue on disk with a hard limit |
| Phones that are offline for days? | Accept up to 7 days | Late events are normal, so time must be corrected |
| Personal data? | The host decides, the user agrees | Consent and deletion are part of the public functions |
| Is anything billed from this? | No | Purchases come from the host's own server |

**What it does:** records events, groups them into sessions, survives offline, respects consent, and shows counts in a dashboard.

**How well:** under 5 ms of the main thread at app start. No crash that comes from us. At most 5 MB on disk. A repeated event counts once.

**Out of scope:** the dashboard itself, crash reports, recording the screen, advertising.

## Step 2: Estimates

| Number | How | What it decides |
| --- | --- | --- |
| 23,000 events a second | 20 million people x 100 events a day | One request per event would be wasteful for both sides |
| 2,300 requests a second | Batches of about 10, because 60 seconds pass first. Peak perhaps 10,000 | A simple intake on a few servers is enough |
| 40 KB a day on one phone | 100 events x 400 bytes | Bytes are cheap. Waking the radio 100 times isn't |
| 125 days of space | 5 MB / 40 KB | Only a broken app reaches the limit. Drop the oldest then |
| 256 GB of event ids | 2 billion a day x 16 bytes x 8 days | Too much to check in memory at the door. Remove repeats later |

## Step 3: The contract

This design has two contracts, and the first one is the harder to change. It's what the host's developers type:

```text
Analytics.start(key)                  once, returns at once
Analytics.track("checkout_started", {"items": 3})
Analytics.setConsent(granted | denied)
Analytics.identify("user_81")         after login, the host's own id
Analytics.reset()                     at logout
Analytics.flush()                     a wish, not an order
```

Nothing returns an error, nothing throws, and nothing has to be awaited. If `track` is called before `start`, a few events wait in memory. A wrong call writes a warning in debug builds and does nothing in the shop version.

The second contract is between the SDK and our server:

| Call | What it is for |
| --- | --- |
| `POST /batch` | Up to 50 events. Can be repeated safely |
| `GET /settings?sdk=4.2.0` | Sampling, limits, and the off switch |
| `POST /erase` | Called by the host's server: delete everything about this user |

```json
{"schema": 2, "sdk": "4.2.0", "install": "9f0c",
 "events": [{"id": "01a2a775-1d40-7c3e-9b1d-5f0c2a8e4411",
             "name": "checkout_started", "seq": 812, "session": "s_31",
             "user": "user_81", "rate": 1, "wall": 1798105800000,
             "age": 600000, "how": "exact", "props": {"items": 3}}]}
```

**Who makes what.** The phone makes the event `id` when `track` is called, and `seq`, which counts up per install. The id finds repeats. Holes in `seq` tell us how much we lose. The counter is saved in the same transaction as the event, so no number is used twice. The user is written into the event too, or an old event would go out as the next user's.

The phone works out the `age` right before sending, and the server adds the time of arrival.

**Errors.** 202 means "saved in our log", and only then may the phone delete the events. No answer, 408, 429 or 5xx: keep them and send the same ids later. A bad event doesn't fail its batch. The 202 lists the refused ids, and the phone deletes those too. For any other 4xx, drop the batch and count it, or it blocks the queue for ever.

**Change over time.** An app from three years ago still sends `schema` 1. The intake accepts every version that was ever shipped, and one worker turns old shapes into the newest.

## Step 4: The drawing

```mermaid
flowchart TB
  subgraph APP["App"]
    HOST["Host's code"] --> TR["track()"]
    TR --> Q["Event queue"]
    Q --> SEND["Sender"]
    TR --> SET["Settings"]
  end
  subgraph SRV["Server"]
    IN["Intake"] --> LOG["Event log"]
    LOG --> CLEAN["Clean-up worker"]
    CLEAN --> WH["Warehouse"]
    CONF["Remote settings"]
  end
  SEND -->|1| IN
  SET -->|2| CONF
```

1. **A batch** of events with ids and ages. The answer is short: saved, or come back later.
2. **"How should I behave?"**, at most once a day. The answer is kept on disk, so a normal start never waits for it.

**Trace one event.** A shopper taps Checkout, and the host calls `track`. The SDK checks consent and sampling, adds an id and the times, and hands the event to its own background queue. The call is over in microseconds. The event goes to disk a moment later.

At 50 events the sender posts a batch. The intake checks the key and the size, appends the batch to a log and answers 202. The phone deletes the 50 rows. Seconds later the worker sets the times, removes repeats and writes to the warehouse.

The intake does almost nothing on purpose. If the warehouse is down for an hour, no phone notices. The [queues page](/system-design/building-blocks/queues) has the general idea.

## Step 5: Deep dives

### A queue that can't hurt the host

Three limits decide when a batch leaves: **50 events, 60 seconds after the first one, or the app going to the background**. The queue has a fourth limit, its size. When it's full, the oldest event goes, and a counter remembers it.

```typescript
type Event = { id: string; seq: number; name: string };
type Answer = "saved" | "later" | "refused";

class EventQueue {
  dropped = 0;
  private rows: Event[] = []; // in the SDK: a small database
  private seq = 0;
  private sending = false;
  private post: (batch: Event[]) => Promise<Answer>;
  constructor(post: (batch: Event[]) => Promise<Answer>) { this.post = post; }

  track(name: string) { // never throws, never waits
    this.rows.push({ id: crypto.randomUUID(), seq: ++this.seq, name });
    const first = this.sending ? 2 : 0; // not the batch on its way
    if (this.rows.length > 5) this.drop(this.rows.slice(first, first + 1));
  }

  async flush() {
    if (this.sending) return; // one sender, or batches overlap
    this.sending = true;
    try {
      while (this.rows.length > 0) {
        const batch = this.rows.slice(0, 2);
        const answer = await this.post(batch);
        if (answer === "later") return; // same rows, same ids
        if (answer === "refused") this.drop(batch);
        else this.remove(batch);
      }
    } catch { /* no network is a normal day */ }
    finally { this.sending = false; }
  }

  private drop(old: Event[]) { this.dropped += old.length; this.remove(old); }
  private remove(gone: Event[]) {
    const ids = new Set(gone.map((event) => event.id));
    this.rows = this.rows.filter((event) => !ids.has(event.id));
  }
}
```

The test uses small limits: 5 rows on disk, 2 in a batch. The server saves the first batch, and its answer gets lost:

```typescript
const received: Event[] = [];
let calls = 0;
const queue = new EventQueue(async (batch) => {
  received.push(...batch);
  if (++calls === 1) throw new Error("the answer was lost");
  return "saved";
});

for (const name of ["a", "b", "c", "d", "e", "f"]) queue.track(name);
await queue.flush();
await queue.flush(); // later, in the real SDK after a growing wait
console.log(received.map((event) => event.name).join(" "));
// -> b c b c d e f
console.log(new Set(received.map((event) => event.id)).size, queue.dropped);
// -> 5 1
```

"b" and "c" arrived twice with the same ids, so the server counts five. "a" was dropped by the limit, and the hole at `seq` 1 says so.

**When things get worse, the SDK steps back.** When the app opens, it first writes a small mark to disk. It removes the mark after 10 seconds, or when the app goes to the background, because a short visit isn't a crash. If the mark is still there at the next start, the SDK asks for new settings first. After three such starts in a row, the app keeps dying early, and we may be the reason. Then all but that question stays off, until a new app version or our settings say otherwise.

### What time was it really?

The phone's clock may be wrong by hours, and the user can change it between the event and the sending. So don't ask when it happened. Ask **how old it is**.

A phone has a second clock that counts from the last restart and never jumps. Take the one that also counts while the phone sleeps: `elapsedRealtime` on Android, `mach_continuous_time` on iOS. If the phone hasn't restarted between the event and the sending (same `boot`), the difference on this clock is the exact age.

After a restart, only the normal clock is left. Its difference is right if the clock was wrong by the same amount both times. If the SDK isn't sure about a restart, it makes a new `boot` value, and the age is only estimated.

```typescript
type Clocks = { boot: string; up: number; wall: number }; // in minutes

function ageOf(event: Clocks, now: Clocks): [number, string] | null {
  const exact = event.boot === now.boot;
  const age = exact ? now.up - event.up : now.wall - event.wall;
  if (age > 7 * 24 * 60) return null; // too old: delete it
  if (age < 0) return [0, "unknown"]; // the server uses its arrival time
  return [age, exact ? "exact" : "estimated"];
}

const now = { boot: "b7", up: 500, wall: 9000 };
for (const event of [
  { boot: "b7", up: 490, wall: 9999 }, // the user changed the clock
  { boot: "b6", up: 800, wall: 8970 }, // before a restart
  { boot: "b6", up: 810, wall: 9400 }, // "from the future"
]) console.log(ageOf(event, now)?.join(" "));
// -> 10 exact
// -> 30 estimated
// -> 0 unknown
```

The server subtracts the age from its own time of arrival. So work the age out again **at each try**. If it's saved with the batch and the third try is an hour later, every event lands an hour wrong.

Sessions use the same clock. A new session starts after 30 minutes in the background. The phone gives the session its id, and the server only corrects the start time.

### Repeats, consent and the off switch

**Repeats.** The door has no time to check 2 billion ids a day. So the worker does it later, in two steps. A memory of the last hour removes most repeats at once, because a lost answer is retried soon. A nightly job compares ids over 8 days and fixes the rest, also what a worker wrote twice because it died halfway. This works because of a rule on the phone: events older than 7 days are deleted and never sent. The server's memory must be longer than the phone's. Only a clock that was set back can hide an event's age, and I accept those few.

**Consent** has three states, not two. Until the host tells us the answer, events wait in memory only, and are gone when the app closes. "Granted" writes them to disk and starts sending. "Denied" deletes the queue and the install id. The SDK never collects the values of text fields or a phone's advertising id by itself.

**The off switch** travels in the settings, and also in the answer to each batch. So a bad SDK version stops itself at its next batch, without an extra request. Settings can also lower the sampling. I sample **installs, not events**: hash the install id and keep, say, 10%. Then a person's path from search to checkout stays whole. The rate is sent with each event, so the server can multiply.

## Step 6: Wrap-up

| What goes wrong | What the host sees | What we do |
| --- | --- | --- |
| Our server is down | Nothing | Events stay on disk, retries wait longer each time |
| An app calls `track` in a loop | Nothing | The queue drops the oldest and reports how many |
| An answer is lost, or the app dies before it deletes | Nothing | Same ids, counted once |
| The disk is full | Nothing | Events stay in memory, and some are lost |
| Our new version crashes | Crashes | The mark on disk, then the off switch |

"Nothing" in the middle column is the whole design.

**Ship it** like a library, not like an app. First in our own test apps on old phones, then with five friendly companies, then for everybody. We can't roll back: the old version returns only when hosts release again. So every new behaviour starts switched off in the settings. **Watch** crashes by SDK version, time at app start, holes in `seq`, and the age of events on arrival.

**What I gave up.** Dashboards are a few minutes behind, and a few events are lost. That buys battery and safety. I'd change my mind for fraud checks, which need seconds.

## On the phone

- **Start late and small.** No network and no disk on the main thread in `start`. The rest waits until the app has drawn its first screen.
- **Bring nothing with you.** Each library that the SDK needs can clash with a version in the host app. Use what the system has.
- **Going to the background** is the best moment to send, but there are only seconds. So write to disk first, then try. The next start sends the rest.
- **Tell the stores the truth.** On iOS the SDK ships its own [privacy manifest](/ios/delivery-cicd/security), also with the reason for reading the time since the last restart. Apple lets that time leave the phone only as the time between two events. That is why the phone does the subtraction. On Google Play, the host is responsible for what our SDK collects, so our documentation has to list it.
- **One core.** The Flutter and React Native packages are thin covers over the native SDKs. Two queues in one app would mean two sessions and double counts.

## What each level covers

### Mid-level

- **Requirements:** Asks how fresh the data must be and how much may be lost.
- **Requirements:** Asks about consent, and sends nothing before the user agrees.
- **Estimates:** Counts events per day and sees that one request each is too many.
- **Contract:** Sends events in batches and gives each event its own id.
- **Drawing:** Saves events on disk before sending them.
- **Drawing:** Does the work on a background thread.
- **Wrap-up:** Keeps events when the network or the server fails.

### Senior

- **Requirements:** Puts the host app's safety above completeness of the data.
- **Estimates:** Limits the queue by size and decides what is dropped first.
- **Contract:** Designs the public functions so that they never throw and never wait.
- **Contract:** Says which answers let the phone delete, retry or drop a batch.
- **Drawing:** Lets the intake save to a log and answer before any processing.
- **Deep dives:** Corrects the time from the age of an event, not from its clock.
- **Deep dives:** Removes repeats on the server for longer than the phone keeps events.
- **Wrap-up:** Can switch the SDK off from the server.

### Staff

- **Contract:** Accepts every schema version that was ever shipped, for years.
- **Deep dives:** Samples whole installs, so that a user's path stays complete.
- **Deep dives:** Switches the SDK off by itself when the app keeps dying at start.
- **Wrap-up:** Releases to a few hosts first, because there is no rollback.
- **Wrap-up:** Measures loss from holes in the numbers, instead of guessing it.

## Pitfalls and interview traps

> [!TRAP]
> **"I wrap everything in try and catch, so we can't crash the host."** That doesn't stop a blocked main thread, a full disk, too much memory, or a crash in native code. Limits, an own thread and an off switch cover what a catch can't.

> [!TRAP]
> **One request per event.** It's easy to build and shows nicely in a demo. Then it wakes the radio a hundred times a day, and the host finds your name in the battery report.

> [!TRAP]
> **Trusting the phone's time.** Some events will come from 2019 and some from next year. A dashboard by phone time shows sales on days that haven't happened.

> [!TRAP]
> **Counting money with analytics.** Events are lost on purpose, blocked by users and sent by anyone who copies the key from the app. Revenue comes from the server that took the payment.

## Interview questions

### Q1. What is the most important difference between writing an app and writing an SDK for other apps?

I don't own the place where it runs. In my app I can choose the start time, the thread, the libraries and the release date. In an SDK all of that belongs to the host.

So I design for the least harm. The public functions return at once and never throw. The SDK has hard limits for time, memory and disk. If it's unsure, it does nothing. And every public name is a promise for years, because hundreds of teams have typed it. A mistake in an app is fixed next week. A mistake in an SDK lives as long as the slowest customer needs to update.

### Q2. When do you send events, and why not at once?

When 50 have collected, when the oldest is 60 seconds old, or when the app goes to the background. Whatever comes first.

Sending each one alone is expensive, because the radio stays awake for a while after every request. One batch costs about as much battery as one event. It's also kinder to our server, with about 2,300 requests a second instead of 23,000. The price is delay, and a five-minute dashboard allows it. I'd let the server change these numbers through the settings, because I can't change them in apps that are already out.

### Q3. How can the same event arrive twice, and how do you count it once?

The server saved the batch, and the answer was lost. The phone can't know, so it sends again. That is right, because the other choice is to lose events.

Each event has an id that is made once, in `track`, and saved with it. The server removes repeats by that id. I use the id of the event and not of the batch, because the next batch may hold a different mix. The server remembers ids for 8 days, and the phone throws events away after 7. If the phone kept them longer than the server remembers, old repeats would count again.

### Q4. The phone's clock is wrong. How do you find out when an event happened?

I measure its age instead. The phone has a clock that counts since the last restart, also while it sleeps, and doesn't jump. The event stores that value, and the SDK reads it again right before each try. The difference is the age. The server subtracts it from the moment of arrival.

After a restart this clock begins again, so I use the difference on the normal clock. That works if it was wrong by the same amount both times. If the result is negative, I mark the time as unknown and use the arrival time. If it's over 7 days, the phone deletes the event.

### Q5. Your SDK has a bug that crashes the apps of 40 customers. What happens in the first hour?

The off switch comes first. I turn the SDK off for exactly that version in the settings. Running apps hear about it with their next batch. An app that died early asks for the settings at its next start, before the SDK does anything else.

Apps that crash before they can ask are the hard case. That's why the SDK notices three early deaths in a row and stays off by itself. Then I tell the customers, before they find us in their crash reports. The fix goes into a release with nothing else in it.

### Q6. A customer says your numbers are 8% lower than their own server's. How do you investigate?

I first ask what is compared. Their server counts requests from everybody. We count people who gave consent, have a new enough app version, and whose phone sent the events in time.

Then I look at what I can measure. Holes in `seq` show events that were saved on a phone and never arrived. The dropped counter shows full queues. The age on arrival shows how many are still on their way, because yesterday's number grows for days. If all of that explains 2%, the other 6% is usually consent or a screen where nobody calls `track`.

### Q7. How do you change the event format when old SDK versions stay in use for years?

I only add. New fields are optional, and an old field never changes its meaning. Each batch says its schema version and its SDK version.

The intake accepts all versions and stores the batch as it came. One worker has a small step from version 1 to 2, and from 2 to 3. So the rest of the system knows only the newest shape. When I fix a bug in such a step, I can run it again over the stored log.

### Q8. How do you stop one customer from hurting the others?

A game with a bug can send a thousand times its normal traffic overnight. I limit in three places. The SDK has a maximum number of events per minute and drops the rest. The intake has a limit per key and answers 429 with a time to wait. The workers take turns between customers, so one long line doesn't block the others.

The key in the app is public, because anybody can unpack an app. So it may only write, never read. If someone floods us with a copied key, the limit protects the others. The customer puts a new key into the next release. The old one stays valid with a low limit, because old apps still use it.

### Q9. How do you delete one person's data when they ask for it?

The host's server calls us with the user id. It must be a server call with a secret key, because nobody should be able to erase a person from a phone.

We store the request, remove the rows in the warehouse, and keep a small list of erased ids with the date. That list matters, because a phone that was offline can still send older events for this person, and an old log could be replayed. Raw logs have a fixed life, such as 30 days, so they clean themselves. On the phone, `setConsent(denied)` deletes the local queue. `reset` doesn't, or every logout would lose events.

### Q10. Would you build this SDK once in shared code or twice, natively?

I'd write two native SDKs with one shared set of tests. The hard parts are native anyway: the background moment, disk access, start time, the build tools of each system. A shared runtime would add size and one more thing that can clash with the host.

What must be the same is the behaviour. So I keep test cases as data: these calls, this clock, this lost answer, this batch. Both SDKs must produce the same result. The cost is writing each feature twice.

## Recap

- You are a guest. When it's you or the host, you lose.
- Public functions return at once, never throw, and stay for years.
- Disk first, then the network. The queue has a hard size limit.
- Send by count, by age, or when the app goes to the background.
- The event id is made in `track`. The server removes repeats for longer than the phone keeps events.
- Ask how old an event is, not when it happened. Work out the age again at each try.
- The intake saves to a log and answers. Everything slow comes after.
- Consent has three states, and "not asked yet" writes nothing to disk.
- Sample installs, not events.
- There is no rollback, so there must be an off switch.
