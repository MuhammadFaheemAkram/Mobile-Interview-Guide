---
title: Small Classic Models
summary: "Recognising text, codes and objects without a language model: the input that must match, the chip that isn't there, the threshold that costs money, and turning 30 camera frames a second into one decision."
level: advanced
tags: [mobile, vision, core-ml, ml-kit, litert, camera]
checked: 2026-12-31
---

## Overview

A tomato grower wants a phone above the sorting table that says "ripe" or "green". The data scientist sends a small model and one test photo. On the laptop it says ripe, 0.98. On the phone, the same file and the same photo say green, 1.00.

Two people look for the bug in the model. Then somebody prints the first three numbers that go in:

```text
laptop   0.490  -0.310  -0.592
phone   -0.592  -0.310   0.490
```

The model was right both times. The phone gave it blue where it expected red, so it looked at a blue tomato.

A **classic model** here means a small network with one job: read text, find a barcode, name a picture, draw a box round an object. It has no prompt and no conversation. It's a few megabytes and works offline on old phones too.

The model is the easy part. The work is around it: preparing the picture, choosing the chip, deciding what a score of 0.7 means, and not drowning in camera frames. Interviewers ask about exactly these places:

- Why is a model good on the laptop and bad on the phone?
- What do you do on a phone without a fast AI chip?
- Who chose 0.5, and what does a wrong answer cost?

## How it works under the hood

### Take the smallest tool that does the job

Ask in this order, and stop at the first yes:

1. **Can a rule do it?** A date, a check digit, a list of known codes.
2. **Is there a ready function in the system?** Text, barcodes, faces, documents.
3. **Can a small model of your own do it?** Your products, your damage types.
4. **Only then a language model**, for free text or for questions that nobody can list in advance.

| Job | Apple | Android |
| --- | --- | --- |
| Read text | Vision, `RecognizeTextRequest` | ML Kit text recognition |
| Read codes | Vision, `DetectBarcodesRequest` | ML Kit barcode scanning |
| Tables in documents | Vision, `RecognizeDocumentsRequest` | Text recognition plus your own rules |
| Your own classes | Core ML or Core AI, also through Vision | LiteRT, or ML Kit with a custom model |

The names are from the documentation of December 2026. Vision has had this Swift API since iOS 18. The older classes that start with `VN` are still there.

### What the ready functions want from you

They are free and good, but they have conditions. These numbers are from Google's ML Kit pages in December 2026:

| Question | Text | Barcodes |
| --- | --- | --- |
| Model inside the app | About 4 MB per script and architecture | About 2.4 MB |
| Model from Play services | About 260 KB | About 200 KB |
| Smallest useful size | 16 x 16 pixels per character | 2 pixels for the thinnest bar |

With the small variant, the model may still have to download at first use. If that's a driver in a cellar, take the bigger one.

"16 pixels per character" is the most useful line in the table. More than 24 generally brings nothing, according to Google. So a photo with 12 megapixels isn't better than a small one in which the text is big enough. **Come closer** beats **more pixels**, and your screen can say so.

If you only need to scan a code, Android also has the Google code scanner. It needs no camera permission.

On Apple devices, text recognition has a fast and an accurate path, and accurate is the default. It can also correct words with a language step. That's good for letters and bad for serial numbers, because it pulls `B0LT-8` towards a real word. Switch it off for codes.

### The input is a contract

Your own model takes a block of numbers. The file rarely tells you everything about them, and nothing fails when you get them wrong.

| Mistake | What you see |
| --- | --- |
| Red and blue swapped | Sure and wrong, colours matter most |
| 0 to 1 where -1 to 1 was trained | Works for easy pictures, weak for others |
| Picture squeezed, trained with a crop | Long objects fail |
| Photo rotated by 90 degrees | Good in landscape, bad in portrait |
| Rows and channels in another order | Close to random |

The second row is the dangerous one. It passes a quick test, because easy pictures still come out right.

Three habits protect you:

- **Put the arithmetic inside the model file** when you convert it. Then the app passes a plain picture and can't divide by the wrong number.
- **Demand the contract in writing** with every model: size, crop, channel order, range, orientation, list of labels in the right order.
- **Keep a golden test:** five pictures, their input numbers and their scores from the training side. The app must reach the same scores within a small tolerance, on a real phone.

If you use Vision with a Core ML model, Vision scales the picture for you. `cropAndScaleAction` must then be the way the model was trained: centre crop, fit or fill. For detection there's a second half: the boxes come back in the coordinates of the **prepared** picture, so undo the crop. In Vision, positions run from 0 to 1 and the origin is the lower-left corner, so an overlay in UIKit must also be flipped.

### The fast chip is a wish

A phone has up to three places to run a model: the CPU, the graphics chip (GPU) and an **NPU**, a chip made for neural networks. Apple calls it the Neural Engine. The NPU is often fastest and uses the least energy. But it doesn't know every operation, it isn't in every phone, and it must first **compile** the model for itself.

That first compile is the surprise in production. Google's LiteRT page gives an example from one sample device (read in December 2026): ResNet-152 needed 7.5 seconds the first time and 0.2 seconds with a cache.

It can be far worse. In autumn 2026 a developer reported in Apple's forum that one test model took 53 seconds for its first load on an iPhone 18 Pro with iOS 27.0.1, against 0.8 seconds on an iPhone 17 Pro. Predictions afterwards were fast. That's one person's measurement, but others described the same, and an Apple engineer expected iOS 27.2 to improve it without reaching the older phones. The newest phone was the slowest.

So treat the choice as a try with an exit:

- Load in the background when the feature is near, never on the main thread, and run one empty prediction as a warm-up.
- Give the load a time limit. If it's over, use the CPU version **now** and let the fast one finish for next time.
- Remember what worked, together with app version, system version and device type. A system update empties this memory.
- Check the scores on each chip. The same file can give slightly different numbers, because chips calculate with different precision.

> [!NOTE]
> **Coming from mobile or backend:** it's like shader compilation in a game. The first second is terrible, and you only see it on a clean install.

### Which runtime for your own model

- **Core ML** is the long-serving one on Apple devices. You choose the chips with `computeUnits`. It also runs models that aren't neural networks, such as decision trees.
- **Core AI** is new in iOS 27 and made for neural networks, with more control over compiling and caching. If your app must run on iOS 26, you still need the Core ML version.
- **LiteRT** is the new name of TensorFlow Lite on Android and elsewhere. Its newer interface is `CompiledModel`, where you name the chips that you want.

### A score isn't a probability

A classifier ends with numbers between 0 and 1 that often add up to 1. This looks like a probability, and it isn't one until somebody checked. A model can say 0.95 and be right in 70 percent of those cases. Vision even warns that it passes the values of a Core ML model on as they are, without bringing them into the range 0 to 1.

It also must choose among its classes. Show the tomato model a hand, and it says "ripe, 0.91". Add a class "none of these" with real pictures from the place.

The limit above which you act is a **business number**. A green tomato in a crate for the shop costs a complaint. A ripe one on the wrong pile costs a few cents. A person who looks costs seconds. Put these three costs next to each other, and the limit comes out of your data. The code below does it.

Often **two** limits are best, with "please look" between them.

### From frames to one decision

A camera delivers 30 pictures a second, one every 33 milliseconds. Suppose your model needs 45. If you queue the frames, eight more wait after each second. After ten seconds that's about 78 frames, the result on the screen is 3.5 seconds old, and in full HD with four bytes per pixel the queue holds about 650 MB.

So **drop, never queue**. While the model works, new frames are thrown away, and it always continues with the newest. CameraX does this by default with `STRATEGY_KEEP_ONLY_LATEST`, as long as you close each `ImageProxy`. Forget to close it, and the stream stops after the first frame.

```mermaid
flowchart TD
  A["Camera frame"] --> B{"Model busy?"}
  B -->|yes| C["Drop it"]
  B -->|no| D["Crop, turn, scale"]
  D --> E["Model"]
  E --> F["Rule: format, limit"]
  F --> G["Vote over last frames"]
  G --> H["One answer to the user"]
```

Five to ten results a second feel live to a person. The rest is heat, and a warm phone gets slower.

Many frames also help. One frame may read `8` as `B`. The same mistake five times in a row is much rarer, so vote. But neighbouring frames share the same blur and the same reflection. They aren't independent witnesses, so a vote helps against flicker and not against a dirty lens.

## Code examples

The Swift and Kotlin parts follow the official documentation of December 2026. The Swift part was run on a Mac with a tiny model, the Kotlin part was only compiled. The Python parts run as shown.

### The contract, and how a wrong one looks

This toy model has four numbers and judges the average colour of a tomato.

```python run=contract
import math

WEIGHTS, BIAS = (9.7, -14.3, -0.6), -5.5      # a tiny "ripe or green" model

def prepare(rgb, order="RGB", low=-1.0, high=1.0):
    channels = rgb if order == "RGB" else rgb[::-1]
    return [round(low + (high - low) * c / 255, 3) for c in channels]

def ripe(numbers):
    score = sum(w * n for w, n in zip(WEIGHTS, numbers)) + BIAS
    return round(1 / (1 + math.exp(-score)), 2)

print("photo    right  swapped  wrong range")
for name, rgb in {"ripe": (190, 88, 52), "green": (118, 152, 60)}.items():
    print(f"{name:8} {ripe(prepare(rgb)):5} {ripe(prepare(rgb, 'BGR')):8}"
          f" {ripe(prepare(rgb, low=0.0)):12}")
```

```text output
photo    right  swapped  wrong range
ripe      0.98      0.0         0.03
green      0.0      0.0          0.0
```

The green tomato is "right" in every column. A test with only green photos would pass with a broken app, so the golden set needs each class.

### iOS: your model through Vision

```swift
import CoreML
import Vision

func ripenessRequest(at url: URL) async throws -> CoreMLRequest {
    let settings = MLModelConfiguration()
    settings.computeUnits = .all            // the system chooses the chip
    let model = try await MLModel.load(contentsOf: url, configuration: settings)
    let container = try CoreMLModelContainer(model: model, featureProvider: nil)
    var request = CoreMLRequest(model: container)
    request.cropAndScaleAction = .centerCrop   // the way it was trained
    return request
}

// for each frame that isn't dropped
let found = try await request.perform(on: pixelBuffer, orientation: .right)
let labels = found.compactMap { $0 as? ClassificationObservation }
```

`orientation` is the line that people forget. The camera sensor lies on its side, so a portrait frame arrives rotated. Keep the request and reuse it: loading is the expensive part. For work in the background, Apple's documentation advises `.cpuOnly`.

### Android: try the GPU, fall back to the CPU

```kotlin
class Ripeness(context: Context, chip: Accelerator) : AutoCloseable {
    private val environment = Environment.create()
    private val model = CompiledModel.create(
        context.assets, "ripeness.tflite",
        CompiledModel.Options(chip), environment
    )
    private val inputs = model.createInputBuffers()
    private val outputs = model.createOutputBuffers()

    fun score(pixels: FloatArray): FloatArray {
        inputs[0].writeFloat(pixels)
        model.run(inputs, outputs)
        return outputs[0].readFloat()
    }

    override fun close() {
        (inputs + outputs).forEach { it.close() }
        model.close()
    }
}

fun open(context: Context): Ripeness =
    try { Ripeness(context, Accelerator.GPU).also { it.score(FloatArray(SIZE)) } }
    catch (e: LiteRtException) { Ripeness(context, Accelerator.CPU) }
```

The empty prediction in `open` is part of the test: it shows early whether the chip works. Three habits belong to this code:

- Check the length of the array yourself before `writeFloat`. Don't count on an error.
- Measure `run` and `readFloat` together. Work on a GPU can still be going on when `run` returns.
- Keep all calls on one thread of their own.

### The limit comes from the costs

A thousand checked tomatoes with their scores (made up here, from your test set in real life). Costs are in cents: 600 for a green one in the shop crate, 40 for a ripe one thrown on the other pile, 10 for a short look by a person.

```python run=limit
import random

random.seed(11)
scored = [(round(random.betavariate(8, 2), 2), True) for _ in range(300)]
scored += [(round(random.betavariate(2, 7), 2), False) for _ in range(700)]

def cost(low, high):
    total = 0
    for score, is_ripe in scored:
        if score >= high:
            total += 0 if is_ripe else 600     # green one in the shop crate
        elif score < low:
            total += 40 if is_ripe else 0      # ripe one lost
        else:
            total += 10                        # a person looks
    return total

steps = [i / 100 for i in range(101)]
one = min(steps, key=lambda t: cost(t, t))
two = min(((a, b) for a in steps for b in steps if a <= b), key=lambda p: cost(*p))
asked = sum(two[0] <= score < two[1] for score, _ in scored)
print("limit 0.5 :", cost(0.5, 0.5), "cents")
print("best limit:", one, "->", cost(one, one), "cents")
print("two limits:", two, "->", cost(*two), "cents,", asked, "looks")
```

```text output
limit 0.5 : 15200 cents
best limit: 0.64 -> 1760 cents
two limits: (0.49, 0.71) -> 930 cents, 85 looks
```

The model is the same in all three lines. Choose the limits on one part of the data and check them on another, or they fit this list only.

## Pitfalls and interview traps

> [!TRAP]
> **"The model is bad on the phone, we need more training data."** First compare the input numbers with the training side, for one photo. A swapped channel, another range or a rotated picture explains most of these reports, and more data doesn't repair any of them.

> [!TRAP]
> **Measuring speed after the tenth run.** Users meet the first one, with loading and compiling. Report both, after a fresh install.

> [!SENIOR]
> Say who owns the numbers. The data team owns the model file and its golden set, the app team the input and the chip, and the business the cost of a wrong answer. Without that, a new model file goes live with an old limit.

## Interview questions

### Q1. When do you use a small classic model instead of a language model?

When the job is one fixed question: read this text, find this code, is this part damaged? A small model answers in milliseconds, works offline on nearly every phone, costs a few megabytes, and answers the same for the same picture. I can test it with a table of expected results.

A language model makes sense when the input or the question is open: turn a dictated note into a form, or explain what's in a document that nobody has seen before.

Often I combine them: text recognition reads the receipt, and a language model gets only what rules can't sort.

### Q2. A model is right on the laptop and wrong on the phone. How do you find the cause?

I compare inputs before I look at the model. I take one photo, run it on both sides, and print the size, the smallest and largest value and the first numbers of the input.

The usual suspects are quickly visible: red and blue swapped, values from 0 to 1 where the model learned with -1 to 1, a squeezed picture where it learned with a crop, or a rotated camera frame.

If the inputs are the same, I run the file on the phone's CPU. If CPU is right and the fast chip is wrong, it's precision or an unsupported operation. If both are wrong, I check the file version and the order of the labels.

Afterwards the photo becomes a golden test that runs on a real device for every new model file.

### Q3. How do you choose between CPU, GPU and NPU?

By measuring on three or four real devices, a cheap one among them, and by planning for the case that my choice isn't there.

The NPU is often fastest and saves battery. But it doesn't support every operation, needs a compile step at first load, and isn't in every phone. The GPU is shared with my own drawing. The CPU always works and is often enough for a small model.

So the app tries the preferred chip with a time limit, runs an empty prediction as proof, falls back to the CPU, and remembers the result.

If the CPU needs 25 milliseconds and I show five results a second, I may stop there.

### Q4. How do you process a live camera stream without overloading the phone?

I never queue frames. While the model works, new ones are dropped, and it continues with the newest. In CameraX that's the default strategy, and I must close every frame when I'm done.

Then I reduce the work. The camera delivers only the resolution that the model needs, I cut out the region of interest, and I limit it to five or ten results a second.

A single frame doesn't decide. I take a vote over the last few, so the label doesn't flicker, and stop the camera when the answer is stable.

I measure on a mid-range phone for five minutes, because the speed after it gets warm is the real one.

### Q5. A classifier returns 0.93 for "damaged". What does this number tell you?

Less than it seems to. It says that among the classes that the model knows, "damaged" got most of the score. It doesn't say that 93 percent of such cases are truly damaged.

I check this with a test set: take all cases with scores between 0.9 and 1 and count how many were right. If it's 70 percent, the model is too sure of itself. The number can still be used for sorting and for a limit, but I don't show it to users as a percentage.

It also can't say "I've never seen this". A photo of a shoe gets a damage score too. So I add a class for "something else" with real examples, or a first check whether the object is there at all.

### Q6. What is wrong with this code?

```kotlin
override fun analyze(image: ImageProxy) {
    scope.launch(Dispatchers.Default) {
        val pixels = image.toBitmap().toFloats()  // 0..255
        val score = model.score(pixels)[0]
        if (score > 0.5f) showDamage()
        image.close()
    }
}
```

Several things. If `score` throws, `close` never runs, and the camera delivers no further frame. It belongs into a `finally` block.

The values go in as 0 to 255. Most models were trained with a small range, so I'd check the contract. And I see neither rotation nor scaling, so the frame may lie on its side or have the wrong size.

Then the decision: one frame and a limit of 0.5 that nobody has justified. The label will flicker. I want a vote over several frames and a limit from the costs.

And `showDamage` runs on a background thread. The model itself should live on one thread of its own, not on a pool where two calls could meet if somebody changes the frame strategy later.

### Q7. How do you decide the threshold for an automatic check?

I ask the business for two prices: what does it cost if we let a bad one through, and what does it cost if we stop a good one? Without these, any number is a guess.

Then I take a test set with real cases, try every limit from 0 to 1, add up the costs and take the lowest. I check it on data that I didn't use for choosing.

Usually I propose two limits, and between them a person looks. This gives a second number to talk about: how many cases per day reach the person.

I store the limit together with the model version. In a new model, 0.7 can mean something else, so an old limit with a new model is a bug.

### Q8. The text recognition misreads serial numbers. What can you do without training a model?

First the picture. A character should have at least 16 pixels in height and width. So I ask the user to come closer, show a frame to fill, and use the lamp in dark places.

Second the settings. Language correction pulls codes towards real words, so I switch it off for serial numbers.

Third what I know. The number has a format, perhaps a check digit or a list of valid numbers. I reject what doesn't fit, and correct confusions like `O` and `0` only where the format allows just one of them.

Fourth, several frames: I accept a value when it was read the same way three times. If all that fails, the user types it, with the best guess already filled in.

### Q9. (Senior) After a release, support says the scanner screen freezes for a minute, only on the newest phones. What do you think of?

The first compile for the NPU. A fresh install or a system update throws the compiled version away, and the model has to be prepared for this chip. In autumn 2026 developers reported this in Apple's forum for the newest iPhone: 53 seconds for one model that the phone before it loaded in under a second.

I confirm it with my own data: load time by device and by "first load after install". My average won't show it.

For users, now: a remote switch that puts this device type on CPU or GPU.

For the next version: load early in the background, with a time limit and the CPU as the way out. And I test new devices with a deleted app, because my own phone has had the cache for weeks.

### Q10. (Senior) The data team wants to ship a new model file every two weeks. What do you ask for?

A package, not a file. It holds the model, its version, the input contract, the labels in order, the limits, and golden pictures with expected scores. The app reads limits and labels from the package, never from its own code.

Then a gate: an automatic job runs the golden pictures on three real devices and on each chip that we use. It compares scores, first load and normal speed with the last version. If the contract changed, for example 320 pixels instead of 224, the job fails before a user sees it.

For users: a rollout in steps, the old package still on the phone as a way back, and a count of "corrected by the user" by model version.

## Problem solving

### Problem 1: One digit is wrong, but which frames do you believe?

A stockroom app reads the 13 digits under a barcode with text recognition, because the bars are damaged. Five frames gave the five strings in the code. Write a function that returns a number only if it's safe, and otherwise nothing.

#### Solution

Rules first, then the vote. An EAN-13 number ends with a check digit: multiply the digits by 1 and 3 in turn, add them up, and the total must be divisible by 10. Every single wrong digit is caught.

```python run
from collections import Counter

def valid(code):
    if len(code) != 13 or not code.isdigit():
        return False
    return sum(int(d) * (3 if i % 2 else 1) for i, d in enumerate(code)) % 10 == 0

def decide(reads, needed=2):
    votes = Counter(code for code in reads if valid(code))
    if not votes:
        return None
    (code, count), *rest = votes.most_common(2)
    clear = not rest or count > rest[0][1]
    return code if count >= needed and clear else None

frames = ["4006381333981", "4006381333931", "400638133393I",
          "4006381333981", "4006381333931"]
print([valid(f) for f in frames])   # -> [False, True, False, False, True]
print(decide(frames))               # -> 4006381333931
print(decide(frames[:2]))           # -> None
```

The wrong number with `8` came as often as the right one, and the check digit removes it before the vote. After one valid frame, the function still waits, because two errors together can pass the check.

## Recap

- Rule, ready function, own small model, language model: take the first that does the job.
- Text needs about 16 pixels per character. Coming closer helps more than a bigger photo.
- The input is a contract: size, crop, colour order, range, rotation. Nothing fails when it's wrong, so test with golden pictures of every class.
- The first load on a fast chip can take seconds or more. Load early in the background, with a time limit and the CPU as the way out.
- A score isn't a probability. Choose the limit from the cost of each mistake, and store it with the model version.
- Drop frames while the model works. Vote over several, and stop the camera when the answer is stable.
- Measure on a mid-range phone: first run, normal run, five minutes later.
