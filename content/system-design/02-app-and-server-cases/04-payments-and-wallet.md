---
title: Payments and Wallet
summary: "Money moves once, even when nobody hears the answer. The app learns to say 'I don't know yet', and the server makes sure that asking again is always safe."
level: senior
tags: [system-design, payments, idempotency, ledger, webhooks]
question: "Design a wallet app: people add money with a card, send money to friends, and see their balance and history."
joins:
  ios: system-design/design-payments-wallet-app
  android: system-design/design-payments-wallet-app
  react-native: system-design/design-payments-wallet-app
  python: system-design/design-a-payments-and-wallet-service
checked: 2026-12-23
---

## Overview

> "Design a wallet app: people add money with a card, send money to friends, and see their balance and history."

"When a transfer gets no answer, the app asks the server about it," says the candidate. "If it hears 404, nothing happened, and Ana can send her 20 euros again." The interviewer writes four lines on the board:

```text
09:14:02  transfer K1   arrives at a slow server
09:14:12  status of K1  404
09:14:15  transfer K2   completed, 20 euros
09:14:16  transfer K1   completed, 20 euros
```

The 404 was true for four seconds.

A payment has three endings: yes, no, and **I don't know**. The third one decides this case. If the app says "Failed, try again", people pay twice. If it says "Sent", it may be a lie. So "unknown" needs its own state, its own screen, and a way out.

It can happen twice in one payment: between the app and your server, and between your server and the card provider. Both need a key made before the first try, and a question that is safe to ask.

The interviewer tests whether you ever guess.

## Step 1: Requirements

| You ask | They answer | What it changes |
| --- | --- | --- |
| Do we keep card numbers? | No, a payment provider does | The card goes from the phone to them |
| Can a wallet go below zero? | Never | Lock and check on the server |
| Is sending between users instant? | Yes | One database, one transaction |
| Can people send money offline? | No, only look | The outbox protects a tap, it doesn't delay a payment |
| One currency? | One per wallet | No conversion today |

Offline sending is a trap. The balance on the phone is old, and a payment hours after the tap surprises people.

**What it does:** add money by card, send money, show the balance and the history.

**How well:** one tap moves money once or not at all. The app never says "failed" when it isn't sure. 95 of 100 transfers are confirmed within 3 seconds. Every cent can be explained years later. If the server is in doubt, it refuses.

**Out of scope:** identity checks, exchange rates, withdrawals to a bank, fraud models.

## Step 2: Estimates

| Number | How | What it decides |
| --- | --- | --- |
| 230 payments a second at the peak | 2 million a day is 23 a second, peak 10 times that | One Postgres. We keep the simple transaction |
| 1 GB of ledger a day | I assume 5 million lines x 200 bytes | Split by month later. Nothing is deleted |
| 10,000 unknown answers a day | I assume 0.5% of 2 million | "I don't know" is a normal screen, not an error |
| 120 KB on the phone | The newest 300 items x 400 bytes | Keep them, encrypted, for reading offline |

## Step 3: The contract

| Call | What it is for |
| --- | --- |
| `POST /transfers` | Send money. Can be repeated with the same key |
| `POST /topups` | Start a card payment. Answers `pending` |
| `GET /operations/{key}` | "What happened to my tap?" |
| `POST /operations/{key}/close` | "If it hasn't happened, make sure it never does" |
| `GET /wallet` | Balance, with a version and a time |
| `GET /entries?after=88120` | History after a position |

```http
POST /v1/transfers
Idempotency-Key: 0193f5a2-9b7e-7c11-a4d2-6e8f0b1c2d3e
{"to": "u_502", "amount": {"minor": "2000", "currency": "EUR"}}

201 Created
{"state": "completed", "version": 1, "transfer_id": "tr_31"}
```

Amounts are whole cents, sent as text, so nothing turns them into a decimal number. The sender comes from the login, never from the body.

| Name | Made by | Answers the question |
| --- | --- | --- |
| Operation key | The phone, at Confirm | "Has this tap already moved money?" |
| `version` | The server, per operation and per wallet | "Is this news newer than my screen?" |
| Top-up id | Our server, as the key for the provider | "Have we already asked for this card payment?" |

**Errors** are the heart of this contract.

| What comes back | What the app knows | What it does |
| --- | --- | --- |
| `409` with a code it knows, such as `insufficient_funds` | Nothing moved, and nothing will | Say why. A new attempt gets a new key |
| `403 step_up_required` | Nothing moved yet | Ask for proof, then the same key |
| `401` | The login ended | Refresh the token, then the same key |
| No answer, 408, 429, 5xx, anything else | Nothing | Same key again, or ask |

**Change over time.** An old app will meet an error code that it doesn't know. Then it isn't a clear no. The last row applies, and that is the safe side.

## Step 4: The drawing

```mermaid
flowchart TB
  subgraph APP["App"]
    UI["Screens"] <--> OUT["Outbox"]
    UI --> SDK["Provider SDK"]
  end
  subgraph SRV["Server"]
    API["Wallet API"] --> PG["Ledger"]
    SET["Settle"] --> PG
  end
  OUT <-->|1| API
  SDK -->|2| PROV["Card provider"]
  SET <-->|3| PROV
```

1. **The operation**, with its key. The same line carries "what happened?" and "close it". A push comes back this way: "something changed, look again", without amounts.
2. **The card**, straight from the phone to the provider. Our server never sees the number, which keeps us out of most card security rules.
3. **The ending of a card payment.** The provider calls us with a signed message (a **webhook**). If it doesn't, our status job asks.

**Trace a top-up.** Ana wants to add 50 euros. The app saves a key and calls `POST /topups`. The server saves the top-up as `pending`, creates a payment at the provider under its own id, and answers with a secret for this one payment. No money has moved.

The provider's SDK takes the secret, asks for the card and sends it. If the bank wants proof that it's Ana, the SDK opens the bank's page or app.

Now the SDK tells our app "success", and the app shows "Your 50 euros are on the way". **Only the provider's word to our server adds money**, because anyone can make a phone say "success". The webhook arrives, the server writes the ledger, and a push tells the app to look.

> [!NOTE]
> The iOS and Android pages send the Apple Pay or Google Pay token to our server, and the server charges it. The React Native page uses the payment object above. Both are right: our row is saved before the charge, and only the provider confirms. I pick the payment object, because it can be paid only once.

## Step 5: Deep dives

### The way out of "I don't know"

The app saves the key and the exact request before it sends anything ([safe retries](/system-design/building-blocks/safe-retries)). Then it reads every answer with one strict function. For a transfer, only a refusal that it knows counts as a no:

```typescript
type Reply = { status: number; code?: string; state?: string };

const CLEAR_NO = ["insufficient_funds", "limit_exceeded", "closed"];

function read(reply: Reply | null) {
  if (reply === null) return "unknown"; // timeout or no network
  const { status, code = "", state = "" } = reply;
  if (status < 300 && ["completed", "pending"].includes(state)) return state;
  if (status === 403 && code === "step_up_required") return "prove";
  if (status === 409 && CLEAR_NO.includes(code)) return "refused";
  return "unknown"; // 401, 429, 500, the login page of a hotel's Wi-Fi
}

type Call = (key: string) => Promise<Reply | null>;

// The outbox row with this key is on disk before the first send.
async function confirm(key: string, send: Call, close: Call) {
  for (let tries = 0; tries < 3; tries++) {
    const result = read(await send(key)); // in the app: wait between tries
    if (result !== "unknown") return result;
  }
  return read(await close(key)); // still "unknown"? Close again later
}
```

After a minute of silence, Ana wants to know. A `GET` that finds nothing isn't enough: a slow copy may still be on its way, or running at this moment. So the app calls `close`: it asks the server to shut the door.

The server tries to save the key as `closed`. A unique constraint on user and key gives two possible results. The key was free: a late copy now finds it closed. Or the key exists: then the real result comes back. If the transfer is running, the insert waits for it. **After silence, only the answer `closed` lets the app say "Nothing was sent".**

```typescript
const saved = new Map<string, Reply>(); // the server's table of keys
let moved = 0;
const once = (key: string, work: () => Reply) =>
  saved.get(key) ?? saved.set(key, work()).get(key)!;

const transfer = (key: string) =>
  once(key, () => ((moved += 2000), { status: 201, state: "completed" }));
const close: Call = async (key) =>
  once(key, () => ({ status: 409, code: "closed" }));

// Tap 1: the server does the work, but every answer is lost.
const deaf: Call = async (key) => (transfer(key), null);
console.log(await confirm("tap-1", deaf, close), moved);
// -> completed 2000

// Tap 2: nothing arrives. A late copy comes after the close.
console.log(await confirm("tap-2", async () => null, close), moved);
// -> refused 2000
console.log(read(transfer("tap-2")), moved);
// -> refused 2000
```

Three details keep this true:

- **The key and the ledger lines are saved in one transaction**, and the key stays for good.
- **A clear no is saved too.** Else a slow copy of a request refused at noon could succeed after a top-up at one. (The Python page makes the other choice.)
- **The row on the phone names its user.** Under Ben's login, the server would look for Ben's key, find nothing and close it, while Ana's money has moved. So the row waits for Ana.

**A top-up needs one step more.** Its key exists from the start, as `pending`, but the card is charged at the provider. So `close` asks the provider to cancel, and only the provider's yes makes it `cancelled`. If it's already paid, it's paid. If the provider doesn't answer, it stays `pending`.

> [!NOTE]
> The mobile pages shut the door in another way. Each signed request holds a short-lived challenge from the server, and a late copy is refused as expired. That works as long as the server's clock decides, never the phone's. I pick `close`, because its answer is final at once.

**The screen says what is true.** "We're checking your payment. Please don't send it again." It has no "Try again" button and survives a restart. A new payment waits for the answer. The balance doesn't go down before the server says so.

### News that comes twice, and backwards

Webhooks repeat, get lost and overtake each other. Stripe, for example, promises no order, and an event can come more than once.

So everything ends in one function, and a small table of allowed moves protects it:

```python
import sqlite3

db = sqlite3.connect(":memory:")
db.executescript("""
CREATE TABLE topups (id TEXT PRIMARY KEY, wallet TEXT, amount INT,
                     status TEXT, version INT);
CREATE TABLE entries (operation TEXT, account TEXT, amount INT);
INSERT INTO topups VALUES ('tu_9', 'ana', 5000, 'pending', 1);
""")
ALLOWED = {"pending": {"declined", "cancelled", "paid"},
           "declined": {"cancelled", "paid"}, "cancelled": {"paid"}}

def settle(topup: str, status: str, amount: int) -> str:
    with db:  # one transaction. In Postgres, SELECT ... FOR UPDATE first
        wallet, expected, now = db.execute(
            "SELECT wallet, amount, status FROM topups WHERE id = ?", [topup]
        ).fetchone()
        if status not in ALLOWED.get(now, set()):
            return f"ignored, stays {now}"
        if amount != expected:
            raise ValueError("a person must look at this")
        db.execute("UPDATE topups SET status = ?, version = version + 1"
                   " WHERE id = ?", [status, topup])
        if status == "paid":
            lines = [(topup, wallet, amount),
                     (topup, "card_clearing", -amount)]
            db.executemany("INSERT INTO entries VALUES (?, ?, ?)", lines)
        return status

print(settle("tu_9", "paid", 5000))      # -> paid
print(settle("tu_9", "paid", 5000))      # -> ignored, stays paid
print(settle("tu_9", "declined", 5000))  # -> ignored, stays paid
print(db.execute("SELECT account, amount FROM entries").fetchall())
# -> [('ana', 5000), ('card_clearing', -5000)]
```

The third call is late news about Ana's first card. `declined` isn't the end: she can try another card **on the same top-up**. Before she starts a new one, the server closes the old one, as above. And if `paid` ever comes after `cancelled`, a card was charged, so the money still goes in.

**The app hears twice as well**: from the answer, after a push, and when it opens. It keeps the highest `version` and ignores the rest. So the balance never jumps back to an older number.

> [!WARNING]
> The provider's memory for keys has an end. Stripe's v1 API removes them once they are at least 24 hours old, and then the same key counts as new. So the status job first asks by our own id.

### A book that is only added to

The server doesn't edit a balance. It writes lines, and the lines of each operation add up to zero:

| What happens | Lines |
| --- | --- |
| Ana adds 50.00 by card | Ana +50.00, card clearing -50.00 |
| Ana sends Ben 20.00 | Ana -20.00, Ben +20.00 |
| The provider pays us | Clearing +50.00, our bank -49.00, card costs -1.00 |

A mistake gets an opposite line. The balance of a wallet is a stored copy, changed in the same transaction, with both wallets locked in a fixed order. Under that lock, each line gets the wallet's next position, so `after=88120` never misses a line. The history on the phone is this book, so it explains the balance.

The clearing account holds money on its way, and each top-up in it must return to zero. Once a day, **reconciliation** compares our top-ups with the provider's report. "Only in their list" is urgent: a card was charged, and somebody has no money. The same `settle` repairs it.

## Step 6: Wrap-up

| What goes wrong | What the user sees | Why nothing is lost |
| --- | --- | --- |
| The answer is lost after the money moved | "We're checking", then the receipt | Same key, same result |
| The app is killed after Confirm | The same screen at the next open | The row was saved first |
| The bank's app opens and ours is stopped | "We're checking" after the return | The server knows, the app asks by key |
| The webhook never comes | "On the way" for some minutes | The status job asks the provider |
| The provider is down | Top-ups wait, transfers work | They share no workers and no timeouts |

**Ship it** to employees first, with small limits. Each kind of payment has its own off switch on the server. **Watch** the age of the oldest `pending`, the share of unknown answers per app version, and the number of wallets whose lines don't match the balance. The last one must be zero.

**What I gave up.** If the database is in doubt, nobody can pay. I'd change my mind about one database when it can't take the writes. Then a transfer between two databases becomes two steps, with money "on its way".

## What differs per platform

- **iOS:** each transfer can be signed with a key in the Secure Enclave that needs Face ID. The outbox asks about open payments at launch and when the app returns to the screen.
- **Android:** before the send, the app also plans a WorkManager job. It asks for the result even after the process is stopped or the phone restarts. Leaving the screen must not cancel the request.
- **Flutter:** `local_auth` only returns true or false, and a changed app can fake that. [Tie the check to a key](/flutter/delivery-cicd/security) in native code. The [outbox](/flutter/data-networking/offline-first-and-sync) lives in the local database, and background work is a bonus on iOS.
- **React Native:** keys, biometrics and the card form stay native. A reload of the JavaScript wipes every running call, so the saved row matters even more. Updates over the air can change the confirm screen, so they must be signed.

## What each level covers

### Mid-level

- **Requirements:** Asks who keeps the card numbers and whether offline payments are needed.
- **Requirements:** Checks the balance on the server, so that a wallet never goes below zero.
- **Contract:** Sends a key with every payment and repeats with the same one.
- **Contract:** Uses whole cents, never decimal numbers.
- **Drawing:** Sends the card from the phone to the provider, never through our server.
- **Drawing:** Adds money only when the provider tells our server.
- **Wrap-up:** Shows a pending state while a card payment is open.

### Senior

- **Estimates:** Expects thousands of unknown answers a day and designs a screen for them.
- **Contract:** Says which answers are a clear no, and treats all others as unknown.
- **Drawing:** Saves the key and the request on the phone before the first send.
- **Deep dives:** Saves the key and the ledger lines in one transaction.
- **Deep dives:** Closes an unknown payment on the server before the app says "nothing was sent".
- **Deep dives:** Sends webhooks and the status job through one function that ignores repeats.
- **Deep dives:** Explains the balance with lines that add up to zero.
- **Deep dives:** Compares our books with the provider's report every day.

### Staff

- **Requirements:** Chooses to refuse payments when the database is in doubt, and says so.
- **Estimates:** Shows that one database is enough, and says what splitting it would cost.
- **Deep dives:** Knows that the provider forgets keys, and asks before repeating.
- **Wrap-up:** Gives each kind of payment its own off switch.
- **Wrap-up:** Alerts on the oldest pending payment, not only on errors.

## Pitfalls and interview traps

> [!TRAP]
> **"On a timeout we show an error and a retry button."** The button makes a new payment with a new key, and the server can't know that it's the same wish. Unknown isn't failed.

> [!TRAP]
> **"The app tells our server that the card payment worked."** Then anyone can send that sentence. Only the provider's signed webhook, or our own question to them, adds money.

> [!TRAP]
> **"The status call says 404, so it's safe to start again."** The first request may still be on its way or running. Repeat with the same key, or close it first.

## Interview questions

### Q1. Someone taps Send, gets no answer and closes the app. They open it the next morning. What happens?

The app finds the saved payment, shows "We're checking" and asks the server to close its key. If the money moved, the server answers with that result, and the app shows the receipt. If not, the key is now closed, no late copy can run, and the app says "Nothing was sent".

I don't send it now. The person pressed Confirm yesterday, with yesterday's balance and reason. A payment that runs a night later is a surprise. They can decide again.

During the first minute it's different. The person is still looking, so the app repeats with the same key.

### Q2. When may an app say "payment failed"?

Only when the server has said no, with a code that the app knows, and has promised that this attempt is over. "Not enough money" is one. The app says why, and that nothing was taken.

Everything else is "we're checking": a timeout, a server error, an unknown code. I write this as one small function with "unknown" as its default, so a new case can't slip into "failed".

### Q3. The app says the card payment succeeded, but the balance hasn't changed. Is that a bug?

Not at first. The SDK knows that the card part is done. Our server can't trust a phone's word, so it waits for the provider's own message.

Usually this takes seconds. The app shows "on the way" and looks again after a push.

If it takes more than two minutes, our status job asks the provider and settles it. If it takes ten, somebody on our side gets an alert.

### Q4. Two phones are logged in to one wallet with 20 euros. Both send 20 euros at the same moment. What happens?

These are two real payments with two keys, so the keys don't help. The balance check does.

The server locks the wallet row. The first payment sees 20 euros, takes them and commits. The second waits for a few milliseconds, sees zero, and gets "not enough money". A rule in the database, "balance is never below zero", helps if somebody forgets the lock.

The check must happen after the lock, inside the transaction. In the app, it's only good for a friendly message before the tap.

### Q5. The bank asks for approval in its own app, and the phone stops our app in the meantime. How does the payment continue?

It continues without us. The approval goes from the bank to the provider, and the provider tells our server. 

When it starts again, through the link back or by hand, it finds the saved top-up and asks for its state. I don't trust the link itself, because it can be repeated, faked or missing.

If the person never approved, the top-up stays `pending`, and the app offers to continue it. After a time limit, the server cancels it at the provider, and only then is it over.

### Q6. A request arrives with a known key but a different amount. What does the server do?

It refuses, and it doesn't touch the first payment. I save a fingerprint of the content with the key: receiver, amount, currency. A repeat with the same fingerprint gets the first result. A different one gets its own error.

This is always a bug in a client, so it raises an alert with the app version. For the app, this error doesn't mean "nothing moved", because the first request with that key may have worked. It looks the key up.

### Q7. A customer says that the card was charged twice for one top-up. How do you find out what happened?

I look for the customer's top-ups on our side. Two top-ups with two keys mean two taps, and the app probably let them start again too early. Then both charges are real, both should be in the wallet, and I refund one.

One top-up but two charges at the provider means that our server asked twice with different keys, or repeated after the key was forgotten. The daily comparison should have shown it as "only in their list".

Sometimes one is only a reservation that the bank will drop, so I check that first.

### Q8. How does the design change when money leaves the wallet to a bank account?

The order turns around. For a top-up I wait for the money and then add it. For a withdrawal I first reserve the amount in the wallet, commit, and then call the bank provider. Take early, give late.

When the provider confirms, the reservation becomes a real line. If it clearly refuses, I release it. While the answer is unknown, the reservation stays, even if that takes a day. Otherwise the person could spend money that has already left.

The app shows two numbers: the balance and what is available.

### Q9. How do you test that nobody pays twice?

I test rules. All lines add up to zero. A wallet is never negative. The same request sent twenty times in parallel moves money once.

Then I break the network on purpose. A fake server does the work and drops the answer. The app is stopped after each step. Events come twice and in the wrong order. After every run, the app, our books and the provider must agree. In production, the daily comparison checks the same.

## Recap

- Three endings: yes, no, and "I don't know". Design the third one first.
- The key is made at Confirm, saved before the first send, and never changed for this payment.
- Only a clear, known no is "failed". A timeout, 401, 408, 429 or 5xx is unknown.
- Repeat with the same key while the person is looking. Later, close the key, so a late copy can't run.
- The key and the ledger lines are saved in one transaction. Refusals are saved too.
- The card goes from the phone to the provider. Only the provider's word to our server adds money.
- Webhooks repeat and overtake. One function with allowed moves makes that harmless.
- When no webhook comes, a job asks by our id before it repeats anything.
- Money moves in lines that add up to zero. A mistake gets an opposite line.
- Compare with the provider every day.
