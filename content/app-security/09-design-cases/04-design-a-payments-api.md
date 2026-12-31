---
title: Design a Payments API
summary: "An API that shops call to take card payments: keys that can only do one thing, refunds that can't exceed the payment, thieves who test cards through a flower shop, and the three doors through which money leaves."
level: senior
tags: [security, payments, api-keys, fraud, pci-dss]
checked: 2026-12-27
---

## Overview

A flower shop takes about 40 card payments on a normal day. This is its Tuesday, between 3:00 and 4:00 in the morning:

```text
attempts     amount      declined    different cards
6,200        1.00 EUR    5,900       6,120
```

Nobody broke in. The API answered each request correctly and quickly. Somebody owns a list of stolen card numbers and wants to know which ones still work. The flower shop's checkout tells them, 300 times "yes". Those 300 cards are then sold or used elsewhere.

The shop often pays a fee for each attempt, declined ones too. The card networks see a decline rate of 95% and ask questions. And the owners of 300 cards call their banks.

> "Design a payments API. Shops call it to take card payments and to refund them, and we tell them what happened."

In this case the attacker rarely breaks anything. They use the API **as documented**, with the wrong card, the wrong shop or the wrong amount. So the design question isn't only "who is calling?" It's also "does this make sense for this shop?", and above all: **through which doors does money leave, and who may open them?**

This guide has other payment cases: the System Design track builds a wallet, and the Python track a ledger. They answer how money moves exactly once. This one starts when somebody wants it to move to them.

## Step 1: Requirements

| You ask | They answer | What it changes |
| --- | --- | --- |
| Who calls us? | 5,000 shops, from their own servers | Keys per shop, no user logins in the API |
| Do card numbers reach us? | Yes, we're the provider | A vault, separate from everything |
| Do they reach the shop? | Never | A card form that we host |
| Refunds? | Full and partial, by API and in our dashboard | The first way for money to get out |
| How do shops get their money? | A payout each day to their bank account | The second and third way out |
| How fast must we answer? | Two seconds, 200 payments a second | Security checks must be quick or run beside |

**In scope:** create a payment, refund, messages to the shop, keys, the dashboard for payouts.

**Out of scope:** the card networks' own rules, checking a new shop's papers, tax.

One word on **PCI DSS**, the card industry's security standard. It applies to every system that stores, handles or can influence card numbers. So the design goal is short: **as few systems as possible ever see one.** Say that sentence early, since it explains half of the drawing.

## Step 2: What is worth stealing, and from where

The assets, in order: money leaving through us, card numbers, the shops' secret keys, the truth of the books, shops' sales figures.

| Starting position | Wants | How far it reaches |
| --- | --- | --- |
| Owner of a card list | To learn which cards work | Every shop with a checkout |
| Finder of a shop's key | Refunds to themselves, or data | One shop |
| A shop that is itself the fraud | Payouts for stolen cards | Until we stop paying it out |
| A shop's employee | A refund to a friend | One shop |
| Somebody in a shop's dashboard | A new bank account for the payouts | One shop's whole income |
| Our own engineer | A change in the books | Everybody |

The third line is typical for payments and missing in most answers: **your customer may be the attacker.** Shops sign up in ten minutes, and some do it only to push stolen cards through.

The numbers, with decisions:

- **Card tests.** 6,200 attempts in an hour is under two a second. *No limit for overload will ever see it. We must compare with this shop's own normal.*
- **Refunds.** Suppose 2% of payments get refunded. At 5,000 shops with 40 payments each, that's 4,000 a day. *A person can't look at all of them. A rule decides, and a person sees the odd ones.*
- **Payouts.** A shop with 3,000 euros a day and a changed bank account loses 3,000 a day until somebody notices. Shops usually look at the end of the month. *We have to notice for them.*

## Step 3: The drawing

```mermaid
flowchart TD
  P["Payer's form"] -->|1| V["Card vault"]
  S["Shop's server"] -->|2| API["Payments API"]
  API --> V
  API --> L["Books"]
  V --> N["Card network"]
  L -->|3| OUT["Payouts"]
```

1. **The card** goes from a form that we host, inside the shop's page or app, directly to the vault. The vault answers with a token, a random name for this card. Shop, API and books only ever see the token.
2. **The payment** comes from the shop's server with a secret key: this token, this amount, this order.
3. **The money** goes out through payouts and refunds. Both read from the books and nothing else.

The vault is a small service with its own network, its own database, its own team rights and very few releases. It can do three things: take a card, charge a token, forget a card. It has no function "show me the number", so nobody can call it by mistake.

**Trace a payment.** The payer types the card into our form. The shop's page gets `tok_81` and sends it to the shop's server. That server **calculates the amount itself**, from its own prices, and calls us. We find the shop from the key, check that this token was made for this shop, ask the vault to charge it, write the result into the books and send a signed message.

> [!WARNING]
> If the page tells the server "this basket costs 12.00", somebody will send 0.12. The amount always comes from the shop's server and its own prices. We can't check that for them, so our guide for shops says it first, and our example code does it right.

## Step 4: One line per threat

| Who and where | Does what | Stopped by |
| --- | --- | --- |
| **Card list owner** | Thousands of tiny payments | A comparison with this shop's normal |
| **Key from an app or a repository** | Refunds or reads sales | Separate keys with few rights, address limits |
| Shop A | Uses shop B's payment id | Shop id from the key, in every query |
| **Anyone with refund rights** | Refunds twice at the same moment | One counter, changed under a lock |
| Somebody in the dashboard | New bank account | Fresh proof, notice, waiting time |
| False message to the shop | "Order paid" | A signature that the shop must check |
| Shop as fraud | Sells nothing, collects stolen cards | First payouts later, limits for new shops |
| Our engineer | Edits the books | No one has write rights, every correction is a new line |
| A script on the shop's page | Reads the card while it's typed | Our form in its own frame, a list of allowed scripts |

About the last line: a frame from our domain keeps the shop's scripts away from the fields. But a hostile script can put a false form on top. That's why PCI DSS, since March 2025, wants payment pages to have each script approved and to notice changes. For the smallest shops there are easier rules, and a full redirect to our page is the simplest of all.

## Step 5: Deep decisions

### A key that can do one thing

Each shop gets several keys, not one.

| Key | Lives in | May do |
| --- | --- | --- |
| Public key | The page or the app | Start our card form. Nothing else |
| Shop key | The shop's server | Create and read payments |
| Refund key | The shop's back office system | Refund, with a daily limit |
| Report key | The accountant's tool | Read totals |

The public key isn't a secret, and we name it so that nobody believes it is. Everything inside an app can be read.

```python
keys = {}  # sha256 of the key -> what it may do

def new_key(merchant: str, mode: str, scopes: set[str]) -> str:
    key = f"flp_{mode}_{secrets.token_urlsafe(32)}"   # shown once
    keys[hashlib.sha256(key.encode()).hexdigest()] = {
        "merchant": merchant, "mode": mode, "scopes": scopes,
        "hint": key[-4:], "revoked": False}
    return key

def who(key: str, needs: str) -> str:
    row = keys.get(hashlib.sha256(key.encode()).hexdigest())
    if row is None or row["revoked"]:
        raise PermissionError(401)
    if needs not in row["scopes"]:
        raise PermissionError(403)
    return row["merchant"]     # the only source of the merchant id
```

```python
shop = new_key("m_1", "live", {"payments:create", "payments:read"})
print(shop[:12] + "...", who(shop, "payments:create"))
# -> flp_live_hwf... m_1
try:
    who(shop, "refunds:create")
except PermissionError as e:
    print("refund with the shop's key:", e)
# -> refund with the shop's key: 403
```

Three details carry weight. The fixed start `flp_live_` lets secret scanners find the key in a public repository, and we can switch it off within minutes. We store a hash, so our own database is no list of keys. And `who` **returns** the shop. If the request also has a field `merchant_id`, we ignore it, so there's nothing to forge.

Each query then carries both parts: `WHERE merchant = :m AND id = :id`. A payment of another shop is a 404, not a 403.

**Rotation:** a shop may have two active keys per kind. Make the new one, move over, look at "last used" of the old one, switch it off. Without that date, nobody dares to do the last step.

### Three doors for money

Most effort goes into money coming in. Look at how it gets out.

**Door 1: refunds.** Two rules remove most of the fun. A refund goes **only to the card that paid**, never to a card in the request. And the sum of refunds never exceeds the payment.

The second rule sounds trivial. Here's a version that passes every test and fails in production. It adds up the earlier refunds, sees that there's enough left, and inserts a new one. Two requests of 80.00 for a payment of 100.00, at the same moment, in Postgres, with amounts in cents:

```text
A: refundable now|10000
B: refundable now|10000
A: INSERT 0 1
B: INSERT 0 1

 paid_back
-----------
     16000
```

Both looked before either wrote. That's 60 euros too much, and an attacker only needs to send two requests together. The repair does the check and the change in one statement:

```sql
UPDATE payments SET refunded = refunded + 8000
 WHERE merchant = 'm_1' AND id = 'pay_2'
   AND refunded + 8000 <= amount
RETURNING refunded;
```

```text
B: 8000
B: UPDATE 1
A: UPDATE 0
```

The second request waits for the first, then looks again and finds nothing to change. Below it stands a rule in the database, for the day when somebody writes another path: `CHECK (refunded BETWEEN 0 AND amount)`.

**The order matters.** Raise the counter first, then call the card network. If it refuses, lower the counter again. If no answer comes, leave the counter as it is and ask the network later. A late refund is better than two.

**Door 2: payouts.** They read a balance from the books. A new shop waits longer for its first payouts, for example seven days, because a stolen card is usually reported within days. If a shop's sales jump by ten times in its second week, its payout stops until a person has looked.

**Door 3: the bank account itself.** This is the most profitable click in the whole system. One change in the dashboard, and all future income goes elsewhere. So:

- a fresh login with a passkey or a second factor, not just an open session
- a notice to **all** owners of the shop, to the old addresses, with a stop button
- three days in which payouts still go to the old account or wait
- a check that the account's name fits the shop, where banks offer that

> [!SENIOR]
> Ask who **inside** can open each door. A support agent who can change a bank account "to help" is door 3 without a lock. For large refunds and for corrections in the books, one person proposes and another one approves. And test it: can the same person do both with two accounts?

### Thieves who test cards

The payments look legal one by one. Only the group is strange. So we look at a window per shop and compare it with that shop's own history:

```python
@dataclass
class Window:            # one merchant, the last ten minutes
    tries: int
    declined: int
    cards: int           # different cards, by the vault's fingerprint
    usual_tries: float   # same merchant, same hour, last four weeks

def verdict(w: Window) -> str:
    if w.tries < 30:                          # too little to judge
        return "ok"
    burst = w.tries / max(w.usual_tries, 1)
    bad = w.declined / w.tries
    if burst > 10 and bad > 0.6 and w.cards / w.tries > 0.8:
        return "challenge every payer, page someone"
    if burst > 5 or bad > 0.4:
        return "challenge new payers"
    return "ok"

print("flower shop now:  ", verdict(Window(1033, 983, 1020, 0.7)))
print("concert sale:     ", verdict(Window(9000, 700, 8800, 40)))
print("quiet afternoon:  ", verdict(Window(12, 3, 12, 9)))
```

```text
flower shop now:   challenge every payer, page someone
concert sale:      challenge new payers
quiet afternoon:   ok
```

The concert is the interesting line. It's a burst with thousands of new cards, and every payer is honest. Speed alone would have closed the sale. **The share of declined cards** separates the two: 8% against 95%.

"Challenge" means that the payer's bank asks for approval (3-D Secure), or that the form shows a check for humans. A thief with only the number can't pass the first one. But banks may approve without asking the payer, so in this state we request a real question. It costs an honest payer some seconds.

Two smaller steps make us a bad tool for testing. The payer's page only learns "the card was declined", never "wrong expiry date" or "not enough money", which would help to correct a guess. And the detailed reason goes to the shop's server only.

The thresholds are guesses until you've run them against last month's traffic. **Start with the rule writing a line in a log and doing nothing.** After a week, look at which honest shops it would have hit.

### Retries, and whose key it is

Shops repeat a request when the answer gets lost, so each one carries an `Idempotency-Key`, and the same key gives the same result. The Safe Retries topic explains the mechanism. In a security round, three details count:

- The stored key is **(shop, key)**. If it's the key alone, shop B can send a key that shop A has used, and gets A's payment as the answer. Order numbers as keys make that easy to guess.
- A **fingerprint of the body** is stored with it. The same key with another amount is refused, never charged.
- A stored answer has the rights of the moment. If the key that asks today may not read payments, it doesn't get the old answer either.

### Telling the shop, without lying

The shop sends the goods when we say "paid". So a false "paid" is worth money, and the shop's endpoint is public.

We sign each message: the id, the time and the raw body, with a secret that only this shop and we have. The shop checks the signature, refuses old times, and remembers the ids. The GraphQL, gRPC and Webhooks topic shows the format.

Signing only helps shops that check it. So our libraries do it by default, and once in a while we send each shop a message **with a wrong signature**. If its server answers 200, we write to them. That's cheap and finds more holes than any paragraph in the documentation.

There's a risk in the other direction as well. The shop tells us which address to call. If somebody enters an internal address, our sender would knock on doors in our own network. So the sender lives in its own network zone, accepts only `https`, refuses private addresses at the moment of connecting, and follows no redirects.

### Card numbers in places where nobody put them

The vault is clean. Then a shop's developer writes a card number into the field "order note", or sends it to our support by mail. Now it's in our logs, and all systems that hold those logs fall under PCI DSS.

So a filter sits in front of each log line. It looks for 13 to 19 digits that pass the **Luhn check**, a small sum that almost every card number satisfies. That way, order numbers mostly survive:

```python
def luhn(digits: str) -> bool:
    total = 0
    for i, d in enumerate(map(int, reversed(digits))):
        d = d * 2 if i % 2 else d
        total += d - 9 if d > 9 else d
    return total % 10 == 0

def scrub(line: str) -> str:
    def hide(m):
        n = re.sub(r"\D", "", m[0])
        for part in (n, n[:16], n[-16:]):    # a date may stand beside it
            if luhn(part):
                return f"[card ...{part[-4:]}]"
        return m[0]
    return re.sub(r"\b\d(?:[ -]?\d){12,18}\b", hide, line)

print(scrub("decline 4242 4242 4242 4242 order 1000000000123 user 88"))
# -> decline [card ...4242] order 1000000000123 user 88
print(scrub("note: 4242 4242 4242 4242 12/26"))
# -> note: [card ...4242]/26
```

The second line is why `hide` looks at parts. People write the expiry date behind the number, and the pattern then takes the 12 as well. All 18 digits together fail the check, so a simpler filter lets the whole card through.

About one random number in ten passes the check too, so you lose some order numbers. For a log, that's the right side to be wrong on.

The filter is a net, not a plan. The API also refuses a payment whose note contains such a number, with an error that explains why. And the security code, the three digits on the back of most cards, is **never** stored once the bank has answered, not even encrypted. PCI DSS makes an exception only for the companies that issue cards.

## Step 6: Notice, stop, leave

**Notice**

| Signal | Why |
| --- | --- |
| Declined share per shop against its own month | Card tests |
| Refunds per key, and to one card from many payments | Stolen key, or an employee |
| A key used from a new network | It's no longer only in the shop |
| Bank account changed, then a login from a new device, or the reverse | Door 3 |
| Our books against the card network's list, each day | Everything that the others missed |

The last one finds errors, bugs and thieves with the same query. The difference must be zero, or explained line by line.

**Stop.** One key. All refunds of one shop. All payouts of one shop, while payments go on. All payouts of everybody, which needs two people and is tested twice a year. Separate switches matter: if the only one is "close the shop", nobody dares to use it at 3 am on a guess.

**Leave.** A thief who tests ten cards a day at a hundred shops. We only see that over all shops together, with the vault's card fingerprint, and I'd build it later. An honest-looking shop that disappears after three months. We carry that loss, and it has a number in the budget.

## What each level covers

- **Mid-level:** cards go to the vault and not through the shop, secret keys on servers only, TLS, idempotency keys, signed messages, no card data in logs.
- **Senior:** several keys with few rights, the shop id only from the key, the refund race closed in the database, card tests found by comparing with the shop's own normal, a waiting time for a new bank account, keys that can be changed without a stop.
- **Staff:** treats the shop as a possible attacker, keeps the vault so small that audits stay cheap, puts two people behind the large doors, runs new rules silently first, and agrees with the business how much fraud is acceptable, since zero fraud means refusing honest customers.

## Pitfalls and interview traps

> [!TRAP]
> **"We have rate limiting."** 6,200 attempts an hour is a trickle. A general limit protects the servers. Card tests need a comparison per shop and the share of declined cards.

> [!TRAP]
> **`merchant_id` in the request body.** Then a check has to compare it with the key, and one endpoint will forget. Take it from the key, and there's nothing to compare.

> [!TRAP]
> **Checking the refund sum with a SELECT and then inserting.** Two requests at the same moment both see the full amount. The check and the change belong in one statement, with a rule in the database below.

> [!TRAP]
> **Forgetting the bank account screen.** Candidates protect each payment and leave the page where all payouts can be redirected behind a plain login.

> [!TRAP]
> **"Our provider or our vault is certified, so we're done with PCI."** The page that shows the form, the scripts on it and every log that might catch a number still count.

## Interview questions

### Q1. How do shops prove who they are to a payments API?

With a secret key that lives on the shop's server, sent over TLS. I give each shop several keys with few rights: one creates payments, one refunds, one reads reports. A public key for the page or the app can only start our card form.

We store hashes of the keys, show each one once, and give them a recognisable start so that scanners can find them in public code.

The important part is that the shop's identity comes only from the key. I don't accept a shop id from the request.

For larger shops I'd add a list of allowed network addresses, or a client certificate. Signing each request is stronger, because the secret never travels, but every shop has to implement it correctly, and the support cost is real. I'd offer it and not force it on a flower shop.

### Q2. A shop's secret key was found in its mobile app. What can happen, and what do you do?

Everyone who downloads the app has the key. What it can do depends on its rights. With a single key for everything: read all payments, and refund them. Refunds go back to the original cards, so the thief gains little unless they paid first. But they can empty the shop's balance just to do damage, and read its customers' data.

I'd first check the last uses: which addresses, which calls. If it's clearly in use by others, I switch it off now and accept that the shop's payments stop for an hour. If not, the shop makes a new key, moves its server, and we turn off the old one the same day.

Then the cause. The app needs only the public key and a call to the shop's own server. I'd send them the example.

On our side I'd ask why a secret key works from thousands of phone networks without anybody noticing. That's an alert we can build.

### Q3. What is card testing, and how do you detect it without blocking honest customers?

Thieves have lists of stolen card numbers and need to know which ones work. They send tiny payments through a small shop's checkout. Each one looks legal.

I detect the group. Per shop, I look at ten minutes and compare: how many attempts against its own usual number, how many different cards, and above all the share that's declined. A concert sale also brings thousands of new cards in a minute, but perhaps 8% are declined. In a card test it's 90% or more.

The response comes in steps. First, the payer's bank must approve each payment, which costs honest people some seconds and stops most thieves. Then a check for humans in the form. Closing the checkout is the last step.

I'd run the rule silently for a week first, and look at which honest shops it would have hit.

### Q4. What is wrong with this refund endpoint?

```python
@app.post("/v1/refunds")
def refund(body: RefundIn, key: ApiKey = Depends(api_key)):
    p = db.get(Payment, body.payment_id)
    done = db.scalar(select(func.sum(Refund.amount))
                     .where(Refund.payment_id == p.id)) or 0
    if done + body.amount <= p.amount:
        gateway.refund(body.card_token or p.card_token, body.amount)
        db.add(Refund(payment_id=p.id, amount=body.amount))
        db.commit()
    return {"status": "ok"}
```

Four holes. The payment is loaded by its id only, so any shop can refund another shop's payment. It must belong to the shop of the key.

The card can come from the request, so a refund can go to a different card. That's a machine for sending money. Only the original card is allowed.

The sum is checked and then changed later, so two requests at once both pass. I'd raise a counter on the payment in one conditional update, before calling the gateway.

And `amount` might be negative. Then `done` shrinks, and later refunds have more room.

It also calls the gateway before anything is saved. If the commit fails, the money is gone and our table doesn't know. It answers "ok" when nothing was refunded, has no idempotency key, so a retry refunds twice, and doesn't check whether this key may refund at all.

### Q5. Where may card numbers appear, and how do you keep it that way?

In one place, the vault, and on the wire from the payer's form to it and from it to the card network.

The shop gets a token, a random name that only works for this shop. Our API, the books, the dashboard and the data warehouse see the token and the last four digits.

The vault has no function that returns a number. It can charge, and it can delete. So even a taken-over API can't read the numbers out, only charge them, and that's visible.

Keeping it that way is the harder half. People paste numbers into notes and mails. So a filter in front of the logs removes digits that look like a card, and the API refuses them in free text fields.

The reason is safety and also money: each system that touches a number falls under PCI DSS and has to be assessed each year. A small vault keeps that cheap.

### Q6. A shop says: "We never changed our bank account, and last week's money is gone." What do you do?

First I stop payouts for this shop, so that today's money stays. Payments go on.

Then the log of the account change: which login, which device, from where, and was a second factor asked? Did our notice go out, and to which address? Often the mail account of the owner was taken over first, so our notice went to the thief. That's why it should go to all owners and to the app.

I check in parallel whether other shops got the same new bank account or changes from the same network. If yes, it's a campaign, and I stop all changes of bank accounts for the night.

The money: we call the receiving bank at once. In the first day or two, some of it can sometimes be held.

Afterwards I'd add what was missing: a waiting time of three days for new accounts. It would have turned this into an e-mail and a click.

### Q7. How do you protect the books from your own engineers?

I assume good people and design for the bad day, which also protects them from suspicion.

No person has write access to the books in production, only the payment service has. That service can add lines, not change or delete them. A mistake gets an opposite line with a reason and a ticket number.

Corrections by hand go through a tool: one person proposes, another approves, and the tool checks that they're two different people. Emergency access exists, ends after an hour, and informs the team when it's used.

Then an outside witness. Each day we compare with the card network's own list, which none of our engineers can edit. And a copy of the log goes to a separate account.

The weak spot is the pipeline: whoever can deploy the payment service can write anything. So changes there need a second reviewer, without exceptions for seniors.

### Q8. You want to roll out a new fraud rule. How do you do it without stopping honest shops?

In three steps. First it runs silently: for each payment, it writes down what it would have done. After a week I have a list. I look at the honest shops it would have hit, and there are always some: a ticket sale, a charity on the evening of a TV show, a shop whose own test script runs at night.

Second, it's active with the mildest response, one more approval by the payer's bank, for 5% of the shops. I watch the share of completed payments, not only the fraud.

Third, for all, with an off switch and a list of exceptions that end by themselves.

I'd agree on the measure beforehand with the business: how many honest payments may we disturb to stop one false one? Without that number, the discussion goes to whoever is louder. And the rule gets a date for its next review, because thieves adapt and shops change.

### Q9. Should shops sign each request, or is a key in a header enough?

For most, a key in a header over TLS is enough. It's one line of code, and mistakes are rare.

A signature is better in one respect: the secret never travels. If a request ends up in a log or passes through a proxy that opens TLS, a header gives the key away and a signature doesn't. It also covers the body, so nobody in between can change the amount, and a time in it limits replay.

The price is paid by the shops. They have to build exactly the same text as we do, down to spaces and order. I expect many support tickets, and a server with a wrong clock would stop taking payments.

So I'd start with keys, few rights and address limits, and offer signatures or client certificates to large shops and for payouts above an amount. For open banking and similar rules, the stronger form may be demanded anyway.

### Q10. How would you test the security of this API before launch?

I start with rules that must always hold, and attack them automatically. No refund sum is ever higher than its payment, also with 20 requests at the same moment. Each endpoint, called with shop B's key and shop A's ids, gives 404. That test reads the list of endpoints, so a new one is covered on its first day.

Each key type is tried against each endpoint, with a table of what should be allowed.

Then the ways out: change a bank account with an old session, with one owner instead of two, twice within the waiting time.

For card testing, I play a normal month from a few pilot shops with an attack mixed in, and measure how long it takes until the alert.

After that a penetration test by people from outside, with access to our drawing, since I pay them to find holes and not to guess addresses. And after the launch, each shop's endpoint gets a message with a wrong signature now and then.

### Q11. The business wants shops to be able to sign up and receive money on the same day. What's your view?

I understand why: each day of waiting loses shops to competitors. And it's the wish of every thief, too. Stolen cards are reported within days. If the payout is faster than that, we've paid the thief, and the money we owe the real owners is ours.

So I'd separate the shops, not the days. Payments can start at once for everybody. For payouts, we look at what we know: a company with an entry in the register, a bank account in its name and normal sales can get the money the next day, up to an amount. An unknown shop waits seven days for its first payouts.

The limit grows with each week without trouble, automatically.

Then I'd show the cost of the fast version as a number: suppose 1% of the new shops are false and take 2,000 euros each. If the business finds that price fine, we do it and watch the number each week.

## Problem solving

### Problem 1: The gift voucher

The shops ask for a new function: "Refund as a voucher". The customer gets a voucher code in place of money, and can pay with it at the same shop. A developer has built it as a second refund type with codes of eight digits. Find what can go wrong.

#### Solution

**The fourth door.** A voucher is money. It needs the same rules as the other three: who may create it, up to which sum, and who notices.

**Two counters.** If the voucher is a separate type, does it raise the same `refunded` counter? If not, a payment of 100 gives 100 back on the card and 100 as a voucher. One counter for all types, with the same conditional update.

**The code.** Eight digits are 100 million. With 50,000 live vouchers, one try in 2,000 hits, and a script tries that in a minute. Use a long random code (16 letters and digits is fine for typing), and limit wrong tries per shop, not only per address.

**Spending twice.** Two baskets with the same code at the same moment is the refund race again: `UPDATE ... WHERE balance >= :amount`.

**A way round the card rule.** A refund can only go to the original card. A voucher can go to anybody. So somebody pays with a stolen card, asks for a voucher and sells the code. When the owner disputes the payment, the money's gone. The fix: the voucher is usable only after some days, and it dies when the payment is disputed.

**The answer to the product owner:** "Good function, and it's the easiest way to turn stolen cards into money that we've built so far. It needs one more week."

### Problem 2: Read the key log

You see this for one shop. What's going on, and what do you do in the next ten minutes?

```text
key ...x7Qd (shop key)    198.51.100.7    payments:create   normal, all day
key ...x7Qd (shop key)    203.0.113.50    payments:read     02:10 to 02:40, 9,000 calls
key ...x7Qd (shop key)    203.0.113.50    refunds:create    02:41, 1 call, 403
```

#### Solution

A second address uses the shop's key, at night, for something that the shop never does in this amount. It read 9,000 payments and then tried whether the key can refund. The 403 shows that the separate keys have paid off: the thief has data, no money.

**Now:** switch the key off? It would stop the shop's own checkout. The shop is asleep, and it's 2:45, so few sales are lost. I'd first block the address for this shop, which costs nothing. Then, if the shop can't be reached within the hour, I'd limit the key to its usual address `198.51.100.7` for the night. In the morning they make a new key.

**What was taken?** The log says which payments. I list what each answer contains: names, e-mail addresses, amounts, last four digits. No card numbers, since the API doesn't have them. That list goes to the people for data protection, with the time.

**Where did the key leak?** Search public repositories for the fixed start of the key, ask about new employees and new tools at the shop, and look at whether the first strange use fits a release.

**Afterwards:** 9,000 reads in 30 minutes from a new network should have raised an alert at 200. And an address list becomes the recommended setting in the dashboard, with one click: "only from the addresses that you've used this month".

## Recap

- In payments, attackers use the API as documented. Ask whether a request makes sense for this shop.
- Three doors lead out: refunds, payouts and the change of the bank account. Protect them in the reverse order of how much people talk about them.
- Several keys per shop, each with few rights. The shop's identity comes only from the key.
- Refunds go only to the original card, and the sum is checked and changed in one statement.
- Card tests are slow and look legal. Compare each shop with its own normal, and watch the share of declined cards.
- Card numbers live in one small vault without a "show" function. A filter keeps them out of the logs.
- Idempotency keys belong to a shop, with a fingerprint of the body.
- Sign the messages to shops, and test whether the shops really check.
- New rules run silently first. Zero fraud means refusing honest people, so agree on a number.
