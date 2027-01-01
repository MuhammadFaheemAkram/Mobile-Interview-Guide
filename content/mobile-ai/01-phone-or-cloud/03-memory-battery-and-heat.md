---
title: Memory, Battery and Heat
summary: "What a model does to a phone: why the first word is slow, where the memory goes, why lot 200 takes longer than lot 1, and how to give an AI feature a budget that you can test."
level: senior
tags: [mobile-ai, performance, memory, battery, thermal]
checked: 2026-12-31
---

## Overview

An auction house tidies up 240 descriptions the evening before a sale. The app does it on the phone: one lot took 2.1 seconds in the test, so the plan says a bit more than 8 minutes. The log of the real evening:

```text
lots   1 to  40     2.1 s each
lots  41 to 120     3.4 s each
lots 121 to 240     5.2 s each
total               16 min 20 s, phone too hot to hold
```

The code did the same thing 240 times, and the texts were about equally long. The phone changed. It got warm, and a warm phone slows itself down to protect its parts and the hand that holds it.

A language model is one of the few things in an app that keeps a phone busy for seconds or minutes at full power. It needs three things at once: **memory** for the model, **energy** for each word, and a way to get rid of the **heat**. A feature can fail on any of the three, and none of them shows up in a quick demo.

General tools and habits are in the performance topics of the iOS and Android tracks. Here, interviewers ask:

- Why is the first answer slow and the next one fast?
- Your benchmark is good and users say it's slow. Why?
- What do you allow an AI feature to cost?

## How it works under the hood

### Two phases, two speeds

An answer has two phases, and they stress different parts of the phone.

1. **Reading.** The model processes your whole prompt. The chip can work on many tokens at the same time, so this is fast, often hundreds or thousands of tokens a second.
2. **Writing.** One token after the other. For each one, the chip has to go through the weights in memory again. So the speed of the memory is usually the limit here, and it's often only tens of tokens a second.

From this follows what the user feels:

- **Time to first token** = load the model, if it isn't there, plus read everything new.
- **Time for the answer** = that, plus number of tokens divided by writing speed.

A shorter prompt helps the first number. A shorter answer helps the second one, and it's usually the bigger win. "At most 20 words" is a performance setting.

### The cache that makes turn two fast

While reading, the model stores intermediate results for each token. This is the **KV cache** (key-value cache). In the next turn, it reads only what is new, as long as **everything before it is exactly the same**.

Apple's documentation describes it precisely: when a token changes, everything from that point on is computed again. Instructions stand at the top, then tools, then the conversation. So one changing word in the first line throws away all the rest.

The typical culprit looks harmless: `"Today is 31 December, 14:05."` at the start of the instructions. Put changing things at the end.

### Where the memory goes

The topic Shipping Your Own Language Model explains the three parts: weights, KV cache and working space. For the budget, two consequences matter.

**The length you allow costs memory.** With the 0.6-billion model from that topic, each token of context needs about 112 KB. That's 470 MB for 4,096 tokens.

**Every open conversation has its own cache.** Two screens, each with a live session, don't load the weights twice if you share the engine, but they do pay for the cache twice. That's how an app that was tested screen by screen dies on a tablet with two windows.

A **system model** isn't loaded into your app: on Android the service AICore holds it, on Apple devices the system manages it. Your own memory stays small. The phone still needs the room, so other apps in the background are closed, and yours is among them when the user switches away.

### When the system ends your app

On iOS, an app over its memory limit is ended, without an exception that you could catch. Being on the screen doesn't protect you from your own limit.

Android 17 brought such limits too, first on Pixel phones: with 8 GB of memory, 5 GB while the app is visible and 3 GB when it isn't (December 2026). Below the limit, Android still ends apps when memory gets short. An `OutOfMemoryError` only comes from the Java heap, and a model usually isn't in it.

On both, in the background, a big app is one of the first to go when somebody opens the camera.

So the order when leaving the screen matters:

1. Save the partial result **as you go**, not in a callback at the end.
2. Stop the generation.
3. Release your own model after a short wait, for example 30 seconds, because people switch to a message and come back.

### Heat: the phone slows down by itself

Chips turn energy into heat, and a phone has no fan. When the heat can't leave fast enough, the system lowers the speed. This is called **thermal throttling**. It depends on the case, the sun, the charger and what ran before. You can't calculate it in advance, so you listen.

| Platform | What you read | Steps |
| --- | --- | --- |
| iOS | `ProcessInfo.processInfo.thermalState` | `nominal`, `fair`, `serious`, `critical` |
| Android | `PowerManager.currentThermalStatus` | None, light, moderate, severe, critical, and two more |
| Android | `getThermalHeadroom(seconds)` | A forecast: 0.0 is cool, 1.0 means severe |

The forecast on Android is the more useful one, because you can slow down **before** the system does. Google's page asks you not to call it more than once in ten seconds, and `NaN` means that you asked too often or that the phone doesn't support it. Some phones always report the status "none", so don't rely on the status alone.

Short answers rarely heat a phone. Three kinds of work do: long batches, live camera with a model on every frame, and a model that runs while the phone charges and plays video.

### Battery: count joules, not feelings

**Energy is power times time.** If the phone uses 5 watts more while the model works, an answer of 8 seconds costs 40 joules. A phone battery holds about 50,000. One answer is nothing. A batch of a quarter of an hour isn't.

So the question "does AI drain the battery?" has a precise form: how many seconds a day does the model work? That number is easy to log and to compare. A percentage of the battery isn't.

### What may run in the background

| Model | In the background |
| --- | --- |
| Gemini Nano (ML Kit) | Blocked with error 30. Only embeddings have a batch mode (December 2026) |
| Own model, Android | A worker that waits for charging, or a visible service |
| Apple's system model | Possible, but the system limits the rate (`rateLimited`) |
| Own model, iOS | `BGProcessingTask` while charging, without the GPU, or a task that the user started |

For the last case, `BGContinuedProcessingTask` (from iOS 26) continues work that began with a tap and shows its progress, and the user can cancel it. Using the graphics chip there needs an extra entitlement, and not every device supports it. Ask `BGTaskScheduler.supportedResources` first.

"May it run" means: the screen is open or the phone is charging, and the heat isn't critical. Whatever you choose, build the job from small, finished pieces. A job that can stop after each lot survives a call, a hot phone and the system.

```mermaid
flowchart TD
  A["Next lot"] --> B{"May it run now?"}
  B -->|no| S["Stop, go on later"]
  B -->|yes| C{"Serious heat?"}
  C -->|yes| W["Rest 30 s, ask again"]
  C -->|no| D["Work, save, next lot"]
```

> [!SENIOR]
> Give the feature a **budget** before you optimise: memory at the peak, time to the first word, time for the answer, seconds of model work a day, and how much slower the last minute of a long run may be than the first. Five numbers, one supported weak phone, checked before each release. Without them, "it's fast enough" is decided by whoever holds the newest phone.

## In practice

The Swift and Kotlin parts follow the official documentation of December 2026. They were run on a Mac and in an emulator, but not on a hot phone. The Python parts were run.

### What a changing first line costs

The speeds are assumptions for a mid-range phone. Replace them with your own.

```python run=cache
READ, WRITE, LOAD = 500, 20, 1.8      # suppose: tokens per second, seconds
RULES, QUESTION, ANSWER = 600, 80, 150

def first_token(turn, stable):
    history = (turn - 1) * (QUESTION + ANSWER)
    new = QUESTION if stable and turn > 1 else RULES + history + QUESTION
    return (LOAD if turn == 1 else 0) + new / READ

print("turn  stable start  clock in line 1")
for turn in (1, 2, 6, 12):
    print(f"{turn:4} {first_token(turn, True):10.1f} s"
          f" {first_token(turn, False):12.1f} s")
print("writing the answer:", ANSWER / WRITE, "s")
```

```text output
turn  stable start  clock in line 1
   1        3.2 s          3.2 s
   2        0.2 s          1.8 s
   6        0.2 s          3.7 s
  12        0.2 s          6.4 s
writing the answer: 7.5 s
```

The first turn looks the same, so no quick test finds it. In turn 12, the user waits six seconds for a word, because of a clock. The table also shows two honest wins: warm up while the user types, which hides the 3.2 seconds, and cut the answer, which is the largest number of all.

### Memory and energy on one page

```python run=budget
PER_TOKEN = 112 * 1024 / 1e6          # MB of cache for one token
FILE, WORK = 586, 150                 # MB, the second one is a guess

def peak(tokens, sessions):
    return round(FILE + sessions * tokens * PER_TOKEN + WORK)

print("4,096 tokens, 1 session: ", peak(4096, 1), "MB")
print("4,096 tokens, 2 sessions:", peak(4096, 2), "MB")
print("1,024 tokens, 1 session: ", peak(1024, 1), "MB")

BATTERY = 14 * 3600                   # suppose: 14 watt hours, in joules
EXTRA = 5                             # suppose: 5 watts more while it works

def percent(seconds):
    return round(seconds * EXTRA / BATTERY * 100, 1)

print("one answer of 8 s:  ", percent(8), "%")
print("30 answers a day:   ", percent(30 * 8), "%")
print("the 240 lots, 980 s:", percent(980), "%")
```

```text output
4,096 tokens, 1 session:  1206 MB
4,096 tokens, 2 sessions: 1676 MB
1,024 tokens, 1 session:  853 MB
one answer of 8 s:   0.1 %
30 answers a day:    2.4 %
the 240 lots, 980 s: 9.7 %
```

### A batch that listens

The decision is a plain function, so you can test it without a hot phone:

```python run=listen
def next_step(heat, saver, on_screen, charging):
    """What a long job does before its next piece."""
    if heat == "critical" or not (on_screen or charging):
        return "stop"                      # continue later from the saved lot
    if heat == "serious":
        return "rest 30"
    if saver and not charging:
        return "ask"                       # the person may still want it
    return "rest 1" if heat == "fair" else "work"

assert next_step("nominal", False, True, False) == "work"
assert next_step("fair", False, True, False) == "rest 1"
assert next_step("serious", False, True, True) == "rest 30"
assert next_step("critical", False, True, True) == "stop"
assert next_step("nominal", True, True, False) == "ask"
assert next_step("nominal", False, False, False) == "stop"
print("6 cases ok")                        # -> 6 cases ok
```

The short rest at `fair` looks like lost time. On a long run it can be the faster way, because the phone never reaches the step where everything gets slow. Measure it on your phone with a long run of each kind.

On iOS the loop around it reads the state before each lot:

```swift
func tidy(_ lots: [Lot]) async throws {
    for lot in lots where !lot.isTidy {
        try Task.checkCancellation()
        while ProcessInfo.processInfo.thermalState == .serious {
            try await Task.sleep(for: .seconds(30))
        }
        if ProcessInfo.processInfo.thermalState == .critical { return }
        try await store.save(tidied(lot))   // each lot is finished on its own
    }
}
```

On Android, the forecast decides:

```kotlin
val power = context.getSystemService(PowerManager::class.java)

/** The caller asks at most once in ten seconds and reuses the answer. */
fun restBeforeNext(): Duration {
    val headroom = power.getThermalHeadroom(30)    // 30 seconds ahead
    return when {
        headroom.isNaN() -> 1.seconds              // unknown: be careful
        headroom >= 0.95f -> 30.seconds
        headroom >= 0.8f -> 5.seconds
        else -> Duration.ZERO
    }
}
```

The limits are a starting point. Google's page names 0.85 and 0.95 as signs of light and moderate heat, and says that phones differ.

### Measure what users will feel

- **Apple's system model:** Instruments has a Foundation Models template. It shows model loading, time to first token, tokens read, written and **taken from the cache**. The trace file holds all prompts and answers unencrypted, so don't record with real customer data or attach it to a ticket.
- **Your own model:** the memory gauge in Xcode, and `adb shell dumpsys meminfo <package>` on Android. Look at the peak while it answers, not at the state after it.
- **Heat:** Xcode can simulate a thermal state on a connected device, so you can test how your code reacts. It can't tell you when a real phone gets there.
- **The long run:** write the time of each piece into a list, and compare the first ten with the last ten. This one ratio would have found the problem of the auction house.

In the field, log for each request: loaded or not, tokens in and out, both times, thermal state at the start, device type. No text.

## Pitfalls and interview traps

> [!TRAP]
> **Measuring once, on a cool phone, on the desk.** The first run is too slow (loading) and the second one too good (cool). Report the first run, the normal run and the run after ten minutes separately.

> [!TRAP]
> **Quoting tokens per second as "the speed".** Reading and writing differ by a factor of ten or more. Say which one, on which device, and how long the prompt was.

> [!TRAP]
> **Loading the model at app start.** You pay seconds and hundreds of megabytes for every person who only wanted to check one thing. Warm up at a strong signal, such as the first letter in the field.

> [!TRAP]
> **Waiting for the memory warning.** Loading a model can be faster than any warning. Decide the peak beforehand, by length and number of sessions.

## Interview questions

### Q1. Why is the first answer of an on-device model slower than the next ones?

Two things happen only at the beginning. The model has to be loaded into memory, which can take seconds. And the model has to read the complete prompt: instructions, tool descriptions, the text.

In the second turn, the model is loaded, and the results for everything it has already read are in the KV cache. It only reads the new question.

I hide the first part with a warm-up at a strong signal, for example when the user starts typing. Apple says that this makes sense when at least one second is left before the request.

And I protect the second part: the beginning of the prompt must stay exactly the same. A date or a user name in the first line makes the model read everything again in each turn.

### Q2. What is the KV cache, and why does a mobile engineer care?

It's the memory in which a language model keeps intermediate results for each token it has read or written. Without it, the model would have to process the whole text again for every new word.

I care for two reasons. It takes memory: for a small model with 0.6 billion weights, it can be about 112 KB per token, so 4,096 tokens need 470 MB, nearly as much as the weights. The maximum length is therefore a memory setting, and each open conversation has its own cache.

And it only works for an unchanged beginning. If I insert something at the top, all later results are invalid and are computed again. So stable things go first, changing things last, and I look at the number of cached tokens in the profiler.

### Q3. Users say your on-device feature is slow, but your benchmark is good. How do you find out why?

I ask what my benchmark left out. Usually that's the first run with loading, a warm phone, long inputs and older devices.

Then I look at field data. For each request I log whether the model had to load, tokens in and out, time to first token, total time, thermal state and device type, without any text. I look at the slowest five percent and not at the average.

Each pattern has its own repair. Slow only at the first use: warm up earlier. Slow in long chats: the cache gets lost, or the history is too long. Slow after several uses: heat. Slow everywhere on one device type: that phone perhaps isn't fit for the feature.

### Q4. How do you react to heat in an app that runs a model?

I read the state from the system before each piece of work: `thermalState` on iOS, the thermal status or the headroom forecast on Android. The app can't measure or predict it itself, because the case, the sun and other apps play a part.

For a single short answer I do nothing. For a batch I add a short rest when it gets warm, a long one at "serious", and I stop at "critical". Each piece is saved when it's finished, so stopping costs nothing.

For a live camera I lower the number of frames per second. Five results a second still feel live.

I also tell the user: "Paused, the phone is warm. 132 of 240 are done." Silence looks like a crash. The decision is a plain function, so I test it with invented states.

### Q5. What is wrong with this plan?

```text
Nightly job: summarise the day's 60 notes with the system model
- WorkManager / BGProcessingTask, 02:00
- all 60 in one session, so it knows the context
- time: 60 x 2 s = 2 minutes (measured on one note)
```

The job would mostly not run. On Android, Gemini Nano refuses requests from an app that isn't on the screen. On iOS, the system decides when a background task runs, not my clock, and the system model limits how many requests an app in the background may send.

One session for all notes is the second mistake. The context has only a few thousand tokens, so it's full after some notes, and one note can influence the summary of another. A new session for each note is right.

And 2 seconds, measured once on a cool phone, isn't the time of note 60.

I'd summarise a note when it's opened, or start with a tap and visible progress. If it must be ready in the morning, that's a job for my own small model while charging, or for a server with the user's consent.

### Q6. How much battery does an on-device language model use?

I answer with seconds of work, because a percentage without a device means little. Energy is power times time. Suppose the phone uses 5 watts more while the model writes, and the battery holds 14 watt hours. Then an answer of 8 seconds costs less than 0.1 percent, 30 answers a day about 2.4 percent, and a batch of a quarter of an hour nearly 10.

So occasional answers are no problem, and long batches and live camera are.

I measure the real number with the power tools of the platform on a real phone, and I compare with the same screen without the model, because the display alone needs a lot.

To save energy, I make answers shorter, run the model less often, and reuse stored results. A suggestion on every keystroke is the classic waste.

### Q7. A user has your AI screen open, takes a photo in another app, comes back, and everything is gone. What happened, and what do you change?

Probably the system ended our app while it was in the background. The camera needs much memory, and an app that holds a model of several hundred megabytes is a likely candidate. There's no crash report in the usual sense.

I'd confirm it: exit reasons on Android, MetricKit or the memory reports on iOS, and a test with a memory-hungry app in between.

Then three changes. The partial answer and the input are saved while it's being written, so coming back shows the same screen. Generation stops when the user leaves. And our own model is released after a short wait.

With a system model our app is smaller, but the first change is still needed, because any process can disappear.

### Q8. How do you choose between a shorter prompt and a shorter answer to make a feature faster?

I look at the two phases. Reading is fast, because the chip handles many tokens at once. Writing goes token by token. With 500 tokens a second for reading and 20 for writing, 100 tokens less in the answer save 5 seconds. The same 100 in the prompt save 0.2.

So I first cut the answer: a limit in words, fields in place of sentences, no repetition of the input. A structured result often halves it.

A shorter prompt matters for the first word, for old phones and for the context limit.

Streaming changes the feeling, not the energy. The user reads the first words early, but the phone works just as long. For a form that needs the full answer, streaming hardly helps.

### Q9. (Senior) How do you define a performance budget for an AI feature, and how do you enforce it?

I agree on five numbers with product before we build: peak memory, time to the first word, time for the full answer, seconds of model work per user and day, and the ratio of the last to the first minutes in a long run.

They apply to one named weak phone that we still support, with the longest allowed input. Numbers for the newest phone aren't in the budget.

To enforce it, a test runs before each release on that device: cold start, ten normal requests, a long run. It compares with the last release and fails above a tolerance, because single runs vary.

In production, the same numbers come from logs per device type. If a type is over the budget for a week, a remote switch gives it the smaller version: shorter answers, no live mode, or the normal form.

### Q10. (Senior) Product wants live suggestions while the user types, from the model on the phone. What do you say?

I calculate first. If somebody types for five minutes a day and the model runs on each pause, it may work two or three of these minutes. That's a warm phone and several percent of the battery for one feature, plus requests that are out of date before they're finished. On Android there are also quotas per app and for battery use.

Then I separate the wish from the solution. Many live suggestions don't need a language model: completing known words, templates and recent entries come from a list in a millisecond.

For the model I'd offer one suggestion at a natural point, for example when the user stops for a second at the end of a sentence, or presses a button. Only one request at a time, cancelled when typing continues.

I'd measure a prototype with two numbers: how many suggestions are accepted, and seconds of model work per accepted one. At twenty seconds, the idea is expensive even without a bill.

## Problem solving

### Problem 1: The tour guide that gets slower

A museum app explains objects. The visitor takes a photo, the model on the phone answers, and one session runs through the whole visit. Your own model, 4,096 tokens, camera preview always on. After 25 objects, answers take 14 seconds, and on older phones the app disappears. Name the causes and an order of repairs.

#### Solution

Four things add up:

| Cause | How to prove it | Repair |
| --- | --- | --- |
| One long session: full cache, long history | Tokens in per request, growing | New session per object, a two-line summary of the visit |
| Camera preview always on | Same test with the preview off | Stop the preview after the photo |
| Heat after 25 answers | Thermal state in the log | Shorter answers, no work in advance |
| Peak of camera plus model | Memory at the moment of the photo | Free full-size photos, 1,024 tokens |

Start with the session, because it needs one line of thought and improves time, memory and heat together. Object 25 doesn't need the talk about object 3. Then the camera.

Measure after each step with the same 25 objects on the weakest supported phone. Phones that still lose the app get the written text for each object.

## Recap

- Reading a prompt is fast, writing an answer is slow. Shorter answers are the biggest win.
- The first word waits for loading plus everything new. Warm up at a strong signal.
- The cache only helps while the beginning stays the same. Changing things go to the end.
- Each token of allowed length and each open session costs memory.
- The system ends big apps without an exception. Save while you work, and release the model when the user has left.
- Heat makes the same code slower. Read the thermal state before each piece of a long job.
- Count seconds of model work per day. One answer is nothing, a long batch is.
- Give the feature five numbers and one weak phone, and test the long run.
