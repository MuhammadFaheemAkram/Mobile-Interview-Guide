---
title: Gemini Nano in Depth
summary: "How an Android feature lives with a model it doesn't own: AICore, four states, three model versions, error codes sorted by how long they last, tokens, streaming, typed answers and a Compose screen."
level: advanced
tags: [ai, android, gemini-nano, ml-kit, on-device, compose, kotlin]
checked: 2026-12-31
---

## Overview

A recipe app has a "Shorten" button that turns a long recipe into five steps. It runs on the phone with Gemini Nano. After two weeks of beta, the button is missing for three testers, all three on phones that support it. They're also the three who use it most. One log explains it:

```text
19:02:11  checkStatus            AVAILABLE
19:02:14  shorten                ok, 2.1 s
19:02:19  shorten                ok, 1.9 s
...
19:02:41  shorten (7th)          GenAiException 9
19:02:41  settings saved         ai_supported=false
```

Error 9 is `BUSY`. It means "not now". The app had one `catch` block, and that block saved "not on this phone". So the most active people lost the feature for good.

**Gemini Nano** is Google's small language model for Android. You reach it through the **ML Kit GenAI** libraries. Your app doesn't own the model. A system service does, and it decides when you get an answer.

The basics are in On-Device AI for Mobile Apps. Interviewers go further: what's behind each error, why two phones answer differently, how many tokens you really have, and what the screen shows in every case.

## How it works under the hood

### Who does what

**AICore** is the system service that holds the model, updates it and runs it on the phone's special hardware. Your app sends a request to it, as it would to the camera service.

| Part | Belongs to | Decides |
| --- | --- | --- |
| ML Kit library | Your app, you choose its version | Which API you can call |
| AICore | The system | Quota, queue, safety check, model update |
| Gemini Nano | AICore | How good the answer is |

Three things follow. The model costs no space in your app and no memory in your process. AICore has no direct internet access, and according to Google it keeps no record of input or output. And the model can change on a Tuesday without a release of yours.

### Ready tasks or your own prompt

ML Kit offers fixed tasks, such as summarise, proofread, rewrite and describe an image. The **Prompt API** takes any prompt. In December 2026 the Prompt API is the stable one (`genai-prompt:1.0.0`, since 8 December), and the ready tasks are still in beta.

Take a ready task when your job is exactly that job: Google tunes it for you, and there's no prompt to maintain. Take the Prompt API for anything with your own format or rules. The two have separate device lists, so check the state of the one you use. The Prompt API also takes images, up to 10 in one request, so "which spice jar is empty?" is possible.

### Three model versions at the same time

In December 2026, Google's device list for the Prompt API names three versions:

| Version | Examples |
| --- | --- |
| Nano 4 | Pixel 10 and 11, Galaxy S25 and S26, OnePlus 15 |
| Nano 3 | Pixel 9 series |
| Nano 2 | Xiaomi 15 and 17, POCO F7 Ultra |

Look at the last row. A Xiaomi 17 is a newer phone than a Pixel 9 and has an older model. The list also says that the version can depend on memory size, Android version and the state of AICore.

Versions differ in features too. System instructions, a separate field for your standing rules, need Nano 3 or higher. So ask the phone, never a list of model names:

- `getAvailableFeatures()` says what works here: structured output, prefix caching, function calling
- `getBaseModelName()` says which model answered: put it into every log line
- `getTokenLimit()` says how much fits

### Four states, and the time between them

`checkStatus()` returns unavailable, downloadable, downloading or available. The transitions need thought:

```mermaid
stateDiagram-v2
  [*] --> Checking
  Checking --> Hidden: unavailable
  Checking --> Offer: downloadable
  Offer --> Loading: user agrees
  Loading --> Offer: download failed
  Loading --> Ready: completed
  Checking --> Ready: available
  Ready --> Working: tap
  Working --> Ready: answer or not now
  Hidden --> Checking: next start
```

- **Unavailable isn't always final.** On a fresh phone, AICore may still be fetching its configuration, and this can take minutes to hours. So never save it. Ask again at the next start.
- **The download is shared.** Another app may have started it. Then you begin in "downloading" without having done anything.
- **A download can fail** for lack of space. That's an error with an action for the user, "free some space", not a missing feature.
- **An unlocked bootloader** switches the API off. This mostly hits test phones.

### Errors, sorted by how long they last

A `GenAiException` has a code, and codes fall into four groups by one question: when does it make sense to try again?

| Group | Codes (name, number) | What the app does |
| --- | --- | --- |
| Not now | `BUSY` 9, battery quota 27, background 30 | Wait, keep the button |
| Not this text | Too large 12, policy 4, 11 and 15 | Offer the way without AI for this text |
| User can fix it | No disk space 501, AICore too old -101 | Say what to do |
| Not here | Not available 8, not supported 16 | Hide the feature until the next check |

`BUSY` has several causes. Your app sent too many requests in a short time and used up its **quota**, or requests compete for the service at the same moment. Google's reference also names calls from the background, which have a code of their own too, 30. Google doesn't publish the size of the quota, so don't promise "20 recipes a day".

The exception carries `retryDelay`. If it's above zero, wait that long. If it's zero, use growing pauses, and stop after a few tries. For the battery quota, Google's rule is stricter: no loop at all, and a pause of `retryDelay` or one hour.

A policy error means that a safety check refused the text or the answer. The same text will probably fail again, so a retry button is useless. Don't tell the user "your text is forbidden" either: a normal recipe with "kill the lobster" may hit such a filter. "No short version for this recipe" is enough.

### The foreground rule

The Prompt API is for a user who looks at your app. A call from the background can end with `BACKGROUND_USE_BLOCKED`. So "shorten all 300 saved recipes overnight" doesn't work, whatever scheduler you use. In December 2026 only the embeddings API supported batch work in the background.

Two designs survive this rule. Do the work when the user opens the item and keep the result. Or do a few items while a screen of yours is open. Both make a cache part of the feature: store the result with a hash of the text, the prompt version and the model name.

### Tokens: one budget for both directions

Input and output share one limit, typically 4,000 tokens. The more you put in, the less can come out. A long recipe with comments, 3,700 tokens, leaves room for 300, and a model that runs out of room stops in the middle of step four.

So plan backwards. First decide how long the answer may get. Then subtract it, and your rules, from the limit. The rest is for the user's text.

**Prefix caching** saves time, not tokens. The start of your prompt, the same in every call, is processed once and stored. Google's numbers for a Pixel 9: with 1,000 fixed and 100 new tokens, 0.5 seconds against 2.11. It's experimental, works on some devices, and only for text without an image. The cache files are in your app's private storage, so a user's data doesn't belong in the prefix.

### Typed answers without a guarantee

With `@Generable` on a Kotlin data class, you get an object back. It looks like structured output from a cloud model, or like Apple's version. Read the errors before you trust it: the response can break the schema (-105), the tokens can run out before the JSON is closed (-106), and the parsed value can be null. Google's page doesn't promise a valid object, and the feature is still experimental.

So a typed answer needs the same three steps as any answer: did it arrive, does it fit the rules, is it true? No schema can do the third step for you.

> [!SENIOR]
> Ask who sees which error. Developers tap once, so their tests stay green. The quota hits fans and testers. Count codes per 1,000 calls, with model name, and raise `BUSY` on purpose with a fake to see the screen.

## In practice

The Kotlin parts follow Google's documentation of December 2026. They were compiled with `genai-prompt` 1.0.0. An emulator has no model, so only the check for a missing one was run. The Python part was run.

### Four groups in code

This logic needs no phone, so write it as a pure function and test it. Here it is in Python:

```python run=errors
NOT_NOW, NOT_THIS, FIXABLE, NOT_HERE = "not now", "not this text", "fixable", "not here"
GROUP = {9: NOT_NOW, 27: NOT_NOW, 30: NOT_NOW,
         4: NOT_THIS, 11: NOT_THIS, 12: NOT_THIS, 15: NOT_THIS,
         501: FIXABLE, -101: FIXABLE, 8: NOT_HERE, 16: NOT_HERE}

def pause(code: int, retry_delay: float, tries: int) -> float | None:
    """Seconds until a silent retry. None: stop and tell the user."""
    if code != 9 or tries >= 4:
        return None
    return retry_delay if retry_delay > 0 else float(2 ** tries)

print(GROUP[9], [pause(9, 0, n) for n in range(5)])
print(GROUP[9], pause(9, 30, 0), "|", GROUP[27], pause(27, 0, 0))
print(GROUP.get(999, NOT_NOW))
```

```text output
not now [1.0, 2.0, 4.0, 8.0, None]
not now 30 | not now None
not now
```

Look at the last line. An unknown code counts as "not now". A new code in a future version then costs one missing answer. The other default would cost the feature. And a wait of 30 seconds is right for the library, but wrong for a person who watches a spinner: above about 5 seconds, show "try again shortly" and stop.

### The ViewModel

The screen has one state, and each case has a name. Nothing is written to settings. `model` is the object from `Generation.getClient()`.

```kotlin
sealed interface ShortenUi {
    data object Hidden : ShortenUi
    data class Offer(val loadedBytes: Long? = null) : ShortenUi
    data class Ready(val hint: Hint? = null) : ShortenUi
    data class Writing(val text: String) : ShortenUi
    data class Done(val text: String) : ShortenUi
}
enum class Hint { TRY_LATER, NOT_FOR_THIS_TEXT, FREE_SPACE }

suspend fun check() {
    val status = try { model.checkStatus() }
        catch (e: GenAiException) { FeatureStatus.UNAVAILABLE }
    ui.value = when (status) {
        FeatureStatus.AVAILABLE -> ShortenUi.Ready()
        FeatureStatus.DOWNLOADABLE -> ShortenUi.Offer()
        FeatureStatus.DOWNLOADING -> ShortenUi.Offer(loadedBytes = 0)
        else -> ShortenUi.Hidden       // checked again at the next start
    }
}
```

Then the request. `fits` is a small function of ours: it compares `countTokens(request)` plus the answer with `getTokenLimit()`. Each part of the stream contains only the **new** text, so you add it up:

```kotlin
fun shorten(recipe: String) {
    job?.cancel()                       // a second tap replaces the first
    job = viewModelScope.launch {
        val request = generateContentRequest(TextPart(prompt(recipe))) {
            temperature = 0.2f
            maxOutputTokens = 400
        }
        try {
            modelName = model.getBaseModelName()
            if (!fits(request, answer = 400)) {
                ui.value = ShortenUi.Ready(Hint.NOT_FOR_THIS_TEXT)
                return@launch
            }
            var text = ""
            model.generateContentStream(request).collect { part ->
                text += part.candidates[0].text
                ui.value = ShortenUi.Writing(text)
            }
            ui.value = ShortenUi.Done(text)
        } catch (e: GenAiException) {
            log(e.errorCode, modelName)
            ui.value = stateFor(e)      // the four groups from above
        }
    }
}
```

`modelName` is a property, filled before the request: a call to the model inside `catch` could throw again. The `catch` names `GenAiException` and nothing wider. A `catch (e: Exception)` would also swallow the coroutine's own cancellation, and then a cancelled job paints an error on the screen.

An error can also arrive **after** half of the text is visible. Decide what happens to that half. For a recipe, remove it: five steps that end at step three are dangerous when the reader doesn't notice.

### The Compose screen

```kotlin
@Composable
fun ShortenBox(ui: ShortenUi, onDownload: () -> Unit, onTap: () -> Unit) {
    when (ui) {
        ShortenUi.Hidden -> Unit
        is ShortenUi.Offer ->
            if (ui.loadedBytes == null)
                TextButton(onClick = onDownload) { Text("Set up short recipes") }
            else Text("Getting ready. You can keep reading.")
        is ShortenUi.Ready -> Column {
            Button(onClick = onTap) { Text("Shorten") }
            ui.hint?.let { Text(hintText(it)) }
        }
        is ShortenUi.Writing -> Text(ui.text)
        is ShortenUi.Done -> Text(ui.text)
    }
}
```

`Ready` with a hint repairs the opening bug: the button stays, and a sentence says why it didn't work this time. Call `warmup()` when the recipe opens, not when the app starts, and `close()` when the ViewModel goes away.

### Is it true? A check that costs nothing

A short recipe may leave out a story about grandmother. It must not change a number. This check needs no model:

```python run=numbers
import re

def new_numbers(source: str, short: str) -> set[str]:
    numbers = lambda text: set(re.findall(r"\d+(?:[.,]\d+)?", text))
    return numbers(short) - numbers(source)

recipe = "Heat the oven to 180 degrees. Mix 250 g flour with 2 eggs. Bake 35 minutes."
print(new_numbers(recipe, "Mix 250 g flour and 2 eggs, bake 35 minutes at 180."))
print(new_numbers(recipe, "Mix 250 g flour and 2 eggs, bake 25 minutes at 180."))
# -> set()
# -> {'25'}
```

If a number appears that wasn't there, show the original. The check misses swapped numbers and "a dozen", and it complains about "half an hour" written as 30.

## Pitfalls and interview traps

> [!TRAP]
> **One `catch` for everything.** "Busy", "text too long" and "not on this phone" need three reactions. Never save the first one.

> [!TRAP]
> **A list of phone names in the code.** Versions follow memory, Android version and AICore updates. Ask for state, features and token limit at run time, and log the model name.

> [!TRAP]
> **Work in the background.** A nightly job with WorkManager compiles, passes the review and is refused on the phone. Plan it as work on demand with a stored result.

> [!TRAP]
> **"It's typed, so it's valid."** Structured output can fail or return null, and a valid object can hold a wrong number. Check content with code.

## Interview questions

### Q1. What is AICore, and why isn't the model part of the app?

AICore is an Android system service that holds Gemini Nano, updates it and runs it for all apps. My app talks to it through ML Kit.

One shared copy saves space: a language model takes gigabytes, and ten apps with ten copies would fill a phone. The memory is also counted for the service and not for my process. And Google can use the special hardware of each phone behind one interface.

The price is control. I can't choose the model version, I share the service with other apps, there's a quota, and the model can change without my release. So I treat it like an external service that happens to live on the phone: check the state, expect "busy", log which model answered, and always have a way without it.

### Q2. An app gets `BUSY` from Gemini Nano. What does it mean and what do you do?

It means "not now". Usually my app has sent too many requests in a short time, or several requests compete for the service. A call from the background can be a cause too. It says nothing about whether the phone supports the feature.

First I look at `retryDelay` on the exception. If it's above zero, I wait that long. Otherwise I use growing pauses, one, two, four seconds, and give up after a few tries. While a person waits, I stop silently retrying after about five seconds and show "try again shortly", with the button still there.

There's a second quota for battery use, code 27. There I don't retry in a loop at all, but pause for the given time or an hour.

And I'd look for the cause. A call on every keystroke is a typical one: a pause after typing or a stored result removes most of them.

### Q3. The same prompt gives good answers on one Android phone and poor ones on another. Why?

Most likely they run different versions of Gemini Nano. In December 2026 three versions were in use at once, and it isn't true that a newer phone has a newer model. A version can also change through a system update.

I'd confirm it by logging `getBaseModelName()` with each result, and run my test set on one phone per version. Then I see whether the prompt fails on the older one in general or only in one kind of case.

The fixes in order: make the prompt simpler, since what works on the weak model usually works on the strong one. Move a hard rule from the prompt into code. If that isn't enough, a second prompt by model name. Or don't offer the feature on the oldest version.

### Q4. How do you plan the token budget for a small model?

Backwards. Input and output share one limit, typically 4,000 tokens on Gemini Nano. I first decide how long the answer may be, say 400. Then I subtract my rules and examples, say 200, and a reserve. About 3,300 remain for the user's text.

Before the call, I count the complete request with the library, including rules and schema, and compare with the limit that the phone reports. If it doesn't fit, I decide before the model runs: shorten the input by a rule, split it, or say that this text is too long.

Without the reserve, the failure is nasty: the answer stops in the middle, or a JSON object never closes. It appears only with long texts, so a test needs the longest real text, not a typical one.

### Q5. What is wrong with this code?

```kotlin
try {
    result.value = model.generateContent(prompt).candidates[0].text
} catch (e: Exception) {
    prefs.edit().putBoolean("ai_supported", false).apply()
    result.value = "Your device doesn't support this feature."
}
```

It turns every problem into a permanent one. A quota error, a text that's too long or a refused answer switches the feature off for ever, and the message is false.

It also catches too much. In a coroutine, `Exception` includes the cancellation, so closing the screen at the wrong moment switches the feature off as well.

I'd catch only `GenAiException`, sort its code into groups: not now, not this text, the user can fix it, not here. Only the last hides the button, and only until the next check. Nothing goes into the settings. I'd log code and model name, without the text. And users who have the old flag need it deleted in the next release, otherwise the repair doesn't reach them.

### Q6. Does structured output on the phone mean you can skip validation?

No. On Gemini Nano, the typed request returns an object of my class, but it can fail in three ways: the request is invalid, the response broke the schema, or the tokens ran out before it was complete. The documentation of December 2026 doesn't promise a valid object, and the feature was experimental.

And a valid object can be wrong: 25 minutes instead of 35 fits the type.

So I check in three layers. Did I get an object? Do the values make sense, such as minutes between 1 and 600? Do they agree with the source, for example, does each number appear in the original? The third check is a few lines and finds the mistakes that hurt. If it fails, I show the original, not a second guess.

### Q7. Product wants to summarise 300 saved articles overnight with the model on the phone. What do you answer?

Not with this model on Android. The system service serves the app in front of the user, and calls from the background are refused. In December 2026 only the API for embeddings allowed batch work. And 300 calls in a row could easily run into the quota.

I'd ask what the goal is. Usually it's "the summary is there when I open the article". Then I create it when the article opens, stream it, and store it. For the first screen of the list, I can prepare three or four while the user is looking at it.

If it must be complete by the morning, that's a job for our server, with the user's consent and a cost per article.

### Q8. How do you stream an answer into Compose without problems?

The library gives me a Flow, and each part contains only the new text. I add it to a string in the ViewModel and expose one state object. The composable shows it, nothing else.

Three details matter. A second tap cancels the first job, or two answers mix. The state "writing" is separate from "done", because copy and share belong only to a finished text. If an error arrives in the middle, I decide on purpose what happens to the visible half.

And an answer that must be checked first, such as one with amounts, can't be shown safely before the check has run.

### Q9. (Senior) A week after a system update, complaints about your on-device feature double. You released nothing. Walk me through it.

First I look at data by model name, not by app version. If all complaints come from one model version, the update brought a new model. If not, I look at error codes: more "busy" would mean a quota or more calls.

Then I run the test set on a phone with the new version and compare it with the stored results of the old one. I want the ten cases that changed, not an average.

For the users, today: a remote switch turns the feature off for that model name only. People get the version without AI, which exists anyway.

Then the repair: a changed prompt, tested on all versions in use, because one that helps the new model can hurt the old. I'd also add a stricter check by code. Afterwards I'd ask why complaints told us and not a chart, and add one: share of answers that our own check rejects, by model name.

### Q10. (Senior) Your team wants to build a feature that only works with the newest version of the model. Would you do it?

Perhaps, if we count first. I'd log for two weeks which model name and which features our active users have, before writing the feature. The number is often lower than the team expects.

Then the rule: nobody loses anything, some people get something extra. A feature that's the core of the app can't depend on a model version. A nice addition can.

I'd ask for features, not for versions: does this phone report function calling? Then the next version works without a release. Parts that were still experimental, I'd keep behind my own interface and a remote switch, and I'd say in the plan that a library update may break them.

## Problem solving

### Problem 1: Sort the reactions

A diary app suggests a title. What does the user see in each case, and does the app try again?

1. Code 27 at 22:40, after a long evening of writing.
2. Code 15 for an entry about a funeral.
3. State "downloading" at the first start.
4. Code 501 during the download.

#### Solution

| Case | User sees | Again? |
| --- | --- | --- |
| 1 | Title field, empty, no message | After the given delay or one hour |
| 2 | Title field, empty, no message | Not for this text |
| 3 | Title field, empty | State checked when the next entry opens |
| 4 | Only if they started the setup: "Not enough space" | When they ask |

A title is a small help, so silence is better than an explanation in three of four cases. Case 2 matters most: a message such as "content not allowed" beside an entry about a funeral hurts somebody.

### Problem 2: Will it fit?

The limit is 4,000 tokens. Rules take 160, two examples 420, and the answer may have 500. You keep 5 percent of the limit as a reserve. How long can the user's text be? The feature must accept 3,000: what do you change first?

#### Solution

```python run
limit, rules, examples, answer = 4_000, 160, 420, 500
room = limit - rules - examples - answer - limit * 5 // 100
print(room, 3_000 - room)  # -> 2720 280
```

280 tokens are missing. Remove one example first, about 210 tokens, and test whether quality suffers. Then ask whether the answer needs 500. If the longest good answer in your test set has 330 tokens, 400 is enough.

## Recap

- AICore owns the model. Your app is a guest with a quota, in the foreground only.
- Sort errors by when a retry makes sense: not now, not this text, the user can fix it, not here. Never save a "no".
- `BUSY` is normal. Use `retryDelay`, growing pauses, a few tries, and keep the button.
- Three model versions were in use in December 2026, and a newer phone can have the older one. Ask for features and limits at run time, log the model name.
- Input and output share about 4,000 tokens. Plan from the answer backwards and count the complete request.
- A typed answer can fail and can be wrong. Compare numbers and names with the source.
- Each state of the screen has a name, and the feature is useful without the model.
