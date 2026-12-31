---
title: Testing AI in an App
summary: "Two pipelines for two kinds of failure: a scripted model on every commit, a golden set on real phones for every model your users have, results stored per model, and a gate that nobody learns to ignore."
level: senior
tags: [ai, testing, on-device, ios, android, ci, evals]
checked: 2026-12-31
---

## Overview

An app for vets turns a spoken visit note into fields. The pipeline has been green for weeks. Then a practice writes that every second note has the wrong animal. The developer opens the test log and reads one line that everybody had seen:

```text
Test Suite 'VisitNoteQualityTests' passed at 2026-11-24 02:14:07.118.
  Executed 48 tests, with 48 tests skipped and 0 failures (0 unexpected) ...
```

Each test began with `XCTSkipUnless(model.isAvailable)`. That was polite: it kept the pipeline alive on machines without a model. The build machines had no model at all. So the one thing that differs between this app and any other had never been tested, and the colour said it had.

Testing AI in an app is hard for a reason that a server team doesn't have. There, one model answers everybody. Here, the model comes with the phone. You have several models in the field at once, you can't pin any of them, and a system update can bring a new one.

"We use a fake" isn't enough in an interview. They ask which tests run where, how you check a screen whose text is never the same, which phones you'd buy, what you do in the beta phase, and when a test may stop a release.

The topics Testing Code That Calls Models and the Evals section in the AI Engineering track teach fakes, test sets, graders and statistics. This page is about what the phone adds.

## How it works under the hood

### Two questions, two pipelines

Keep two questions apart, because they fail for different reasons:

- **Does the app behave for every answer?** Your code decides this. A scripted model answers it, in seconds, on every commit.
- **Is the answer good enough on this phone?** The model decides this. Only a real phone with that model can answer it, and it takes minutes to hours.

| | Code pipeline | Model pipeline |
| --- | --- | --- |
| Model | Scripted | Real, on real phones |
| Runs | Every commit | Prompt change, every night, new system version |
| Red means | Our bug | Our prompt, or their model |
| May block | The merge | The release or the switch-on |

If you mix them, a developer who changed a colour gets a red build because of a strange sentence. After the third time, the team clicks "run again" without reading.

```mermaid
flowchart TD
  A["Commit"] --> B["Scripted model: states and screens"]
  B --> C{"Prompt, schema or model code changed?"}
  C -->|no| D["Merge"]
  C -->|yes| E["Golden set on phones"]
  F["New system version or beta"] --> E
  E --> G["Compare with the same model's baseline"]
```

### The script plays bad days

A fake that returns a perfect answer after no time tests the demo. Write down the days that a phone can have, and make each one a script:

| Script | What the screen must do |
| --- | --- |
| No model on this phone | Normal form, no dead button |
| Model still loading | "Later", and check again on return |
| Four pieces, then an error | Keep or remove the text, as you decided |
| Ten seconds of silence | Show progress, stop works |
| Refused, or too long | Normal form with the user's input still in it |
| Valid fields, wrong content | User can correct every field |
| App goes to the background | No lost input, no second request |

The last but one is often forgotten: right format, wrong animal. No error appears, so the only protection is a person who sees the value and can change it.

### A screen test for text that varies

With the scripted model, chosen by a launch argument in debug builds, a UI test may compare exact words, since you wrote them. (For a look by hand, an Xcode scheme can pretend that Apple's model isn't available.) With a real model it must not. Test what is true for **every** good answer:

- the field is filled within the time you promised
- the stop button disappears at the end
- the text can be edited, and saving stores the edited version
- numbers and names on the screen also occur in the input

Find elements by accessibility identifier, never by the text that the model wrote. Screenshot comparisons belong to the scripted model only.

About three such tests are enough. They prove that the parts are connected on a real phone. Quality is measured elsewhere, without a screen.

### The golden set needs one baseline per model

A **golden set** is a fixed list of real inputs with what a good answer must contain. A **baseline** is the stored result of the version that you accepted.

On a server you have one baseline. In an app you need one **for each model**, because the same prompt gives different results on each. In December 2026 this is the smallest honest list:

| Model | Example of a phone |
| --- | --- |
| Apple, small (Core) | iPhone 16e |
| Apple, large (Core Advanced) | iPhone 17 Pro |
| Gemini Nano 4 | Galaxy S26 |
| Gemini Nano 3 | Pixel 9 |
| Gemini Nano 2 | Xiaomi 15 |
| None | Any older phone |

That's six phones in a drawer. Your own user numbers decide the order: if 2 percent have Nano 2, test it before a release and not each night.

A score of 88 on one phone and 79 on another isn't a regression. It's a fact about two groups of users, and product should know it: the weaker group may need a shorter task or no feature.

### What a phone does to a test run

A run on a phone fails in ways that a laptop doesn't know:

- **Quota.** AICore limits each app. A hundred prompts in a row can end in `BUSY`. Google's AICore Developer Preview has a switch that removes the quota for local tests. It counts for all apps on that phone, so turn it off afterwards.
- **Foreground.** Gemini Nano answers only while your app is in front. The screen must stay on.
- **Heat.** The first ten cases are fast, the last ten are slow. Record time per case with its position, or start speed tests with a cool phone.
- **No model yet.** After a reset, the model comes back minutes or hours later. A device farm may reset its phones between users, so ask whether the system model is there before you plan with it.
- **The simulator** isn't a phone that anybody owns. Use it for the scripted model. Take no quality, speed or memory number from it.

The most important rule: **a missing answer isn't a wrong answer.** Count it separately. A run with twelve `BUSY` errors says nothing about your prompt.

### How many cases, how many tries

The Metrics and Statistics topic explains how many cases you need to prove that B is better than A. For a phone, a simpler question comes first: would my set even **see** this problem?

The chance is 1 minus (1 minus share) to the power of the number of cases:

| Cases | Error in 1 of 5 | 1 of 20 | 1 of 100 |
| --- | --- | --- | --- |
| 10 | 89% | 40% | 10% |
| 30 | 100% | 79% | 26% |
| 100 | 100% | 99% | 63% |

That's why ten notes tried by hand "looked fine". A hundred are a good size for a phone: at six seconds each, that's ten minutes. For rare and dangerous cases, don't hope for chance. Write them into the set by hand.

Repeats are a different tool. Three tries of the same input show how much the answer moves, and they don't replace new inputs. On iOS, greedy sampling makes runs on the same model version easier to compare. Use it for comparing if you like, but measure once with the settings that users get.

### Test the model that isn't there yet

This is the part that shows seniority, because it has a date.

**Apple** replaces the model with system versions. Its documentation advises you to record what your prompt produces with the current model, because the older one is only around during the beta programme. So keep one phone on the public version during the beta phase, and store the raw answers and not only the scores.

**Google** offers new Nano versions early through the AICore Developer Preview, on certain phones. The app chooses it in code: `releaseStage = ModelReleaseStage.PREVIEW` in the model configuration. If `checkStatus()` says unavailable, this phone has no preview model. Write `getBaseModelName()` into every result file. Google warns that preview models can be slower and less accurate than the final ones, so a bad result is a question for the next preview.

Then the summer has a plan. With the first beta, run the set and read the cases that changed. Prepare a second prompt for the new model, chosen by model or system version. Run again with later betas, because the model may still move.

> [!NOTE]
> **Coming from mobile or backend:** a database migration test needs the old state, and you can't produce it after the upgrade. The raw answers of the old model are that state.

> [!SENIOR]
> Decide who reads the red result. A red code pipeline belongs to the author of the commit. A red model pipeline without a commit belongs to nobody, so it stays red. Give it an owner per week, and agree that the result is one of three: fix the prompt, accept a new baseline with a name under it, or switch the feature off for that model.

## In practice

The Swift parts follow Apple's documentation of December 2026. They were compiled with Xcode 27.2 and run on a Mac with Apple's model. The Python part was run.

### Skipped must not look like passed

Skipping is right on a laptop without a model. In the lane that exists to test the model, a missing model is a failure:

```swift
func testModelIsHere() throws {
    // set only for the phones in our drawer
    let mustHaveModel = ProcessInfo.processInfo
        .environment["MODEL_LANE"] == "1"
    try XCTSkipUnless(mustHaveModel, "no model expected here")
    XCTAssertTrue(SystemLanguageModel.default.isAvailable,
                  "this lane is worthless without a model")
}
```

Swift Testing has the same trap: a test with `.enabled(if: model.isAvailable)` is skipped, and the run stays green. So print the number of skipped tests in the summary as well. "0 of 48 ran" is a sentence that somebody reads.

### Golden cases on an iPhone

Since iOS 27, Apple's **Evaluations** framework runs a set of samples through your feature and shows the result in Xcode's test report, where two runs can be compared:

```swift
import Evaluations
import FoundationModels
import Testing

struct AnimalEvaluation: Evaluation {
    let dataset = ArrayLoader(samples: [
        ModelSample(prompt: "Bella, the grey cat, limps since Monday.",
                    expected: "cat"),
        ModelSample(prompt: "The owner has a dog. Today: his parrot Coco.",
                    expected: "parrot"),
    ])

    func subject(from sample: ModelSample<String>) async throws
        -> ModelSubject<String> {
        let session = LanguageModelSession(instructions: VisitPrompt.text)
        let answer = try await session.respond(
            to: sample.prompt, generating: VisitNote.self)
        return ModelSubject(value: answer.content.animal,
            transcript: session.transcript.structuredTranscript)
    }
    // evaluators and aggregation follow here
}
```

An `Evaluator` then says what counts as right, here `subject.value == input.expected`, and an aggregator computes the share. A test marked `@Test(.evaluates(evaluation))` starts everything. Its body needs an `#expect` on `EvaluationContext.current.result`, otherwise a bad score is only a number in a report.

The second sample is the interesting one: two animals, and only one is the patient. A golden set needs such lines. Label each run with model, prompt version and set version, or nobody can use it in March.

For iOS 26 phones and for Android, a small loop of your own does the same: read cases, call the feature, write one line per case.

### A gate with four answers

The comparison below refuses to answer when the question is wrong. Case `n07` is a must-pass case, for example a dose that mustn't be changed.

```python run=gate
from math import comb

def by_chance(broken: int, fixed: int) -> float:
    n = broken + fixed          # as rare as a coin showing so many heads?
    return sum(comb(n, i) for i in range(broken, n + 1)) / 2**n

def verdict(old: dict, new: dict, must: set) -> str:
    if old["model"] != new["model"]:
        return f"no comparison: make a baseline for {new['model']}"
    a, b = old["cases"], new["cases"]
    errors = [c for c in b if b[c] == "error"]
    if errors:
        return f"not valid: {len(errors)} cases gave no answer, run them again"
    broken = sorted(c for c in b if a[c] == "ok" and b[c] == "bad")
    fixed = [c for c in b if a[c] == "bad" and b[c] == "ok"]
    if must & set(broken):
        return f"RED: must-pass case {sorted(must & set(broken))}"
    if by_chance(len(broken), len(fixed)) < 0.05:
        return f"RED: {len(broken)} broken, {len(fixed)} fixed"
    return f"green: read {broken}, {len(fixed)} fixed"
```

Four runs against a baseline of 88 good answers (the runs and the model name `core4` are made up):

```python run=gate
def run(model, bad=(), error=()):
    names = [f"n{i:02}" for i in range(1, 101)]
    cases = {c: "bad" if c in bad else "error" if c in error else "ok"
             for c in names}
    return {"model": model, "cases": cases}

base = run("core3", bad=[f"n{i}" for i in range(80, 92)])
tries = {
    "prompt B": run("core3", bad=["n07", "n88", "n89", "n90"]),
    "prompt C": run("core3", bad=["n12"] + [f"n{i}" for i in range(80, 90)]),
    "prompt D": run("core3", error=["n95", "n96", "n97"]),
    "new iOS": run("core4", bad=["n12"]),
}
for name, new in tries.items():
    print(f"{name}: {verdict(base, new, must={'n07'})}")
```

```text output
prompt B: RED: must-pass case ['n07']
prompt C: green: read ['n12'], 2 fixed
prompt D: not valid: 3 cases gave no answer, run them again
new iOS: no comparison: make a baseline for core4
```

Prompt B has 96 good answers instead of 88 and is still red. Eight more nice summaries, and one wrong dose.

## Pitfalls and interview traps

> [!TRAP]
> **Green because it was skipped.** Tests that skip themselves without a model report success. In one lane, a missing model must be a failure.

> [!TRAP]
> **Counting errors as wrong answers.** `BUSY` or a phone without network says nothing about the prompt. Repeat these cases, and call the run invalid if they stay.

> [!TRAP]
> **One score for all phones.** An average over two models hides the weaker one. Report per model, and weigh it with the number of your users who have it.

> [!TRAP]
> **Exact text in a UI test with a real model.** It passes today and fails after the next system update for no reason that a user would notice. Check identifiers, state and time.

## Interview questions

### Q1. How do you test a feature when the phone's language model gives a different answer each time?

I split the question. Whether my app behaves well for any answer is ordinary testing: a scripted model behind my interface returns a good answer, a broken stream, a refusal, silence, or "no model here". These tests are exact and run on every commit.

Whether the answers are good enough is measured, with about a hundred fixed inputs on real phones. For each I check facts by code: right category, no number that isn't in the input, length. Tone I judge by reading a sample, or with a second model that was compared with people first.

The first kind may block a merge. The second blocks a release or keeps the feature off for one model. If I mix them, chance turns builds red and the team stops believing in red.

### Q2. Which real devices do you need to test an on-device AI feature?

One for each model that my users have, plus one without a model. In December 2026 that means an iPhone with Apple's small model and one with the large one, and Android phones with different Gemini Nano versions, for example a Galaxy S26, a Pixel 9 and a Xiaomi 15.

I take the order from my own user numbers. The two biggest groups run every night, the small ones before a release.

Within a group I prefer the slowest phone, because speed and heat hurt there. And I keep one phone on the older system version during a beta, as otherwise I can't compare.

### Q3. How do you write a UI test for a screen that shows generated text?

Most of them use a scripted model that I choose with a launch argument in debug builds. There I know the text, so I can compare it, and I can test bad days: error in the middle, ten seconds of silence, no model.

For the few tests with a real model I check only what every good answer has in common. The field fills within a time limit, the stop button disappears, the user can edit the text, and saving keeps the edited version.

I find elements by accessibility identifiers and not by their words. I don't take screenshots for comparison there.

Two or three of these are enough. They prove that the parts are connected. Quality belongs to a separate run without a screen, which is faster and gives me a result per case.

### Q4. What is wrong with this quality test?

```kotlin
@Test fun summariesAreGood() = runBlocking {
    val good = cases.count { case ->
        val answer = runCatching { assistant.summarise(case.text) }.getOrNull()
        answer != null && answer.length < 200
    }
    assertTrue(good >= cases.size * 0.7)
}
```

It turns every exception into a bad answer. If the phone's quota is used up after sixty cases, the test fails and looks like a bad prompt. With a few errors, it passes and hides them. I'd count missing answers separately and call the run invalid.

The check says nothing about quality: a wrong summary can be short. I'd test facts, for example that each number in the answer is in the input.

The fixed limit of 70 percent is a trap too. If we're at 92 today, we can lose twenty points and stay green. I'd compare case by case with the stored result of the same model.

And the test doesn't write down which model answered, so nobody can use the result later.

### Q5. How do you prepare for a new iOS or Android version that may bring a new model?

Before I update anything, I store the raw answers of the current model for my whole set, because I can't get that model back on an updated phone. One phone stays on the old version.

With the first beta I run the set on a second phone and read the cases that changed. I care about those ten cases more than about the average. On Android, Google offers preview models for some phones, and the app can choose them in code, so the same run works there.

If it's worse, I write a second prompt for the new model and choose by model or system version, since old systems stay in use for years. I repeat the run with later betas.

If nothing helps, a remote switch turns the feature off for that model on day one.

### Q6. Your golden set passes on the large model and fails on the small one. What are the options?

First I look at how it fails. If the small model misses one field, I can make the task smaller: fewer fields, a shorter prompt, two steps instead of one. I keep a prompt for each model anyway.

If it still fails, there are three honest ways. A smaller feature on those phones, for example a title but no summary. The cloud for those users, if the text may leave the phone and they know it. Or no AI there, with the normal form.

What I don't do is average both scores and call it 84 percent. The user with the cheaper phone doesn't experience an average.

If 60 percent of our users have the small model, the design should start there and treat the large one as a bonus.

### Q7. How many test cases do you need for an AI feature in an app?

It depends on what I want to see. To notice at all that something goes wrong in one of twenty inputs, thirty cases catch it in about 79 percent of runs and a hundred in 99 percent. Ten cases miss it more often than not.

To prove that a new prompt is a few points better takes more, often several hundred, because I must separate it from chance. For most releases I don't need that proof. I need to know that nothing important broke.

So I start with about a hundred real inputs, with extra lines for rare and dangerous cases, which I write by hand. That also fits the phone: ten minutes per device.

### Q8. A golden-set run on an Android phone fails in the second half every time. What's your guess?

My first guess is the quota, not the prompt. The system service behind Gemini Nano limits each app, and a loop with a hundred prompts is far from normal use. The error code shows it: `BUSY` means wait, and there's a separate one for battery use.

I'd look at the error codes by position, whether the app was still in front, and the time per case. A dark screen gives errors, and a warm phone gives slow answers.

Then I'd make the runner wait as the error says, continue from the last finished case, and mark missing answers as missing. For local tests, Google's developer preview has a switch that removes the quota. It counts for the whole phone, so I turn it off afterwards.

### Q9. (Senior) Every third release is stopped by the AI quality gate, and the team wants to remove it. What do you do?

I'd ask what the last ten red results were. My guess is that most weren't real: missing answers counted as wrong, two models compared with each other, or a limit so close to normal that chance decides.

So I repair the gate first. Invalid runs are repeated and not red. Each model has its own baseline. Red has only two reasons: a must-pass case broke, or clearly more cases broke than were repaired. Everything else is a report that someone reads.

Then I make it cheap: only changes to prompt, schema or model code start it. Others don't wait.

And I'd agree on an exit: a named person may overrule it, with a sentence why. If that happens often, the gate is wrong. If it never happens and complaints rise, the cases are wrong.

### Q10. (Senior) You join a team with an on-device AI feature and no quality tests. You have one week. What do you build?

Day one, I read. Fifty real inputs from people who agreed, or typical ones written with support, and I look at the answers on two phones. That gives me the five ways in which it fails.

Day two and three, the scripted model with the bad days: no model, loading, error in the middle, silence, wrong but valid content. This finds the ordinary bugs, and there will be some.

Day four, those inputs become a golden set in a file, with checks by code and five must-pass cases. A small runner writes model, prompt version, time and result for each.

Day five, I store the baselines of the two most common models, write one page about when to run it, and find an owner.

The device farm, the judge model and a dashboard can wait.

## Problem solving

### Problem 1: The night run is red, and nobody committed

A shop's app suggests a category for used items. On Tuesday the night run on two phones shows this. The last commit was on Friday. What do you conclude, and what do you do?

```text
phone      system    model    good  bad  no answer
iPhone 16e 27.3      core3    91    9    0
Pixel 9    17        nano3    52    7    41
last week  iPhone 16e 27.2: 92 / 8 / 0    Pixel 9: 88 / 12 / 0
```

#### Solution

**iPhone:** one case less out of a hundred, and a new system version. That's no alarm by itself. Read the cases that changed, since 91 and 92 can hide five broken and four repaired ones. If they're harmless, store 27.3 as the new baseline.

**Pixel:** the run is invalid. Of the 59 answers, 52 were good, which is 88 percent, as last week. The news is the 41 missing answers.

Look at the codes and the position. If they're all at the end, it's probably the quota, or the app left the foreground after a system dialog. Repeat the run with pauses. Don't touch the prompt: nothing points to it.

Report "invalid" with its own colour. Red would have sent somebody to work on the prompt for a day.

## Recap

- Two questions, two pipelines: does the app behave for every answer, and is the answer good on this phone?
- UI tests with a real model check identifiers, state and time, never the words.
- One baseline per model. Don't compare two models as before and after, and don't average them.
- A skipped test is green. In the model lane, a missing model is a failure.
- A missing answer isn't a wrong answer: quota, foreground and heat belong to the phone.
- Ten cases miss a problem of one in twenty most of the time. A hundred show it in 99 percent of runs.
- Store raw answers before the system update, because the old model doesn't come back.
- A gate has four results: green, red, invalid, new baseline needed.
