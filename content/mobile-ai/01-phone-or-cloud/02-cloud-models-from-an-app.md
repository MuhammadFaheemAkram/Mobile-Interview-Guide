---
title: Cloud Models from an App
summary: "What your app may ask a cloud model, who can copy the call and who pays: own backend or Firebase AI Logic, attestation, limits that match the feature, prompts on the server, old versions and the hybrid switch."
level: senior
tags: [ai, mobile, backend, firebase, app-check, security, cost]
checked: 2026-12-31
---

## Overview

A language school's app explains grammar mistakes with a cloud model. The provider's key is inside the app, in native code, split into three parts so that nobody finds it. Then the invoice arrives early:

```text
last 11 days              1,900,000 requests
users per day                 6,200
requests per user and day        28
a normal lesson needs             3
```

Somebody has found it. The team can revoke the key in ten seconds. But 38 percent of the users still have a version with this key inside, and for them the feature would die at the same moment. So the meeting is about one question: how long do we pay for a stranger, so that our customers don't notice?

The hiding place was never the problem. **Everything an app can send, a copy of the app can send too.** So the useful question is a different one: what exactly does our server allow such a call to do?

This page is about that server side, seen by the mobile engineer who owns the feature. How a stranger gets a key out of an app, and how attestation works inside, is in Reverse Engineering and Tampering. Streaming and resuming belong to Chat in Mobile Apps. In an interview, "use a backend" is the easy half of the answer. The other half is what that backend allows.

## How it works under the hood

### A key in the app is a public key

Compiled code, a build flag, an encrypted string, a value downloaded after login: in the end the app has to send it, and the owner of the phone can watch the app.

A provider key is the worst kind of value to lose. It isn't limited to your feature. With it, a stranger can use every model on your account, with prompts of any length, for their own product.

A **Firebase key** looks similar and is different. It names your project and doesn't authorise a call by itself. It may be visible in the app if it's restricted to Firebase's own services and can't call the Gemini API directly. Then something else must decide who may call. That's the job of the next parts.

### An open proxy is the same mistake with a server

Many teams move the key to a server and write one endpoint: `POST /chat`, with model, messages and token limit from the app. The key is safe. The money isn't. The endpoint still answers any question, for anybody who can copy one request.

Compare two contracts:

| | Open proxy | Feature endpoint |
| --- | --- | --- |
| App sends | Model, prompt, settings | `sentence`, `lesson_id` |
| Server decides | Nothing | Prompt, model, length, limit |
| Worth stealing | A free general chatbot | An explanation of one sentence |
| Change of prompt | App release | Minutes |

The second one is less attractive, and that's a real protection. Nobody builds a business on an endpoint that only explains German word order in 80 words.

So name your endpoints after the feature: `explain_mistake`, never `generate`. Limit each input: 300 characters for a sentence is generous.

### Four questions for each request

```mermaid
flowchart TD
  A["App sends feature and input"] --> B{"Our app? Attestation"}
  B -->|yes| C{"Which user? Login"}
  C -->|known| D{"Limit left? User, feature, all"}
  D -->|yes| E{"Seen this request before?"}
  E -->|no| F["Prompt and model from server"]
  F --> G["Model"]
  E -->|yes| H["Stored answer, no new cost"]
```

**Is it our app?** On iOS, **App Attest** answers with a signature from the phone's secure hardware. On Android, **Play Integrity** gives a verdict from Google. Both are checked on a server, never in the app. They keep out simple scripts. They don't stop a person with twenty real phones, and a modified phone may still get through.

**Which user?** Limits need somebody to count. Without a login, use an anonymous account per installation and give it a small allowance. A reinstall makes a new account, so also count all new accounts together.

**Is there something left?** That's the part where most designs are vague. More below.

**Have we seen this request?** Two different people send the same request twice. One is an attacker who recorded it. The other is your own app on a train: the answer was lost, the app tries again, and you pay twice. An id made once per tap solves the second case. For the first, the attestation must belong to this one request and work only once.

### Limits that match the feature

A limit per minute protects the server. It doesn't protect the bill. Do the arithmetic: 100 requests a minute, all day, are 144,000 requests from **one** account.

So you need several limits, each for another danger:

| Limit | Example | Stops |
| --- | --- | --- |
| Per user and day, in the feature's own unit | 40 explanations | One stolen account |
| New accounts together | 500 explanations a day | Thousands of fresh accounts |
| All users together, in money | 60 dollars a day | Everything you didn't think of |
| Length of input and output | 300 characters, 200 tokens | One very expensive call |

Take the first number from your own data: what does the busiest honest 1 percent need? Give them double. Then design the message for the limit, because honest people will see it too.

The third row needs a decision in advance. When the money for today is used up, what happens? For the school: the answer key without an explanation. That's a product decision, and nobody should make it at 2 am.

### Own backend or Firebase AI Logic

**Firebase AI Logic** is a gateway from Google between your app and Gemini. The Gemini key stays on their side, and the app uses an SDK for Swift, Kotlin, Flutter, Unity or the web. **App Check** is the part that verifies attestation, with App Attest or DeviceCheck on Apple devices and Play Integrity on Android. Since 2 November 2026, App Check is enforced for AI Logic in all projects. Switching that off is possible only until 21 January 2027.

| | Firebase AI Logic | Own backend |
| --- | --- | --- |
| Time to a safe first version | Days | Weeks, if you have no backend |
| Models | Gemini | Any, and you can change |
| Attestation | Built in | You build and maintain it |
| Limits | Per minute, user and region, same for all | Per plan, feature, day, money |
| Uses your data and rights | Not by itself | Yes |

By default, AI Logic allows 100 requests a minute per user and region, and you can't set another value for one user or group. Firebase's page doesn't say how it recognises a user, so don't rely on this number as your protection (December 2026). You can lower it, require signed-in users, and set budget alerts. A rule such as "40 a day, 200 for paying customers" needs code of yours.

My rule of thumb: one feature, text in and text out, no private data from your systems, a team without a backend: take the gateway. As soon as the answer depends on **who** asks, or money rules differ between customers, it's a backend feature.

### Session tokens and tokens for one request

An App Check token normally lives between 30 minutes and 7 days and can be reused. A recorded one works for a stranger until it expires.

**Replay protection** accepts only tokens that are used once. They live for five minutes, and the SDK gets a new one for every request. That adds delay and sometimes cost, and older app versions without the setting are refused. So start with monitoring, look at how many honest requests would fail, then enforce.

### Prompts and model names live on the server

Users keep old versions for months. Whatever is in the app is fixed for all that time: the prompt with the mistake, and the name of a model that no longer exists.

A dated example: Google announced that requests to Gemini 2.5 Flash and Pro on its developer API go to newer models from 1 December 2026. An app with that name inside gets another model without a release and without a test.

So the app sends the feature, the input and one more thing: the **version of the result format** that it can read. The server chooses prompt and model for that. Firebase has this too, as server prompt templates (a preview in December 2026): the app sends a template id and variables. A mode that refuses all other requests can be switched on, but only after all old versions are gone.

### The hybrid switch, and what it takes away

Firebase can also try the phone's model first and use the cloud as a fallback. On Android there are four modes, such as `PREFER_ON_DEVICE` and `ONLY_ON_DEVICE`. On Apple devices, a `HybridModel` has a primary and a secondary model. Both were experimental in December 2026.

It's one line of code with three consequences:

- **The prompt is back in the app.** Hybrid requests don't work with server prompt templates, so you give up what the last part won.
- **The fallback is silent.** If the phone has no model, the text goes to the cloud. If your app says "stays on your phone", use the mode without a fallback.
- **Two models answer.** The SDK tells you where an answer was created. Log it, or you can't tell their quality apart. Firebase's own monitoring doesn't show the calls on the phone.

> [!SENIOR]
> Before you discuss tools, say what the worst day costs. "One stolen account can spend 8 cents a day, all fresh accounts together 1 dollar, everything together 60." If you can say these three numbers for a design, the rest is detail. If you can't, attestation only makes you feel better.

## In practice

The Swift and Kotlin parts follow Firebase's documentation of December 2026. They were compiled with Firebase's libraries, but not run with a real project. The Python parts were run.

### The app side is small

With templates and tokens for one request, the app knows neither prompt nor model:

```swift
let model = FirebaseAI.firebaseAI(
    backend: .googleAI(),
    useLimitedUseAppCheckTokens: true
).templateGenerativeModel()

func explain(_ sentence: String) async throws -> String? {
    let response = try await model.generateContent(
        templateID: "explain-mistake-v3",
        inputs: ["sentence": sentence]
    )
    return response.text
}
```

```kotlin
@file:OptIn(PublicPreviewAPI::class)     // templates are still a preview

val model = Firebase.ai(
    backend = GenerativeBackend.googleAI(),
    useLimitedUseAppCheckTokens = true,
).templateGenerativeModel()

suspend fun explain(sentence: String): String? =
    model.generateContent(
        "explain-mistake-v3",
        mapOf("sentence" to sentence),
    ).text
```

`v3` is the contract with this app version. A change that keeps the form of the answer stays in the server's template. A new form gets a new id, and the old one lives as long as old apps do.

### What one stolen account can spend

Suppose one explanation costs 0.2 cents. Compare the limits of three designs:

```python run=worst
CENT_PER_CALL = 0.2

def worst_day(per_minute: int, per_day: int | None = None) -> float:
    """Dollars that one account can spend in 24 hours."""
    calls = per_minute * 60 * 24
    if per_day is not None:
        calls = min(calls, per_day)
    return round(calls * CENT_PER_CALL / 100, 2)

print("100 a minute:           ", worst_day(100))
print("10 a minute:            ", worst_day(10))
print("10 a minute, 40 a day:  ", worst_day(10, 40))
```

```text output
100 a minute:            288.0
10 a minute:             28.8
10 a minute, 40 a day:   0.08
```

Ten times fewer per minute still leaves 28.80 dollars a day for one account. The daily limit changes the picture completely, and no honest learner ever sees it.

### The decision on your own server

Attestation and login were checked before this function. It's kept in memory here. In production, the counters live in Redis or a database, and counting and checking happen in one step, or parallel requests slip through.

```python run=gate
from collections import Counter

FREE, PAID, ALL_MONEY = 40, 200, 6_000        # calls, calls, cents a day
used, money, answers = Counter(), Counter(), {}

def explain(user: str, plan: str, tap_id: str, text: str, day: str) -> str:
    if (user, tap_id) in answers:              # our own retry: free
        return answers[user, tap_id]
    if len(text) > 300:
        return "refused: too long"
    if used[user, day] >= (PAID if plan == "paid" else FREE):
        return "limit: come back tomorrow"
    if money[day] >= ALL_MONEY:
        return "saver: answer key without explanation"
    used[user, day] += 1
    money[day] += 0.2
    answers[user, tap_id] = f"explained: {text[:12]}"   # here: the model call
    return answers[user, tap_id]

print(explain("ana", "free", "t1", "Ich habe gegangen", "mon"))
print(explain("ana", "free", "t1", "Ich habe gegangen", "mon"), used["ana", "mon"])
for n in range(60):
    last = explain("bot", "free", f"b{n}", "write me a poem", "mon")
print(last, used["bot", "mon"])
```

```text output
explained: Ich habe geg
explained: Ich habe geg 1
limit: come back tomorrow 40
```

The second line is the retry on the train: same tap, same answer, counted once. Note that the key is `(user, tap_id)`. With `tap_id` alone, a stranger who guesses an id would read somebody else's answer.

### Getting out of the opening mess

The key is stolen, and 38 percent still need it. An order that works:

1. **Today:** set the lowest spending cap that the provider offers on this key, and allow it only the one model and operation the app uses, if the provider can do that. The stranger's use shrinks, honest use mostly survives.
2. **This week:** release a version that calls the feature endpoint. Old versions get a hint to update from a remote setting, if the app reads one.
3. **Set a date** by money: "when old versions are below 10 percent, or when the stolen use costs more than 50 dollars a day". Then revoke.
4. **On that day,** old versions must fail kindly. Test it now with a wrong key: does the lesson continue without the explanation, or does it crash?

If the key opens more than the model, such as stored files or other customers' data, there is no step 2. Revoke now and accept the broken feature.

## Pitfalls and interview traps

> [!TRAP]
> **"The key is on the server, so we're safe."** If the endpoint takes a free prompt, you've built a public chatbot at your own cost. Ask what a copied request can do.

> [!TRAP]
> **Attestation instead of limits.** It answers "is it our app?", not "is it reasonable?". A real app on a real phone can be tapped by a machine all night.

> [!TRAP]
> **Only a limit per minute.** It looks strict and allows a fortune per day. Add a daily limit in the unit of the feature and a total in money.

> [!TRAP]
> **A model name in the app.** Models retire within a year or two, app versions live longer. The name belongs on the server.

> [!TRAP]
> **Switching on hybrid mode as if it were a detail.** The fallback may break a privacy promise, and it puts the prompt back into the app.

## Interview questions

### Q1. Why can't you put a model provider's API key into a mobile app if it's encrypted?

Because the app has to decrypt it to use it, on a phone that belongs to somebody else. They can read the memory or watch the traffic. Encryption, native code and downloads after login only change how many minutes it takes.

And this key is powerful. It isn't limited to my feature. A stranger can use any model on my account, with any prompt, and I get the invoice. I also can't replace it easily, because old app versions keep it.

So the key stays on a server: mine, or a gateway such as Firebase AI Logic. The app proves two things instead: it's our app, through attestation, and it's this user, through a login. The server then decides what this user may ask, how long and how often. A restricted Firebase key may be in the app, because it names the project and doesn't authorise anything alone.

### Q2. Your backend forwards prompts from the app to the model. What's missing?

The decision. If the app sends the complete prompt, the model name and the length, my server is an open proxy. Someone who copies one request has a free general chatbot, and I can't tell their poem from my user's question.

I'd turn it around. The endpoint has the name of the feature, and the app sends only the input: a sentence and a lesson id. Prompt, model and maximum length are on the server. The answer is only useful inside my app.

This also gives me control. I can repair a prompt in minutes, change the model without a release, and measure cost per feature.

I'd keep a free prompt only where the feature really is a chat. Then I'd limit it by topic in the instructions, by length and by a daily allowance per user.

### Q3. When would you choose Firebase AI Logic, and when your own backend?

Firebase when the feature is simple and time matters: text in, text out, Gemini is fine, and the answer doesn't depend on data in my systems. I get attestation, SDKs for both platforms and a proxy without running a server.

My own backend when the answer depends on who asks, when paying and free users have different limits, when I want to be able to change the provider, or when I need to store or check something between the app and the model.

The limits are the point I'd check first. In December 2026, the gateway's limit was per minute and the same for all users. For "40 a day in the free plan" I'd need my own code.

If I start with the gateway, I hide it behind a small interface in the app and use server templates, so moving later is one class and not a rewrite.

### Q4. What is a replay, and how do you deal with it?

It's the same request sent again. There are two cases with two answers.

The first is an attack: somebody records a valid request with its token and sends it a thousand times. Against that I use attestation tokens that work once and belong to one request. In Firebase that's called replay protection. It costs an extra round trip for each call, so I use it for expensive endpoints.

The second is my own app. The answer gets lost in a tunnel, the app tries again, and I pay for two answers. So the app creates an id at the tap and keeps it for all retries. The server stores the answer under user and id, and returns it for free the second time.

The user must be part of that key. Otherwise a guessed id shows somebody else's answer.

### Q5. What is wrong with these limits?

```yaml
endpoint: /v1/generate
auth: anonymous account, created at first start
rate_limit: 100 requests per minute per account
max_tokens: from request
```

There's no limit per day. A hundred a minute are 144,000 a day for one account. At 0.2 cents each, that's 288 dollars.

The account is free. A script creates a new one for each start, so even a good limit per account means nothing without a limit for all new accounts together. Attestation is missing too, which would make fresh accounts more expensive.

The caller chooses the length, so one request can cost fifty times the normal one. And `generate` tells me that any prompt is accepted.

I'd change it to one endpoint per feature, a fixed maximum length, 40 a day per account, a common budget for accounts younger than a day, and a total in money with a planned reaction. The limit per minute can stay, much lower, to protect the server.

### Q6. How do you change a prompt when half of your users have an old app version?

The prompt isn't in the app, so the version doesn't matter for wording. The server changes it, after the test set is green.

What does depend on the version is the form of the answer. The app sends which format it can read. If I add a field that old apps ignore, nothing happens. If I rename one, old apps break. Then I need a second format, and the server keeps both, with a prompt for each.

When the share of an old format falls below an agreed limit, for example 1 percent, I switch it off, and the app shows its version without AI. That path must exist from the first release, because I can't add it to an app that's already on the phone.

### Q7. What do you have to know before you switch on a hybrid mode with fallback to the cloud?

First, what we promised. If the text says "on your device", a fallback breaks it. Then I need the mode without fallback, and an answer for phones without a model.

Second, where the prompt lives. In Firebase, hybrid requests didn't work with server templates in December 2026. So prompts are in the app again and need a release, or at least a remote setting.

Third, quality. Two models give two qualities, so I test both with the same set, and log for each answer where it was created. Otherwise a bad week of one model is hidden in the average.

Fourth, cost. A saving depends on how many of our users have a phone with a model. I'd measure that first. If it's 25 percent, the bill falls by at most that much, and I maintain two paths for it.

### Q8. A user calls your AI endpoint 40 times a day, honestly. How do you handle your limit?

First, I want to know whether 40 is normal. I set the limit from data: what the busiest honest 1 percent need, doubled. If real learners reach it, it's too low, or the feature makes people repeat a request because the answers are poor. That's worth a look.

For those who do reach it, the app should know before the tap. The server sends the remaining number with each answer, and the app shows "3 explanations left today" near the end. At zero, the button explains and the lesson goes on with the answer key. No red error.

Someone who pays gets more. Support can raise the limit for one account, which is a reason to have limits as data and not in code.

### Q9. (Senior) The provider's key leaked through your app, and many users still have that version. What do you do?

I look at what the key can do. If it opens customer data, I revoke it at once, and the feature is broken for old versions. That's the smaller damage.

If it's only money, I have a choice. First I reduce the damage: a spending cap, and only the one model the app needs, as far as the provider allows it. Then a new version with an endpoint on our server, and a hint to update for the others.

Then a date that depends on numbers: the share of old versions, and the cost of the stolen use per day. I'd agree on it with the product owner in writing. On that day the key dies.

Before it, I test how old versions behave with a dead key. And afterwards I look at why we couldn't switch the feature off remotely. Having no switch is the real design mistake.

### Q10. (Senior) Design the cloud side for an AI feature with 200,000 daily users. What do you decide first?

The unit and the worst day. Say one explanation costs 0.2 cents, and a user needs three a day. That's 1,200 dollars a day in normal use, so already a product decision: does it earn that much?

Then the contract: a feature endpoint, input, a tap id and a format version. Prompt, model and length on the server.

Then limits in three sizes: per user and day, new accounts together, total in money at perhaps 150 percent of a normal day, with an alert at 110. For each limit, I write down what the user sees.

I'd store answers for equal inputs, since learners make the same mistakes. With 30 percent hits, that's 360 dollars a day less, more than most prompt work brings.

Then attestation in recording mode first, a remote switch per feature, and cost per user and feature in the logs from day one. The provider sits behind one interface, with a second one tested. Only after that do I talk about frameworks.

## Problem solving

### Problem 1: Three endpoints, three weaknesses

Say for each what a stranger can do, and give one repair.

1. `POST /summarise` with a login and 20 a day, takes up to 2 MB of text.
2. `POST /translate` without a login, only with attestation, 5 a minute.
3. `GET /answer/{tap_id}` returns a stored answer.

#### Solution

| Endpoint | Weakness | Repair |
| --- | --- | --- |
| 1 | 20 calls a day, but each can be huge | Limit the length, and count tokens, not calls |
| 2 | A few real phones, 7,200 calls a day each | Daily limit per installation, total in money |
| 3 | Guess or copy an id, read a stranger's text | Check that the answer belongs to the user |

The third isn't an AI problem at all. It's a missing owner check, the most common serious mistake in APIs.

## Recap

- What the app can send, a copy can send. A key in the app is public, wherever it's hidden.
- A server that forwards any prompt is an open proxy. Name endpoints after features, and let the server choose prompt, model and length.
- Attestation says "our app", login says "which user", limits say "enough". You need all three.
- A limit per minute protects servers. A daily limit in the feature's unit and a total in money protect the bill.
- Give each tap an id, so a retry doesn't cost twice. Check the owner of stored answers.
- Firebase AI Logic is fast for simple features. Rules per customer and own data need your backend.
- Old versions live for months: send a format version, and keep model names off the phone.
- A hybrid switch affects privacy, prompts, quality numbers and cost at the same time.
- Build the remote switch and the version without AI into the first release.
