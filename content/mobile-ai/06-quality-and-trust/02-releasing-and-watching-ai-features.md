---
title: Releasing and Watching AI Features
summary: "Three clocks change an AI feature and you own only two: staged rollouts for models you didn't release, switches by model, a log line without content, five numbers, and the first two hours of a bad day."
level: senior
tags: [ai, release, monitoring, on-device, ios, android, feature-flags]
checked: 2026-12-31
---

## Overview

An app for dog walkers has a button that turns short notes into a friendly message for the owner. The day after a system update, a product manager asks why nobody uses it any more. The team looks at its one chart, the error rate. It's 0.4 percent, as always. Then somebody counts from the other end:

```text
system     opened  had button  tapped  got an answer  error rate
iOS 27.2   10,000       8,100   3,240          3,227        0.4%
iOS 27.3   10,000       2,300     920            916        0.4%
```

After the update, most phones reported "model not ready", and the app did what it should: it hid the button. Where nobody can tap, nobody gets an error. The chart counted failures per tap, so it couldn't see that the taps were gone.

An AI feature in an app can change without a release of yours, get worse without an error, and disappear without a complaint. The normal tools, crash rate and staged rollout, watch the version of your **app**. The thing that changed is somewhere else. MetricKit and Android vitals show crashes, hangs and battery use, and they can't know that an answer was wrong.

Interviewers ask how you'd roll out such a feature, what you log when the content is private, which numbers you'd look at, and what you do on the day when it goes wrong. The topic Releasing and Changing Models in the AI Engineering track covers the server side. This page is about phones that you can't reach.

## How it works under the hood

### Three clocks

| What changes | Who decides | How fast you can take it back |
| --- | --- | --- |
| Your app version | You, then the store, then the user | Days, and never for everybody |
| Your configuration: switches, prompts, limits | You | Minutes to a day |
| The model on the phone | Apple or Google | Not at all |

The third clock is new. A phone gets a new system version, and with it perhaps a new model. Your app version stays the same, so every chart that groups by app version shows nothing.

The answer has two parts. Put the model's name into every log line and every chart. And use the second clock to react to the third: you can't roll back the model, but you can stop using it.

### What a store rollout can and can't do

**App Store**, phased release, December 2026: over seven days, a random sample of users with automatic updates gets the version: 1, 2, 5, 10, 20, 50 and 100 percent. You can pause for up to 30 days, as often as you like. Anybody can still download the version by hand.

**Google Play**, staged rollout: you choose the share and raise it yourself. You can start with certain countries. The first release of an app can't be staged. You can halt even a finished rollout, and then everybody who doesn't have the version yet gets the one before.

Neither store takes a version back from a phone. The people who have it keep it, and the repair is a new release.

Then look at the numbers. Suppose the app has 60,000 users a day, 30 percent of the phones have a model, and 8 percent of those people try the feature:

| Day | Share | Tries that day | Tries in total |
| --- | --- | --- | --- |
| 1 | 1% | 14 | 14 |
| 3 | 5% | 72 | 115 |
| 4 | 10% | 144 | 259 |
| 5 | 20% | 288 | 547 |
| 7 | 100% | 1,440 | 2,707 |

On day one, crashes are visible and quality isn't: 14 tries tell you nothing. That's why the store rollout is for the **code**, with the AI switched off or limited. The feature gets its own rollout by switch, slower, and stops at a level where you have a few hundred tries.

### Treat an unknown model like a release

This is the idea that most teams miss. Your switch rules shouldn't list only the models that you know. They need a last line for **every model you've never seen**:

- known model, tested: everybody, with its own prompt
- known model with a problem: off
- unknown model: 10 percent, until you've run your test set and read the numbers

Now a system update that brings a new model starts its own staged rollout by itself, at night, while you sleep. Without this line, all users with the new system get an untested combination on the same day.

What do the other 90 percent see? The version without AI, which exists anyway. If that feels too hard for a harmless feature, choose 50. The number is a product decision, the line isn't.

```mermaid
flowchart TD
  A["Phone asks: may I?"] --> B{"Rules loaded, now or earlier?"}
  B -->|no| C["Version without AI"]
  B -->|yes| D{"Model known?"}
  D -->|no| F["On for 10 percent"]
  D -->|yes| G{"Tested and good?"}
  G -->|yes| E["On, with its prompt"]
  G -->|no| C
```

### Rules for the switch itself

- **Off must be a finished screen.** The normal form is the first thing you build. A grey button with "temporarily unavailable" isn't a fallback.
- **No rules, no feature.** On a fresh phone without network, the default is off. If the default is on, your switch doesn't reach exactly the phones with a bad connection.
- **Keep the last known rules,** and check them when the app comes to the front. Know your real delay: a phone that nobody opens can't hear you, and nobody uses the feature there either.
- **Switch by feature and model,** and by system version if you must. One switch "AI off" for everything means that you'll hesitate to use it.
- **Write why and until when.** A model that was switched off in December for a reason that nobody remembers is still off in June.

Changing a prompt from outside is useful for the same reason. Treat it like code: tested per model, with a version, with a review. Never let the configuration decide what may leave the phone. A rule such as "use the cloud instead" changes a promise, and it belongs into the app and its privacy text.

### Log the event, never the content

You need to know how it goes, not what people wrote. A useful line has no free text at all:

| Field | Values |
| --- | --- |
| feature, prompt version | From your list |
| model, system version | From your list, or "other" |
| result | answer, refused, busy, too long, stopped, error |
| after | kept, edited, deleted, unknown |
| waiting time, token counts | Whole numbers |

"From your list" is the trick. Content leaks into logs through friendly fields: an error message that quotes the input, a "reason", a title. If only listed words and whole numbers are allowed, a note about a sick dog can't get in by accident. In Swift or Kotlin, enums do this for you: the logging function takes no `String`.

One more line is easily forgotten: an event for "the user **could** have used it, and here is why not". That's the line which was missing in the opening.

### Five numbers

| Number | Question | Counted over |
| --- | --- | --- |
| Offered | Who has the button at all? | People who opened the screen |
| Finished | Does it end with an answer? | Taps |
| Kept | Was it any use? | Answers |
| Waited | How long, for the slowest tenth? | Answers |
| Reported | Was it harmful or absurd? | 1,000 answers |

Every number is split by model, and each of the first two hides a problem that the other shows. For "kept", divide into kept as it was, edited, and deleted. None of these is good or bad alone. If "kept without a change" climbs to 98 percent, perhaps nobody reads any more.

Set alarms on a **change** against last week for the same model, and for new models from the first few hundred answers. A fixed limit is wrong for half of your models.

### Buttons that mean something

A thumb down says that somebody was annoyed. Three things make a report useful:

- **Reasons to tap,** in the words of the feature: "wrong dog", "sounds rude", "something is missing". Each leads to a different repair.
- **The model and prompt version** are attached by themselves.
- **The text only with a yes.** Show exactly what would be sent, let people remove parts, and send nothing if they close the window. The reason alone is already worth something.

A separate path is for harmful content. Google Play demands reporting inside the app from chatbots and image generators, for example. Apps that only summarise a text are excluded (policy page read on 31 December 2026). The topic Privacy and Store Rules has the details.

For Apple's own model there's a third path: a bad refusal or a wrong answer can be packed as feedback for Apple. The code is below.

### Stamp what you save

The message is stored, synced and perhaps sent. When you learn a week later that one model mixed up names, which stored texts came from it?

Save three small fields with each generated text: model, prompt version, and whether a person changed it. They contain nothing private. With them, your next release can find the affected texts on the phone and mark them "please check". Without them, you can only write to everybody.

> [!NOTE]
> **Coming from mobile or backend:** on a server, you'd run a query and repair the rows. Here the rows are on 50,000 phones, and only code that you ship can reach them. So the search must be possible locally, by fields that you saved on the first day.

> [!SENIOR]
> Offer a trade in the interview: less rollout ceremony, more switches. A team that can turn off one feature for one model within an hour may release boldly. A team that needs a store review to stop something has to be careful with everything.

## In practice

The Python part was run. The Swift part follows Apple's documentation of December 2026 and was not compiled.

### Rules with a last line

```python run=switch
import hashlib

RULES = [   # first match wins; the last line is for every model we don't know
    {"model": "core3", "share": 100, "prompt": "v7"},
    {"model": "coreAdvanced3", "share": 100, "prompt": "v7-large"},
    {"model": "nano3", "share": 0, "why": "names swapped, 4 Dec"},
    {"model": "*", "share": 10, "prompt": "v7"},
]

def bucket(install_id: str, model: str) -> int:
    raw = f"owner-message/{model}/{install_id}".encode()
    return int(hashlib.sha256(raw).hexdigest(), 16) % 100

def decide(model: str, install_id: str, rules=None) -> str:
    for rule in rules or []:
        if rule["model"] in (model, "*"):
            on = bucket(install_id, model) < rule["share"]
            return rule["prompt"] if on else "off"
    return "off"            # no rules ever loaded: the version without AI
```

Ten thousand phones, and a system update that brings a model called `core4` (an invented name):

```python run=switch
phones = [f"phone-{i}" for i in range(10_000)]
for model in ["core3", "nano3", "core4"]:
    on = sum(decide(model, p, RULES) != "off" for p in phones)
    print(f"{model}: {on / len(phones):.1%} have the button")
print("rules missing:", decide("core3", "phone-1"))
```

```text output
core3: 100.0% have the button
nano3: 0.0% have the button
core4: 9.8% have the button
rules missing: off
```

The bucket comes from a random id of this installation, so the same phone gets the same answer each day. Nobody sees a button that comes and goes. Raising the share from 10 to 30 keeps the first tenth. The model's name is part of the hash, so it isn't always the same unlucky people who go first.

### A report for Apple

```swift
let issue = LanguageModelFeedback.Issue(
    category: .incorrect,
    explanation: "The message names the wrong dog."
)
let data = session.logFeedbackAttachment(
    sentiment: .negative,
    issues: [issue],
    desiredResponseText: "Bella had a quiet walk today."
)
```

The result is JSON data that you save as a file and add to a report in Apple's Feedback Assistant. It contains the **whole conversation** of the session. So use it with your own test texts, or after a clear yes.

### The first two hours

The alarm says: "deleted" went from 6 to 31 percent for one model since this morning.

1. **Stop** (minutes). Switch off this feature for this model. You need no cause for that, and it costs little, because the form is there.
2. **Size.** How many people, since when, which system versions, which languages? The log has it.
3. **Reproduce.** Run the golden set on a phone with this model. Read ten bad answers. Your own test texts, since you don't have theirs.
4. **Already out?** Were texts sent or only drafted? This decides whether you must tell anybody.
5. **Say something.** Two sentences for support: what users see, what they should check.
6. **Way back.** New prompt, test set, then 10 percent and not 100.

Write down at which minute each step happened. The most useful number for the next plan is the time between the alarm and the first phone that really stopped.

## Pitfalls and interview traps

> [!TRAP]
> **Counting only per tap.** If the button disappears, the error rate stays perfect. Count from the people who opened the screen, with a reason for "not offered".

> [!TRAP]
> **Watching by app version.** The system replaced the model, and your version is the same. Group by model and system version first.

> [!TRAP]
> **A default of "on" when the rules can't be loaded.** The switch then fails for phones that are offline or blocked, and you believe that it's off everywhere.

> [!TRAP]
> **"We log prompts for a week, just until it's stable."** The promise to the user doesn't have such a week, and old app versions go on logging for a year.

> [!TRAP]
> **Trusting a phased release for quality.** At 1 percent you see crashes. A few dozen tries say nothing about answers.

## Interview questions

### Q1. How do you roll out a new AI feature in a mobile app?

In two separate steps. First the code goes out through the store's staged rollout with the feature switched off. That shows crashes and old bugs.

Then I switch the feature on from outside, by model: first our own team, then 10 percent of the people whose phone has a tested model. I stay there until I have a few hundred answers, because quality can't be seen in twenty. I look at how many had the button, how many got an answer, and what they did with it.

A model that I haven't tested, for example after a system update, gets a small share automatically and never everybody.

The way back must exist before the first user: a switch that works within an hour, and a screen that is complete without AI. A store can't take a version back from people who have it.

### Q2. What do you log for an on-device AI feature if the content is private?

Facts about the event and nothing that a person wrote. Feature, prompt version, model name, system version, result from a fixed list, waiting time, token counts, and what happened afterwards: kept, edited, deleted.

I also log when the feature was not offered and why, for example "model not ready", since that's how whole groups of users disappear.

To make it safe, fields accept only listed words and whole numbers. Free text gets in through friendly doors such as error messages that quote the input. An enum in the logging function closes them.

If I need real examples, I ask the user at that moment, show exactly what will be sent, and accept a no. Ten examples with permission teach me more than a million hidden ones that I may not have.

### Q3. Which numbers tell you whether an AI feature in an app is healthy?

Five, each by model. How many people were offered it, among those who opened the screen. How many taps ended with an answer. How many answers were kept, edited or deleted. How long the slowest tenth waited. And how many reports came per thousand answers.

The first is the one that teams forget. If a system update leaves the model missing on many phones, usage collapses while the error rate stays at zero.

I compare each number with last week for the same model, not with a fixed limit, because a small model on an older phone has a different normal.

I'm careful with "kept". It can rise because the answers are good, or because people stopped reading. So once a month somebody looks at a sample from users who agreed.

### Q4. Your app didn't change, but users say that the AI answers got worse. How can that be?

The model on the phone is part of the system. A system update can replace it, and my app can't pin the old one. Google can also update its model through its own service. If part of the feature runs in the cloud, that model may have changed too.

I'd check by grouping "edited" and "deleted" by model name and system version. If only one combination is worse, that's the answer. If all are worse, I look at what we changed from outside: a prompt or a rule in the configuration.

Then I switch the feature off for that combination, run my test set on such a phone, and write a prompt for the new model. It comes back at 10 percent first.

If I didn't log the model name, I can only guess, so that field would be my first repair.

### Q5. What is wrong with this kill switch?

```swift
let config = try? await remote.fetch()
if config?.aiEnabled ?? true {
    showSummaryButton()
}
```

If the request fails, `config` is nil and the feature is on. So the switch doesn't work for phones that are offline or have a blocked connection, and on a bad day I believe that it's off everywhere.

It waits for the network before the screen is complete, each time. I'd keep the last known rules on the phone, use them at once, and refresh in the background.

It's one switch for everything. If one model on one system version has a problem, I must turn it off for all, and I'd hesitate. I want a rule by feature and model.

And I can't see an "off" design. If the button just vanishes, is the form still useful? I'd also log which rule was used, otherwise I can't prove that the switch arrived.

### Q6. How does a phased release on the App Store differ from a staged rollout on Google Play?

On the App Store it's a fixed plan: seven days with 1, 2, 5, 10, 20, 50 and 100 percent of users with automatic updates. I can pause for up to 30 days. Anybody can still get the version by hand.

On Google Play I choose the share and raise it myself. It never grows alone. I can limit it to countries at the start.

What they share matters more: neither takes a version back. After a halt, people who have it keep it, and the repair is a new version.

For AI features, both have the same gap. They stage my code, not the model, which arrives with the system. So I use the store rollout for crashes and my own switch by model for quality.

### Q7. When should a report button send the user's text, and how?

Only when the user says yes at that moment. The button first offers reasons to tap, in the words of the feature: wrong name, something missing, sounds rude. The reason, the model and the prompt version are useful without any text.

Then a second step: "Send the text too?" It shows exactly what goes out, input and answer, editable, with the box not ticked. If the window is closed, nothing is sent.

On the receiving side, few people have access, and the text is deleted after a fixed time. Whoever repairs the bug writes an invented example with the same structure for the test set, so the original isn't needed any longer.

For harmful content there must be a simple way too. For apps such as chatbots, Google Play demands reporting inside the app. A person must read what comes in.

### Q8. (Senior) A new system version appears tonight and may contain a new model. Your team sleeps. What happens in your app?

If it's prepared well, nothing dramatic. The app asks for the model's name. It isn't in the rules, so the last line applies: 10 percent of these phones get the feature with the general prompt, the others see the normal form.

Phones that still download the model report "not ready". They hide the button, log the reason, and check again later. In the morning my chart shows more "not offered", which I expect and don't fix.

We then run the test set on a phone with that version and read the changed cases. If it's fine, the model gets its own rule with 100 percent. If not, it gets zero and a new prompt.

Of course I'd rather know all this from the beta. The last line is for what the beta didn't show, or for phones that I never thought of.

### Q9. (Senior) An on-device model mixed up two people's names for a week. How do you clean up?

First stop it for that model by switch. Then find out how far it went. The texts are on the phones, so I can't query them.

If I saved the model and prompt version with each text, my next release can find the affected ones locally. I'd show them to the user: "These 12 messages may contain a wrong name", with a quick way to check. I wouldn't regenerate them silently, because people may have edited or sent them.

For messages that were already sent, users must decide. I give them the facts and a text for the recipient. Depending on the content, legal decides whether somebody has to be informed officially, so I ask on the first day.

Without the stamp, I can only limit it by date and warn too many people. So after this I'd add it to every feature that stores generated text.

### Q10. (Senior) Who should be on call for an AI feature that runs only on phones?

The pager needs less than people think, because the strongest action is a switch. So the first line can be whoever is on call for the app, with a page of five lines: how to see the numbers by model, how to switch off, whom to tell. They may use it without asking. A feature off for one night is cheap.

The team that owns the feature does the rest in working hours: reproduce, new prompt, slow return. It also has a person per week who reads the reports.

I'd set only two alarms that wake somebody: "deleted" or reports jump for a model with enough answers, and the switch wasn't received. Everything else is a chart for the morning.

We practise it twice a year and measure how long it takes until phones stop.

## Problem solving

### Problem 1: Read the morning chart

A recipe app shortens instructions on the phone. This is Thursday morning, the day after a system update. What do you do first, second and not at all?

```text
model    offered  finished  kept  edited  deleted   answers
core3        74%       99%   71%     22%       7%    18,400
nano4        69%       97%   70%     23%       7%     9,100
nano3        66%       61%   72%     21%       7%     2,050
other        10%       99%   38%     20%      42%       310
```

#### Solution

**First, "other".** That's the new model, at 10 percent through the last rule. Of its 310 answers, 42 percent were deleted, against 7 percent elsewhere. 310 are enough to see such a difference. Set its share to zero, run the test set on a phone with the new version, and read the answers. Only a tenth of these users saw it, and that's what the rule was for.

**Second, `nano3`.** The answers are as good as ever, but only 61 percent of the taps get one. So quality is fine and something stops the requests. Look at the results: `busy`, too long, error. If it's the quota, better waiting helps. Switching off isn't needed, but the screen should say "not now".

**Not at all:** don't change the prompt for `core3` and `nano4`. And don't look only at the total. All models together, "deleted" is about 7.4 percent, which would have hidden the first problem completely.

## Recap

- Three clocks: app version, configuration, model. You can't take back the third, only stop using it.
- Stores stage your code and can't recall it. At 1 percent you see crashes and no quality.
- Rules need a last line: an unknown model starts with a small share by itself.
- Without rules, the feature is off. Off is a finished screen.
- Log listed words and whole numbers, never free text. Log "not offered" with its reason.
- Five numbers by model: offered, finished, kept, waited, reported.
- Text in a report only with a yes, after showing what will be sent.
- Save model and prompt version with each generated text, so that you can find it later.
- On a bad day: stop, size, reproduce, check what was sent, tell support, return at 10 percent.
