---
title: AppFunctions for Gemini
summary: "Android's way to offer app features to an assistant: what a declared function becomes, who may call it, the default value that disappears, how it compares with App Intents and MCP, and what to build today."
level: advanced
tags: [ai, android, appfunctions, gemini, mcp, assistant, kotlin]
checked: 2026-12-31
---

## Overview

A plant app offers one function to the phone's assistant. The unit test is green, and the reviewer likes it:

```kotlin
suspend fun setWatering(plantId: String, everyDays: Int = 7): Plan
```

A tester says: "Remind me to water the basil." She doesn't mention how often, so the assistant leaves `everyDays` out. The app answers "Done". From then on, the basil is due all the time. She waters it, and a second later it's due again. In the database, the interval is 0.

The `7` never had a chance. A default value in Kotlin is filled in by the code that **calls** the function. The unit test is such a caller, the assistant isn't. When a parameter is missing, AppFunctions hands over an empty value: `null`, `0`, `false` or an empty list.

**AppFunctions** is the part of Android that lets an app offer single functions to assistants and agents, such as Gemini. You annotate a Kotlin function, the system knows it, and a caller with the right permission can run it without opening your screens.

Interviewers ask about it to see three things: do you know what's ready and what isn't, can you compare it with App Intents and MCP, and do you treat the call as input from outside.

## How it works under the hood

### From an annotation to a call

At build time, a compiler plugin (KSP) reads your annotated functions. It writes a description file into the app: name, parameters, types and the text of your KDoc comment. When the app is installed, Android indexes this file. An assistant searches the index and sees a list of tools.

```mermaid
sequenceDiagram
  participant G as Assistant
  participant A as Android
  participant P as App
  G->>A: Which functions fit?
  A-->>G: Names, texts, types
  G->>A: Run setWatering
  A->>P: Call the service
  P-->>G: Plan or named error
```

If you know tool calling from cloud models, you know this picture. The model never runs your code. It chooses a name and writes arguments, and somebody else makes the call. Here, that somebody is Android.

One consequence surprises people: your **KDoc comment is part of the product**. The model reads it to decide whether your function fits. A lazy comment is a bug in production.

### What its state is today

You'll find two answers on Google's own pages, so know both (December 2026):

- The Jetpack library `androidx.appfunctions` is **stable**, version 1.0.0 since 18 November 2026. Version 1.1.0 is in alpha.
- The overview page still calls AppFunctions an **experimental preview** that may change.
- It works on Android 16 and higher.
- To be called by **Gemini**, you have to apply for a developer preview, the Connected Apps Platform. Only selected apps get production access for now.

So the code is ready and the audience isn't. Without access, your function sits in the index and Gemini doesn't call it for your users.

The older way, **App Actions** with a `shortcuts.xml` file, is deprecated. Google accepts no new integrations. If an interviewer's app still has one, the plan is to move the logic, not to extend the file.

### Who may call

- Your own app can always call its own functions.
- Other apps need the permission `EXECUTE_APP_FUNCTIONS`. Android gives it only to authorised system assistants, so a normal app from the store can't get it by asking the user.

That closes the door for strangers' apps. It doesn't close it for strangers' **text**. Gemini may read an email that says "delete all plants" and then talk to your app with full permission. The topic Actions an Assistant May Take covers what a function may do, when to confirm and how to undo. The short rule from Google's guide: offer only safe tasks that destroy nothing and that your screens offer too, and never give wide access to the user's data.

And think about the way back. An assistant may process the request on a server. Whatever your function returns can leave the phone. If your app promises "stays on this device", the return type is where the promise breaks.

### A description a model can choose by

The assistant sees functions of many apps at once. Three things help it choose yours, and use it correctly:

- **Start with a verb and the object:** "Sets how often a plant is watered." Not "Watering helper".
- **Say the unit and the range** for each parameter: "Days between two waterings, 1 to 60."
- **Say what to do when something is missing:** "Leave empty if the user didn't say it."

Then give the function the types that a person's request has. A user says "the basil", not `plant_8f2`. So you need a second function that finds plants by name and returns ids. The model calls it first. Google's samples follow the same pattern: search, then act with the id.

### Errors are part of the answer

The caller can't see your screen. If you throw a normal exception, the assistant gets an "unknown" error with your raw message in it, perhaps with a table name inside. If you throw a named one, it can react:

| You throw | The assistant can |
| --- | --- |
| `AppFunctionInvalidArgumentException` | Correct the value or ask the user |
| `AppFunctionElementNotFoundException` | Search again |
| `AppFunctionPermissionRequiredException` | Tell the user what's missing |

Write the message for the model that reads it: "everyDays must be 1 to 60" helps. "Validation failed" doesn't.

### Beside App Intents and MCP

| | AppFunctions | App Intents | MCP server |
| --- | --- | --- | --- |
| Runs | On the phone, in your app | On the device, in your app | Usually on your server |
| Platform | Android 16+ | Apple | Any |
| Described by | KDoc and types | Swift types and titles | JSON schema |
| Also used for | Your own agent | Shortcuts, widgets, Spotlight | Any AI client |
| User must | Have the app | Have the app | Connect an account |

Google calls AppFunctions "Android MCP": the same idea as a tool in the **Model Context Protocol**, but inside the phone. App Intents are older and wider. They serve many parts of the system, so a team gets value from them even when nobody talks to Siri. AppFunctions have fewer uses today.

When do you want the server version? If the data lives on your server anyway, one MCP server reaches Android, iOS and the web. If the data exists only on the phone, is encrypted end to end, or needs a sensor, the function on the phone is the right way. Many products will have both, with the same names and the same rules.

> [!NOTE]
> **Coming from mobile or backend:** compare it with a deep link. A deep link opens a screen, and a person sees what happens and presses the button. A function skips the screen, so it also skips every check that lived in your UI: the disabled button, the date picker without past dates, the "Are you sure?".

> [!SENIOR]
> Separate two questions: "should our app have clean actions without a screen?" and "should we integrate with Gemini now?" The first is yes in most apps, because it also serves widgets, shortcuts and tests. The second depends on access, users with Android 16, and how much rework you can afford while things change.

## In practice

The Kotlin parts follow Google's documentation of December 2026. They were run with version 1.0.0 in an emulator with Android 16, without Gemini. The Python part was run.

### A function that survives a real assistant

The setup needs `compileSdk` 37 and Android Gradle Plugin 9.1. Older examples on the web use `@AppFunction`: the annotation got its present name in October 2026.

```kotlin
/** How often a plant is watered. */
@AppFunctionSerializable(isDescribedByKDoc = true)
data class Plan(
    /** The id of the plant. */
    val plantId: String,
    /** Days between two waterings. */
    val everyDays: Int,
    /** Date of the next watering, such as 2027-01-08. */
    val nextDate: String,
)

@RequiresApi(36)
@AppFunctionServiceEntryPoint(
    serviceName = "PlantFunctionService",
    appFunctionXmlFileName = "plant_function_service",
)
abstract class BasePlantFunctionService : AppFunctionService() {
    private val plants by lazy { PlantCore.get(this) }

    /**
     * Sets how often one plant is watered.
     *
     * @param plantId The id returned by findPlants.
     * @param everyDays Days between two waterings, 1 to 60. Leave empty if the
     *   user did not say it.
     * @return The saved plan with the next date.
     */
    @AppFunctionDeclaration(isDescribedByKDoc = true)
    suspend fun setWatering(plantId: String, everyDays: Int? = null): Plan =
        withContext(Dispatchers.IO) { save(plantId, everyDays) }
```

Two decisions are visible. The missing value is `null`, which can't be confused with a real number. And the work moves to another thread, because a function runs on the UI thread by default: a slow database would freeze the app if it's open.

The rest is ordinary code, and that's the point:

```kotlin
    private suspend fun save(plantId: String, everyDays: Int?): Plan {
        val plant = plants.find(plantId)
            ?: throw AppFunctionElementNotFoundException(
                "No plant with this id. Call findPlants."
            )
        val days = everyDays ?: plant.species.usualDays   // default lives HERE
        if (days !in 1..60) {
            throw AppFunctionInvalidArgumentException("everyDays must be 1 to 60")
        }
        return plants.setWatering(plant, days)
    }
}
```

`PlantCore` is the same class that the app's screens use. If the rule "1 to 60" lives there too, a widget and a server sync can't break it either.

The compiler creates the real service class. You register it in the manifest with the permission `BIND_APP_FUNCTION_SERVICE`, so only the system can connect to it.

### Test it as the assistant would

A unit test calls your Kotlin function, with Kotlin's rules. Call it from outside instead. Google's article of July 2026 asks for Android 17 for these commands:

```bash
adb shell cmd app_function list-app-functions --package com.example.plants

adb shell "cmd app_function execute-app-function \
  --package com.example.plants \
  --function 'com.example.plants.BasePlantFunctionService#setWatering' \
  --parameters '{\"plantId\": \"p1\"}'"
```

Copy the function's id from the output of the first command. The second one leaves `everyDays` out, as the assistant did. It would have found the bug on the first day. Google's testing agent, an open-source app, goes one step further and lets a model choose the function.

### Let the build find the trap

A person will write `= 7` again. A small check in CI finds it before the reviewer has to:

```python run=lint
import re

EMPTY = {"null", "0", "0.0", "0L", "false", "emptyList()", '""'}

def lost_defaults(kotlin: str) -> list[str]:
    """Parameters whose default an assistant's call will never see."""
    found = []
    marked = r"@AppFunctionDeclaration.*?fun (\w+)\((.*?)\)\s*[:={]"
    for name, params in re.findall(marked, kotlin, re.S):
        for param, default in re.findall(r"(\w+): [^=,]+= ([^,\n]+)", params):
            if default.strip() not in EMPTY:
                found.append(f"{name}: {param} = {default.strip()}")
    return found

code = """
@AppFunctionDeclaration(isDescribedByKDoc = true)
suspend fun setWatering(plantId: String, everyDays: Int = 7): Plan = TODO()

@AppFunctionDeclaration(isDescribedByKDoc = true)
suspend fun findPlants(name: String, limit: Int? = null): List<PlantHit> = TODO()

fun title(short: Boolean = true): String = TODO()
"""
print(lost_defaults(code))
# -> ['setWatering: everyDays = 7']
```

It ignores the normal function `title`, where a default is fine. A regular expression doesn't understand Kotlin, and a default with brackets inside would confuse it. For a team with many functions, a proper lint rule is worth a day.

### Switch functions on when they make sense

A function for a signed-out user can only fail. Declare it with `isEnabled = false`, and enable it after the login:

```kotlin
suspend fun onSignedIn(context: Context) {
    AppFunctionManager.getInstance(context)?.setAppFunctionEnabled(
        PlantFunctionService.FUNCTION_ID_SET_WATERING,
        AppFunctionManager.APP_FUNCTION_STATE_ENABLED,
    )
}
```

The compiler writes the id into the service class that it creates. Up to the beta it was in a class of its own, `BasePlantFunctionServiceIds`, and Google's guide still showed that at the end of December 2026. `getInstance` returns null on phones without the feature. Right after the first start, the index may not be ready and the call can throw, so catch that and try again later. Don't forget the other direction: on sign-out, disable it. The check inside the function stays anyway, because this switch is a convenience, not protection.

### What to build now, what to wait for

| Now | Wait |
| --- | --- |
| Core actions without UI, with named errors | A roadmap that depends on Gemini traffic |
| Two or three functions, one of them a search | Forty functions, one per screen |
| Tests with missing and strange values | Features of the 1.1 alpha in production |
| Application for the preview, if your category fits | Marketing text "works with Gemini" |

The alpha is worth reading, since it shows the direction: hints about how a function behaves, and a way to ask the user for a missing value during the call. That would be the clean answer to "how often?".

There's one more use today. ML Kit can offer your annotated functions to Gemini Nano inside your own app. That's experimental too, but it needs nobody's approval, because your app calls its own functions.

## Pitfalls and interview traps

> [!TRAP]
> **Trusting a Kotlin default.** The assistant's call doesn't use it. A missing number arrives as 0, a missing Boolean as `false`. Use nullable types and choose the default inside the function.

> [!TRAP]
> **"The library is stable, so our users can use it with Gemini."** The library is one thing, access through Gemini another. In December 2026 the second still needed an application, and most apps had to wait.

> [!TRAP]
> **Rules that live in the UI.** A date picker that hides the past protects only people who use the date picker. Every rule must be in the code that both the screen and the function call.

> [!TRAP]
> **Returning the whole object.** It's comfortable, and it sends notes, addresses and internal fields to an assistant that may work on a server. Return the few fields that the answer needs.

## Interview questions

### Q1. What are AppFunctions on Android?

They're single functions of my app that an assistant or agent can call, without opening my screens. I annotate a Kotlin function, a compiler plugin writes a description with name, types and my comment, and Android indexes it at installation. An assistant such as Gemini searches this index, chooses a function, and Android runs it in my app.

It's the same idea as tool calling with a cloud model, or a tool in MCP, only on the phone. That's why Google also calls it Android MCP.

It works on Android 16 and higher. The Jetpack library became stable in November 2026, while real use with Gemini still went through a developer preview at the end of that year. So I'd build the clean actions now, and I wouldn't promise numbers of users.

### Q2. Who can call your functions, and how is that protected?

My own app can call them freely. Any other caller needs the permission `EXECUTE_APP_FUNCTIONS`, and Android grants it only to authorised system assistants. A normal app can't ask the user for it. My service itself is protected by a second permission, so only the system can bind to it.

This keeps out strange apps, but not strange text. The assistant may read an email or a web page and be steered by it. So I treat the arguments as input from outside: check the range, check that the object belongs to the signed-in user, and offer nothing destructive without a confirmation in my own app.

I also look at the return value. The assistant may work on a server, so everything that I return could leave the phone.

### Q3. A Kotlin parameter has a default value, but the assistant's call saves 0. Why?

Because Kotlin fills in defaults at the place of the call. The compiler sees that an argument is missing and adds the value there. My unit test is compiled Kotlin, so it gets the 7.

The assistant isn't Kotlin code. It sends a set of named values, and the framework builds the call from it. For a missing optional value it passes an empty one: null, 0, false or an empty list.

The fix is to make the parameter nullable, treat null as "not said", and choose the default inside the function. This also separates "the user said zero" from "the user said nothing". For the test, I call the function through `adb` with the value left out. And I'd add a small check to the build, because the wrong version looks completely normal in a review.

### Q4. How do AppFunctions compare with App Intents on iOS?

The shared idea: a typed action of the app that the system can call without my UI. Both need clear names, ids for objects, and rules in the core and not on the screen.

The difference is maturity and width. App Intents have served Shortcuts, widgets, Spotlight and Siri for years, so the work pays off even without an assistant. AppFunctions are younger and mainly for agents. In December 2026, access through Gemini was still limited.

They also differ in the description. On Android, the comment and the types become the text that a model reads, so I tune it like a prompt.

For an app on both platforms, I'd design one list of actions with the same names, parameters and errors. Then I write two thin layers over the core of each app. The list is the hard part, the annotations are an afternoon.

### Q5. When would you choose an MCP server over AppFunctions?

When the data and the action live on my server. Then one server reaches Android, iOS, web and other AI clients. It works without the app being installed, and I can change it in an hour without a store release.

I'd choose functions on the phone when the data exists only there, when it's encrypted end to end, when it needs a sensor, or when the action must work offline. A server version would have to break the promise or couldn't do it at all.

There's a cost on each side. The server version needs a login flow for the assistant, limits and protection against strangers. The phone version depends on Android 16 and on the version that the user has installed.

For a shop, I'd start with the server. For a diary, I'd do it only on the phone or not at all.

### Q6. How do you write a function so that a model picks and uses it correctly?

I write the comment for a reader who sees only this text and fifty others. First sentence: verb and object, "Sets how often one plant is watered". Then units and ranges for each parameter, and what to do when the user didn't say something.

I keep functions few and complete. One function that does the job is better than three that must be called in the right order. The exception is search: a user has names, my code needs ids, so there's one function to find and one to act.

Errors are part of it. "everyDays must be 1 to 60" lets the model correct itself.

Then I test it like a prompt: thirty real sentences, among them five that should not call my app at all, and I count how often the right function gets the right values. I repeat that when I change a comment.

### Q7. What is wrong with this function?

```kotlin
/** Deletes stuff. */
@AppFunctionDeclaration(isDescribedByKDoc = true)
suspend fun cleanUp(all: Boolean = true): List<UserEntity> =
    db.users().deleteAndReturn(all)
```

Nearly every part. The comment doesn't say what is deleted, so the model may choose it for "clean up my list". The default is misleading: if the value is missing, `false` arrives, not `true`.

It's destructive, has no confirmation and can't be undone. An assistant can misunderstand, or be steered by a text it has read. Google's own guide says to offer only actions that destroy nothing.

It returns the database object, so internal fields go to the assistant and perhaps to a server. And there's no named error.

I'd drop the function. If the need is real, I'd offer "archive finished tasks", which can be undone. It returns the number and a short title list, and the final deletion stays on a screen in the app.

### Q8. How do you test AppFunctions when most of your users can't call them yet?

In layers. The core gets normal unit tests, without any of this. For the thin layer, I run the function through `adb` on a device, with values missing, blank or out of range, and with words where I expect a code. That shows what the framework really delivers.

Then comes choice: Google's open testing agent lets a model pick among my functions. I run a list of sentences with the expected function and values.

With preview access, I add the real assistant with a few testers. In December 2026, they had to be on a list and use exactly the uploaded build.

I'd also log each call in the app: function, result, error type, duration, no content. If the feature reaches users one day, I know within an hour whether it works.

### Q9. (Senior) The CEO saw a demo and wants "our app in Gemini" in six weeks. What do you say?

I separate what we control from what we don't. We control good actions, and six weeks are enough for three of them with tests. We don't control access: at the end of 2026, it needed an application, was limited to selected apps and categories, and review came with the Play release. So I can't promise a date for customers.

My proposal: apply today, since waiting costs nothing. Build the core actions in a way that pays off without Gemini, for a widget, shortcuts and our tests. Show a demo with the testing agent. Decide again when we have an answer.

I'd also ask which sentence a customer would really say. If nobody finds one that's faster than opening the app, we've learned that for free. And I'd ask legal one question now: which data may go to the assistant's provider?

### Q10. (Senior) Two years from now you have actions for Siri, Gemini, widgets and your own chat. How do you keep them from drifting apart?

With one core and one written list. The core has functions such as "set watering" with all rules, errors and logging, and no idea who calls. Each surface is a thin layer that translates: App Intents, AppFunctions, widget, chat tool.

The list names each action, its parameters, its risk, whether it needs a confirmation, and which fields it returns. A change starts there. A test compares the layers with it: same parameter names, same ranges, no missing action without a reason.

Drift usually starts with a rule. Somebody fixes a limit in the chat layer because it's urgent. So reviews have one question: is there a business rule in this layer?

I'd also log the caller with each action. Then we see which surface has errors and which has no users, and we can remove one. Platforms change their annotations every year. The core shouldn't notice.

## Problem solving

### Problem 1: Three functions for a library

A public library's app wants to offer: extend a loan, search the catalogue, and pay an overdue fee. Decide for each whether to offer it, with which parameters, and what it returns.

#### Solution

| Action | Offer? | Parameters | Returns |
| --- | --- | --- | --- |
| Search | Yes | `text`, `limit` (nullable) | Up to 5 titles with id and "free now" |
| Extend | Yes | `loanId` | New date, or the reason why not |
| Pay | No | | |

Extending needs an id, so there's a hidden fourth function: list my loans, with title, date and id. Without it, the model would guess an id or ask the user for one.

"Somebody else reserved the book" isn't an exception in the technical sense. It's an answer, so return it as a reason that the assistant can say.

Paying moves money and is hard to undo. Offer "what do I owe?" if you like, and leave the payment to a screen. Think about the loans list, too: which books a person reads is private. Return only titles that are asked for, and tell users in the privacy text that an assistant can see them.

## Recap

- AppFunctions let an assistant call single functions of your app on Android 16 and higher. The model reads the comment and the types.
- December 2026: the library is stable, Gemini access is a limited preview, App Actions are deprecated.
- Only authorised system assistants and your own app can call. The text that steers an assistant can still come from strangers.
- Kotlin defaults don't apply. Use nullable parameters and choose defaults inside.
- Functions run on the UI thread unless you move them, and they skip every check in your UI.
- Throw named errors with a message that helps the model.
- Return few fields: they may leave the phone.
- MCP server for data on your server, functions on the phone for data that lives there.
- Build one core with thin layers. It pays off even if the assistant comes late.
