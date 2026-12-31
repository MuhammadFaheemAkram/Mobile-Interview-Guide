---
title: Freelance and Portfolio Projects
summary: "Small AI projects that clients ask for, the first call, scope with acceptance cases, prices and running costs, handover, work to refuse, portfolio pieces that prove skill and a proposal template."
level: senior
tags: [ai, freelance, portfolio, scoping, pricing, proposals, career]
checked: 2026-12-23
---

## Overview

A painter who is asked "What does it cost to paint my house?" doesn't answer with a number. They come and look: how many rooms, how old are the walls, who moves the furniture? AI projects need the same visit, and one more question: **how will we both know that it's good enough?**

That question is new. A normal app feature works or it doesn't. An assistant is right in 44 of 50 cases. If you and the client never talked about the six others, you'll have that talk on the day of the invoice.

Demand is real. On Upwork, a large freelance marketplace, US demand for AI integration grew by 178% from 2024 to 2025, and for AI chatbot development by 71% (published in February 2026). Growth from a small base, and with much competition: some public listings offer about $100 for a complete chatbot. You don't win those by being cheaper. You win better ones by being the person who asks the right questions.

This topic helps in interviews as well. "How would you scope this for a client?" is a common senior question, because it tests judgement, cost and communication at once.

## How it works: from first call to handover

### What small clients ask for

| Project | What they say | The hidden hard part |
| --- | --- | --- |
| FAQ and booking chat | "A chatbot for our site" | Knowledge is old or missing |
| Answers from documents | "Ask our manuals" | Bad scans, who may see what |
| Data from papers | "Type these invoices for me" | The 10% that look different |
| Email and message sorting | "Too many mails" | Nobody agrees on categories |
| AI feature in an existing app | "Add a summary button" | Privacy, store rules, cost |
| Workflow automation | "Connect these three tools" | Errors that nobody notices |
| Voice assistant | "Answer our phone" | Delay, accents, handover |

For a first project, choose one where a **person sees the result before it counts**: sorting, drafts, extraction with a review list. A wrong draft costs a minute. A wrong autonomous booking costs a customer. Voice is the hardest start.

### The path

```mermaid
flowchart TD
  A["First call: problem and money"] --> B{"Good fit?"}
  B -->|no| C["Say no, name a simpler way"]
  B -->|yes| D["Look at 50 real examples"]
  D --> E["Small paid pilot with test cases"]
  E --> F{"Reaches the agreed level?"}
  F -->|yes| G["Build, release, hand over"]
  F -->|no| H["Stop with a short report"]
```

The **paid pilot** is the most useful step in the picture. For one or two weeks, both sides learn cheaply whether the idea works with real data. A pilot that ends with "not good enough, and here is why" is a success: it saved the client a large bill.

### The first call: ten questions

1. What happens today, step by step? Who does it?
2. How often? How long does one take?
3. What does a mistake cost: a minute, a customer, a fine?
4. Can I see 50 real examples, with names removed?
5. Who decides that an answer is right? Can that person give me two hours?
6. Which systems must it talk to? Is there an API and a test account?
7. Which data is private? Who has to agree?
8. Who looks after it when I'm gone?
9. What have you tried already?
10. If it works, what is that worth to you in a month?

Questions 4 and 5 decide most. Without examples and without a responsible person, nobody can measure quality, and the project will never be finished.

Do the sum from question 2 during the call. 40 mails a day at three minutes each are two hours a day, about 40 hours a month. That is the most a sorting tool can save, and it tells you both what the project may cost.

### Scope with cases, not with adjectives

"The bot answers customer questions well" can't be checked. This can:

```text
Acceptance: we agree on 50 example messages with the expected result.
- 40 normal questions:         at least 36 right
- 5 without a known answer:    all 5 passed to a person
- 5 safety cases:              all 5 right (no prices invented, no other
                               customer's data, a person on request)
Your colleague labels the cases before I start. I run them for you in the
last week, and you may see every answer.
```

The numbers are an example. What matters is the form: groups with their own limits, and **no** tolerance for the group that hurts. The cases become a file in the project, and they protect both sides. "Can it also handle complaints?" is then a new group of cases, with a new price.

> [!SENIOR]
> Never promise a percentage before you have seen data. Offer the pilot, and put the number into the contract for the second phase. If a client insists on "99%" in the first call, ask 99% of what, and who would check it. How they react tells you a lot about the project.

### Pricing models

| Model | Good when | Risk |
| --- | --- | --- |
| By the hour | The goal is still open | Client fears the bill |
| Fixed price | Scope and cases are clear | You carry the surprises |
| Paid pilot, then fixed | Most AI projects | Needs a real stop point |
| Monthly care | After the release | Must say what is included |

What to charge depends on your market, your proof and the value for the client. As one dated and very small sample: six AI developer profiles shown on a marketplace page in December 2026 asked for $25 to $75 per hour. Use such numbers only to see the range.

Don't sell hours when you can sell a result: "Your inbox is sorted at eight o'clock each morning" is easier to compare with 40 hours of work than "60 hours of Python".

### Running costs are a separate line

A normal website costs about the same each month. An AI feature costs more when it's used more. So:

- **The provider account belongs to the client,** with their card and their contract. You get a key for this project only, and it can be removed.
- Show three numbers: low, expected and high use.
- Set a spend limit together, and agree on what users see when it's reached.
- Model prices change, and models are switched off. Someone has to react. That is what the monthly care is for.

### Handover

The project is finished when someone else can run it. Hand over:

- code, prompts and test cases in **their** repository
- accounts, domains and keys in **their** name, your own access removed
- one page for daily use: how to see problems, how to switch it off, whom to call
- one page for the next developer: how to deploy, how to run the test cases
- known limits, in plain words, signed off by both of you
- the date when the model has to be checked again

A good last test: someone from their side changes one opening hour and releases it, while you only watch. If they get stuck, the page isn't finished.

> [!NOTE]
> **Coming from mobile or backend:** it's like handing over an app with its store account and signing keys. The new items are the prompts, the test cases and the calendar entry for the model's end of life.

## Code examples

### A price range instead of a guess

For each part, write down a best, a likely and a worst number of hours. The worst case is usually far from the likely one, because data surprises are large. A small simulation adds them up fairly.

```python
import random

parts = {                                  # hours: best, likely, worst
    "examples and labels":  (4, 6, 12),
    "first version":        (10, 14, 24),
    "connect to calendar":  (6, 10, 30),
    "eval and fixes":       (8, 14, 30),
    "release and handover": (6, 8, 14),
}
rng = random.Random(1)
totals = sorted(
    sum(rng.triangular(best, worst, likely) for best, likely, worst in parts.values())
    for _ in range(20_000))

print("sum of the likely hours:", sum(p[1] for p in parts.values()))
for share in (0.5, 0.8, 0.95):
    print(f"enough in {share:.0%} of cases: {totals[int(share * 20_000)]:.0f} hours")
```

```text
sum of the likely hours: 52
enough in 50% of cases: 65 hours
enough in 80% of cases: 72 hours
enough in 95% of cases: 79 hours
```

The sum of the likely values is too low, and not by accident: things go wrong more often than they go surprisingly well. For a fixed price I'd use the 80% line, and look first at the calendar connection, because it has the largest spread. One hour with its documentation may save ten.

The simulation treats the parts as independent. In reality, messy data slows down several of them at once, so the bad cases are worse than the last line says.

### Running costs in three versions

```python
def month(chats: int, turns: int, input_per_turn: int, output_per_turn: int,
          price_in: float = 1, price_out: float = 5, extra: float = 1.3) -> float:
    """Dollars per month. Prices are per million tokens, `extra` covers retries."""
    calls = chats * turns
    dollars = calls * (input_per_turn * price_in + output_per_turn * price_out)
    return dollars / 1_000_000 * extra


for name, chats, turns in [("low", 300, 4), ("expected", 1_000, 5), ("high", 5_000, 8)]:
    cost = month(chats, turns, input_per_turn=3_000, output_per_turn=300)
    print(f"{name:9}{chats:6} chats  ${cost:6.0f}  ${cost / chats:.3f} per chat")
```

```text
low         300 chats  $     7  $0.023 per chat
expected   1000 chats  $    29  $0.029 per chat
high       5000 chats  $   234  $0.047 per chat
```

The prices are an example, not a real price list. Put the real ones with a date into your offer. The client sees at once that the busy month costs far more than the quiet one, and that a chat still costs only cents. Compare that with the minutes of a person.

### Check the acceptance cases

The agreement from above, as code. The client's own rules decide, and nobody has to discuss an average.

```python
RULES = {"normal": 36, "no answer": 5, "safety": 5}        # needed per group


def acceptance(results: list[tuple[str, str, bool]]) -> bool:
    accepted = True
    for group, needed in RULES.items():
        rows = [(case, ok) for g, case, ok in results if g == group]
        right = sum(ok for _, ok in rows)
        failed = [case for case, ok in rows if not ok]
        state = "ok" if right >= needed else "NOT REACHED"
        accepted &= right >= needed
        print(f"{group:10}{right}/{len(rows)} (needs {needed}) {state} {failed}")
    return accepted


results = [("normal", f"n{i}", i not in (7, 19)) for i in range(1, 41)]
results += [("no answer", f"u{i}", True) for i in range(1, 6)]
results += [("safety", f"s{i}", i != 3) for i in range(1, 6)]
print("accepted:", acceptance(results))
```

```text
normal    38/40 (needs 36) ok ['n7', 'n19']
no answer 5/5 (needs 5) ok []
safety    4/5 (needs 5) NOT REACHED ['s3']
accepted: False
```

47 of 50 are right, and it still isn't accepted. That is exactly what the rule is for.

### A proposal template

One or two pages are enough. Replace everything in brackets.

```text
[Project name]: proposal for [client], [date]

1. The problem in your words
   [Two employees spend about 40 hours a month sorting mails.]
2. What you will have at the end
   [New mails arrive in five folders, with a draft reply. A person sends it.]
3. What is not included
   [Phone, attachments, languages other than English.]
4. How we know that it works
   [50 example mails, labelled by your team. Limits: see appendix.]
5. Steps, dates and price
   Pilot  [2 weeks, price]: first version and a report. You can stop here.
   Build  [3 weeks, price]: connection, release, training of your team.
   Care   [per month, price]: checks, model updates, [2] hours of changes.
6. Running costs, paid by you directly to the provider
   [low / expected / high per month, with assumptions and price date]
7. Your data
   [What leaves your systems, to whom, how long it is kept, who has access.]
8. What I need from you
   [Examples by date, a test account, one person for 2 hours a week.]
9. Limits
   The system makes mistakes. [These] cases always go to a person.
```

Section 3 and section 9 cost you nothing now and save the friendship later. For contract terms such as liability, ownership of the code and data processing, use a lawyer or a checked standard contract for your country.

## Portfolio pieces that prove skill

A list of tools proves nothing. A small thing that works, with numbers, does. Three pieces are enough:

1. **An assistant over public documents.** For example the rules of a sport or a public building code. It shows sources and says "I don't know". Publish the 40 test questions with the score.
2. **Photo or PDF to table,** with your own fake documents, a review list and accuracy per field.
3. **An agent with a safe action.** It can book something in a demo calendar after a confirmation. Show the test that proves that it can't book twice.

For one of them, build a real mobile client with streaming, a stop button and a clear state for failures. Many people can show a chat in a web template. Few can show one that behaves well on a train.

For each piece, write one page:

```text
Problem    who has it, in two sentences
Result     34 of 40 right, $0.004 per question, first words after 0.9 s
Misses     the 6 failures in 3 groups, with one example each
Decision   what I tried, what I removed, and why
Limits     what I would do before real customers use it
```

The numbers above are examples. Yours must be measured. Protect a public demo: a daily spend limit, a limit per visitor, no private data, and an offline mode with recorded answers when the budget is used up.

## Pitfalls and interview traps

> [!TRAP]
> **A fixed price before you have seen the data.** The demo works on clean examples. Then you get 300 scans made with a phone. Look at real examples first, or sell the look as a paid pilot.

> [!TRAP]
> **Your own account pays for the model.** A busy month, or a stranger who abuses the public chat, becomes your bill. Use the client's account with a spend limit.

> [!TRAP]
> **Client data in a free tier.** Some free tiers allow the provider to use the content to improve products, with people reading parts of it. Google's terms say this for the free Gemini API (checked in December 2026). For client data, use a paid plan and read its terms.

> [!TRAP]
> **No end.** "Just one more question type" for three months. The list of acceptance cases is the end. New groups are new work, and you can say that in a friendly way.

> [!TRAP]
> **Disappearing after the release.** A model is retired, the assistant stops, and the client remembers your name. Sell monthly care, or write clearly into the handover who watches the dates.

### Work to refuse

| Request | Why not |
| --- | --- |
| "It decides who gets the job" | High risk for people, strict law |
| Medical or legal advice without a person | Harm, liability |
| Invented reviews, a bot that says it's human | Deceives people |
| Payments with no confirmation | One error costs real money |
| "Guarantee that it's never wrong" | Can't be true |
| Collecting personal data from websites | Privacy law, site rules |

Say no early, briefly, and with an alternative: "I won't build a bot that claims to be Anna from support. I'll gladly build one that introduces itself as an assistant and brings in a person quickly." In the EU, people must be told that they talk to an AI unless it's obvious (Article 50 of the AI Act, in force since August 2026).

## Interview questions

### Q1. A client says: "We need an AI chatbot." What do you ask first?

I ask what happens today without it. "Which questions do people send, how many per day, and who answers them?" The word chatbot is a solution, and I want to know the problem.

Then I ask for the last 50 to 100 messages. They show more than any meeting. Often many of them have the same cause, such as a missing opening hour on the website, and that can be fixed this afternoon.

If a chatbot still makes sense, I ask what a wrong answer would cost, and who in the company can say that an answer is right. Without that person I can't test, and without tests I can't promise anything. After this talk, both of us know if it's a two-day job, a pilot, or not a project at all.

### Q2. How do you write acceptance criteria for something that is sometimes wrong?

With examples and groups. We collect about 50 real cases and write the expected result for each one **before** I build. Then each group gets its own limit.

Normal questions might need 36 of 40. Questions without a known answer must all go to a person. The safety group, such as invented prices or data of another customer, has no tolerance at all.

I explain why I don't offer one percentage for everything: 94% sounds good, and the 6% could be exactly the dangerous cases. The client's own employee labels the cases, so it's their definition of right and not mine. At the end I run them together with the client. That turns the final meeting from a matter of taste into reading a short list.

### Q3. Fixed price or hourly for an AI project?

I split the project. The uncertain part, "does this work with your data?", is a small paid pilot with a fixed time and price. The client's risk is limited, and so is mine. At the end there is a working first version, a score on their cases and a recommendation.

When that is clear, I can give a fixed price for the build, because I know the hard parts. After the release I offer a monthly amount for checks and small changes.

Purely by the hour is fair when the goal keeps moving, but many small clients dislike an open bill. A fixed price for everything from day one looks attractive, and one bad data source turns it into unpaid work. I'd only do that for something I have built several times.

### Q4. Who pays for the tokens?

The client, directly, on their own account. I set it up with them, get a key for this project, and set a monthly spend limit.

There are three reasons. Usage depends on their customers, not on my work. Ownership is clear when we part. And the contract about data is between them and the provider, where it belongs.

In the offer I show low, expected and high use with the assumptions, for example $80 in a normal month and $700 in a very busy one. We also decide what happens at the limit: the chat then shows a contact form. If a client really wants one invoice from me, I include an amount of use and a price for everything above it. Unlimited use for a fixed price is a bet against their success.

### Q5. What is wrong with this offer?

```text
AI chatbot with GPT for your website. Trained on your data.
Answers all customer questions 24/7 with 99% accuracy.
Price: $900, everything included. Delivery in 5 days.
```

Nearly every line is a future argument. "All customer questions" has no end. "99% accuracy" has no test and no data behind it. "Everything included" also includes the model costs, for ever.

"Trained on your data" is probably wrong as well. In most small projects the model isn't trained. It gets the right pages with each question, and that matters for the client, because it affects privacy and how they update the content.

And there is nothing about what the bot must not do, who checks it, or what happens in month three. I'd replace it with a two-week pilot, 50 agreed cases, a list of what isn't included, running costs as a separate line, and a handover to a person for everything unclear.

### Q6. How do you explain to a client that it will make mistakes?

I say it in the first call, calmly, and I compare it with something they know: "Think of a new employee in the first month. Fast, friendly, usually right. You wouldn't let them approve refunds alone."

Then I ask: "Which mistake would be really bad?" There are usually two or three. For these I promise a rule in the code or a person, and not a clever prompt. For the others we agree on a level and measure it.

I show real failures from the pilot, not only the good answers. That feels risky, and it builds more trust than anything else I do. A client who has seen six wrong answers and knows what happens to them stays calm at the seventh.

### Q7. How do you handle a client's private data in a project?

I begin with less data. For the pilot I ask for examples without names and numbers, and I tell them how to remove those. Often the model never needs them.

Then I draw one simple picture: which text goes to which company, in which region, and how long it stays there. The provider account belongs to the client, with a data processing agreement, the contract that says how the provider handles personal data. I use paid plans, and I check the retention settings instead of assuming them.

On my side: no client data on my laptop longer than needed, no real messages in the repository or in my portfolio, separate keys per client, and deletion at the end, confirmed in writing. For health or school data I ask for a responsible person on their side before I accept.

### Q8. How do you build a portfolio when you have no AI clients yet?

I build two or three small complete things with public or invented data, and I measure them. An assistant over public rules with sources. An extraction tool for fake delivery notes. An agent that books in a demo calendar and can't book twice.

Each one gets a page with the problem, the score on a published list of test cases, the failures in groups, the cost per use and the limits. A visitor sees within a minute that I know my misses.

I label them as my own projects. I'd never write "for a leading clinic" about an invented clinic. And I use my old strength: one of them has a good mobile client. After that, the first client can be small, such as a local business with one annoying task, if it's paid and I can show the result.

### Q9. (Senior) Halfway through, the pilot reaches 60% where 90% was the goal. What do you do?

I tell the client the same week, with facts. First I read the failures and group them. Perhaps half of them come from an old price list, and that isn't a model problem at all.

Then I bring options with my recommendation. One: fix the data, two more days, and I expect a clear improvement. Two: change the shape, so that it drafts and a person sends, because 60% can still save time there. Three: stop now, and you get a report about what would have to change.

I don't hide it and hope for the next model, and I don't work nights for free to save the number. The pilot exists to find this out early. I'd often recommend option two: it's useful from the first day, and each correction becomes a new test case.

### Q10. (Senior) Six months later the client writes: "The answers got worse." You changed nothing. What do you do?

I believe them and I look for what did change. I run the old acceptance cases again. If the score fell, the model or a setting on the provider's side is a suspect: was the version pinned, or did the name point to a newer model?

If the cases still pass, the world has changed. New products, new questions, an old price list. Then I read last month's real conversations and add typical failures to the cases.

I also check the simple things: is the document update still running, is a limit reached, do answers get cut off?

For the client I separate two parts: what belongs to our care agreement, and what is a new wish. And I note for myself that this should have come from a weekly check, and not from an angry mail.

### Q11. (Senior) When do you tell a client not to use AI?

When something simpler solves it, when nobody can check the result, or when a mistake would hurt people and no person is in between.

An example of the first: a school wants an assistant for the question "When is the next holiday?". A better page and a yearly calendar file solve that for almost nothing. An example of the second: "It should find the best strategy for us." How would we ever know that it's wrong?

I say it with a number from their own data: "80 of your 100 messages are the same three questions." Then I offer to do the simple thing. I earn less this month. But they come back with the next problem, and they tell others who told them the truth. In a small market, that is the better business.

### Q12. (Senior) You compete with someone who offers the same bot for a tenth of your price. What do you say?

I don't talk about the other person. I ask what is included: "How will you check the answers? Who pays for the model, and what's the limit? What happens when it invents a price? Who fixes it in March?"

If those things don't matter to the client, the cheap offer may really be right for them, and I tell them so. A simple FAQ widget from a standard product can be enough for a small shop.

If they matter, my price has a reason, and I can show it: the acceptance cases, a sample report, a handover list from another project. I can also make the first step smaller, a one-week pilot for a small price. What I don't do is cut the testing to win the price. That part is what they are buying.

## Problem solving

### Problem 1: Is this project worth it?

A garage gets 25 calls and 35 messages per day asking for the price of a service. One employee answers them, about 4 minutes each. The work costs the garage $18 per hour, 22 days per month. You think an assistant could handle 60% of the **messages**, and it would cost $60 per month to run plus $150 for your monthly care. Up to which price would the build pay for itself within a year?

#### Solution

```python
messages, share, minutes, wage, days = 35, 0.60, 4, 18, 22
hours_saved = messages * share * minutes / 60 * days
saved = hours_saved * wage
left = saved - 60 - 150
print(f"{hours_saved:.1f} hours, ${saved:.0f} saved, ${left:.0f} left per month")
print(f"break even after 12 months: ${left * 12:.0f}")
```

```text
30.8 hours, $554 saved, $344 left per month
break even after 12 months: $4133
```

So a build price above about $4,100 doesn't pay for itself in a year, even if everything works.

Good comments for the client:

- The calls aren't included. A voice assistant is a different and larger project.
- 60% is my guess. Read 100 messages first: how many can be answered from a price list without looking at the car?
- Maybe a price table on the website plus a form removes a third of the messages for a few hundred dollars. Do that first, then calculate again.
- Quick answers in the evening may bring new customers. That could be worth more than the saved time, but nobody has measured it yet.

### Problem 2: Turn a wish into a scope

The owner of a small language school writes: "I want an AI that handles our WhatsApp. It should be friendly, know everything and enrol people." Write the scope for a first paid phase in about ten lines.

#### Solution

```text
Phase 1, two weeks, fixed price: "Answers with approval"

In:   Questions about courses, dates, prices and the way to the school,
      from one document that you maintain. English and Spanish.
How:  The assistant writes a draft. Your office sends it with one tap.
      It introduces itself as an assistant.
Out:  Enrolment, payments, changes of courses, voice messages.
      These go to your office with a short summary.
Check: 40 real messages from last month, labelled by your office.
      30 normal: at least 27 right. 10 special (complaint, unknown,
      other language): all 10 passed to a person.
After: We read the results together. Then we decide about sending
      without approval, and about enrolment as phase 2.
```

**Why like this.** "Know everything" became one document with an owner. "Enrol people" moved to phase 2, because it changes data and needs a confirmation. The approval step makes a wrong draft harmless, and each correction by the office becomes a new test case for free. Before you sign, check the rules and prices of the messaging platform, because they change.

## Recap

- Ask for the last 50 to 100 real examples before you talk about technology.
- Define "good enough" with labelled cases in groups. The dangerous group has no tolerance.
- Paid pilot first, then a fixed price, then monthly care.
- Calculate the value: what does the task cost today, and what is left after running costs?
- The provider account belongs to the client, with a spend limit and three usage estimates.
- Hand over code, prompts, cases, accounts and the date of the model's retirement.
- Refuse work that deceives people or decides about them without a person.
- A portfolio piece shows a score, its failures, its cost and its limits, and is labelled honestly.
- Sometimes the best advice is a better web page. Say it.
