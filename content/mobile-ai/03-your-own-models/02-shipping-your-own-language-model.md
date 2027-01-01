---
title: "Shipping Your Own Language Model"
summary: "When a language model of your own is worth its megabytes, how to calculate size and memory from the real file, which runtime reads which format, how to survive a crash while loading, and how to see what quantising broke."
level: senior
tags: [ai, on-device, quantisation, litert-lm, core-ai, memory]
checked: 2026-12-31
---

## Overview

An app for beekeepers gets an offline helper that turns a spoken hive check into a form. The plan has one line of arithmetic, and a designer puts its result on the button:

```text
Qwen3 0.6B, 4 bits:  0.6 billion x 4 / 8  =  0.3 GB   -> "Download (300 MB)"
published file for LiteRT-LM:                 614 MB
```

Nobody miscalculated. The "4 bits" came from an article about another file. Divide the real file by the number of weights and you get 8.2 bits per weight. The label is wrong, the time estimate is wrong, and so is the memory plan built on top of it.

**Shipping your own language model** means that your app brings the weights and the program that runs them. You get the same model on all phones and decide when it changes. In return, everything the system did for you becomes your job: size, memory, crashes, licence, updates.

The overview topic, On-Device AI for Mobile Apps, says when to use the system model first. This page is for the day after somebody says "we'll ship our own". Interviewers ask:

- When is it worth it, and what does it rule out?
- Will it run on a phone with 6 GB of memory? How do you know?
- What did you lose by making the model smaller?

## How it works under the hood

### Four gates before you start

Ask in this order, and stop at the first "no".

1. **Does the job need a language model?** Reading a barcode or sorting photos doesn't.
2. **Is the system model not enough?** Reasons that count: the phones of your users don't have it, both platforms must behave alike, or you need a fixed version.
3. **Is the task narrow?** Models that fit on many phones have about 0.3 to 1.5 billion weights. They do one trained job well, such as "text to these six fields". They're poor at open questions.
4. **Will enough people have it?** This one is usually skipped.

Suppose 100,000 people use the app each month. The model needs a phone that 55 percent of them have. Of those, 30 percent accept a download of 600 MB, and 85 percent of the downloads finish. That leaves about 14,000 people, 14 percent. The other 86,000 need the version without the model anyway, so you build that one first.

The numbers are invented, the multiplication isn't. Put your own into it before anybody converts a model.

### Bits per weight: look at the file

The memory rule is in the Open-Weight Models topic: weights times bits, divided by 8. On a phone, turn it round and calculate the bits from the file that you'll really ship.

These files are published for Google's runtimes on Hugging Face (December 2026). The last column is the division, with the model's nominal size:

| Model | File | Bits per weight |
| --- | --- | --- |
| Qwen3, 0.6 billion, default file | 614 MB | 8.2 |
| Qwen3, 0.6 billion, 4-bit file | 343 MB | 4.6 |
| Gemma 3, 1 billion, 8-bit file | 1,050 MB | 8.4 |
| Gemma 3, 1 billion, 4-bit file | 584 MB | 4.7 |

A result near 8 says "one byte per weight, plus a few extras". A file near 4.5 says "4 bits, some parts kept finer". Both are normal. What isn't normal is a plan with a number from somewhere else.

Watch the unit as well. Google's overview page lists 586 for the first file. That fits a count in units of 1,048,576 bytes, while the store and your user think in millions.

A name can mislead too. Gemma 4 E2B sounds like 2 billion, and its file has 2,583 MB. The "E" stands for "effective": the model has more weights than it keeps in fast memory at one time.

### Memory: three parts

- **Weights.** Runtimes usually map the file into memory. The system then loads parts when they're needed and can drop unchanged parts. A copy for the graphics processor is different: it's there until you release it.
- **Cache of the conversation** (KV cache). It grows with each token, or is reserved for the full length at once.
- **Working space** of the runtime.

The second part surprises people with small models. Qwen3 0.6B has 28 layers with 8 key and value heads of size 128. At 16 bits per number that's 112 KB for each token, so 4,096 tokens need 470 MB, three quarters of the file's size.

So the length you allow is a memory setting. A form filled from a 200-word note never needs 4,096 tokens. Set 1,024 and you save 350 MB.

### What the systems do about it

On iOS, an app over its limit is ended. A memory warning may come first, but a load of 600 MB can be faster than your reaction to it. The entitlement `com.apple.developer.kernel.increased-memory-limit` asks for more, but only some devices give it, and Apple says that the app must work without it. `os_proc_available_memory` tells you what is left right now.

Android 17 introduced limits per app, based on the memory of the device. The standard values on Android's platform site (December 2026): on a phone with 8 GB, 5 GB while the app is visible and 3 GB when it isn't. On one with 6 GB, 4 GB and 2 GB. So an app that's fine on the screen can be over its limit in the background.

Near the limit, the system first slows the app down and swaps out its memory. If that isn't enough, it ends the process. `ApplicationExitInfo` has the reason: `REASON_MEMORY_LIMITER` from Android 17 QPR2 on, and before that `REASON_OTHER` with the text `MemoryLimiter:AnonSwap`.

To test it, `adb shell am memory-limiter manual <pid> 1500` sets a limit of 1,500 MB for one process, on devices that have the limiter.

> [!SENIOR]
> A phone with "8 GB" doesn't give you 8 GB, and the limit differs by model, system version and what else is running. So the minimum device isn't a line from a data sheet. It's a list that you tested: open the model after using the camera, with the longest allowed input, ten times in a row. What survives is supported. The rest gets the version without the model.

### Formats and runtimes

A model file fits one family of programs. The conversion is a step with its own bugs, so test after it, not before.

| Runtime | File | Choose it when |
| --- | --- | --- |
| LiteRT-LM (Google) | `.litertlm` | Android first, or one file for both platforms |
| llama.cpp | `.gguf` | Widest choice of models, C++ is fine for you |
| Core AI (Apple, from iOS 27) | `.aimodel` | Apple only, works with the Foundation Models session |
| MLX (Apple) | Folder with `.safetensors` | Apple only, many community models, research |

In December 2026, LiteRT-LM's Kotlin interface was stable, and its Swift interface was called an early preview. Core AI prepares a model for the exact chip and system version on first use. Apple calls this **specialisation**, and says it can take a long time for large models. Do it right after the download, with a text on the screen. Compiling ahead of time on your Mac shortens it.

The accelerator is a wish, not a fact. A graphics driver can refuse a model that the processor runs well. Try the graphics processor first, fall back to the processor, remember what worked on this phone, and log it. On the processor the same answer may take three times as long, so perhaps the feature isn't offered there.

### The chat template, again

A model was trained on conversations with special marks between the turns. The **chat template** puts them around your text. For Qwen it looks like this:

```text
<|im_start|>user
Two frames of brood, queen seen.<|im_end|>
<|im_start|>assistant
```

The runtime normally does it: in LiteRT-LM, a `Conversation` applies the template, and the lower-level `Session` doesn't. Mistakes come from mixing. You add the marks by hand and the runtime adds them again, or your training used one version and the app file has another.

Learn the symptom. The model answers well and then goes on and writes the **user's** next sentence. That means that the end mark is missing or isn't recognised as "stop".

### The licence is part of the file

A few points for the legal check, because an app is a distribution:

- **Apache 2.0 and MIT**: put the licence text and notices on your "Licences" screen.
- **A maker's own licence**: read it for the exact version. It may forbid uses, or ask for a name in the interface.
- **Your tuned version** still stands under the licence of the original.
- **Data** you used for tuning needs its own permission. People can take the file out of your app and question it.

## Code examples

### Try it, but remember that you tried

The worst failure isn't a crash. It's a crash at **each** start, because the app loads the model on launch, runs out of memory, and does the same again. No error handler sees it, since the process is gone.

So write a mark before loading and remove it afterwards. If the mark is still there at the next start, the last attempt never came back.

```python run=guard
MAX_LOST = 2

def may_load(state, model):
    if state.get("model") != model:             # new version, new chance
        state.update(model=model, trying=False, lost=0)
    if state["trying"]:                         # the last try never ended
        state.update(trying=False, lost=state["lost"] + 1)
    return state["lost"] < MAX_LOST

def begin(state):
    state["trying"] = True                      # must be on disk before loading

def finished(state):
    state.update(trying=False, lost=0)
```

```python run=guard
def start(state, model, survives):
    if not may_load(state, model):
        return "form without model"
    begin(state)
    if not survives:
        return "killed while loading"
    finished(state)
    return "model ready"

phone = {}
for launch in range(1, 5):
    print(launch, start(phone, "forms-3", survives=False))
print(5, start(phone, "forms-4", survives=True))
```

```text output
1 killed while loading
2 killed while loading
3 form without model
4 form without model
5 model ready
```

Two lost attempts, not one, because a user can also swipe the app away while it loads. A new model version clears the count. Write the state in a way that is really on disk before the load starts: on Android `commit()` and not `apply()`, for example.

Send "disabled after two lost loads" as an event with device type and model version. It's the best map of phones that you shouldn't support.

### Loading in the app

The Kotlin and Swift parts follow the official documentation of December 2026. They were compiled with the real libraries, but not run with a model. `initialize()` can take up to 10 seconds according to Google, so it never runs on the main thread.

```kotlin
suspend fun open(file: File, cache: File): Engine? =
    withContext(Dispatchers.IO) {
        for (backend in listOf(Backend.GPU(), Backend.CPU())) {
            val engine = Engine(EngineConfig(
                modelPath = file.path,
                backend = backend,
                cacheDir = cache.path,      // faster second start
            ))
            try {
                engine.initialize()
                return@withContext engine
            } catch (e: Exception) {
                engine.close()              // then try the next one
            }
        }
        null
    }
```

The graphics backend also needs two `uses-native-library` lines in the manifest. Without them you may be on the slow path everywhere and never notice, which is one more reason to log the backend.

On Apple's side, a converted model works behind the session that you may know from the system model:

```swift
import FoundationModels
import CoreAILanguageModels        // Apple's Core AI Models package

let model = try await CoreAILanguageModel(resourcesAt: modelURL)
let session = LanguageModelSession(model: model)
let answer = try await session.respond(
    to: note, generating: HiveCheck.self)
```

`HiveCheck` is a `@Generable` type, as with Apple's own model. So the feature's code can stay the same while the model behind it changes. The prompt can't: test it again.

### See what quantising broke

Compare the large original and the small file on the **same** cases, one by one. Two averages hide most of what you want to know. Suppose 200 notes, with the full model run on a computer:

```python run=loss
from math import comb

def flips(broke, fixed):
    """How likely is a split this uneven, if both models were equal?"""
    n, k = broke + fixed, min(broke, fixed)
    return min(1.0, 2 * sum(comb(n, i) for i in range(k + 1)) / 2 ** n)

print("full 176, small 168 of 200")
print("14 broke, 6 fixed:", round(flips(14, 6), 3))
print(" 9 broke, 1 fixed:", round(flips(9, 1), 3))
```

```text output
full 176, small 168 of 200
14 broke, 6 fixed: 0.115
 9 broke, 1 fixed: 0.021
```

Both rows lose eight cases. In the first, twenty cases changed and the split could still be chance. In the second, almost everything that changed got worse, and that's hard to explain by luck.

Then read the broken ones. With small models, the losses gather in certain places: "no queen seen" becomes "queen seen", numbers with a unit, a second language, long inputs. Losing five negations is worse than losing ten nice sentences. If you find such a group, add cases for it, try the file with more bits, or check that field by a rule.

Do this with the file on the phone, not with a similar one on your computer. The conversion and the accelerator can change answers too.

## Pitfalls and interview traps

> [!TRAP]
> **Planning with the bits from an article.** The same model exists in many files. Take the file you'll ship, divide its size by the number of weights, and use that number for the label, the download time and the memory plan.

> [!TRAP]
> **Counting only the weights.** The memory for the conversation can be as big as a small model. Limit input and answer to what the task needs, and test with the longest case.

> [!TRAP]
> **Loading at app start.** It makes every launch slow for a feature that most people don't open that day, and one memory problem turns into an app that never starts. Load when the feature opens, and count lost attempts.

> [!TRAP]
> **"It lost only four points."** An average can hide that one kind of input got much worse. Compare case by case, and read each case that was right before and is wrong now.

## Interview questions

### Q1. When would you ship your own language model in an app?

When the system model isn't an option and the task is narrow. Good reasons are: most of our users have phones without a system model but with enough memory, iOS and Android must behave the same, a rule says that the version may not change without us, or we tuned a small model for one job.

I'd first multiply: share of phones that can run it, share of people who accept the download, share of downloads that finish. If 14 percent remain, I say that number out loud, because we still need the version without a model for the rest.

And I'd check the cheap alternatives: a classic model, a rule, or a call to our server where the data allows it. Shipping weights is a product you maintain, not a library you add.

### Q2. How do you estimate whether a model fits on a phone?

I start with the real file. Its size is roughly the weights in memory. From size and number of weights I get the bits per weight, which tells me whether it's the 4-bit or the 8-bit version.

Then the conversation cache: two times layers, times key and value heads, times head size, times bytes per number, for each token. For a 0.6-billion model that can be about 112 KB a token, so 4,096 tokens are 470 MB. I limit the length to what the task needs.

Then I add some working space, and after that I stop calculating and measure on the weakest phone I want to support: peak memory with the longest input, after the camera was used, several times in a row. The arithmetic tells me what is impossible. Only the phone tells me what works.

### Q3. What does quantising do to quality, and how do you find out?

It stores each weight with fewer bits. The file gets smaller and faster to read, and the model gets a bit less exact. With 8 bits the loss is usually small. With 4 bits it's often acceptable, and small models suffer more than large ones, because they have less to spare.

"Usually" isn't enough for a release, so I compare. The same 200 real inputs go through the full model and the small file, and I count two numbers: how many were right and became wrong, and how many the other way round. If 14 broke and 6 got fixed, that may be chance. With 9 and 1, it probably isn't.

Then I read the broken ones and look for a pattern, such as negations or numbers. A pattern is a reason to use more bits or to add a check, even if the average looks fine.

### Q4. Users report that the app dies when they open the AI feature, but the crash tool shows nothing. Why?

Probably the system ended the process because of memory. That isn't an exception in our code, so the crash tool may have nothing to show.

On Android I read `ApplicationExitInfo` at the next start. Since Android 17, a kill by the memory limiter can be recognised there. On iOS I look at the memory reports in MetricKit and Xcode Organizer.

In the app, I write a mark to disk before loading the model and remove it after. If the mark is still there at the next start, the load never returned. After two such cases I switch the model off on this phone and show the normal form.

Then the cause: input length, a second copy of the model, or the camera still holding memory. And I check which device types are in the events. Some may have to leave the supported list.

### Q5. What is wrong with this start-up code?

```kotlin
class App : Application() {
    override fun onCreate() {
        super.onCreate()
        engine = Engine(EngineConfig(modelPath = modelPath))
        engine.initialize()
    }
}
```

It blocks the main thread. Google's documentation says that initialising can take up to 10 seconds, so the app looks frozen and may be ended for not responding.

It also runs at each process start. `onCreate` of the application is called for a notification or a background job as well. So hundreds of megabytes are loaded although nobody opened the feature.

The dangerous part is the loop. If this phone doesn't have enough memory, the app dies at every start, and the user can't even reach a setting to switch the feature off.

I'd load when the screen opens, on a background thread, with a mark on disk for lost attempts. When the screen has been gone for a while, or the system asks for memory, I close the engine.

### Q6. The model gives good answers and then continues with a question the user never asked. What happened?

It's writing the next turn of the conversation by itself. The model was trained on dialogues with special marks between the turns. It should produce an end mark after its answer, and the runtime should stop there.

So either the chat template is wrong, or the end mark isn't registered as a stop token. Typical causes: somebody built the prompt by hand, the file was converted without the template, or the marks are added twice.

I'd print the final text that goes into the model, after the template, and compare it with the one from training, character by character. This comparison becomes a test, because it breaks again with the next model.

Cutting the answer at the word "User:" would only hide it.

### Q7. LiteRT-LM, llama.cpp, Core AI or MLX: how do you choose?

By platform first, then by model. If I need Android and iOS with the same file, LiteRT-LM or llama.cpp. On Apple devices only, Core AI from iOS 27, because the model works behind the same session API as Apple's own. MLX is strong for trying things on Apple hardware.

Then I check four facts on the day of the decision: does this runtime support the model I want, does it use the accelerator on **our** phones, is the interface for our language stable, and who maintains it? In December 2026, for example, LiteRT-LM's Kotlin interface was stable, the Swift one an early preview.

I hide the choice behind a small interface of our own, such as "note to form". The engine will change faster than our feature. And I measure two candidates with the same 50 inputs before I decide.

### Q8. (Senior) How do you define the minimum device for this feature?

By a test, not by a data sheet. Total memory is a first filter, because Play can deliver by it and it removes clear cases. But two phones with 8 GB can behave very differently.

I choose five or six real phones around the border. On each, I open the feature after heavy use of the camera, with the longest allowed input, ten times. I note the peak memory, the time to the first word, the time for the full answer, and whether anything died.

The rule has two numbers: it survives, and the answer comes within the time that users accept, say six seconds. Phones that pass are supported.

In production it stays a living list. The app reports lost loads by device type, and a remote switch takes a type off the list.

### Q9. (Senior) The team wants to move from the 8-bit to the 4-bit file to save 270 MB. What do you want to see?

First, what the saving brings. How many people stop at the download today, and at which size? If most stop because they don't want the feature, a smaller file won't change much.

Second, quality on the real file: the same cases through both, counted as "broke" and "fixed", and split by groups such as negations, numbers and languages. I set the limit before the test. For example, no group may lose more than two points, and no new wrong value in the medicine field.

Third, speed and memory on the weakest supported phone. A smaller file isn't automatically faster on each accelerator.

If it passes, I release it to 5 percent of new downloads first. Existing users keep the old file until we know, because a change costs them another download.

### Q10. (Senior) A competitor could copy our tuned model out of the app. Does that matter?

They can get the file. Whatever arrives on a phone can be read by its owner, and encryption with a key in the app only slows that down.

So I ask what is in it. If the tuning data contained customer texts, that's the real problem: a model can repeat pieces of what it saw. Such data doesn't belong in a model that we hand out. I'd test for that before release.

If the value is our know-how, I'd compare: how much of our advantage is the model, and how much is the data flow, the design and the corrections? Usually the second part is bigger. If the model truly is the product, it should run on our server.

## Problem solving

### Problem 1: A budget for one form

A helper fills a form from a dictated note of at most 300 words. Assume 1.4 tokens per word, 350 tokens for instructions and schema, and 150 tokens for the answer. The model needs 112 KB of cache per token, and its file has 614 MB. Which length do you set, and how much memory do you plan?

#### Solution

```python run
note, rules, answer = round(300 * 1.4), 350, 150
needed = note + rules + answer
limit = 1_024                       # next round size, with some room
for tokens in (limit, 4_096):
    cache = tokens * 112 * 1024 / 1e6
    print(tokens, "tokens:", round(cache), "MB cache,",
          round(614 + cache), "MB with weights")
print("needed:", needed)
```

```text output
1024 tokens: 117 MB cache, 731 MB with weights
4096 tokens: 470 MB cache, 1084 MB with weights
needed: 920
```

Set 1,024 and plan about 730 MB plus working space, then measure. The default length of a sample project may be 4,096, and that alone would cost 350 MB for nothing.

The rest is product work. A note of 340 words must not be cut without a word. Count the tokens before you start, and offer to split the note at a pause.

## Recap

- Go through four gates: language model needed, system model not enough, narrow task, enough people who will have it.
- Calculate bits per weight from the file you ship. Names and articles mislead.
- Memory is weights, conversation cache and working space. The allowed length is a memory setting.
- Being ended by the system isn't an exception. Write a mark before loading, and stop after two lost attempts.
- The runtime decides the file format. Hide it behind your own small interface.
- If the model writes the user's next turn, check the chat template and the end mark.
- Compare the full and the small model case by case, and read what broke.
- The minimum device is a tested list, kept up to date by events from the field.
- The licence text, notices and the origin of your tuning data belong to the release.
