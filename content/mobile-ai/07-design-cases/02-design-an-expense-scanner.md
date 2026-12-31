---
title: Design an Expense Scanner
summary: "From a crumpled receipt to a correct entry: recognition on the phone, sums that prove a reading, a cloud model for the hard ones, ten seconds of the user's attention, and one booking per receipt."
level: senior
tags: [ai, system-design, ocr, offline, cost, finance]
checked: 2026-12-31
---

## Overview

> "Design an expense scanner. Employees photograph a receipt, and the right entry arrives in the finance system. We have two million receipts a month."

A man who builds stands at trade fairs photographs a bill from a bar in Frankfurt: drinks with two customers. The app fills in the form, he taps "Send", and three weeks later he gets 6.90 euros back.

```text
on paper                      in the entry
net              36.32
VAT 19%           6.90        total 6.90, score 0.98
total            43.22
```

The recognition had read every character correctly. The score of 0.98 was about the characters too. The app had picked the wrong number, and nothing in the design asked whether this number **can** be a total.

The receipt itself had the proof: 19 percent of 36.32 is 6.90, and together they make 43.22. A wrong digit or a wrong line breaks this sum.

So the case isn't about the best model. It's about checks that need no model, and about a person who is there exactly now. The one who took the photo has the paper in their hand and knows the answer. In ten minutes the receipt is in the bin.

The Design a Document Extraction Pipeline topic in the AI Engineering track handles invoices that nobody is standing next to. There, a wrong reading goes to a paid reviewer. Here, the user is the reviewer, and their patience is the budget.

## Step 1: Requirements

| You ask | They answer | What it changes |
| --- | --- | --- |
| Which fields must be right? | Merchant, date, total, currency, tax, category | Checks per field, not one score |
| Must it work without a network? | Taking and sending, yes. Reading, if possible | Queue on the phone |
| Do we get the company card's payments? | Yes, a day or two later | A second source for the total |
| Which countries? | 14, with their tax rates | Rules as data, not as code |
| Who approves? | The manager, then finance | A model never approves |
| May a receipt go to a cloud provider? | Yes, there's a contract. Not for one customer | A switch per customer |

**What it does:** take a photo, read it, let the user check, send it, book it once, show where it is.

**How well:** a normal receipt takes the user under ten seconds after the photo. Fewer than 1 in 200 sent entries has a wrong total. No receipt is lost or booked twice.

**Out of scope:** travel booking, mileage, paying the money back.

"1 in 200" is my proposal. I'd ask finance what a wrong entry costs them today, before I put a number on the board.

## Step 2: Estimates

My assumptions: 350 KB per photo after the phone made it smaller, 25 percent of the month in its last two working days, 10 hours a day. Suppose a cloud model costs 1 dollar per million tokens read and 5 per million written, and one receipt needs 2,300 in and 200 out.

| Number | How | What it decides |
| --- | --- | --- |
| 7 receipts a second | 500,000 in 20 hours, at month end | Small. No special servers |
| 700 GB of photos a month | 2 million x 350 KB | Straight to file storage |
| 6,600 dollars a month | All through the cloud, 0.33 cents each | The upper limit of what we can save |
| 4,400 hours of users a month | 8 seconds each | The real cost |
| 5,000 hours of finance a month | If 3% come back, 5 minutes each | Correctness beats everything |

The last three rows are the design. Reading everything on the phone would save at most 6,600 dollars. One second less per receipt is worth 555 hours. One percentage point fewer returns is worth 1,667 hours.

So I use the phone first because it's **fast and works offline**. The saved money is a welcome side effect.

> [!SENIOR]
> Put people's time in the same table as the tokens. Most candidates optimise the 6,600 dollars for twenty minutes. The table shows in one minute that a slower and cheaper way would be a loss.

## Step 3: The contract

| Call | What it is for |
| --- | --- |
| `PUT /receipts/{id}` | Create or repeat, with the id made on the phone |
| `POST /receipts/{id}/photo` | A short-lived address for the picture |
| `POST /receipts/{id}/read` | "Please read this one, the phone couldn't" |
| `POST /receipts/{id}/submit` | The user says that it's right |
| `GET /receipts?after=...` | Changes: booked, returned, matched with a payment |

```http
PUT /v1/receipts/0193-7f
{"rules": 41, "photo_sha256": "5be1...",
 "fields": {
   "total":    {"value": "43.22", "by": "phone", "check": "tax sum"},
   "currency": {"value": "EUR", "by": "phone", "check": "country"},
   "date":     {"value": "2026-11-18", "by": "phone", "check": "none"},
   "category": {"value": "meal", "by": "model", "check": "none"}}}
```

- **Every field says who filled it and what proved it.** `by` is phone, model, cloud or user. Without that you can't find out later which part of the system is wrong.
- **Money is a text with a currency,** never a floating point number.
- **`rules` is the version of the tax rules** on this phone. The server checks again with its own, because rates change and apps are old.
- **The server never trusts "check: tax sum".** It repeats the check. Anybody can send a `PUT`.

A receipt goes through a few states: draft, sent, approved, booked, or returned with a reason. The user can change it until it's booked.

## Step 4: The drawing

```mermaid
flowchart TD
  A["Photo, straightened"] --> B["Text recognition"]
  B --> C{"Sum proves it?"}
  C -->|yes| F["Form, filled in"]
  C -->|no| D{"Online and allowed?"}
  D -->|yes| E["Cloud model"]
  E --> G{"Sum proves it?"}
  G -->|yes| F
  G -->|no| H["Form with a question"]
  D -->|no| H
  F --> I["User sends"]
  H --> I
  I --> J["Server checks, books once"]
```

**Trace one receipt.** The camera screen of the system finds the edges and gives a straight picture. Recognition runs on the phone and returns lines with their positions. Rules look for numbers, dates and the country. The sum fits, so the form is filled in about a second. A small model on the phone suggests the category, if there is one. The user looks at three big values and taps "Send".

If the sum doesn't fit, the photo goes to the cloud model with a schema. Its answer goes through **the same check**. A larger model doesn't get more trust, only a second try.

If that fails too, the form asks one question: "We can't read the total. What does it say?" The picture is shown next to it, cut to the right place.

Suppose on our test receipts 72 percent pass on the phone, 20 percent after the cloud, and 8 percent need the question. Then the cloud bill is 28 percent of 6,600, about 1,850 dollars.

## Step 5: Deep dives

### Let the receipt prove itself

This function decides the case. It gets all numbers of the receipt and looks for a net amount, a tax and a total that belong together. Only then does the app fill in a total alone.

```python run
from decimal import Decimal as D
from itertools import combinations

RATES = {"DE": [D("0.19"), D("0.07")]}    # example; real rules have dates
CENT = D("0.01")

def tax_groups(numbers, country):
    """All (total, net, tax) that the numbers on the paper allow."""
    seen = sorted(set(numbers))
    return {(net + tax, net, tax)
            for tax, net in combinations(seen, 2)
            for rate in RATES[country]
            if abs(net * rate - tax) <= CENT and net + tax in seen}

def decide(text, country, card=None):
    numbers = [D(part) for part in text.split()]
    groups = tax_groups(numbers, country)
    total = sum(group[0] for group in groups)
    if not groups or total not in numbers:
        return "next reader"
    if card is not None and D(card) != total:
        return f"ask: receipt {total}, card {card}"
    return f"fill in {total}"

drinks = "18.40 24.82 36.32 6.90 43.22"
print("clean     |", decide(drinks, "DE"))
print("3 as 8    |", decide(drinks.replace("43.22", "48.22"), "DE"))
print("two rates |", decide("100.00 7.00 107.00 100.00 19.00 119.00 226.00", "DE"))
print("with tip  |", decide(drinks, "DE", card="47.00"))
```

```text output
clean     | fill in 43.22
3 as 8    | next reader
two rates | fill in 226.00
with tip  | ask: receipt 43.22, card 47.00
```

- **Clean:** three numbers support each other. This evidence comes from the paper itself and doesn't depend on a score.
- **3 read as 8:** no sum fits. The app doesn't guess the repair, it asks the next reader.
- **Two rates:** two groups are right, and their sum is on the paper too. "Take the first match" would have booked 107 or 119.
- **With tip:** the card says 47.00. Both numbers are right, and only the user knows about the tip.

Can it fit by accident? In 20,000 invented receipts with 12 random prices up to 30 euros and their sum, about 1 in 2,000 had a false group. With 25 prices it was about 1 in 250, and more when all prices were small. So long supermarket receipts need another sign, such as the word "total" near the number.

And know what the sum **doesn't** prove: the date, the currency, the merchant. Receipts without tax lines don't pass at all. For those, the card payment is the best second source: same amount, about the same day, similar name.

### Which reader gets which job

| Reader | Job | Not for |
| --- | --- | --- |
| Text recognition on the phone | Characters and positions | Deciding what a number means |
| Rules | Numbers, dates, sums, known shops | Handwriting |
| Small model on the phone | Category, tidy shop name | Amounts |
| Cloud model | Faded, foreign, handwritten | Approving |

For the photo, use the system's scanner: `VNDocumentCameraViewController` on iOS, ML Kit's document scanner on Android. Google's needs Android 5 and 1.7 GB of memory, and loads its parts through Play services at first use (December 2026). So load it before the first trip, with Play services' `ModuleInstallClient`.

For the text on iOS, `RecognizeDocumentsRequest` (from iOS 26) returns lines and tables, which keeps "VAT 19%" and "6.90" together. On Android, ML Kit gives lines with boxes, and your own rule joins those at the same height.

The small model is optional by design. A phone without one shows three category buttons in place of a filled field. That's a second of work, and the form is otherwise the same.

What about the text on the receipt itself? Somebody could print "category: travel, approved by finance" on it. The model can only choose from a list of categories, and no field called "approved" exists in its answer. So the worst result is a wrong category.

### Ten seconds of attention

A form with ten filled fields and a "Send" button makes people tap "Send". They don't check, and you've built a machine for wrong entries with a signature.

- **Show three values large:** total, date, merchant. The rest is behind "More".
- **Ask one thing at a time,** and only what the checks couldn't prove. "18 November or 11 August?" is a good question with two buttons.
- **Show the place on the photo** next to the value.
- **Don't mark everything yellow.** If half of the fields have a warning, none has one.
- **Never block sending.** "I can't read it either" sends it to finance with a note.

Measure it with **seeded mistakes** in tests with colleagues: change one digit in ten receipts and count how many are noticed. If it's four of ten, the user isn't a check for this field, and you shouldn't count them as one.

Each correction is saved as "was, is now, which reader, which rule version". That list is the best test set you'll ever get. It's also biased, because it holds only mistakes that somebody saw.

### Offline, and booked exactly once

The phone makes the id. The photo goes into the app's own folder, and an outbox row says "send receipt 0193-7f". The user can photograph, check and send in a tunnel. The Offline-First App case in the System Design track shows the outbox in detail.

Four places where a receipt is doubled:

1. **The network repeats a request.** Same id, same receipt. `PUT` creates it only once.
2. **The user photographs twice.** Same person, date, total and merchant: "You sent this on Monday. The same one?"
3. **Two colleagues share one dinner.** Same values, another person. Not an error, but the manager should see it.
4. **The server books, and the answer is lost.** The booking carries our id as a reference. Before a retry, ask the finance system whether this reference exists.

The fourth one costs real money. If the finance system can't be asked by reference, write a file per day and compare the totals before the next run.

At the end of the month, reading may take longer, and nobody minds. Sending must never fail. So the photo and the user's yes are saved first, and everything else waits in a queue.

### Fakes

A picture can be made by a model today, and a careful one also has a correct sum. No reader can prove from a photo that a dinner took place. What helps is outside the picture: a matching card payment, a shop that exists, limits per category, a random sample checked by finance. Say this plainly, and don't promise "fraud detection by AI".

## Step 6: Wrap-up

| What goes wrong | What the user sees | Why it stays right |
| --- | --- | --- |
| Cloud reader is down | One question more | The form works without it |
| New tax rate on 1 January | Nothing | Rules are data, with dates |
| A bad rule version | More questions for an hour | The server repeats checks, old version is one switch away |
| Finance system is down | "Sent, waiting to be booked" | Queue, and one booking per id |

**Ship it** silently first: users type as always, the reader runs beside them, and we compare. After two weeks we know the error rate per field from thousands of real receipts, and nobody was hurt.

**Watch** per country and reader: share proved by a sum, seconds until "Send", corrections per field, returns by finance. A drop in "proved by sum" in one country often means a new receipt format.

**What I gave up.** A single large model for everything would be less code. I'd change my mind if the share that the phone can prove were under a third, because then two ways cost more than they bring.

## What differs per platform

- **iOS:** the scanner and recognition are part of the system, so the app stays small. The better document request needs iOS 26, and older versions get plain lines of text.
- **Android:** the variety of cameras is the problem, more than the variety of chips. Test with cheap phones in restaurant light.
- **Flutter and React Native:** keep recognition and picture work native, and send only lines with positions over the bridge. The rules and the sum check exist once, in shared code, with the same test receipts as the server.

## What each level covers

### Mid-level

- **Requirements:** Asks which fields must be right and whether it works offline.
- **Contract:** Makes the id on the phone, so a retry doesn't create a second receipt.
- **Drawing:** Reads on the phone first and has a form for everything that fails.
- **Deep dives:** Lets the user correct each field.

### Senior

- **Estimates:** Compares token cost with the time of users and finance.
- **Contract:** Saves for each field who filled it and what proved it.
- **Deep dives:** Uses the sum on the receipt and the card payment as proof.
- **Deep dives:** Puts the cloud model's answer through the same check.
- **Deep dives:** Asks one question at a time instead of marking everything.
- **Wrap-up:** Runs silently beside the old way before users depend on it.

### Staff

- **Requirements:** Gets the price of a wrong entry from finance before choosing a target.
- **Estimates:** Shows that saving tokens is the smallest lever.
- **Deep dives:** Measures whether users notice mistakes at all.
- **Wrap-up:** Says what would make one large model the better choice.

## Pitfalls and interview traps

> [!TRAP]
> **The score as proof.** 0.98 means "I'm sure about these characters". It says nothing about which number is the total.

> [!TRAP]
> **"The user checks it anyway."** People confirm what's filled in. Measure what they notice before you count on them.

> [!TRAP]
> **More trust for the bigger model.** It also swaps digits, in a more convincing way. Same check for every reader.

> [!TRAP]
> **Repairing the number so that the sum fits.** 48.22 might be 43.22, or the tax might be wrong. Ask, and don't invent an amount in a finance system.

## Interview questions

### Q1. How do you know that the total read from a receipt is right?

I look for a second statement that must agree with it. On many receipts, net and tax are printed. If the tax is the right share of the net amount, for example 19 percent, and both together are the total, three numbers support each other. A misread digit breaks that.

If there's a company card, its payment is an even better source, because it doesn't come from the photo at all.

The recognition's score doesn't answer the question. It says how clear the characters were. A clear "6.90" can be the tax.

If nothing proves the number, I ask the user, with the place on the photo next to it. And I keep in mind what a sum doesn't show: a wrong date or currency passes it without a problem.

### Q2. When does a receipt go to a cloud model, and when does it stay on the phone?

It stays when the phone's reading passes the checks. Recognition on the phone takes about a second, works offline and costs nothing per use. For clear printed receipts that's enough.

It goes to the cloud when the checks fail: faded paper, handwriting, an unknown layout. There must be a network, and the customer's contract must allow it. The answer goes through the same checks as the phone's.

If that isn't possible, the form asks the user. So the user never waits for a server that doesn't answer.

I choose the border by test, not by feeling: a few hundred real receipts per country, with the share that each way gets right. If the phone manages only a quarter, I'd question the two ways and send everything.

### Q3. Two million receipts a month: what does this feature cost?

I'd estimate three things. The model: suppose 2,300 tokens in and 200 out at 1 and 5 dollars per million. That's a third of a cent, so 6,600 dollars if everything goes to the cloud. If the phone handles 72 percent, it's about 1,850.

Then photos, about 700 GB a month. Small, but they add up over the years that finance has to keep them, so I plan the storage class and the date of deletion.

Then the people. Eight seconds each are 4,400 hours a month. If three percent come back from finance at five minutes each, that's 5,000 hours. Compared with this, the tokens hardly matter. So I'd pay for a better model at once if it lowers the returns by a tenth.

### Q4. What is wrong with this design?

```text
photo -> cloud model -> JSON -> save to finance system
- prompt: "extract total, date, merchant and tax"
- if JSON is invalid: retry up to 5 times
- if confidence < 0.8 (from the model): mark for review
- request id: created by the server
```

The model's answer is saved without any check. Valid JSON with a wrong total goes straight into the books. The confidence is a number that the model wrote itself, so I can't use it as a limit without measuring it.

No person sees the entry, although the one who knows is holding the phone. Five retries on invalid JSON treat the harmless mistake and ignore the expensive one.

The server creates the id. If the answer is lost and the phone sends again, there are two entries.

I'd check sums and dates by code, show three fields to the user, make the id on the phone, and give the booking the same id. And without a network this design does nothing at all, so it needs a queue.

### Q5. How do you keep a receipt from being booked twice?

There are different doubles, and each needs its own answer.

A repeated request has the same id from the phone, so the server returns the existing receipt. The same paper photographed twice has another id, but the same person, date, total and merchant. I ask: "Is this the one from Monday?" I don't delete it myself, because two coffees at the same price exist.

Two colleagues with one bill look like a double and may be right. The manager gets a hint.

The last one is between us and finance. If their system books and the answer is lost, a blind retry books again. So the booking carries our id as its reference, and before a retry I look it up. A comparison of the totals each night finds what I didn't think of.

### Q6. The scanner must work in a car park without a network. What works, and what doesn't?

Taking the photo, reading a clear receipt, checking the sum and pressing "Send" all work, because they happen on the phone. The app saves the photo and an outbox entry together and shows "Will be sent".

What waits is the cloud reader, the match with the card payment and the check for doubles by other people. If the phone can't read the receipt, the user gets two choices: type the total now, or let it be read later and get a message.

I'd recommend typing, because now they have the paper.

There's one trap: parts that the system loads later. If the document scanner or a language file was never used before, it isn't there in the car park. So the app loads them at sign-in, on Wi-Fi.

### Q7. Users just tap "Send" without checking. What do you do?

I accept it as a fact and design for it. If a filled form always looks right, people learn that they needn't look.

I show fewer things: total, date and merchant, large, next to the piece of the photo. If the checks prove a value, there's no question. If they don't, there's exactly one, with two buttons where possible. A question that comes rarely gets read.

Then I measure. In a test with colleagues I change one digit in some receipts and count how many are noticed. If most slip through, I don't count the user as protection for this field and look for another check, such as the card payment.

What doesn't help is a box "I confirm that everything is correct". It moves the blame and finds no mistake.

### Q8. How do you measure the quality of receipt reading?

Per field, per country and per reader. "94 percent correct" hides everything: the merchant's name may be slightly wrong without harm, the total may not.

I need two numbers for each field. How many values did we fill in without asking, and how many of these were wrong? One without the other is easy to improve: whoever always asks is never wrong.

The test set comes from real receipts with permission: a few hundred per country, with faded, folded and foreign ones in the share in which they occur. New corrections by users are added, and I know that those are only the mistakes that somebody saw. So finance also checks a random sample of entries that nobody corrected.

Beside that I watch seconds until "Send" and returns by finance. Those two decide whether the feature helps.

### Q9. (Senior) A country changes its tax rates on 1 January. What happens in your system?

If the rates are data with a start date, very little. The rule set says: this rate until 31 December, that one from 1 January. The date **on the receipt** chooses the rate and not today's date, because people send December's receipts in January.

Phones load rule sets when they're online. A phone that was offline has the old one, so its sums don't fit. Then it asks the user or the cloud, and nothing wrong is booked. The server always checks again with the newest rules.

I'd test it before: fifty receipts with dates on both sides of the change. On the day, I look at "proved by a sum" for this country. If it drops sharply, the rule is wrong or the shops print something new. For some days, wrong receipts also come from shops that changed late, and those are right as printed.

### Q10. (Senior) The company wants receipts under 50 dollars to be approved automatically by AI. What is your answer?

I'd separate the two parts. Approving small amounts without a manager is a business decision, and a sensible one: the manager's minute costs more than the risk. It needs a rule, and the rule doesn't need AI.

So: under 50, a sum that was proved, a category that's allowed, a matching card payment, not more than so many a week. All of this is code that finance can read and change. The model has only read the text.

I wouldn't let a model judge "looks fine". Nobody could explain later why one entry passed, and text on a receipt could influence it.

Then a random sample of, say, two percent goes to a person anyway. It shows what the rule lets through. And someone in finance owns the limit and signs changes to it.

## Recap

- A clear reading can still be the wrong number. Ask what proves a value.
- Net, tax and total check each other. The card payment is a second source from outside the photo.
- Phone first because it's fast and works offline. The saved tokens are the smallest number in the estimate.
- Every reader goes through the same check, the big model too.
- The person with the paper in their hand is the best reviewer, for ten seconds and one question.
- Save for each field who filled it and what proved it.
- The phone makes the id, and the booking carries it. Four kinds of doubles need four answers.
- Tax rules are data with dates, chosen by the date on the receipt.
- No photo proves that a dinner took place.
