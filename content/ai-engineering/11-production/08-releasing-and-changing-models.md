---
title: Releasing and Changing Models
summary: "How to change a prompt or a model without surprises: one version for the whole package, flags, shadow and canary releases, a fast way back, a migration checklist, and old app versions that never update."
level: senior
tags: [ai, release, deployment, migration, feature-flags]
checked: 2026-12-23
---

## Overview

A language school has a homework helper in its app. On Friday someone changes one word in the configuration: a new model name. No code changed, so nobody made a release. On Monday parents write that the helper now gives the complete solution and no hints.

The code is the same, and the product is a different one. In an AI feature, **behaviour comes from more than code**: the prompt, the model, its settings, the tools and the documents. Any of them can break the feature, and each of them can change without a deployment.

So this topic is about release discipline for things that don't look like releases:

- giving one version number to the whole package
- trying a change on a small group before everybody gets it
- going back in seconds
- surviving the day when a provider switches your model off

That last point isn't rare. Models are retired after a year or two, sometimes earlier, so every AI product will migrate again and again. Interviewers want to hear that you plan for this as routine work.

## How it works under the hood

### One version for everything that shapes the answer

A **release** of an AI feature is a bundle:

| Part | Example of a small change with a large effect |
| --- | --- |
| Prompt | "Give hints" becomes "Help the student" |
| Model id | The new model follows instructions more literally |
| Settings | Lower effort, smaller output limit |
| Tools and output schema | A renamed tool, a new field |
| Search settings | 3 documents instead of 8 |

These parts are tuned together. The best prompt for one model is often not the best for the next. So test them together, release them together and roll them back together, under **one id**. Write this id on every logged answer. Then "since when is it bad?" takes one query.

### Pinning: what does a model name promise?

**Pinning** means naming an exact version and not "the latest". An **alias** is a name whose target can change. Check what the name you use promises, because providers differ (December 2026):

| | Name | Notice before the end |
| --- | --- | --- |
| **OpenAI** | GPT-6 ids have no separate dated versions | At least 6 months for general models, 3 for special ones, previews as little as 2 weeks |
| **Claude** | From generation 4.6 on, an id is one fixed model, also without a date | At least 60 days |
| **Gemini** | Exact ids, plus `latest` names that move, with two weeks' notice by e-mail for breaking changes | A date per model on the deprecations page |

The end also looks different. With Claude, a call to a retired model fails with a 404. Google has sent calls for some retired models to a **replacement**: since 1 December 2026, `gemini-3.5-flash-lite` answers requests for `gemini-2.5-flash`, and `gemini-3.8-flash` answers those for `gemini-2.5-pro`, each at the price of the new model. No error, but another model. Log the model name from the **response** and set an alert when it isn't the one you asked for.

### Behaviour can change without a version change

Even with a pinned model, answers can shift:

- The provider changes the system around the model: routing, safety filters, hardware. Anthropic's documentation says openly that this can cause small differences under the same model id.
- Your documents changed, so the search finds other text.
- Users changed: new questions, a new season, a new language.
- A date passed: "the current school year" now means something else.

You can't prevent this, but you can notice it. That is the job of a nightly eval on the live version.

### The steps of a careful release

```mermaid
stateDiagram-v2
  [*] --> Offline
  Offline --> Shadow: gate passed
  Shadow --> Canary: no surprises
  Canary --> Full: signals fine
  Offline --> [*]: rejected
  Canary --> Rollback: signals bad
  Full --> Rollback: problem found
  Rollback --> Offline: fix and retry
```

1. **Offline gate.** The new bundle runs on the test set and is compared with the live one.
2. **Shadow.** Real requests also go to the new bundle in the background. Users never see its answers. You learn about cost, speed, errors and strange inputs.
3. **Canary.** A small share of users, perhaps 5%, gets the new bundle. You compare signals between the groups.
4. **Full.** Everybody gets it. The old bundle stays ready for some weeks.

Not every change needs all four. A corrected typing error can go from step 1 to step 4. A new model for a feature that acts on accounts takes every step.

### Rollback, and what can't be rolled back

If the bundle is chosen by configuration, going back takes seconds and no deployment. Test it before you need it. Some things don't come back so easily:

- **Actions** that the new version already took, such as sent messages.
- **Stored conversations.** They may contain parts that only the new model understands, for example its hidden thinking blocks.
- **Embeddings** (the number lists used for search). Vectors from two models can't be compared, so a new embedding model needs a second index, not a flag.
- **The old model itself,** if the provider has retired it.

> [!NOTE]
> **Coming from mobile or backend:** this is a staged rollout with a feature flag, as in Google Play. Two things are new. A "build" now contains text and a model that you don't own. And a crash-free rate doesn't show the damage, because a wrong answer never crashes.

## Code examples

### The bundle

The object can't be changed after creation, and its id is calculated from the content. Nobody can edit the prompt and forget to change the version.

```python
import hashlib, json
from dataclasses import asdict, dataclass, replace

@dataclass(frozen=True)
class Release:
    model: str
    prompt: str
    effort: str = "low"
    max_output_tokens: int = 2000
    tools: tuple[str, ...] = ()

    @property
    def id(self) -> str:
        raw = json.dumps(asdict(self), sort_keys=True).encode()
        return hashlib.sha256(raw).hexdigest()[:8]

current = Release("gpt-6-luna", "Give one hint. Never give the full solution.")
candidate = replace(current, model="gemini-helium")
print(current.id != candidate.id)                                # -> True
print(current.id == replace(candidate, model="gpt-6-luna").id)   # -> True
```

In a real project, the prompt lies in a file and the tools have their own versions. Store each released bundle once in a table with its id, date, author and eval result. The log rows then need only the id.

### Choosing a release for a request

Two rules make a canary usable. The same person always gets the same version, and a running conversation doesn't change its version in the middle.

```python
def share(user_id: str, rollout: str) -> float:
    digest = hashlib.sha256(f"{rollout}:{user_id}".encode()).digest()
    return int.from_bytes(digest[:8]) / 2**64

def choose(user_id: str, started_with: str | None, percent: float,
           live: Release, canary: Release) -> Release:
    known = {live.id: live, canary.id: canary}
    if percent > 0 and started_with in known:
        return known[started_with]             # finish as it began
    if share(user_id, rollout="hints-7") < percent / 100:
        return canary
    return live

users = [f"u{i}" for i in range(2000)]
in_5 = {u for u in users if choose(u, None, 5, current, candidate) is candidate}
in_20 = {u for u in users if choose(u, None, 20, current, candidate) is candidate}
print(len(in_5), len(in_20), in_5 <= in_20)               # -> 102 397 True
print(choose("u1", candidate.id, 0, current, candidate) is current)  # -> True
```

The third value shows a nice property: when you go from 5% to 20%, nobody falls back to the old version. The last line is the emergency switch. At 0% even running conversations return to the live release.

The name of the rollout is part of the hash. Without it, the same unlucky 5% would test every experiment.

### Shadow traffic

The user gets the live answer at once. The candidate runs afterwards, and nothing that happens to it may reach the user.

```python
import asyncio

log: list[str] = []
tasks: set[asyncio.Task] = set()

async def live(question): return "Hint: look at the verb."
async def broken_candidate(question): raise TimeoutError("too slow")
async def good_candidate(question): return "Think about the tense."

async def shadow(candidate, question, live_answer):
    try:
        async with asyncio.timeout(30):
            answer = await candidate(question)
        log.append(f"compare: {live_answer!r} / {answer!r}")
    except Exception as error:                 # never let it escape
        log.append(f"shadow failed: {type(error).__name__}")

async def answer(question, candidate):
    result = await live(question)
    task = asyncio.create_task(shadow(candidate, question, result))
    tasks.add(task)                            # keep a reference until done
    task.add_done_callback(tasks.discard)
    return result

async def main():
    print(await answer("He go to school?", broken_candidate))
    print(await answer("He go to school?", good_candidate))
    await asyncio.gather(*tasks)
    print(*log, sep="\n")

asyncio.run(main())
```

```text
Hint: look at the verb.
Hint: look at the verb.
shadow failed: TimeoutError
compare: 'Hint: look at the verb.' / 'Think about the tense.'
```

In production, put the shadow call into a job queue, and take only a sample of the traffic: a full shadow doubles the bill. Two more rules. A shadow agent gets **read-only or fake tools**, or the customer is booked twice. And if the candidate belongs to a new provider, check first that you may send user data there.

### Watching the canary

Decide the stop rules before the start. Then a tired person at night doesn't need to discuss them.

```python
def canary_verdict(live: dict, canary: dict, min_chats: int = 300) -> str:
    if canary["errors"] >= 5 and canary["errors"] / canary["chats"] > 0.05:
        return "roll back: errors"             # don't wait for 300 chats
    if canary["chats"] < min_chats:
        return "wait: too few chats"
    for name, allowed in [("escalated", 1.3), ("cost_usd", 1.5)]:
        ratio = (canary[name] / canary["chats"]) / (live[name] / live["chats"])
        if ratio > allowed:
            return f"roll back: {name} x{ratio:.1f}"
    return "continue"

live = dict(chats=9500, errors=60, escalated=950, cost_usd=38)
print(canary_verdict(live, dict(chats=80, errors=1, escalated=9, cost_usd=0.4)))
print(canary_verdict(live, dict(chats=500, errors=4, escalated=52, cost_usd=4.1)))
print(canary_verdict(live, dict(chats=500, errors=4, escalated=52, cost_usd=2.2)))
```

```text
wait: too few chats
roll back: cost_usd x2.0
continue
```

The second canary has good answers and is still stopped, because each chat costs twice as much. New models often write more or think longer, so the price list alone doesn't show the bill.

### Which model really answered?

```python
from google import genai

client = genai.Client()
asked = "gemini-helium"
result = client.interactions.create(
    model=asked, input="Give me one hint: He go to school?")
if result.model != asked:
    print("ALERT: asked for", asked, "got", result.model)
```

OpenAI and Claude responses have a `model` field too, and Gemini's older `generate_content` calls it `model_version`. If you use an alias on purpose, the names will differ, so compare with a list of expected names. Whether a provider always reports a silent replacement here isn't guaranteed. The date on the deprecations page is still your main source.

## Changing the model or the provider

### The checklist

| Area | What to check |
| --- | --- |
| Request | Rejected settings, required fields, message roles |
| Limits | Output limit, thinking tokens inside it, rate limits of your account |
| Tokens | The same text can be a different number of tokens |
| Tools and schemas | Unsupported keywords, forced tool choice, parallel calls |
| Answers | Length, tone, refusals, language, format |
| Caching | Rules and minimum sizes differ, and the cache starts empty |
| Data | Contract, region, storage time, use for training |
| History | Can old conversations be continued by the new model? |

Some examples of real breaks on the way to current models: `temperature` is rejected, a pre-written start of the answer is rejected, and a small output limit gives empty answers, because hidden thinking uses it up.

### A calm order of work

1. **List** where the old model is used: code, batch jobs, evals, judges, scripts, mobile apps.
2. **Baseline.** Run the unchanged prompt on the new model. Fix errors from the request first.
3. **Adapt.** Read failures, remove old workarounds, change one thing at a time. (The Debugging and Improving Prompts topic shows how.)
4. **Judge again.** If the judge model is also being retired, change it separately. Never change player and referee on the same day.
5. **Shadow, canary, full,** with the old bundle ready.
6. **Clean up.** Remove the old bundle and its key when the last conversation is finished.

Start when the retirement is announced, not in the last week. Better still, test a new model when it comes out, while the old one still has a year to live.

### The app store problem

A mobile app lives for years on phones that nobody updates. If the app contains a model name, a prompt or a provider's response format, you can never change it for these users.

| Keep on the server | The app may know |
| --- | --- |
| Model, prompt, settings, provider | A feature name: `homework_hint` |
| Provider's event format | Your own small event format |
| Limits and prices | "3 questions left today" |
| Which release a user has | Nothing. It only sends a user token |

Three habits keep old apps working. The app ignores event types and fields that it doesn't know. The app sends its version, so that the server can leave out new kinds of content. And a **remote switch** can hide the feature with a friendly message, in case everything else fails.

## Pitfalls and interview traps

> [!TRAP]
> **Changing model and prompt in one step.** If quality falls, you don't know why. First the old prompt on the new model, then the new prompt.

> [!TRAP]
> **Thinking that "same API" means "same behaviour".** The call works, the JSON is valid, and the tone, length and refusals are different. Only an eval shows it.

> [!TRAP]
> **Keeping a rollback that no longer works.** The old model is retired, or the database has changed. Send a few real requests through the old bundle each week, as long as you count on it.

> [!TRAP]
> **Letting each request choose its version by chance.** A user then gets two characters in one conversation, and the comparison is worthless. Choose by user or conversation.

> [!TRAP]
> **Forgetting the hidden users of a model.** The judge in your evals, a nightly batch job and a script on someone's laptop will fail on the same day.

## Interview questions

### Q1. What do you version in an AI feature?

Everything that shapes the answer, as one bundle: prompt, model id, settings such as effort and output limit, tool definitions, output schema and search settings. The bundle gets one id, calculated from its content, and each logged answer carries this id.

I do it this way because the parts depend on each other. A prompt was tuned for one model. If I roll back only the prompt, I get a combination that nobody has ever tested.

Code has its own version in git, and I log this too. But the bundle can change without a deployment, through a flag, and that is exactly why it needs its own id. In an incident, my first query groups bad answers by this id.

### Q2. Should you always pin a model version?

In production yes, whenever the provider offers it. I want to choose the day on which behaviour changes. With a moving alias, the change comes to me on a random Tuesday, and my evals ran against a different model.

Pinning has a price. The version will be retired one day, so it is a date in my calendar and not a permanent solution. I also miss improvements until I test them.

An alias is fine for prototypes, internal tools and a scheduled job that tests the newest model. In any case I log the model name in the response, because a retired id may be answered by a replacement without an error.

### Q3. What is the difference between shadow and canary?

In a shadow release, the new version gets copies of real requests, but users only see the old answers. The risk for users is nearly zero. I learn about errors, speed, cost and differences on real inputs. I can't learn how people react, because they never see it.

In a canary, a small share of users really gets the new version. Now I see behaviour: do they ask again, do they call support? In exchange, a mistake hurts real people, so I keep the share small and define stop rules.

I use shadow for large changes, such as a new provider, and a canary for nearly everything. For agents, a shadow must have read-only or fake tools.

### Q4. How do you roll back a bad prompt?

Quickly and without a deployment. The release is chosen by configuration, so I set the canary share to 0% or point "live" to the previous bundle. That takes seconds. I don't write a new fix under pressure.

Afterwards I look at what remains. Did the bad version send messages or change bookings? Then I need a list of these cases, which I get from the release id in the logs. Did it write wrong answers into a cache? The bundle id must be part of the cache key.

Then the usual work: reproduce, add the case to the test set, fix, and go through the gate again.

### Q5. What is wrong with this mobile code?

```dart
final response = await http.post(
  Uri.parse('https://api.provider.example/v1/responses'),
  headers: {'Authorization': 'Bearer $providerKey'},
  body: jsonEncode({
    'model': 'some-model-2026-05',
    'instructions': 'You are a homework helper. Give hints only.',
    'input': question,
  }),
);
final text = jsonDecode(response.body)['output'][0]['content'][0]['text'];
```

The worst problem is the provider key inside the app. Anyone can extract it and spend money on my account.

For releases it is just as bad. Model, prompt and the provider's format are frozen in every installed version. When the model is retired, the feature dies for all users who don't update. I can't fix the prompt, run a canary or change the provider. And reading `output[0]` breaks as soon as another item, such as reasoning, comes first.

The app should call my backend with a feature name and the question. The backend picks the release and returns my own stable format.

### Q6. A provider announces the retirement of your model in 60 days. What is your plan?

Week one: I list all uses, including batch jobs, judges and scripts, and export the usage by key from the provider's console to find forgotten ones. I run the unchanged prompt on the suggested replacement and on one alternative.

Weeks two to four: I fix request errors, read failures and adapt the prompts. Hard features first, because they decide the date.

Then shadow for some days, a canary, and full release by about day 40. The remaining time is my reserve. The old bundle stays ready until the last week.

I also tell the client early, with the expected change in cost. And I use the chance to add missing test cases, so that the next migration is shorter. It will come.

### Q7. How do you compare the cost of the old and the new model?

On real requests, not with the price list. The same text can be a different number of tokens, the answers can be longer, and thinking tokens are paid as output. An agent may also take more or fewer steps.

So I run both bundles on the same 200 logged requests and compare the cost per request and per successful result. I also include the cache, because a new model starts with an empty one, and the rules differ.

A model with half the price per token can cost more per chat. The opposite happens too: a more expensive one needs fewer steps. I put quality, cost and speed into one table, and then the decision is usually easy.

### Q8. Quality got worse, but nothing was released. What are the possible causes?

I check from the outside inwards. Is the model in the responses still the one I ask for? Did the provider report a change or an incident? Did our documents change, for example a deleted page that the search now misses? Did the traffic change: a new market, exam season, a bot? Did somebody edit a flag or a prompt in an admin panel?

The nightly eval helps to separate these. If the fixed test set also got worse, the model or our data changed. If the test set is stable, users are asking new things.

Then I look at the release id and the first bad day in the logs. "Nothing was released" often means "nobody told me", so I make sure that flag changes and document updates are logged as events too.

### Q9. How do you handle conversations that are open while you switch models?

I let them finish with the release that they started with. The conversation stores the release id, and the selection respects it. The change then only affects new conversations.

There is a technical reason too. The history may contain things that only one model can use, such as thinking blocks, call ids or a state stored at the provider. Moving in the middle can cause errors or strange answers.

If I must switch, for example because the old model fails, I convert the history into plain text turns and leave out provider-specific parts. For very old conversations I set a limit, for example 30 days, and then start with a short summary. Otherwise the old release never ends.

### Q10. When would you skip the canary?

When the change can't hurt or when waiting hurts more. A corrected phone number in the prompt should reach everybody at once. The same holds for a security fix, or if the live version is clearly broken.

With very small traffic a canary doesn't prove much: 5% of 40 chats a day is two chats. Then I rely on the offline test, release to everybody during working hours, and read the first 20 conversations myself.

I don't skip the offline gate. It takes minutes, and "just a small prompt change" is the sentence that comes before most of these incidents.

> [!SENIOR]
> Show that the process depends on risk. A team that treats a typing error like a new model gets slow, and a slow process gets ignored just when it matters.

### Q11. How do you design an AI product so that changing the provider is possible, without paying for it every day?

I keep a thin layer of my own: features call `hint(question)` and not an SDK. Prompts, model names and settings live in the bundle. Tools and output formats are my own types. The app only knows my API.

I don't build a perfect abstraction over all providers. That costs features such as caching or thinking controls, and the prompts need tuning for each model anyway.

What really makes a change possible is the test set. With it, I can judge another provider in two or three days. Without it, the best adapter only moves the problem. About twice a year I run the set on one alternative, so I know the price of moving before someone asks.

> [!SENIOR]
> Say what readiness costs and what it is worth. A yearly test with a second provider is cheap insurance. Running two providers all the time is a cost that most small products can't justify.

### Q12. The new model is better on average, but a group of customers hates it. What do you do?

I take it seriously and split the numbers. Often the group has something in common: a language, long documents, or experts who liked short answers. The average hides them because they are few.

I read their conversations and the matching test cases. If the test set has no such cases, that is my first finding, and I add them.

Then I have options. I can fix the prompt, for example the length of the answers. I can keep the old release for this group for a while, since the selection already supports it. Or I can accept the loss, if the gain elsewhere is much larger, and tell them honestly. What I avoid is keeping two versions forever, because each one must be tested, paid for and migrated.

## Problem solving

### Problem 1: Old apps send a model name

In an earlier version, your app sent the model name to your backend: `{"model": "gpt-5-mini", "text": "..."}`. 30% of users still have that version. The model has been switched off. Write the server code that keeps them working, and describe how you end this situation.

#### Solution

Treat the old name as a **label for a feature level**, not as a model. The server translates it.

```python
LEGACY = {"gpt-5-mini": "hints-small", "gpt-5": "hints-large"}
RELEASES = {"hints-small": "gpt-6-luna", "hints-large": "gpt-6.2-sol"}

def resolve(body: dict) -> str:
    feature = body.get("feature") or LEGACY.get(body.get("model", ""))
    return RELEASES.get(feature, RELEASES["hints-small"])

print(resolve({"model": "gpt-5-mini", "text": "..."}))    # -> gpt-6-luna
print(resolve({"feature": "hints-large", "text": "..."})) # -> gpt-6.2-sol
print(resolve({"model": "anything-else", "text": "..."})) # -> gpt-6-luna
```

An unknown name gets the small model. Never pass the text from the app on to the provider: anybody could choose the most expensive model on your bill.

To end it:

1. New app versions send only `feature`.
2. Log how many requests still use the old field, by app version.
3. Test the new model's answers with the **old app's screen**. Longer answers may not fit.
4. When usage is below 1 to 2%, show these users a message to update. Keep the translation table until then. It costs nothing.

### Problem 2: Write the release plan

A clinic's assistant answers patients and can move appointments. You want to change to a new model from a different provider, which promises half the cost. There are 300 chats a day. Write the plan with stop rules.

#### Solution

**Before anything:** the contract and data questions. It is health data, so where is it processed, how long is it stored, is it used for training? If this isn't settled, the project stops here.

**Offline (week 1 to 2).** Run the old prompt on the new model, then adapt. The gate: no critical case fails (emergencies, medicine, someone else's appointment), other scores are not worse by more than 2 points, and the measured cost is lower by at least 30%.

**Shadow (3 days, 30% of chats).** Reading tools only. "Move appointment" is recorded and not executed. Compare: would both have moved the same appointment to the same time?

**Canary.** 10% is 30 chats a day, so numbers alone won't decide. In the first week, a person confirms each change that the canary makes, and somebody reads all its chats. Then 50% for another week.

**Stop rules, written down:** any wrong change of an appointment, any missed emergency, an error rate above 5%, or handovers to staff 30% above the live group. Anybody on duty may set the share to 0% without asking.

**After:** the old release stays ready for four weeks, with the old provider's contract active. Report to the clinic: quality, real cost per chat, and open points.

If the total saving is only 40 dollars a month, I would say so before starting. Three weeks of work and new risk may not be worth it.

## Recap

- Behaviour comes from prompt, model, settings, tools and data together, so version them as one bundle.
- Put the bundle id on each answer, and log the model name that the response reports.
- Pin exact versions, know the retirement dates, and plan migrations as normal work.
- Quality can change without a release: providers, documents and users all move.
- Offline gate, shadow, canary, full. Choose the steps by risk.
- Users and conversations stay on one version. A shadow never touches real tools.
- Rollback is a configuration change, tested before you need it.
- First the old prompt on the new model, then improvements, and never a new judge at the same time.
- The mobile app knows features and your own format, never model names, prompts or keys.
