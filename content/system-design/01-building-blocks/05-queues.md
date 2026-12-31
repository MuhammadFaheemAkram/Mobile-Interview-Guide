---
title: Queues
summary: "A queue separates 'I have it' from 'it is done'. The server has one behind its API, the phone has one behind its button, and both have the same four problems."
level: senior
tags: [system-design, queues, outbox, background-jobs, offline]
checked: 2026-12-23
---

## Overview

"214 entries waiting", says a birdwatching app for the third day. The phone is at home, on good Wi-Fi. Nothing is wrong with 213 of them:

```text
1    change sighting 12   404 deleted on the website, try 391
2    new sighting         waiting
...
214  new sighting         waiting
```

The sender starts at the top, gets a no, waits, and starts at the top again. It treats a final no like a bad network.

A queue lets you say **"I have it"** before you can say "it's done". The first sentence is fast and needs one safe write. The second can take seconds, or a tunnel, or a night.

Both sides of your system need that sentence. The server says it to the phone: your order is saved, the receipt will follow. The phone says it to the user: your message is saved, it will go out when there is a network.

So most designs have two queues, and mobile engineers know one of them well: the phone's **outbox**. It has the same four problems as a queue with a big name on the server: work arrives twice, in the wrong order, never succeeds, or comes faster than it leaves.

Learn the four once, and you can answer for both sides.

## The same queue, twice

```mermaid
flowchart TB
  subgraph APP["App"]
    TAP["Tap Send"] --> LOC["Local change"]
    TAP --> OUT["Outbox"]
    OUT --> SND["Sender"]
  end
  subgraph SRV["Server"]
    API["API"] --> DB["Order and outbox"]
    DB --> REL["Relay"]
    REL --> Q["Queue"]
    Q --> WRK["Workers"]
  end
  SND -->|1| API
```

1. **The request**, sent until the server says "I have it". Only then does the row leave the phone.

| | On the phone | On the server |
| --- | --- | --- |
| Who is waiting | One person, looking at the screen | Nobody directly |
| Who does the work | One sender, when the system allows it | Many workers, all the time |
| How long it can wait | Days, if the phone is off | Seconds to minutes |
| What a failed item needs | A decision from the user | A person on your team |
| What can kill it | The app is removed | A disk, a bug, a wrong setting |

One line needs care. The system may give your app no time in the background at all. So the sender runs when the app opens, when the network returns and after each tap. Background time is a bonus, and the design must be right without it. What each system gives you is on the offline-first pages: [iOS](/ios/networking-data/offline-first-and-sync), [Android](/android/networking-data/offline-first-and-sync), [Flutter](/flutter/data-networking/offline-first-and-sync), [React Native](/react-native/networking-data/databases-and-offline-first-sync).

**What goes into a server queue?** Work that the user doesn't have to wait for: a receipt, a push, a small version of a photo, a search index. **What doesn't?** Anything that the answer depends on. If the order can be refused, check that before you say "I have it".

## Save the work together with the change

Look at two steps that appear in many systems: save the order, then put "send a receipt" into the queue. They go to two places. If the process dies between them, the order exists and no receipt will ever be sent. Turn them around, and you can send a receipt for an order that was never saved.

The phone has the same trap: change the local data, then call the API. The app is killed in between, and the user sees a change that nobody else will ever see.

The fix is the same on both sides, and it has the same name: a **transactional outbox**. Write the change **and** the work as two rows in one local transaction. Both are saved, or neither is. Something else then reads the outbox and sends.

```sql
CREATE TABLE orders (id bigint PRIMARY KEY, customer text, status text);
CREATE TABLE outbox (
  id           bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  order_id     bigint NOT NULL,
  event        text   NOT NULL,
  published_at timestamptz
);

BEGIN;
INSERT INTO orders VALUES (7, 'ana', 'paid');
INSERT INTO outbox (order_id, event) VALUES (7, 'order_paid');
COMMIT;

SELECT id, event FROM outbox WHERE published_at IS NULL;
-- -> 1|order_paid
```

On the server, a **relay** reads the waiting rows, puts them into the queue and marks them. On the phone, the sender does the same job. If either dies after sending and before marking, the row is sent again. So "maybe lost" has become "maybe twice". That's a good trade, because twice can be handled.

For small systems, the table itself can be the queue, and workers read from it directly. That is one thing less to run. The [Python page on the outbox](/python/caching-queues-and-integration/messaging-events-and-the-outbox) builds the relay and shows its traps.

## At least once, so expect twice

A worker takes an item, does the work, and then confirms it. The confirmation is called an **ack**. If the worker dies after the work and before the ack, the queue can't know. It gives the item to somebody else.

You could confirm first and work later. Then a crash loses the item. There is no third choice across two systems, so serious work uses **at least once** and makes the second time harmless.

The simplest way: remember what you have handled, in the same transaction as the effect. Here a worker gives Ana ten points for an order, and event 1 arrives twice:

```sql
CREATE TABLE points (customer text PRIMARY KEY, total int NOT NULL);
CREATE TABLE points_handled (event_id bigint PRIMARY KEY);
INSERT INTO points VALUES ('ana', 0);

PREPARE give_points(bigint) AS
WITH first_time AS (
  INSERT INTO points_handled VALUES ($1)
  ON CONFLICT DO NOTHING RETURNING event_id
)
UPDATE points SET total = total + 10
WHERE customer = 'ana' AND EXISTS (SELECT 1 FROM first_time);

EXECUTE give_points(1);
EXECUTE give_points(1); -- the queue sent it again
SELECT total FROM points;
-- -> 10
```

This works when the effect is in your own database. For an email or a payment at another company, you can't put their work into your transaction. There you send **their** API a key that stays the same for each try, and they recognise the repeat. The [Safe Retries page](/system-design/building-blocks/safe-retries) follows that key all the way.

The phone does its half without extra code. The outbox row holds the key of the request, so the second send looks like the first one.

## Order per key, and the item that never works

"Create note", then "rename note". If the second arrives first, it fails. So order matters, but only **for the same note**. Two different notes can go in any order.

That is what a **key** does. Items with the same key are handled one after another, and different keys in parallel. In a big broker, all items with one key go to one partition, which is one ordered line. On the phone, one sender walks through the rows and keeps the order for each key.

Now one item fails. There are two kinds, and they need opposite reactions:

- **Later**: no network, a timeout, an old login, 429, a 5xx. Keep it, wait, try the same thing again.
- **Never**: the server refuses it for good, such as "this note was deleted". More tries won't help.

An item that never works and is tried for ever is called a **poison message**. On the server, after a few tries, it goes to a **dead-letter queue**: a separate place with the error text and an alert, where a person looks at it. On the phone, there is no person on duty except the user. So a refused row is marked as failed, and the screen says why and offers a choice: change it or delete it. A change is a new row with a new key.

A timeout never makes a row "failed" on the phone, however often it happens. The server may have the work already, so "Not sent" could be a lie.

```typescript
type Row = { key: string; what: string; state: "waiting" | "failed" };
type Result = "ok" | "later" | "never";

async function drain(rows: Row[], send: (row: Row) => Promise<Result>) {
  const stopped = new Set<string>();
  for (const row of [...rows]) { // oldest first
    if (row.state === "failed") stopped.add(row.key);
    if (stopped.has(row.key)) continue; // nothing overtakes a stuck row
    const result = await send(row);
    if (result === "ok") {
      rows.splice(rows.indexOf(row), 1);
    } else {
      if (result === "never") row.state = "failed"; // the user decides
      stopped.add(row.key);
    }
  }
}

const row = (key: string, what: string): Row =>
  ({ key, what, state: "waiting" });
const outbox = [
  row("note 1", "create"), row("note 2", "rename"),
  row("note 1", "add photo"), row("note 2", "add tag"),
  row("note 3", "create"),
];
const answers: Record<string, Result> = { "note 2 rename": "never" };
await drain(outbox, async (r) => answers[`${r.key} ${r.what}`] ?? "ok");

for (const r of outbox) console.log(r.key, r.what, r.state);
// -> note 2 rename failed
// -> note 2 add tag waiting
```

Notes 1 and 3 are done. Note 2 waits for a decision, and "add tag" didn't overtake "rename". A real app needs two things more. Only one run at a time, or a tap and a returning network send the same row twice. And if there is no answer at all, stop the whole run: the next row will only wait for another timeout.

## When work comes faster than it leaves

A queue hides a problem for a while. That's its job, and also its danger.

Say 500 items a second arrive and workers finish 400. Nothing fails. But the line grows by 100 a second, and after ten minutes 60,000 items wait. If traffic then falls to 300 a second, only 100 a second are left to clear the line. That takes **another ten minutes**. Users feel twenty minutes of trouble from ten minutes of overload.

So watch the **age of the oldest item**, not the length. "The oldest receipt is two minutes old" is something you can judge. "60,000 items" isn't.

Then decide what happens at the limit. Telling the sender to slow down is called **backpressure**.

| Tool | On the server | On the phone |
| --- | --- | --- |
| Say "not now" | 429 or 503, with `Retry-After` | The outbox waits as told |
| Merge | Ten updates of one order become one | Ten edits of one note become one |
| Let it expire | A "driver is near" push after 5 minutes | A ride request after 45 seconds |
| Throw away | Metrics, before orders | Old analytics events, when full |
| Separate lines | Payments never wait behind emails | Text never waits behind videos |

Two of these have a trap. Merging on the phone is only allowed for rows that were **never sent**. A row that was tried may already be on the server, so its content and its key must stay as they are. Mark it as tried **before** the send, or a crash hides the try.

And expiry must be a rule you say aloud, because throwing away user work in silence is the worst bug a queue can have. On the phone, an expired row that was tried isn't "not sent" either. Ask the server what happened to its key first.

> [!SENIOR]
> The two queues are connected. When your server is down for ten minutes, the work isn't gone. It is waiting in a million outboxes, and it comes back at once. The phones need a random wait, and the server needs a way to say "slower". Say this unasked, because it joins both sides.

## In a design round

> "The request does only what the answer depends on: check, save, reply. Everything else goes to workers. I save the work in an outbox table in the same transaction as the order, so a crash can't lose it. Delivery is at least once, so each worker remembers what it has handled. Order is kept per order id and not for everything. After a few tries, an item goes to a dead-letter queue, and we get an alert. The phone has the same thing: the tap writes the change and an outbox row together, and the row stays until the server has it. If the server refuses it, the user sees that and decides. I'd watch the age of the oldest item on both sides."

**Where it comes back**

- [Chat App](/system-design/app-and-server-cases/chat-app): the outbox carries each message, and fan-out to 500 people happens after the answer.
- [Offline-First App](/system-design/app-and-server-cases/offline-first-app): the outbox can hold a whole day of work, so order and refusals become the main topic.
- [Payments and Wallet](/system-design/app-and-server-cases/payments-and-wallet): the outbox survives a crash, but it must not send money hours later.
- [Analytics SDK](/system-design/more-cases/analytics-sdk): the queue that may lose things, and says so.

## Pitfalls and interview traps

> [!TRAP]
> **"Kafka gives us exactly once."** Inside Kafka, from topic to topic, yes. The email and your Postgres aren't inside. The second delivery still comes, so say how the worker recognises it.

> [!TRAP]
> **Commit, then publish, in two lines.** It works in every test and loses an event now and then, with nothing in the logs. Say "outbox, same transaction" before the interviewer asks what happens if the process dies here.

> [!TRAP]
> **Keep one global order for safety.** Then one stuck item stops everybody, and more workers don't help. Ask for which things the order really matters. It's nearly always per order, per chat or per account.

> [!TRAP]
> **An outbox in memory.** The app is killed while the user is in the underground, and the queue is gone. If the screen said "saved", it must be on the disk.

## Interview questions

### Q1. When do you put work into a queue instead of doing it in the request?

When the user's answer doesn't depend on it, and it is slow, can fail, or comes in waves. A receipt, a push, a resized photo.

I ask one question: if this step fails, should the user's action fail too? For a stock check, yes, so it stays in the request. For the email, no, so it goes to a queue. Otherwise a slow email provider makes our checkout slow.

The price is that "done" and "saved" are now two different things. The app has to show that honestly, and somebody must watch the queue. For a small job of a few milliseconds, I'd keep it simple and do it directly.

### Q2. What does "at least once" mean for the code of a worker?

That each item can arrive twice, and the second time must change nothing. The queue sends it again whenever it doesn't hear a confirmation, also when the work was done and only the confirmation was lost.

I choose the cheapest protection that fits. Setting a value, such as "status is shipped", is harmless twice. Adding something isn't, so there I save the id of the event in the same transaction as the change. For a call to another company, I send a key that stays the same for each try.

I also test it. I run every worker twice with the same item, because this bug never shows on a good day.

### Q3. How is an outbox on the phone different from a queue on the server?

The idea is the same: save the work with the change, send it later, expect duplicates. The surroundings differ.

A server has many workers and an engineer with an alert. The phone has one sender, which runs only when the system allows it, and nobody to look at a dead item except the user. So a refused item must show on the screen with a choice.

The second difference is age. A phone can be off for two weeks. An outbox row may be sent by a newer version of the app, so it carries the version of its format. And some work is wrong when it's late, such as a ride request, so it needs a time limit.

The third is the user. A phone can change hands, so each row names its owner and never goes out under another login.

### Q4. One item fails again and again. What do you do with it?

First I ask which kind of failure it is. If the answer is a clear no, there is no second try. If it's a timeout or a 5xx, I try again with growing waits.

On the server I stop after a fixed number and move the item to a dead-letter queue, with its error text and an alert. The others go on, but later items for the same order must wait or be safe without it. On the phone I don't count tries, because a week offline isn't the item's fault. Only a clear no marks the row as failed.

It must be possible to put it back after the fix. A dead-letter queue that nobody reads is only a slow way to lose data. So I give it an owner and expect it to be empty.

### Q5. The queue is growing. What do you check first?

The age of the oldest item, because it says how bad it is for users. Then which side changed: does more arrive, or does each item take longer?

More may arrive because of a campaign, or because phones come back after an outage. Then more workers help, if the database behind them can take it. If each item got slower, more workers can make it worse. When an email provider takes ten seconds instead of one, we'd only send it more calls at the same time.

Meanwhile I protect what matters. Password mails and payments have their own line, so they don't wait behind a newsletter.

### Q6. Why not send the event from the app directly to the queue?

Because the phone isn't trusted, and the queue doesn't check anything. Somebody could put "order paid" into it.

The API is the door. It checks who is calling, checks the rules, saves the change and puts the event into the outbox. It also hides the queue, so we can replace it without a new app release.

There is one good exception. For large files, the phone uploads straight to file storage, with a link that is valid for a short time. The "file arrived" event then starts the work. For analytics I still use a small HTTP endpoint that accepts batches and only puts them into a stream.

### Q7. How do you keep the order when you have 20 workers?

I give each item a key, for example the order id. Items with the same key are never handled at the same time. A partitioned log does it by sending each key to one partition with one reader. A queue in Postgres can do it by locking the order row.

Then I also protect against late items, because retries can still bring an old one. Each event carries the version of the order, and the worker ignores a version that isn't higher than the one it has. That is safe when an event means "the order is now like this". An event that adds something, such as points, must never be skipped, so there I check the event id instead.

The limit is a very busy key. All its work goes through one line, and 20 workers don't help. If one shop makes half of the orders, the shop id is the wrong key.

### Q8. What may the app show while the work is still in a queue?

The truth, in small words. For something in the phone's outbox: the change is visible, with a small sign that says it isn't sent. For something in the server's queue: "Order received, we're preparing your receipt".

I avoid two extremes. A blocking spinner throws away the advantage of the queue. And "Done!" is a lie that support will hear about.

The app learns the end from a push or from the next refresh, and both go through the same local data. For money I'm stricter: the balance changes only when the server says so, never because something is waiting in an outbox.

### Q9. Would you start with Kafka, a managed queue, or a table in Postgres?

Usually with the table. The work is saved in the same transaction as the change, there is nothing new to run, and it handles hundreds of jobs a second.

I move to a managed queue when the volume grows or when many services need it. I choose a log such as Kafka when several teams read the same events, each at its own speed. Or when we need to read old events again.

The outbox stays in each case, because it solves the gap between our database and whatever comes after. That's the part I'd defend. The product behind it can change.

### Q10. The user deletes a note that is still in the outbox. What happens?

It depends on whether the create was ever sent. If it wasn't, both rows can go, and the server never hears about the note.

If a try was made, even one that timed out, the server may have it. Then I can't remove the row. I keep "create" and add "delete" behind it, in the same line. If the note never arrived, it is created and deleted, which is a small waste. If it did, it's now properly gone.

The rule behind it: once a row has been sent, it's no longer mine to change. I can only add the next one.

### Q11. A new worker version is deployed while old items are still waiting. What can go wrong?

The old items were written by the old code. If the new worker expects a field that they don't have, all of them fail at once and land in the dead-letter queue.

So an item is a contract, like an API. I only add fields, and the new code has a default for a missing one. For a bigger change, I first deploy workers that understand both forms. Then we start to write the new form, and remove the old code when the queue is empty.

I also keep items small: ids and the kind of event, not a copy of the whole order. The worker loads fresh data, so there's less to go out of date.

## Recap

- A queue separates "I have it" from "it's done", on the server and on the phone.
- Only work that the answer doesn't depend on goes behind the queue.
- Save the change and the work in one transaction. That is the outbox, on both sides.
- Delivery is at least once. Remember what you handled, or pass on a key that stays the same.
- Keep the order per key, never for everything.
- "Later" means wait and repeat. "Never" means dead-letter queue on the server, and a choice for the user on the phone.
- Watch the age of the oldest item. Clearing a line takes longer than you think.
- Merge only rows that were never sent.
- Some work is wrong when it's late. Give it a time limit, and say so.
- After an outage, a million outboxes come back at once. Random waits, and a server that can say "slower".
