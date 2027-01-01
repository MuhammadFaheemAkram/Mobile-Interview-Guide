---
title: Phone, Cloud, Both or None
summary: "Deciding where an AI feature runs, with your own numbers: a test set, reach counted in uses, the cost of a year, one promise, and the courage to choose a simple rule."
level: senior
tags: [mobile-ai, architecture, on-device, cloud, decisions]
checked: 2026-12-31
---

## Overview

The lost property office of a railway wants AI. People describe what they left on the train, and the app should fill in three search fields: object, colour, place. Three candidates run on the same 200 real descriptions. A description counts only if all three fields are right:

```text
word rules, already in the app     122 of 200
model on the phone                 151 of 200
model in the cloud                 178 of 200
```

The cloud wins, and the meeting is nearly over. Then somebody reads the 78 descriptions that the rules got wrong. In 49 of them, one word is simply missing from the list: "brolly", "navy", "rucksack". An afternoon later, the rules reach 171.

Now the question is a different one. Are 7 more descriptions out of 200 worth a server, a bill, a consent screen and a feature that dies in tunnels? Perhaps. But nobody had asked it before.

This page is about that decision. The overview topic, On-Device AI for Mobile Apps, shows the three ways and a function that routes a single request. Here you decide what to build at all, with numbers that belong to you. Interviewers ask:

- How do you decide between phone and cloud for **this** feature?
- What does "both" really cost?
- When did you say no to AI, and how?

## How it works under the hood

### Four answers, not two

| Answer | Good when | The price |
| --- | --- | --- |
| **None** | A rule, a list or a small classic model reaches the goal | You maintain rules |
| **Phone** | Short text, private or offline, enough of your users have a model | Different quality per phone |
| **Cloud** | Hard or long tasks, same quality for everybody | Bill, consent, network |
| **Both** | A clear reason for each side | Two products to test |

"None" stands first for a reason. It's the only answer without a new kind of failure. A rule is wrong in the same way each time, so you can fix it. It also gives you a **baseline**: the result that a model must beat. Without one, 151 of 200 sounds fine.

"Both" is the popular answer in interviews, because it sounds balanced. It's also the most expensive one.

### The order of the questions

Some questions can end the discussion, and others only add points. Ask the first kind first.

```mermaid
flowchart TD
  A["Feature and test set"] --> B{"Rule good enough?"}
  B -->|yes| N["No model"]
  B -->|no| C{"Must the text stay on the phone?"}
  C -->|yes| D{"Phone model reaches the limit?"}
  D -->|yes| P["Phone, with a form for the rest"]
  D -->|no| N2["Not now"]
  C -->|no| E{"Must it work offline?"}
  E -->|yes| D
  E -->|no| F["Cloud first, phone only with a reason"]
```

Notice what isn't in the picture: cost. Money rarely decides between phone and cloud for a small text feature, as you'll see below. Quality, promise and reach do.

### Quality: set the limit before you see results

Take 100 to 200 real inputs with the right answer. Then write down the limit **before** you run anything: "at least 85 percent of the colours right". If you set it afterwards, it ends up just below the result of the candidate you like.

Three habits make this test useful for the decision:

- **Count what a mistake costs.** A wrong colour hides the umbrella from the search. An empty colour only gives more results. So "unknown" is a much better answer than a wrong one, and your score should say so.
- **Read the wrong ones.** They tell you whether a list, a better form or a bigger model would help.
- **Test each phone model you'd have to support.** "The model on the phone" is several models. On iPhones there were two with very different sizes in December 2026, on Android three generations of Gemini Nano.

How many cases prove a difference, and how to run them on devices, is the subject of Testing AI in an App.

### Reach: count uses, not phones

A slide says "71 percent of phones sold this year can run the model". That's true, and it's about the wrong people. You need the share among **your** users, on the system version they have now, in their language and region, with the model really downloaded.

You can measure this before you write the feature. Ship a small update that asks the system for the state and sends one event a week: state, device type, system version, app language. No content, no prompt.

Then weight it. The person who uses a feature 160 times a month counts more than one who opens it twice a year. In many companies, the heaviest users have the oldest phones, because the company bought them.

### Time: look at the slow end

An average hides both problems.

| | Usually | On a bad day |
| --- | --- | --- |
| Phone | No network needed, a short answer in a few seconds | Model not loaded, warm phone, or `BUSY` |
| Cloud | Starts after a round trip, writes fast | Tunnel, hotel Wi-Fi, provider overloaded |

So decide with the time that 95 of 100 requests stay under, not with the mean. And measure where people stand. For a railway app, that's a platform in the rain with one bar of signal, not the office.

### The cost of a year

A cloud model has a price per request, and a phone model has none. From this, many teams conclude that the phone is cheaper. But most of the cost is work:

- tests on each model version, and again with each system beta
- a second prompt, because the small model needs a different one
- support questions of the kind "my colleague's phone does it better"
- on the cloud side: a server, limits, consent, a contract

The code part below does the sum. The result surprises most people: for a feature with two million uses a year, the bill is the small number.

> [!NOTE]
> Apple's server model, Private Cloud Compute, costs you nothing per request and needs no key. In December 2026 it was only for apps in the Small Business Program, on devices with Apple Intelligence, with a daily limit per person. So it helps with harder tasks, and does nothing for an iPhone without a model. The topic Tools, Images and Larger Models on iOS has the conditions.

### The promise comes before the switch

Write the sentence that the user will read, before you choose the design. "Your description never leaves this phone" allows only one design. "We send your description to our service to read it" allows the cloud.

"We use AI on your phone where possible" allows everything and tells the user nothing. If you can't finish the sentence honestly, the design isn't finished either.

### One feature with two models behind it

If you do choose both, treat them as **one result format and two qualities**.

- The screen gets the same fields, whoever filled them in, plus one more: the origin. It's stored with the result.
- Each path has its own prompt, its own limit and its own quality number.
- Never fill the same result twice in silence. If the phone said "black" yesterday and the cloud says "dark blue" today, the user sees data that changes by itself.
- A result that failed a check in code may go to the cloud only if the promise allows it, and a **visible** choice is the safest form: "Not sure about the colour. Ask our server?"

What do you tell the user? Not the name of a model. Tell them what matters to them: where the text goes, whether it works offline, and what to check.

| Situation | Text |
| --- | --- |
| Filled in on the phone | "Filled in on this phone. Please check the colour." |
| Sent to the server | "Read by our service. Nothing is stored." (only if true) |
| No model, no network | "Please choose object and colour." |

The third text has no apology and doesn't mention AI. The person wanted to find an umbrella.

> [!SENIOR]
> End the decision with a date and a trigger: "Rules now. We look again in June, or when more than 60 percent of uses come from phones with a model." Models get better each year, so "no" is often right today and wrong in a year. A no with a trigger is a plan, and product people accept it much more easily.

### How to say no

A flat "AI isn't needed here" costs you the next conversation. These three forms work better:

1. **Not this tool.** "The word list reaches 171 of 200. I'd spend the money on photos of the items."
2. **Not yet.** "The phone model reaches 151, and we agreed on 170. I test the next version when it comes."
3. **Not here.** "A wrong value sends a passenger home without medicine. For that field, a person decides."

Each one contains a number or a harm, and something that you'd do in its place.

## In practice

### Reach by people and by use

The groups are invented. Replace them with your own events:

```python run=reach
groups = [   # who, people, uses a month each, share with a ready model
    ("counter staff, old work phones", 900, 160, 0.00),
    ("conductors, new phones", 1_100, 25, 0.90),
    ("passengers", 48_000, 0.2, 0.41),
]
people = sum(n for _, n, _, _ in groups)
uses = sum(n * u for _, n, u, _ in groups)
print("people:", f"{sum(n * r for _, n, _, r in groups) / people:.0%}")
print("uses:  ", f"{sum(n * u * r for _, n, u, r in groups) / uses:.0%}")
print("uses a month:", round(uses))
```

```text output
people: 41%
uses:   16%
uses a month: 181100
```

41 percent of the people have a model, and it would do 16 percent of the work. The counter staff make most of the entries, on phones without one. A company phone in the next purchase could change more than any prompt.

### What a year costs

Suppose a working day costs 600 and a cloud request 0.002, in your currency:

```python run=cost
DAY = 600                     # suppose: cost of one working day
PRICE = 0.002                 # suppose: cost of one cloud request
USES = 181_100 * 12

designs = {                   # days to build, days of care a year, share paid
    "cloud only": (25, 12, 1.00),
    "phone first, then cloud": (45, 30, 0.84),
}
for name, (build, care, paid) in designs.items():
    work, bill = (build + care) * DAY, USES * paid * PRICE
    print(f"{name:24} work {work:>6,}  bill {bill:>5,.0f}")

extra_work = (75 - 37) * DAY
print("pays off above", f"{extra_work / (PRICE * 0.16):,.0f}", "uses a year")
```

```text output
cloud only               work 22,200  bill 4,346
phone first, then cloud  work 45,000  bill 3,651
pays off above 71,250,000 uses a year
```

The phone path saves 695 a year on the bill and costs 22,800 more in work in the first year. For money alone, it would need more than 71 million uses. With long documents, a dear model or a much higher reach, the result can flip, so do the sum each time.

There can still be a good reason for the phone path: tunnels. Then say "we build it so that it works in tunnels", and measure how often people are offline when they need it.

### An average that hides the weak path

The limits were agreed before the test. Each path is checked alone:

```python run=paths
LIMIT = {"object": 0.90, "colour": 0.85, "place": 0.80}
right = {                     # right answers out of 200 cases
    "phone": {"object": 188, "colour": 158, "place": 172},
    "cloud": {"object": 194, "colour": 188, "place": 182},
}

def failures(path):
    return [f for f, need in LIMIT.items() if right[path][f] / 200 < need]

both = {f: (right["phone"][f] + right["cloud"][f]) / 400 for f in LIMIT}
print("average:", [f for f in LIMIT if both[f] < LIMIT[f]])
print("phone:  ", failures("phone"))
print("cloud:  ", failures("cloud"))
```

```text output
average: []
phone:   ['colour']
cloud:   []
```

The average passes every limit. The phone path fails on colours. A possible answer: on the phone, leave the colour empty and let the person tap it. One tap is a small price, and the other two fields still save typing.

### One result for the screen

This Kotlin sketch is plain code without any AI library. It was compiled with Kotlin 2.5.

```kotlin
enum class Origin { RULES, PHONE, CLOUD, PERSON }

data class Field(val value: String?, val origin: Origin)

data class LostItem(
    val thing: Field,
    val colour: Field,
    val place: Field,
    val modelVersion: String?,   // null when rules or a person filled it in
)

interface DescriptionReader {
    suspend fun read(text: String): LostItem?   // null: show the empty form
}
```

The origin is stored per field, because a person often corrects one of three. From then on, that field belongs to `PERSON`, and no later run may overwrite it. These corrections are also the best numbers you'll ever get: how often do people change the colour after a phone answer, and how often after a cloud answer?

## Pitfalls and interview traps

> [!TRAP]
> **"Hybrid gives us the best of both."** It gives you both failure lists too: two prompts, two test runs, two kinds of delay, and users who compare. Name the one reason for each side, or choose one side.

> [!TRAP]
> **Reach from a statistic about sold phones.** It ignores old work phones, languages, regions and models that aren't downloaded yet. Count the state in your own app, and weight it by use.

> [!TRAP]
> **No baseline.** "The model gets 75 percent" means nothing until you know what an afternoon with a word list gets.

> [!TRAP]
> **"On the phone it's free."** The request is free. Tests for each model version, a second prompt and support aren't. For small text features, work is usually bigger than the bill.

> [!TRAP]
> **Changing the promise after the launch.** A feature sold as "stays on your phone" can't get a cloud fallback in the next release with a line in the notes. It needs a new question to the user, and a "no" must stay possible.

## Interview questions

### Q1. How do you decide whether an AI feature runs on the phone or in the cloud?

I start with the questions that can end the discussion. Is there a simple rule that is good enough? Must the text stay on the phone, by law or by promise? Must it work offline?

Then I need numbers. Quality on 100 to 200 real inputs, for the cloud model and for each phone model our users have, against a limit that we set beforehand. Reach among our own users, weighted by how often they use the feature. The time that 95 of 100 requests stay under. And the cost of a year, including tests and care, not only the price per request.

For short private texts the phone often wins, for long or hard tasks the cloud. If I need both, I want one clear reason for each side.

### Q2. When would you use no AI model at all?

When a rule, a list or a small classic model reaches the goal. Fixed formats, dates, order numbers and known words don't need a language model. A rule works on every phone, costs nothing per use, answers at once, and is wrong in a way that I can find and fix.

I also stay away when a wrong answer does harm and nobody would notice it, or when checking the answer takes as long as doing the work.

So I build the simple version first. It's the baseline, and it's the fallback for phones without a model. Sometimes it ends the project early: you read the wrong cases, and forty missing words were the whole problem.

### Q3. How do you find out how many of your users can run a model on their phone?

I ask the phones. A small update checks the availability of the system model and sends an event once a week with the state, device type, system version and language. No content goes along.

Statistics about sold phones answer another question. They don't know that our heaviest users have company phones from four years ago, that the model isn't offered in a language, or that it's still downloading.

Then I weight by use. It can be that 41 percent of the people have a model, but only 16 percent of the uses would run on it. For the decision, the second number matters. I keep the event after the launch, because it tells me when to look at a "not yet" again.

### Q4. What changes for the user when a feature has two models behind it?

Ideally little: the same button and the same fields. But the quality differs, so I plan three things.

I store where each value came from. Without it, nobody can explain a complaint, and the quality numbers of two products get mixed.

I tell the user what matters to them, not the model name: "filled in on this phone, please check the colour", or "sent to our service". If the text leaves the phone, that needs their permission first.

And I don't replace values silently. If yesterday's result came from the phone and the cloud would do better today, I offer it as a suggestion. A field that a person corrected is never overwritten by any model.

### Q5. What is wrong with this decision?

```text
Decision: summaries on the phone, cloud as fallback
- 71% of phones sold this year support the model
- saves the cloud cost for those users
- quality: average of both paths is 88%, limit was 85%
- store text: "We use AI on your device where possible"
```

All four lines have a problem. Sold phones aren't our users. I'd count the state in our own app and weight it by use.

The saving is only half a sum. A second path costs a second prompt, tests on each model version and support. For short texts, that's often more than the bill.

The average hides the paths. If the cloud has 95 and the phone 81, then every phone user gets a feature below the limit.

And "where possible" isn't information. The reader doesn't learn when the text is sent. With a fallback to the cloud, the app has to say where the text goes and ask first. I'd write that sentence first and then see which design still fits it.

### Q6. Is an on-device model cheaper than a cloud model?

Per request, yes: there's no bill. Per year, often not.

I'd put the work into the sum. Suppose we have two million uses a year at 0.2 cents. That's about 4,000 a year. A second path for the phone needs perhaps 38 more working days for building, testing and care in the first year, which is many times that amount.

It changes with volume and with the size of the text. An app with a hundred million short requests, or with long documents and an expensive model, saves real money.

So I'd choose the phone for other reasons: private text, no network, no delay by the network. If those reasons exist, the lower bill is a nice extra. If they don't, it rarely carries the decision alone.

### Q7. The phone model reaches 75 percent on your test set, the cloud model 89. The text is private. What do you do?

I don't average the two needs. First I ask what "private" means here. If we promised that the text never leaves the phone, the cloud isn't an option, and the question becomes: is 75 percent useful?

Then I read the failures of the phone model. Often they gather in one field or one kind of input. I can leave that field to the person, split the task into two smaller ones, or give the model a choice from a list. A feature that fills in two of three fields reliably can be better than one that guesses all three.

If it's still too weak, we offer the normal form and test the next model version. As an alternative, I could offer the cloud as an open choice, off by default, with a clear text. That's a product and legal decision, so I'd bring numbers for both.

### Q8. How do you compare the speed of a phone model and a cloud model fairly?

I measure the same task from tap to the moment the user can go on, and I look at the slow end, for example the time that 95 of 100 requests stay under.

For the phone I include the first request with a model that isn't loaded, a mid-range phone, and the tenth request in a row when it's warm. For the cloud I include poor networks, because that's where mobile users are.

I also separate the first word from the last one. A summary that streams feels fast after one second. A form that needs the complete answer doesn't.

Then I compare with the goal and not only with each other. If filling in the form by hand takes six seconds, a model that needs eight has no reason to exist, wherever it runs.

### Q9. (Senior) Your CEO wants "AI on the device" in the next release because a competitor has it. How do you react?

I take the wish seriously and ask what it should achieve: a sentence for the store page, fewer steps for users, or a privacy promise? Each leads to a different feature.

Then I offer a week, not an opinion. In that week I collect 100 real inputs, run rules, phone and cloud, and count reach from our own events. If we don't have the events, I ship the small update that sends them.

I come back with a table and a recommendation. For example: "Sorting messages works on the phone, and 38 percent of our uses can have it today. Summaries don't reach our limit there."

And I look for one task that fits well: short, frequent, private, easy to correct. A small feature that works can go on the store page. A weak one goes into the reviews. If the honest answer is "not yet", I name the number that would change it.

### Q10. (Senior) You own a feature with a phone path and a cloud path. After a year, should you keep both?

I'd ask for each path what would be lost without it. For the phone: how many uses were offline or in "only on this phone" mode? For the cloud: how many inputs were too long or failed the checks on the phone?

Then quality per path, from corrections by users, and the work of the year: how many days went into tests for new system versions, and how many support cases came from differences between the paths?

If the phone models have caught up on our test set, I'd remove the cloud path and with it a server, a contract and a consent screen. If hardly anybody was offline, I'd remove the phone path.

Removing has steps of its own. Old app versions still call the server, and a user who chose "only on this phone" must never be moved to the cloud. So I'd switch by flag, watch for a month, then delete the code.

## Problem solving

### Problem 1: Four features, four answers

Decide for a railway app: phone, cloud, both or none. Give the reason, and the number that you'd still want to see.

1. Read the seat and coach number from a photo of a ticket.
2. Turn a spoken complaint into a short text, often in a train without network.
3. Answer "What are my rights if I miss my connection?" from 90 pages of rules.
4. Suggest a friendly reply for staff, who have three different types of work phone.

#### Solution

| Feature | Answer | Reason | Number to get |
| --- | --- | --- | --- |
| 1 | None | Text recognition and a fixed pattern do it | Share of photos that need a second try |
| 2 | Phone | Offline is the point | Uses from phones with a model |
| 3 | Cloud with search in the rules | Long source, wrong answers cost money | Right answers on 100 real questions |
| 4 | Cloud | Staff compare answers, so quality must be equal | Share of replies sent without changes |

Feature 2 needs an answer for phones without a model: save the recording and let the person type later. It must not send the recording to a server on its own, unless the person agreed to that.

Feature 4 could change. If the company buys the same new phone for everybody next year, one phone model and no bill become possible. Put that date into the decision note.

## Recap

- Four answers are possible: none, phone, cloud, both. Test the simple rule first, because it's your baseline and your fallback.
- Ask the questions that can end the discussion first: good enough without a model, must stay on the phone, must work offline.
- Set the quality limit before the test, and check each path alone. An average hides the weak one.
- Count reach in your own app and weight it by use, not by phones sold.
- Add up a year of work. For small text features, it's usually more than the bill.
- Write the sentence for the user before you choose the design.
- With two models: one result format, an origin for each field, and no silent changes.
- A good no has a number, an alternative and a date to look again.
