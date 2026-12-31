---
title: Design a Payments and Wallet Service
summary: "A complete case study: a double-entry ledger in SQLAlchemy, safe retries, card top-ups with webhooks, holds, hot accounts and the daily reconciliation that finds every lost cent."
level: senior
tags: [system-design, payments, ledger, idempotency, postgres, sqlalchemy]
checked: 2026-12-23
---

## Overview

> "Design the backend of a wallet. Users add money with a card, send money to each other, and pay shops. Shops withdraw to their bank account. Design the service, the data model and the parts that can go wrong."

If a feed loses a like, nobody notices. If a wallet loses 10 euros once in a million payments, you get angry users and an auditor.

So this round is not about huge traffic. The interviewer checks if you can keep money correct while requests repeat, processes die and an external payment provider answers late.

The whole answer stands on four ideas:

1. **Money only moves.** Every change takes from one account and gives to another. Nothing is edited or deleted.
2. **Every step can run twice** and has an effect once.
3. **A timeout means "I don't know"**, never "it failed".
4. **Trust, then compare.** A daily job checks our books against the provider and the bank.

## Clarifying questions and requirements

### Questions that change the design

| Question | Why it matters | My assumption |
| --- | --- | --- |
| Do we store card numbers? | Brings a heavy security standard (PCI DSS) | No, a payment provider does |
| One currency or many? | Conversion needs extra accounts | Many, one per wallet |
| Can a wallet go below zero? | Decides if we must lock | No |
| Must a transfer be instant? | One database or a slow process | Yes, inside our system |
| Do shops reserve first and charge later? | Needs holds | Yes |

### Functional requirements

- Add money by card (**top-up**), send money to a user, pay a shop with a fee for us.
- Reserve an amount and take it later (**hold** and **capture**).
- Withdraw to a bank account (**payout**), and refund a payment.
- See the balance and the list of movements.

Out of scope: identity checks, fraud models, tax and loans. I would name them as separate services that can block a movement.

### Non-functional requirements

| Requirement | Target |
| --- | --- |
| Correctness | No lost or invented money, ever |
| Transfer latency | p95 under 200 ms |
| Availability | 99.95% for transfers |
| Durability | One dead machine loses no accepted payment |
| Audit | Each balance can be explained, for years |

Say the priority out loud: "When I can't be sure, I refuse the payment. For a wallet, consistency wins over availability."

### Estimates

Assume 5 million users and 2 million movements per day.

- 2,000,000 / 86,400 s is about **23 per second** on average. With a peak of 10 times, about **230 per second**.
- Each movement writes 2 or 3 ledger lines: about 5 million lines per day. At 200 bytes with indexes, that is **1 GB per day**, or 365 GB per year.
- People look at their balance about 10 times more often than they pay: some 2,300 reads per second at peak.

The conclusion: **one good Postgres primary can handle this.** I don't shard on day one, so I keep the biggest gift of a single database: one transaction around both sides of a transfer.

## API

| Endpoint | Does |
| --- | --- |
| `POST /v1/topups` | Starts a card payment, answers `pending` |
| `POST /v1/transfers` | Moves money now |
| `POST /v1/holds` | Reserves an amount |
| `POST /v1/holds/{id}/capture` | Takes all or a part of it |
| `POST /v1/payouts` | Sends money to a bank |
| `GET /v1/wallets/{id}` | `balance` and `available` |
| `GET /v1/wallets/{id}/entries` | Movements, with a keyset cursor |

```http
POST /v1/transfers
Idempotency-Key: 5f0c7a52-6f0e-4b7e-9d0a-2f2b8c1f4f11

{"to_wallet": 912, "amount": {"value": 2000, "currency": "EUR"}}
```

Three decisions to explain:

- **Amounts are whole numbers in the smallest unit.** `2000` with `EUR` is 20.00 euros. No float, no rounding surprise in any client.
- **Every `POST` needs an idempotency key**, made by the app when the user taps. The Pagination, Idempotency, Versioning and Rate Limits topic explains the header.
- **The sender is never in the body.** It comes from the access token, so nobody can send money out of another person's wallet.

## High-level architecture

```mermaid
flowchart TD
  A["Mobile and shop clients"] --> B["Wallet API"]
  B --> L[("Postgres: ledger, holds, top-ups, outbox")]
  P["Card provider"] -->|webhooks| H["Webhook endpoint"]
  H --> L
  W["Workers"] --> L
  W -->|charge, payout, status| P
  R["Daily reconciliation"] --> L
  P -->|settlement report| R
```

- The **API** does everything that stays inside our system in one database transaction.
- **Workers** talk to the provider. No request to the outside happens while a database transaction is open.
- The **webhook endpoint** checks the signature, saves the event and answers at once.
- **Reconciliation** compares our books with the provider's report.

It is one service with one database. Splitting "wallet" and "ledger" into two services would turn each transfer into a distributed transaction, with no gain at this size.

> [!NOTE]
> **Coming from Swift, Kotlin or Dart:** think of the ledger as an append-only event log, and of the balance as state that is reduced from it. It is the same idea as a reducer in a unidirectional app, except that the log is kept for ever and the database protects it.

## Data model

### Double entry in plain words

With **double-entry** bookkeeping, each movement (a **transfer**) has two or more lines (**entries**), and the entries add up to zero. Money can't appear from nowhere, because someone else must have a minus.

I store one signed number per entry. Our own accounts take part too:

| What happens | Entries |
| --- | --- |
| Ana adds 50.00 by card | Ana +50.00, card clearing -50.00 |
| Ana pays a shop 20.00 | Ana -20.00, shop +19.50, our fees +0.50 |
| The provider pays us | card clearing +50.00, our bank -49.00, card costs -1.00 |

A **clearing** account holds money that is on its way. After the first line, the provider owes us 50.00. After the third line, the account is back at zero. If it doesn't return to zero, something is missing, and we know where to look.

The minus for our bank looks strange. In this convention, a plus is money that we owe to someone, and a minus is money or a claim that we own. An accountant says credit for our plus and debit for our minus.

### Accounts, transfers and entries

```python
import hashlib
import json
import os
from datetime import UTC, datetime, timedelta

from sqlalchemy import (BigInteger, CheckConstraint, DateTime, ForeignKey, Index,
                        String, UniqueConstraint, create_engine, func, select, text,
                        update)
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.orm import DeclarativeBase, Mapped, mapped_column, sessionmaker


class Base(DeclarativeBase):
    type_annotation_map = {int: BigInteger, datetime: DateTime(timezone=True)}


class Account(Base):
    __tablename__ = "accounts"
    __table_args__ = (
        UniqueConstraint("owner_id", "kind", "currency",
                         postgresql_nulls_not_distinct=True),
        CheckConstraint("held >= 0 AND balance >= held", name="enough_money"),
    )
    id: Mapped[int] = mapped_column(primary_key=True)
    owner_id: Mapped[int | None]  # None: an account of our own company
    kind: Mapped[str]             # wallet, card_clearing, fees, bank
    currency: Mapped[str] = mapped_column(String(3))
    balance: Mapped[int] = mapped_column(default=0)  # kept for wallets only
    held: Mapped[int] = mapped_column(default=0)     # reserved, not yet spent
```

The `CHECK` is the last line of defence. Even a script with a bug can't push a wallet below zero.

```python
class Transfer(Base):
    __tablename__ = "transfers"
    id: Mapped[int] = mapped_column(primary_key=True)
    key: Mapped[str] = mapped_column(unique=True)  # the idempotency key
    fingerprint: Mapped[str]
    kind: Mapped[str]
    created_at: Mapped[datetime] = mapped_column(server_default=func.now())


class Entry(Base):
    __tablename__ = "entries"
    __table_args__ = (
        CheckConstraint("amount <> 0", name="amount_not_zero"),
        Index("ix_entries_account", "account_id", "id"),  # one wallet, in order
    )
    id: Mapped[int] = mapped_column(primary_key=True)
    transfer_id: Mapped[int] = mapped_column(ForeignKey("transfers.id"), index=True)
    account_id: Mapped[int] = mapped_column(ForeignKey("accounts.id"))
    amount: Mapped[int]
```

Two choices to defend:

- **The balance is stored twice**: as the sum of the entries (the truth) and in `Account.balance` (a fast copy). Both change in the same transaction, and a job compares them.
- **`transfers` and `entries` are append-only.** In production, the database user of the app has `INSERT` and `SELECT` on them, and no `UPDATE` or `DELETE`. A mistake is corrected with a new, opposite transfer.

## Deep dive 1: moving money

### One function writes to the ledger

All features call the same function. It gets a key and the lines, and either everything is saved or nothing.

First a helper. It locks the wallets in a fixed order, so two opposite transfers can't wait for each other for ever (a **deadlock**):

```python
class NotEnoughMoney(Exception): ...
class KeyReused(Exception): ...


def lock_wallets(s, ids) -> dict[int, Account]:
    stmt = (
        select(Account)
        .where(Account.id.in_(ids), Account.owner_id.is_not(None))
        .order_by(Account.id)
        .with_for_update()
        .execution_options(populate_existing=True)  # read the fresh values
    )
    return {account.id: account for account in s.scalars(stmt)}
```

Then the function itself:

```python
def post(s, key: str, kind: str, lines: dict[int, int]) -> int:
    """lines: account id -> signed amount. Returns the transfer id."""
    if sum(lines.values()) != 0:
        raise ValueError("the entries must add up to zero")
    body = json.dumps([kind, sorted(lines.items())]).encode()
    fingerprint = hashlib.sha256(body).hexdigest()
    transfer_id = s.scalar(
        insert(Transfer)
        .values(key=key, kind=kind, fingerprint=fingerprint)
        .on_conflict_do_nothing(index_elements=["key"])
        .returning(Transfer.id)
    )
    if transfer_id is None:  # this key was used before
        first = s.scalars(select(Transfer).where(Transfer.key == key)).one()
        if first.fingerprint != fingerprint:
            raise KeyReused(key)
        return first.id

    currencies = select(Account.currency).where(Account.id.in_(lines)).distinct()
    if len(s.scalars(currencies).all()) != 1:
        raise ValueError("one transfer, one currency")
    for account in lock_wallets(s, lines).values():
        if account.balance + lines[account.id] < account.held:
            raise NotEnoughMoney
        account.balance += lines[account.id]
    s.add_all(Entry(transfer_id=transfer_id, account_id=a, amount=n)
              for a, n in lines.items())
    s.flush()
    return transfer_id
```

What happens when two requests arrive with the same key at the same moment? The second `INSERT` **waits** until the first transaction ends. If the first commits, the second finds the saved transfer. If the first rolls back, the second does the work. The unique constraint does all of this, with no Redis lock.

`post` never commits. The caller owns the transaction, so an order, an outbox event and the money can go in together.

### Try to break it

```python
engine = create_engine(os.environ["DATABASE_URL_SYNC"])
DB = sessionmaker(engine)
with engine.begin() as conn:  # test database only!
    conn.execute(text("DROP SCHEMA public CASCADE"))
    conn.execute(text("CREATE SCHEMA public"))
Base.metadata.create_all(engine)

with DB.begin() as s:
    s.add_all([
        Account(id=1, kind="card_clearing", currency="EUR"),
        Account(id=2, kind="fees", currency="EUR"),
        Account(id=10, owner_id=501, kind="wallet", currency="EUR"),  # Ana
        Account(id=11, owner_id=502, kind="wallet", currency="EUR"),  # the shop
    ])
with DB.begin() as s:
    post(s, "topup:1", "topup", {10: 100_00, 1: -100_00})


def pay_shop(key: str) -> str:
    try:
        with DB.begin() as s:
            post(s, key, "payment", {10: -20_00, 11: 19_50, 2: 50})
        return "ok"
    except NotEnoughMoney:
        return "not enough"
```

Ana has 100.00. First, one tap is sent 20 times in parallel. Then come 20 different payments of 20.00:

```python
from collections import Counter
from concurrent.futures import ThreadPoolExecutor

with ThreadPoolExecutor(8) as pool:
    same = Counter(pool.map(pay_shop, ["pay:501:tap-1"] * 20))
    different = Counter(pool.map(pay_shop, [f"pay:501:{i}" for i in range(20)]))
print(sorted(same.items()))       # -> [('ok', 20)]
print(sorted(different.items()))  # -> [('not enough', 16), ('ok', 4)]

with DB() as s:
    balances = select(Account.balance).where(Account.id.in_([10, 11]))
    print(s.scalars(balances.order_by(Account.id)).all())  # -> [0, 9750]
```

Twenty answers "ok" for one tap, but only one payment. Four more payments fit, and the wallet stops at exactly zero. The shop has 5 times 19.50.

The key contains the user id (`pay:501:...`). Without it, two users who send the same key would get each other's result.

> [!SENIOR]
> Point out what happens to the key when the answer is "not enough". The rollback removes the `Transfer` row, so the same key can be tried again after a top-up. That is a decision, not an accident: nothing happened, so nothing is saved. If a client must always get the first answer again, store refusals in a separate table.

### The hot account problem

Each payment also touches our `fees` account. If I kept a balance there, every payment in the company would wait for the lock on that one row. With 5 ms per transaction, that is a limit of about 200 per second for the whole system.

So `lock_wallets` skips accounts without an owner. Our own accounts only get entries, and inserts don't block each other. Their balance is a sum, calculated from a daily **snapshot** plus the entries after it. Nobody needs the fee total to the cent, live, during a payment.

The rule: **keep a locked balance only where a decision depends on it.**

## Deep dive 2: holds

A hotel or a taxi knows the final price later. It reserves 80.00 now and takes 63.00 tomorrow. The money is still in the wallet, but it can't be spent twice:

`available = balance - held`

```python
class Hold(Base):
    __tablename__ = "holds"
    id: Mapped[int] = mapped_column(primary_key=True)
    key: Mapped[str] = mapped_column(unique=True)
    account_id: Mapped[int] = mapped_column(ForeignKey("accounts.id"))
    amount: Mapped[int]
    status: Mapped[str] = mapped_column(default="active")  # captured, released
    expires_at: Mapped[datetime]


def place_hold(s, key: str, wallet_id: int, amount: int, days: int = 7) -> Hold:
    wallet = lock_wallets(s, [wallet_id])[wallet_id]
    old = s.scalar(select(Hold).where(Hold.key == key))
    if old:
        return old
    if wallet.balance - wallet.held < amount:
        raise NotEnoughMoney
    wallet.held += amount
    hold = Hold(key=key, account_id=wallet_id, amount=amount,
                expires_at=datetime.now(UTC) + timedelta(days=days))
    s.add(hold)
    s.flush()
    return hold
```

Here the order is "lock, then check the key". The lock on the wallet already puts equal requests in a line, so a simple check is safe.

To finish a hold, free the reservation and, for a capture, post the real amount. A hold leaves `active` only once:

```python
def finish_hold(s, hold_id: int, lines: dict[int, int] | None = None) -> str:
    """With lines: capture. Without: release."""
    hold = s.get_one(Hold, hold_id, with_for_update=True, populate_existing=True)
    if hold.status != "active":
        return hold.status  # a retry, or the other side was faster
    if lines and -lines.get(hold.account_id, 0) > hold.amount:
        raise ValueError("more than the hold")
    wallets = lock_wallets(s, {hold.account_id, *(lines or {})})
    wallets[hold.account_id].held -= hold.amount
    if lines:
        post(s, f"hold:{hold.id}", "capture", lines)
    hold.status = "captured" if lines else "released"
    return hold.status


Base.metadata.create_all(engine)
with DB.begin() as s:
    post(s, "topup:2", "topup", {10: 100_00, 1: -100_00})
    hold_id = place_hold(s, "taxi-77", 10, 80_00).id
print(pay_shop("p1"), "|", pay_shop("p2"))  # -> ok | not enough
with DB.begin() as s:
    print(finish_hold(s, hold_id, {10: -63_00, 11: 63_00}))  # -> captured
    print(finish_hold(s, hold_id))                           # -> captured
    ana = s.get_one(Account, 10)
    print(ana.balance, ana.held)                             # -> 1700 0
```

A small job releases holds after `expires_at`. It reads them in batches with `with_for_update(skip_locked=True)` and calls `finish_hold` without lines. Job and capture lock the same hold row, so exactly one of them wins. The **status** decides, never the clock alone. Without an expiry, a crashed partner would block the money for ever.

## Deep dive 3: money from outside

### A top-up is a state machine

Inside our database, a transaction gives us certainty. The card provider is another company with another database. No transaction covers both, so I save each step:

```mermaid
stateDiagram-v2
  [*] --> pending: saved before the call
  pending --> succeeded: provider confirms
  pending --> failed: provider refuses
  failed --> succeeded: late success
  succeeded --> [*]
```

1. Save the top-up as `pending`. **Commit.**
2. Call the provider, with our top-up id as **their** idempotency key. No transaction is open.
3. When the provider confirms, change the status and post to the ledger in one transaction.

The confirmation can come from three places: the direct answer, a **webhook** (the provider calls us), or our own job that asks for the status. All three must end in the same function.

The arrow from `failed` to `succeeded` surprises people. We might give up after a day, and then the provider tells us that the card was charged after all. The money is real, so the user must get it.

### One function settles, whoever calls it

```python
class TopUp(Base):
    __tablename__ = "topups"
    id: Mapped[int] = mapped_column(primary_key=True)
    wallet_id: Mapped[int] = mapped_column(ForeignKey("accounts.id"))
    amount: Mapped[int]
    status: Mapped[str] = mapped_column(default="pending")
    created_at: Mapped[datetime] = mapped_column(server_default=func.now())


class ProviderEvent(Base):  # one row per event we have handled
    __tablename__ = "provider_events"
    id: Mapped[str] = mapped_column(primary_key=True)
    received_at: Mapped[datetime] = mapped_column(server_default=func.now())


ALLOWED = {("pending", "succeeded"), ("pending", "failed"), ("failed", "succeeded")}


def settle(s, topup_id: int, new_status: str, amount: int) -> str:
    topup = s.get_one(TopUp, topup_id, with_for_update=True, populate_existing=True)
    if (topup.status, new_status) not in ALLOWED:
        return f"ignored, stays {topup.status}"
    if amount != topup.amount:
        raise ValueError("amount differs, a person must look")
    topup.status = new_status
    if new_status == "succeeded":
        lines = {topup.wallet_id: amount, 1: -amount}
        post(s, f"card-topup:{topup.id}", "topup", lines)
    return new_status
```

Webhooks are delivered **at least once**, so the same event can come again. The event id goes into a table in the same transaction as the work:

```python
def handle_event(event_id: str, topup_id: int, new_status: str, amount: int) -> str:
    with DB.begin() as s:
        is_new = s.scalar(
            insert(ProviderEvent).values(id=event_id)
            .on_conflict_do_nothing().returning(ProviderEvent.id)
        )
        if is_new is None:
            return "duplicate"
        return settle(s, topup_id, new_status, amount)


Base.metadata.create_all(engine)
with DB.begin() as s:
    s.add(TopUp(id=900, wallet_id=10, amount=50_00))

print(handle_event("evt_2", 900, "succeeded", 50_00))  # -> succeeded
print(handle_event("evt_2", 900, "succeeded", 50_00))  # -> duplicate
print(handle_event("evt_1", 900, "failed", 50_00))     # -> ignored, stays succeeded
with DB() as s:
    print(s.get_one(Account, 10).balance)              # -> 6700
```

The third event is an old failure (the user's first card) that arrived late. The table of allowed changes makes the order of events unimportant.

A webhook can even arrive before the answer to our own request. That is no problem, because the `pending` row is committed before the call and carries our own id.

The endpoint checks the signature and stores the raw event in its own table. A worker then calls `handle_event`. The endpoint must not write the id into `provider_events` itself, or the worker would treat every event as a duplicate. The Calling External Services Reliably topic has the signature code.

### When nobody calls us

Webhooks get lost. A job runs each minute, takes top-ups that are `pending` for more than two minutes, asks the provider for their status, and calls `settle`. If the provider doesn't know our id, the call never arrived, and the job sends it again with the same key. So the webhook makes the system fast, and the job makes it correct.

### Payouts go the other way round

For money that leaves, change the order: **take first, send later.**

1. Place a hold on the shop's wallet, save the payout as `pending`, commit.
2. A worker calls the bank provider with the payout id as key.
3. Confirmed: capture the hold against `bank`. Refused: release it.

The job that releases expired holds must **skip payouts**. While the answer is unknown, the money may already have left, and the shop could spend it again.

If I sent the money first, the shop could spend its balance in between. The short rule for an interview: "Take money early, give money late."

## Deep dive 4: reconciliation

**Reconciliation** means comparing two lists that should be equal. I run three checks:

| Check | Compares | How often |
| --- | --- | --- |
| Inside | Stored balances with the sum of entries | Every hour |
| Provider | Our top-ups with their report | Every day |
| Bank | Provider payouts with the bank statement | Every day |

The inside check is one query. In the example, someone "fixes" a balance by hand:

```python
def wrong_wallets(s) -> list[int]:
    entries = func.coalesce(func.sum(Entry.amount), 0)
    stmt = (
        select(Account.id)
        .outerjoin(Entry, Entry.account_id == Account.id)
        .where(Account.owner_id.is_not(None))
        .group_by(Account.id)
        .having(Account.balance != entries)
    )
    return list(s.scalars(stmt))


with DB.begin() as s:
    print(wrong_wallets(s), s.scalar(select(func.sum(Entry.amount))))  # -> [] 0
    s.execute(update(Account).where(Account.id == 11).values(balance=1))
    print(wrong_wallets(s))  # -> [11]
    s.rollback()
```

On a large ledger, the job checks only wallets that changed since the last run and starts from a snapshot.

The provider check puts both lists into dicts, with our top-up id as the key and the amount as the value. The set operations of the keys then give three kinds of difference:

- **Only theirs**: the card was charged and the user has nothing. The most urgent one. `settle` repairs it.
- **Only ours**: often a date border, for example a payment at 23:59. Look again tomorrow, then raise an alert.
- **Amount differs**: a person looks at it. Never correct it automatically.

## Failure modes

| Failure | What happens | Repair |
| --- | --- | --- |
| API dies before the commit | Nothing is saved | The app retries with its key |
| The answer to the app is lost | The transfer exists | Same key, same result |
| Worker dies after the charge | Charged, still `pending` | Webhook or status job |
| Provider is down | Top-ups stay `pending` | Circuit breaker, clear text in the app |
| Database primary fails | Seconds without writes | Failover to a synchronous standby |

With asynchronous replication, a failover can lose the last committed transfers. For a ledger, I use **synchronous** replication to a second machine and accept a few milliseconds per commit.

A provider that is down must not stop transfers between users. Give the provider calls their own workers, pools and timeouts.

## Scaling

I name the steps in order, and what would make me take each one:

1. **Short transactions.** Lock last, commit at once, no network call inside.
2. **Partition `entries` by month**, when indexes no longer fit in memory. Old months move to cheap storage after a closing balance is saved.
3. **Read replicas** for statements and exports. The balance for a decision is always read from the primary, inside the transaction.
4. **Shard by wallet**, only when one primary can't take the writes. See Q10, because this is expensive.

I would not cache the balance. It is one row by primary key, so Postgres is fast enough, and a wrong balance creates support tickets.

## Security

- **Stay away from card data.** The provider's form or SDK sends the card directly to them. We only see a token. This keeps most of PCI DSS away from us.
- **Check ownership on each request.** The wallet must belong to the token's user, else `404`.
- **Limits per user and day**, and a second factor for a new receiver or a large amount.
- **Two people for manual corrections.** One employee creates the correction, another approves it, and both names are stored.
- **No full account data in logs.** Log ids and amounts, not bank numbers or names.

## Observability and rollout

A wrong ledger can answer in 20 ms, so I add business metrics:

- number of wallets where balance and entries differ (alert on 1)
- age of the oldest `pending` top-up and payout
- success rate per provider and card country, against last week
- balance of each clearing account, which must return to zero
- webhooks received per minute (alert on zero)

For the rollout, start with employees, small limits and one currency. Keep a **kill switch** for each kind of movement: top-ups, transfers and payouts can be stopped separately. Payouts are the most important one, because money that has left is hard to get back.

## Pitfalls and interview traps

> [!TRAP]
> **"I store the balance in a column and update it."** Then nobody can answer "why is my balance 41.20?". You also can't find a bug from last month. Start with the ledger, then add the stored balance as a copy.

> [!TRAP]
> **Treating a timeout as a failure.** The user sees "failed", tries again with a new payment, and is charged twice. Show "pending", and let the status job find the truth.

> [!TRAP]
> **Giving the money on the app's word.** The app says "payment successful" and calls your API. Anyone can send that request. Only the provider's signed webhook, or your own status request, counts.

## Interview questions

### Q1. Why a ledger and not only a balance column?

With only a balance, a bug or a manual change leaves no trace. I can't explain a number to a user or an auditor, and I can't repair it, because the old value is gone.

With a double-entry ledger, each movement has entries that add up to zero, and nothing is edited. The balance is the sum of the entries, so I can calculate it again for any day.

The cost is more rows. For speed, I also keep the balance as a stored copy, updated in the same transaction and checked by a job. So I have both, but only one of them is the truth.

### Q2. How do you store and send amounts of money?

As an integer in the smallest unit, together with the currency code. 20 euros is `2000` and `EUR`.

I never use `float`, because it can't store most decimal fractions exactly. `Numeric` in Postgres with `Decimal` in Python is also correct, and I choose it when I need more digits, such as exchange rates or a price per API call.

The number of decimals depends on the currency. The yen has none and the Kuwaiti dinar has three. So "divide by 100" in the app is a bug. The client formats with the currency's own rules.

### Q3. What does this print?

```python
from decimal import ROUND_HALF_UP, Decimal

print(0.1 + 0.2 == 0.3)                       # -> False
print(round(2.5), round(2.675, 2))            # -> 2 2.67
half_up = Decimal("2.675").quantize(Decimal("0.01"), rounding=ROUND_HALF_UP)
print(half_up)                                # -> 2.68


def split(total: int, parts: int) -> list[int]:
    share, rest = divmod(total, parts)
    return [share + 1] * rest + [share] * (parts - rest)


print(split(1000, 3))                         # -> [334, 333, 333]
```

`0.1` has no exact binary form, so the sum is slightly off. `round(2.5)` gives 2, because Python rounds a half to the **even** neighbour. `2.675` is stored slightly below 2.675, so it becomes 2.67.

`Decimal` from a string is exact, and I choose the rounding rule by name. `split` is the answer to "divide 10.00 between three people". The rest is given out cent by cent, so the parts always add up to the total. Rounding each part alone would lose a cent, and the entries would not be zero.

### Q4. A user taps Pay, gets no answer and taps again. Walk me through it.

The app created an idempotency key at the first tap and saved it. Both requests carry it.

The server tries to insert the transfer with that key. The key has a unique constraint. If the first request is still running, the second insert waits for it. After the commit, it finds the existing transfer and returns the same result. The money moved once.

If the app sends the same key with another amount, I compare a hash of the content and answer with an error, because that is a client bug.

I also protect the design from the user. If they close the screen and start a new payment, the key is new, and the server can't know. So the app shows "still pending", and for the same receiver and amount within a minute, I ask "send again?".

### Q5. What is wrong with this code?

```python
@app.post("/topups")
def top_up(data: TopUpIn, s: SessionDep, user: UserDep):
    wallet = s.scalars(select(Wallet).where(Wallet.user_id == user.id)).one()
    result = provider.charge(data.card_token, data.amount)
    if result.ok:
        wallet.balance += data.amount
        s.commit()
        return {"status": "succeeded"}
    return {"status": "failed"}
```

Four problems:

1. **No record before the charge.** If the process dies after `charge`, the card is charged and we know nothing.
2. **No idempotency key**, neither for our client nor for the provider. A retry charges again.
3. **Lost update.** The new balance is calculated in Python from an old value, so a parallel transfer can disappear.
4. **A timeout isn't handled.** `charge` raises, the user gets a 500, and the result is unknown.

It also holds a database connection and an open transaction during a slow call.

I would save a `pending` top-up, commit, charge with the top-up id as key, and settle in a second transaction. A webhook and a status job repair what is left open.

### Q6. A user adds 100 by card, spends it, and then disputes the card payment. What happens?

This is a **chargeback**: the bank takes the 100 back from us weeks later. The wallet is empty.

I record what happened. The card clearing account gets +100, because the provider takes the money. On the other side, I take what is in the wallet, say 5, and post the remaining 95 to a `customer_debt` account with the user as reference. The entries are zero, and the wallet doesn't break its rule.

Then come product decisions: block payouts for this user, and pay the debt first from the next top-up.

To reduce the risk, I wait before new card money can leave as a **payout**, for example some days, while it can be spent in shops at once. A refund is the friendly version: a new opposite transfer that points to the original, never more than the original amount.

### Q7. How do you convert between currencies?

One transfer has one currency, because adding euros and dollars to zero has no meaning. So a conversion is two transfers in one database transaction, with our own exchange accounts in the middle.

Ana gives 100.00 EUR: Ana's euro wallet -100.00, our euro exchange account +100.00. Then our dollar exchange account -108.00, Ana's dollar wallet +108.00. Each side adds up to zero.

I give the user a **quote** first: rate, amount and an expiry of about 30 seconds, saved with an id. The transfer refers to that quote, so the rate can't change between the screen and the tap.

Our exchange accounts now show how much of each currency we are short, and the finance team buys it on the market. I store the rate as `Numeric` with the quote, for the audit.

### Q8. A big shop gets 800 payments per second. Its wallet row is a queue. What do you do?

I ask which decision needs that balance. For incoming money, none: it only grows. The balance matters when the shop withdraws.

So for such accounts I stop updating the balance in the payment. I only insert entries, and inserts don't block each other. A job adds the new entries to the stored balance every few seconds, in one update. (It stays a few seconds behind, because ids don't become visible in strict order.) The shop sees a balance that is a few seconds old, and a payout locks the row and works with the part that is already added.

The other way is to split the wallet into, for example, 16 sub-accounts and choose one at random for each payment. It keeps the balances exact, but a payout must collect from several rows. I prefer the first.

### Q9. How would you test a service like this?

I test **rules that must always hold**, not only examples:

- the sum of all entries is zero
- each wallet balance equals the sum of its entries, and is never negative
- the same request, sent n times, has the effect of one

A property-based test (Hypothesis) creates random sequences of top-ups, payments, holds and refunds, and checks these rules after each step.

Concurrency tests use a real Postgres and threads, as in the example with 20 equal taps. SQLite would hide the interesting behaviour.

Then I test the breaks: a fake provider that times out **after** it charged, events twice and in the wrong order, and a process that dies between two steps. For each I ask: does the status job bring us back to a correct state? In production, reconciliation is the test that never stops.

### Q10. One database is no longer enough. How do you shard, and what do you lose?

I shard by wallet, so all entries of a wallet are together. A payment between two wallets on the same shard stays one transaction. For all others I lose exactly that, so I delay this step as long as I can.

A transfer across shards becomes a **saga** with two local transactions:

1. Shard A: Ana -20, `transit` +20, plus an outbox event.
2. Shard B: `transit` -20, Bob +20, with the same key.

Each side is balanced alone. The transit accounts together show the money that is on its way, and their sum must return to zero. If step 2 is impossible, for example because Bob's wallet is closed, a new transfer sends the money back to Ana.

The user sees "sent" after step 1 and Bob gets it a moment later. Before I accept this, I would try faster hardware, partitions, and moving other tables out of this database.

### Q11. Incident: the morning report shows 312 card payments at the provider that we don't have as succeeded. What do you do?

First, limit the damage. These users were charged and see no money, so support gets a short text now. I check if it is still happening: a graph of webhooks per minute and of old `pending` top-ups shows start and end.

Do the 312 exist on our side as `pending`? If yes, the webhook and the status job both failed. A likely reason is a changed signing secret or a worker that stopped. I fix it and let the job settle them. Each one is safe to repeat, because `settle` and the ledger key ignore what is already done.

If they don't exist at all, someone charges cards outside our flow, and that is a more serious search.

> [!SENIOR]
> The best part of the answer is about the next time. The report needed a day. An alert on "oldest pending top-up is older than 10 minutes" would have found it in 10 minutes. Say which signal was missing, not only how you fixed the data.

### Q12. A product with a simple balance column has a million users. How do you move it to a ledger without stopping it?

In steps, each of which can be reversed:

1. Add the new tables. Nothing uses them.
2. All code that changes a balance goes through one function. This is usually the hard part, because five places do it.
3. The function writes the old column and the ledger **in the same transaction**. The first time it touches a wallet, it locks the row and writes an "opening balance" entry against an `opening` account.
4. A slow job does the same for wallets that don't move, in small batches.
5. The hourly check compares old column and entries. I wait for two or more weeks with zero differences.
6. Then reads use the new balance, and later the old column is dropped.

I would say clearly that a ledger can't explain the time before the opening balance.

## Recap

- Money moves between accounts, in entries that add up to zero. Nothing is edited; a mistake gets an opposite transfer.
- One function writes to the ledger. It checks the key, locks wallets in id order, and never commits itself.
- A unique constraint makes retries safe, also when two of them arrive together.
- Keep a locked balance only where a decision depends on it. Own accounts and very busy shops only get inserts.
- `available = balance - held`. A hold ends once, and the status decides.
- Save `pending` before the provider call. The webhook is fast, the status job is correct, and both call the same function.
- Take money early, give money late. A timeout means "unknown".
- Reconcile every day, and alert on differences and on old `pending` rows.
- One Postgres primary goes far. Sharding costs you the simple transaction, so it comes last.
