---
title: Safe Retries
summary: "A timeout doesn't mean failed, it means unknown. One key, made at the tap and kept to the end, makes it safe to ask again."
level: senior
tags: [system-design, idempotency, retries, reliability, payments]
checked: 2026-12-23
---

## Overview

Ana taps "Pay 20". The wheel turns, and then: no answer. Did she pay?

**Nobody on her side can know.** Perhaps the request never left the phone. Perhaps the server took the money, and only the answer got lost in the lift. On the phone, the two look exactly the same.

A local call has two results, success and failure. A network call has three: success, failure, and **unknown**. Most double payments and double orders come from treating the third one as the second.

The way out is to make the question repeatable. If the phone can send the same request again without doing the work twice, it doesn't have to know what happened. It just asks until somebody answers. That needs both sides: a key that the phone keeps, and a memory on the server. If you learn only one building block, learn this one. It comes back in nearly every case.

## Failed or unknown?

First sort every answer into one of three groups. This table is worth knowing by heart.

| What the phone got | What it means | What to do |
| --- | --- | --- |
| No answer, a timeout, a lost connection | Unknown | Ask again, same key |
| 408, 429, any 5xx | Unknown | Wait, then ask again, same key |
| 409 "still processing" | The first try is running | Wait, then ask again, same key |
| 401 | The login is old | Refresh once, send again, same key |
| 400, 403, 404, 409, 422 with a code the app knows | A clear no | Stop, tell the user |
| 2xx with a result the app knows | The server has it | Save it. It can still say `pending` |
| Anything else | Unknown | Ask what happened to the key |

Why does a 500 count as unknown? Because the server may have saved the payment and crashed one line later. An error page doesn't tell you how far it got. And the last row? The Wi-Fi of a hotel can answer any request with its own login page. That isn't your server's word.

This changes what the screen says. For a clear no: "Not enough money. Nothing was sent." For unknown: **"We're checking your payment"**, never "Payment failed, try again". The second text invites Ana to pay twice, and it's your app that asked her to.

## One key, from the tap to the bank

An **idempotency key** is a random id for one intention of the user. "Idempotent" means that doing it twice has the same effect as doing it once.

```mermaid
flowchart TB
  subgraph APP["App"]
    TAP["Tap Confirm"] --> SAVE["Key and request saved"]
    SAVE --> SND["Sender"]
  end
  subgraph SRV["Server"]
    API["Payment API"] --> REC["Key and payment"]
    REC --> PRO["Call to the bank"]
  end
  SND -->|1| API
  SND -->|2| API
```

1. **Pay**, with key K. Repeated until there is a clear answer.
2. **Ask**: "what happened to K?" Useful when the app opens again later. If the server has never heard of K, the app may send the request again, still with K.

Here is one payment, first without a key and then with one:

```play
safe-retry
```

**Where is the key made?** In the app, at the moment when the user confirms. Not in the network layer. A key that is made there protects a retry inside that layer, but not a second tap, and not a restart of the app.

**Where is it saved?** On the disk, together with the request, **before the first byte is sent**. If you save it after the timeout, a crash in between loses it. The row also names the user. After a sign-out, it must never go out under the next person's login.

**When does it change?** This is the question that separates people in an interview:

| Situation | Key |
| --- | --- |
| Timeout, 5xx, no network | The same |
| The app was killed and opened again | The same, from the disk |
| The user taps the button twice | The same. The second tap joins the first |
| The bank clearly refused, the user tries again | A new one. It is a new decision |
| The user changes the amount after a clear no | A new one. It is a new request |
| The user wants to change it, but the result is unknown | None yet. Find out about the first one |

The last row matters. While K is unknown, a new payment with a new key can become the second one.

The key travels on. When the server calls the bank, it is now the client, and it has the same problem. So it sends a key too, made from its own payment id. Every step of the chain can be repeated, or the chain is only as safe as its weakest step.

## What the server keeps

The server needs four things in one place: **who** sent it, the **key**, a **hash of the request**, and the **answer**. And one rule: the key and the work are saved in the same transaction.

This is runnable Python with SQLite. In Postgres, the statements are nearly the same. Ben's side of the payment is left out.

```python
import hashlib
import json
import sqlite3

db = sqlite3.connect(":memory:")
db.executescript("""
CREATE TABLE wallets (user_id TEXT PRIMARY KEY, cents INTEGER);
CREATE TABLE requests (
  user_id TEXT, key TEXT, body_hash TEXT, status INTEGER, answer TEXT,
  UNIQUE (user_id, key));
INSERT INTO wallets VALUES ('ana', 5000);
""")


def pay(user, key, body):
    text = json.dumps(body, sort_keys=True)
    digest = hashlib.sha256(text.encode()).hexdigest()
    with db:  # one transaction: the key and the money, or nothing
        is_new = db.execute(
            "INSERT INTO requests (user_id, key, body_hash) VALUES (?, ?, ?)"
            " ON CONFLICT DO NOTHING", (user, key, digest)).rowcount
        if not is_new:
            old = db.execute(
                "SELECT body_hash, status, answer FROM requests"
                " WHERE user_id = ? AND key = ?", (user, key)).fetchone()
            return old[1:] if old[0] == digest else (422, "key reused")
        paid = db.execute(
            "UPDATE wallets SET cents = cents - ?1 WHERE user_id = ?2"
            " AND cents >= ?1", (body["cents"], user)).rowcount
        result = (201, "paid") if paid else (409, "not enough money")
        db.execute("UPDATE requests SET status = ?, answer = ?"
                   " WHERE user_id = ? AND key = ?", (*result, user, key))
    return result
```

Now the bad day. The answer to K1 is lost, so the phone sends it again:

```python
print(pay("ana", "K1", {"to": "ben", "cents": 2000}))
# -> (201, 'paid')
print(pay("ana", "K1", {"to": "ben", "cents": 2000}))  # the same tap
# -> (201, 'paid')
print(pay("ana", "K1", {"to": "ben", "cents": 9000}))  # a bug in the app
# -> (422, 'key reused')
print(pay("ana", "K2", {"to": "ben", "cents": 9000}))
# -> (409, 'not enough money')
print(db.execute("SELECT cents FROM wallets").fetchone())
# -> (3000,)
```

Four details that an interviewer will ask about:

- **Insert first, don't look first.** "Is K there? No? Then pay" has a gap, and two copies of the request can both pass the check. The unique constraint has no gap. In Postgres, the second insert waits until the first transaction ends.
- **The user is part of the key.** Otherwise somebody could send Ana's key and read her answer.
- **The hash finds bugs.** The same key with another amount is a mistake in the app. Returning the old answer would hide it. For the app, this 422 isn't a clear no: the first request may have worked, so it asks what happened to the key.
- **The clear no is saved too.** Imagine a slow copy of the first request that arrives after Ana has added money and paid again with a new key. If the first "no" wasn't saved, the copy would now succeed.

> [!NOTE]
> The Python page on [payments and wallets](/python/system-design/design-a-payments-and-wallet-service) decides the last point the other way: a refusal isn't saved, so the same key can work after a top-up. That suits a client that keeps its key. Our app makes a new key after a clear no, so here the refusal is saved.

**How long?** The full answer can be deleted after some days. The key and its result, paid or refused, should stay for good. A phone can lie in a drawer for a month and then send its outbox.

### When the work isn't in your database

Don't keep a transaction open while you call a bank. So the work becomes three steps. Save the payment with its key as `pending` and commit. Call the bank with the payment id as **their** key. Save the result.

If the server dies in the middle, the row still says `pending`. A repair job finds rows that are pending for too long and asks the bank. Only if the bank doesn't know the payment does the job send it again, with the same key. It asks first because the bank may forget keys after a day or so.

A repeat from the phone that meets `pending` gets that state back, for example as a 202. Some APIs answer 409 with "still processing" instead. Either way, the app waits and asks again.

## How long to wait, and when to stop

Trying again at once makes two problems. The network needs a moment, and if the server is weak, a million phones hit it in the same second. So the wait doubles each time and has a limit. Then you take a **random value between zero and that limit**. This is called backoff with full jitter, and the random part does the real work.

```typescript
// status null: no answer at all
type Reply = { status: number | null; code?: string; retryAfter?: number };

const isUnknown = ({ status, code }: Reply) =>
  status === null || status === 408 || status === 429 || status >= 500 ||
  code === "still_processing"; // a 409: the first try is running

function waitMs(attempt: number, random: () => number, retryAfter = 0) {
  const limit = Math.min(30_000, 1_000 * 2 ** attempt);
  return retryAfter * 1_000 + Math.round(random() * limit);
}

async function sendSafely(
  send: () => Promise<Reply>, // the same key and body each time
  patienceMs: number,
  random = Math.random,
  now = () => performance.now(),
  sleep = (ms: number) => new Promise<void>((ok) => setTimeout(ok, ms)),
) {
  const end = now() + patienceMs;
  for (let attempt = 0; ; attempt++) {
    const reply = await send();
    if (!isUnknown(reply)) return `answered ${reply.status}`;
    const pause = waitMs(attempt, random, reply.retryAfter);
    if (now() + pause > end) return "unknown"; // not "failed"
    await sleep(pause);
  }
}

const replies: Reply[] = [
  { status: null }, { status: 503, retryAfter: 2 }, { status: 201 },
];
let clock = 0; // a test clock. Each try takes one second
const outcome = await sendSafely(
  async () => ((clock += 1_000), replies.shift()!), 45_000, () => 0.5,
  () => clock, async (ms) => { clock += ms; },
);
console.log(outcome, "after", clock, "ms");
// -> answered 201 after 6500 ms
```

Three things to point at. `Retry-After` is respected, **plus** a random part, or everybody comes back in the same second. There is a limit on the total time, slow tries included, because a person is waiting. And when the time is over, the result is "unknown". The row stays in the outbox, and the app asks again when it opens, when the network returns or when a push arrives.

A 401 isn't in this loop. It goes to the part that refreshes the login, once for all waiting requests, and then the same request goes out again.

> [!WARNING]
> Not everything should be tried for hours. A message can go out tomorrow. A ride request can't. A payment must not happen in the evening because the phone found Wi-Fi. So such a request carries an end time that the server gave out before the tap, for example with a price. The server refuses copies that arrive later, by its own clock.
>
> After that, the app only **asks**. "Never seen" alone isn't enough, because a copy may still be on its way or running. Only "never seen, and too late now" means that nothing was paid and nothing will be. The [payments page](/system-design/app-and-server-cases/payments-and-wallet) shows another way: the app closes the key.

## Retries that make it worse

Say each layer tries three times: the app's network library, the BFF, and the service behind it. One tap becomes 3 x 3 x 3 = **27 calls** to a database that is already in trouble. So retry in one layer. For a user's action, that is the outbox on the phone, because it's the only one that survives everything.

Then limit the total. A **retry budget** says: retries may add at most 10 percent to the normal traffic. When a few calls fail, all of them are repaired. When everything fails, the retries almost stop, and the server gets room to recover.

```typescript
class RetryBudget {
  private saved = 0;
  onCall() { this.saved = Math.min(100, this.saved + 0.1); }
  mayRetry() {
    if (this.saved < 1) return false;
    this.saved -= 1;
    return true;
  }
}

function callsDuringOutage(calls: number, budget?: RetryBudget) {
  let sent = 0;
  for (let i = 0; i < calls; i++) {
    budget?.onCall();
    sent++; // the first try, it fails
    for (let retry = 0; retry < 2; retry++) {
      if (!budget || budget.mayRetry()) sent++;
    }
  }
  return sent;
}
const free = callsDuringOutage(10_000);
const limited = callsDuringOutage(10_000, new RetryBudget());
console.log(free, limited);
// -> 30000 10999
```

Three times the traffic, or 10 percent more. Use it in a service that has a good reason to retry, such as the one that calls the bank. A single phone makes too few calls for a budget. There, the growing wait and the server's 429 do the job.

## In a design round

> "A timeout means unknown, so I never show 'failed' for it. When the user confirms, the app makes a key and saves it with the request before it sends anything. Each try uses the same key and the same body, also after a restart. The server saves the key with a unique constraint, in the same transaction as the payment, and returns the first answer for a repeat. If it calls a bank, it passes on its own key. The app waits longer after each try, with a random part, and stops after 45 seconds. Then the screen says 'we're checking', and we ask for the result by key later. Only a clear no lets the user start again, and that gets a new key."

**Where it comes back**

- [Payments and Wallet](/system-design/app-and-server-cases/payments-and-wallet): the strictest version, with "unknown" as a state that the user can see.
- [Chat App](/system-design/app-and-server-cases/chat-app): the message id is the key, so there is no second number.
- [Ride Hailing](/system-design/app-and-server-cases/ride-hailing): the same key, but only for a short time, because a late ride is a wrong ride.
- [Offline-First App](/system-design/app-and-server-cases/offline-first-app): each row in the outbox carries its own key for days.

## Pitfalls and interview traps

> [!TRAP]
> **"On a timeout we show an error with a Try again button."** The button starts a new payment with a new key, and the first one may have worked. The button must repeat the same request, or better, the app does it alone and says "we're checking".

> [!TRAP]
> **The key is made in an interceptor.** It looks tidy, and every request has one. But after a restart, the same intention gets a new key, and the server sees two payments. The key belongs to the tap.

> [!TRAP]
> **"We check whether the key exists, then we pay."** Two copies of the request arrive together, both find nothing, and both pay. Say "unique constraint, same transaction".

> [!TRAP]
> **Backoff without the random part.** Everybody failed at the same moment, so everybody waits exactly one second, then two, then four. You have built a hammer with a clock.

## Interview questions

### Q1. A payment request timed out. What do you know, and what do you do?

I know nothing about the payment. It may have never arrived, or it's done and the answer was lost. So I don't show an error. I show that we're checking.

Then the app sends the same request again, with the same key and the same body, or asks for the result by key. If the server has seen the key, it returns the first answer. If not, it does the work now. Either way there is one payment.

If there is still no answer after about 45 seconds, the payment stays "unknown" on the disk. The app checks again when it opens or when the network is back. Only a clear answer from the server ends that state.

### Q2. Where should an idempotency key be created, and why does it matter so much?

In the app, when the user confirms, and it's saved with the request before the first send. The key stands for one intention, and only that moment knows what the intention is.

If the network layer makes it, it covers a retry inside that layer. But then the app is killed, starts again and sends the request from the outbox. A new key is made, and the server can't see that it's the same payment.

If the server makes it, there is a different problem: the phone has to get it first, and that answer can be lost too. That design works, since asking for a second empty order is harmless, but it costs one more trip.

### Q3. When does the user get a new key?

After a clear no, or when they really want a second payment. "Not enough money" is an answer. The user picks a smaller amount, and that is a new decision with a new key.

After a timeout, never. The old key is the only way to find out what happened to the first try. If the user presses the button again while we're still checking, the second tap joins the running one.

The difficult case is a user who wants to change the amount while the result is unknown. I don't allow it. First we find out about the first payment, and that normally takes seconds.

### Q4. Which errors do you retry, and which not?

I retry everything that could change by itself: no answer, 408, 429 and 5xx. I respect `Retry-After`, and I use the same key.

I don't retry a clear no: a 400, 403, 404, 409 or 422 with a code that the app knows. The same request will get the same answer, so the user has to decide. A code that I don't know counts as unknown.

Two are special. A 401 means that the login is old, so I refresh it once and send the same request again. And a 409 that says "still processing" isn't a no. The first copy is running, so I wait and ask again.

### Q5. Why isn't "check the balance" enough to avoid a double payment?

Because the balance says how much money there is, not what this tap did. If Ana has 50 and pays 20 twice, both payments pass the check, and she has 10 left.

The check protects the wallet from going below zero. The key protects Ana from paying twice. They are two different rules, and we need both, in one transaction.

The same mistake appears in other forms: "we look for a similar payment in the last minute". Then two people who really buy two coffees get only one. A key doesn't guess. It says exactly which request is a repeat.

### Q6. How long should the server remember a key?

Longer than any client can still send it. For a web page, a day is enough. For an app with an outbox, a phone can be off for weeks and then send the row.

So I split it. The full saved answer can go after some days, for example seven. The key stays with its result, under the unique constraint, for as long as we keep payments. That is true for a refusal too, or a late copy of it could pay. It costs a few bytes for each row.

If a request with an old key arrives, the server finds the result and builds the answer from it. What it must never do is treat the key as new because a clean-up job ran.

### Q7. The server calls a payment provider. The provider times out. What does your server tell the app?

That the payment is accepted and still being processed, for example a 202 with the payment and its state, `pending`. Not an error, because the money may have been taken.

Behind that, a job asks the provider for the status, or repeats the call with the same key, made from our payment id. Often a message from the provider arrives first. Whatever comes first moves the state, and the second one changes nothing.

The app shows "processing" and learns the end through a push or the next refresh. I also watch how many payments are pending for more than two minutes. That number tells us about a provider problem before the customers do.

### Q8. Do you need idempotency keys for updates and deletes too?

Often not. "Set the name to Home" gives the same result twice, and a deleted note stays deleted. These are safe to repeat by nature. "Add 10 points" isn't.

There is one trap with updates. A late repeat of an old update can overwrite a newer one from another device. A key helps only while the server remembers it, so I also send the version that the edit was based on. If the note is already at a later version, the server says so, and the app has to merge.

For deletes, the app treats a 404 on a repeat as success. The thing is gone, and that was the wish.

### Q9. Your app has a million users, and the server was down for ten minutes. What happens when it comes back?

All waiting outboxes want to send at once, on top of the normal traffic. Without care, that's a second outage.

On the phone: random waits that grow up to a limit, and one sender that works through the outbox one by one. On the server: a limit that answers 429 with `Retry-After`, cheap to produce. And the values shouldn't be the same for everybody, so the phones add a random part.

I'd also let important work in first. Payments and messages before analytics. This isn't theory, because it happens after each longer outage, so I'd test it with a load tool before the first one.

### Q10. How would you test that retries are safe?

I break the connection at the worst place. The fake server does the work and then drops the answer. Then I check the database: one payment, and the app shows it.

Three more tests cover most bugs. Kill the app between saving and sending, and start it again: it must ask or send with the same key. Send the same request 20 times in parallel: one payment and 20 equal answers. Send the same key with another amount: a clear error.

In production I count how often a key is seen again. If the number is zero, I don't celebrate. It probably means that the app makes a new key each time.

### Q11. A colleague wants to retry three times in every service "to be safe". What do you say?

That the tries multiply. Three layers with three tries are 27 calls for one tap, and they arrive exactly when the last service is weakest.

I'd put the retry in one place, as close to the user's intention as possible, and let the other layers fail fast. A service may have a good reason for a quick second try, such as a dropped connection to a healthy server. Then it gets a budget of 10 percent.

The layers also need time limits that fit together. If the app waits 10 seconds and the service behind it 30, the service works for somebody who left long ago.

### Q12. Can you ever get "exactly once"?

Not for the delivery. The sender can't know whether a message or its confirmation was lost, so it has to choose between sending again and maybe losing it.

What I can get is exactly one **effect**. I send at least once, and the receiver recognises a repeat and does nothing new. For the user, that's the same thing.

So when somebody offers me a system with exactly once, I ask where its border is. Inside one database or one broker, it can be true. As soon as there is an email, a bank or a phone, we're back to a key and a memory.

## Recap

- A network call has three results: done, a clear no, and unknown.
- No answer, 408, 429 and 5xx mean unknown. Never show "failed" for them.
- One intention, one key. The app makes it at the tap and saves it with the request before the first send.
- Same key after a timeout, a restart or a second tap. New key only after a clear no or a new wish.
- The server saves user, key, hash and answer with a unique constraint, in the same transaction as the work.
- When the server calls somebody else, it sends its own key and keeps a `pending` state.
- Wait longer each time, with a random part. Respect `Retry-After`.
- After the time limit, the result is "unknown", not "failed". Ask for it by key.
- Retry in one layer. Three layers with three tries are 27 calls.
- Exactly once delivery doesn't exist. Exactly one effect does.
