---
title: "App Intents for Siri"
summary: "Three ways lead from Siri into your app, and each reaches a different group of users: phrases, schemas and tools, with parameters, names that become ids, background time and tests."
level: advanced
tags: [ios, siri, app-intents, apple-intelligence, assistants]
checked: 2026-12-31
---

## Overview

A shift plan app for bakeries adds one line above an existing intent:

```swift
@AppIntent(.tool)
struct OfferShift: AppIntent {
```

The internal testers are delighted. "Ask Mila if she can take my Saturday" works, in free words. The release goes to the store, and customers notice nothing at all. A week later, an internal tester writes: "By the way, 'Clock me in with Rota' stopped working in Siri."

Nobody made a mistake in the code. Custom tools for Siri are a **developer preview** in December 2026: they work for development builds and internal testers, and the system ignores them for everybody else. And as soon as an app has one tool, Siri no longer offers that app's fixed phrases there. "Clock me in with Rota" was such a phrase.

**App Intents** is Apple's framework that describes your app's actions and content to the system. The topic Deep Links, App Extensions and Widgets in the iOS track shows the basics, with phrases, widgets and Spotlight. This page is about what changes when an assistant with a language model reads that description.

Interviewers ask which of your users can use it, how "Mila" becomes the right person, what happens on a locked phone, and how you test something that answers differently each time.

## How it works under the hood

### Three ways, three groups of users

| Way | What people say | Who can use it (December 2026) |
| --- | --- | --- |
| App Shortcuts | Phrases that you wrote, with the app's name | Broad, also without Siri AI |
| Schemas | Free words, for known kinds of apps | Everyone with Siri AI |
| Tools | Free words, for any action | Developers and internal testers |

**Siri AI** is the new Siri of iOS 27. It needs an iPhone 15 Pro or newer and one of six languages: English, French, Japanese, Korean, Portuguese or Spanish. It isn't available on iPhones in the EU, or in mainland China.

So a bakery in Vienna gets nothing from the second and third row, even with a new iPhone. Count your users before you plan the sprint.

The system ignores the tool API outside the preview, so you may ship it in a store version. In November 2026, Apple announced App Store submission "in the spring". Read the state again before you promise a date.

### Siri fills in a form

It helps to imagine an intent as a paper form. The title says what the form is for, each `@Parameter` is a field, and `perform()` is the clerk who works on it. Siri reads the person's sentence, picks a form and fills in the fields.

That makes `title` and `description` part of your program. The model chooses between forms by reading them. "Offer a Shift: asks a colleague to take one of your shifts" is a good description. "Shift action" isn't.

What happens with an empty field?

- **Not optional:** the system asks for it.
- **Optional:** the system doesn't ask. If you need it in this case, throw `needsValueError` with your question.
- **With a default:** nobody asks, and nobody notices.

The third one bites. A default of 1 for a quantity is fine. A default of "today" for a shift is a wrong shift on somebody's plan. Use a default only if you would be happy with it unseen.

### A name must become an id

People say "Mila". Your server needs `c1`. Between the two stand **entities** and **queries**.

An `AppEntity` describes one thing of your app: an id, a name to show, and some properties. Its query answers two questions: "which things have these ids?" and "which things fit this text?" The second comes from `EntityStringQuery`.

Now think about the results. No Mila: say so, don't choose the nearest. One Mila: go on. Two of them: let the person choose, with something that tells them apart, such as the team. Your own code can ask with `requestDisambiguation`.

The id must stay the same for the same thing. The system may keep it in a shortcut for a year. A row number or a position in a list isn't an id.

```mermaid
flowchart TD
  A["A sentence"] --> B["Siri picks an intent"]
  B --> C["Fills in the parameters"]
  C --> D{"Name found once?"}
  D -->|no| E["Ask the person"]
  E --> D
  D -->|yes| F{"Confirm needed?"}
  F -->|yes| G["Show what will happen"]
  F -->|no| H["perform"]
  G --> H
```

### Schemas: a contract that Siri already knows

A **schema** is a form that Apple designed. Siri knows its meaning, so you don't have to explain anything. You put a macro above your type, for example `@AppIntent(schema: .notes.createNote)`, and the compiler checks that the fields fit.

Schemas are grouped in **domains**. These work with Siri today: audio, calendar, camera, clock, mail, maps, messages, notes, phone, photos, reminders, video, and search inside an app.

Others only work in the Shortcuts app: books, browser, files, journaling, presentations, documents, spreadsheets, whiteboards, word processing. It's easy to miss that in the list and promise the wrong thing.

Three rules help:

- **Take the one that fits every app.** The system domain has "search in this app" and "open this". A shift plan has things to find too.
- **Don't bend your app into a domain.** A shift isn't a calendar event if "delete" means "tell the manager".
- **Take the whole group.** Some domains have sets that belong together, such as creating, changing and sending a draft. Xcode warns if you support only a part.

Fields that you add to a schema must be optional, and only the Shortcuts app sees them. Siri won't ask for them.

### Finding: Spotlight is Siri's memory of your app

Siri can't search your database. Its main way to your content is the **Spotlight index**, which it searches by words and by meaning. Entities that conform to `IndexedEntity` can go in there directly.

That gives you three duties:

- **Keep it fresh.** Update the entry when the thing changes, and support re-indexing with `IndexedEntityQuery`, because the system may ask for it.
- **Delete it.** At logout and when a thing is removed. Otherwise the last user's shifts can still be found on a shared phone.
- **Choose what goes in.** Name and date, yes. The reason for a sick day, no.

### "This one": what's on the screen

"Send this to Jonas" only works if the system knows what "this" is. Your screen is private to your app. An **annotation** makes it known: the modifier `appEntityIdentifier(_:)` in SwiftUI, or the property of the same name in UIKit, connects a view with an entity.

Annotate what the view shows and nothing else. In lists, reused cells are the typical bug: the text is new and the identifier is still the old one. Then "this" is the wrong person, and nobody can see why.

### Where the code runs, and for how long

An intent can run in your app, started in the background without a window, or in an extension. The same code meets surprises there:

- **No screen has been opened**, so nothing that your first screen loads is there. Get services from a shared place, not from a view model.
- **The login may be old.** Refresh it silently, or say clearly that the person must open the app.
- **About 30 seconds** in the background on iOS. For more, there's `LongRunningIntent` since iOS 27, and it demands regular progress.
- **The phone may be locked.** `authenticationPolicy` decides what's allowed then.

`supportedModes` says whether the intent works in the background, the foreground or both. Prefer the background: who speaks to the phone doesn't want an app to jump up.

The policy has three values: always allowed (the default), needs authentication, or needs this device to be unlocked. "When is my next shift?" is fine on a locked phone for most people. "Who is ill today?" isn't.

### Confirm and undo

Call `requestConfirmation` before anything that reaches other people, costs money or can't be undone. If the person says no, it throws and `perform()` ends. The text should say what will happen, with names and dates: "Ask Mila Kern to take Saturday, 5 to 11?"

Siri may ask on its own too, for example for content that's shared with others, if your entity says so through `OwnershipProvidingEntity`. That's an addition. It doesn't replace your own question.

Which actions an assistant should get at all is a topic of its own: Actions an Assistant May Take.

> [!NOTE]
> **Coming from mobile or backend:** treat an intent like a public API of your app. Other programs call it, old callers keep the old names, and removing a parameter breaks shortcuts that people built themselves.

> [!SENIOR]
> Keep intents thin, three lines around one function of your core. Siri, widgets, the Shortcuts app, a deep link and next year's API then share one set of checks. Logic inside `perform()` leads to several slightly different versions of "offer a shift".

## Code examples

The Swift parts follow Apple's documentation of December 2026. They were run in a small app in the Simulator with iOS 27.2, without Siri. Only `@AppIntent(.tool)` wasn't compiled, because it needs the SDK of iOS 27.3.

### An entity and its query

```swift
import AppIntents

struct ColleagueEntity: AppEntity {
    static let typeDisplayRepresentation: TypeDisplayRepresentation
        = "Colleague"
    static let defaultQuery = ColleagueQuery()

    let id: String
    let team: String
    @Property(title: "Name") var name: String

    init(_ person: Colleague) {
        id = person.id
        team = person.team
        name = person.name
    }

    var displayRepresentation: DisplayRepresentation {
        DisplayRepresentation(title: "\(name)", subtitle: "\(team)")
    }
}

struct ColleagueQuery: EntityStringQuery {
    @Dependency var rota: RotaService

    func entities(for identifiers: [String]) async throws -> [ColleagueEntity] {
        try await rota.colleagues(ids: identifiers).map(ColleagueEntity.init)
    }
    func entities(matching string: String) async throws -> [ColleagueEntity] {
        try await rota.colleagues(named: string).map(ColleagueEntity.init)
    }
}
```

The subtitle isn't decoration. With two Milas, it's the only thing that helps the person choose.

### An intent that asks, confirms and answers

```swift
struct OfferShift: AppIntent {
    static let title: LocalizedStringResource = "Offer a Shift"
    static let description = IntentDescription(
        "Asks a colleague to take one of your shifts.")
    static let authenticationPolicy: IntentAuthenticationPolicy
        = .requiresAuthentication

    @Parameter(title: "Shift", description: "The shift to give away")
    var shift: ShiftEntity
    @Parameter(title: "Colleague", description: "Who should take it")
    var colleague: ColleagueEntity?
    @Dependency var rota: RotaService

    func perform() async throws -> some IntentResult & ProvidesDialog {
        guard let colleague else {
            throw $colleague.needsValueError("Who should take it?")
        }
        try await requestConfirmation(
            dialog: "Ask \(colleague.name) to take \(shift.spokenTime)?")
        try await rota.offer(shiftID: shift.id, to: colleague.id)
        return .result(dialog: "Done. \(colleague.name) has to accept it.")
    }
}
```

`colleague` is optional only to show how an intent asks by itself. If it's always needed, make it a normal parameter, and the system asks.

Look at the last sentence. "Done" alone would let a person believe that they're free on Saturday.

### The part that you can test without Siri

What to do with a spoken name is plain logic. Keep it in your core:

```python run
people = {"c1": "Mila Novak", "c2": "Milan Horvat",
          "c3": "Mila Kern", "c4": "Jonas Weber"}

def matches(spoken):
    word = spoken.casefold().strip()
    full = [i for i, name in people.items() if name.casefold() == word]
    if full:
        return full
    return [i for i, name in people.items()
            if word in name.casefold().split()]

def next_step(spoken):
    found = matches(spoken)
    if len(found) == 1:
        return f"go on with {found[0]}"
    return f"ask: which of {found}?" if found else "say: not found"

for spoken in ["Jonas", "mila", "Mila Kern", "Emilia"]:
    print(f"{spoken}: {next_step(spoken)}")
```

```text output
Jonas: go on with c4
mila: ask: which of ['c1', 'c3']?
Mila Kern: go on with c3
Emilia: say: not found
```

A search with "contains" would have found Milan for "mila" too. Real speech adds more: nicknames, and names that are written differently from how they sound.

### A test from outside

Since iOS 27, the `AppIntentsTesting` framework runs intents and queries in your real app process, as the system does. The tests live in a UI testing target and use names, not types:

```swift
func testTwoMilasAreOffered() async throws {
    let definitions = IntentDefinitions(bundleIdentifier: "com.example.rota")
    let found = try await definitions
        .entities["ColleagueEntity"]
        .entities(matching: "Mila")
    XCTAssertEqual(found.count, 2)
}
```

Start the app with fixed test data first. This finds a broken registration or a missing dependency, which a unit test can't see.

Above that are two more levels. In the Shortcuts app you see how titles and fields read. With Siri itself you check real sentences, many wordings, each several times. In the preview, the `SiriEvaluations` framework can run such conversations as a script and count which intents Siri called.

## Pitfalls and interview traps

> [!TRAP]
> **"It works in my build, so it ships."** Custom tools for Siri work in development builds and for internal testers only (December 2026). Test with a build from external testing or the store, on a phone of a normal user.

> [!TRAP]
> **Adding the first tool and forgetting the phrases.** Where tools are active, one of them makes all App Shortcuts of the app unavailable to Siri. Move every important phrase to a tool, and keep the shortcuts for Spotlight and the Action button.

> [!TRAP]
> **Defaults for things that matter.** A missing date silently becomes today. If a wrong value hurts, leave the default out and let the system ask.

> [!TRAP]
> **Leaving the index behind.** After logout, names and shifts are still found by Spotlight and Siri. Deleting the index belongs to the same function as deleting the token.

## Interview questions

### Q1. What are App Intents, and what changes when Siri uses a language model?

App Intents describe my app to the system in Swift: actions as intents, things as entities, and queries that find them. The Shortcuts app, Spotlight, widgets, controls and Siri use the same description.

In the older way, Siri matched fixed phrases that I had written. With a language model, it reads a free sentence, chooses an intent and fills in the parameters from the words, from the screen and from what it finds.

So the texts become important. Title and description are what the model uses to choose. Entities need good names and stable ids, because the model turns "Mila" into one of them. And my code must expect more: missing values, two matches, a wrong choice. I confirm before anything that reaches other people.

### Q2. An app's custom action works with Siri for the team, but not for customers. Why?

Most likely it's a custom tool intent. In December 2026, Apple's support for custom actions in Siri AI is a developer preview. It works in development builds and for internal testers with iOS 27.3. For external testers and store users, the system ignores it.

What works for customers are schemas: actions that fit one of Apple's domains, such as notes, reminders or messages, plus search inside the app. And App Shortcuts with fixed phrases.

I'd also check the user: Siri AI needs an iPhone 15 Pro or newer, one of six languages, and isn't available on iPhones in the EU.

To prevent the surprise, I test with a store-like build and write into the ticket which group of users gets the feature.

### Q3. When do you use a schema, an App Shortcut or a custom tool in App Intents?

A schema, if my action really is one of Apple's known actions, like creating a note. Siri understands it in free words, and it works for customers with Siri AI today.

An App Shortcut for the two or three things that people do most often. It needs no setup, works with fixed phrases, and also reaches people without Siri AI. It appears in Spotlight and on the Action button too.

A custom tool for actions that fit no domain. That's still a preview, so I prepare it and don't promise it.

All three call the same function in my core. One thing to watch: where tools are active, one of them is enough and Siri no longer uses that app's shortcuts. So I move the important phrases at the same moment.

### Q4. How does Siri find the right object when a user says a name?

Through entities. My app describes a thing as an `AppEntity` with an id and a display name, and a query that finds entities by id or by text. If I put the entities into the Spotlight index, Siri can find them by words and by meaning.

If exactly one fits, the intent gets it. If several fit, the person must choose. I give each a subtitle, for example the team, otherwise the choice is a guess. If none fits, I say so, and I never take the nearest name for an action that reaches somebody.

The ids must be stable, because a saved shortcut may use them a year later. And I check rights again in my core: an id from outside is only a claim.

### Q5. How should an intent handle a missing parameter?

It depends on what a wrong value would cause. If the parameter isn't optional, the system asks for it. That's the normal way for things like the shift or the person.

If it's needed only sometimes, I make it optional and ask in `perform()` with `needsValueError` and a clear question: "Which date?"

A default is right only for harmless values, like a quantity of one that's shown in the confirmation. A default date or person is dangerous, because nobody hears that it was used.

I also keep the number of fields small, because nobody wants to answer seven questions by voice.

### Q6. What is wrong with this intent?

```swift
struct CancelShift: AppIntent {
    static let title: LocalizedStringResource = "Action"
    @Parameter(title: "Date") var date: Date?
    func perform() async throws -> some IntentResult {
        try await HomeViewModel.shared.api
            .cancelAll(on: date ?? Date())
        return .result()
    }
}
```

The title says nothing, and there's no description. A model can't know when to use it.

A missing date silently becomes today, and the action cancels **all** shifts of that day without a question. I'd take one `ShiftEntity` as a parameter and confirm with its time.

It uses the view model of the home screen. In the background that screen was never opened, so login and data may be missing. The intent needs a service of its own.

It sets no authentication policy, and the default allows it to run on a locked phone. And it gives no answer, so the person doesn't know whether the manager was told.

### Q7. Where does the code of an app intent run, and what follows from that?

In the app's process, often started in the background without any window, or in an extension. So `perform()` can't assume that a screen exists or that the usual start code of the interface has run.

I put the logic into a service that app and extension share, with the data in a shared container and the token where both can read it. If the token is old, I refresh it, and if that fails, I ask the person to open the app.

Time is limited too, about 30 seconds in the background on iOS. For longer work, iOS 27 has `LongRunningIntent`, which wants regular progress. Often it's better to hand the work to the server and answer "I've started it".

And the system or the person may repeat a call, so the action must be safe to run twice.

### Q8. How do you make "send this to Jonas" work for content on the screen?

The system can't look into my app's data, so I annotate the view: I attach the identifier of the entity that it shows. In SwiftUI that's a modifier, in UIKit a property on the view or view controller.

The entity must be useful outside my app. If it should go into a message, it needs a form that other apps can read, through `Transferable`.

The typical bug is a list with reused cells: the text was updated and the identifier wasn't. I set both in the same function and test it by scrolling.

I also ask what must not be annotated. A screen with a colleague's sick note shouldn't offer that to an assistant just because it's visible.

### Q9. How do you test an integration with Siri?

In four layers. First my own logic with plain unit tests: matching names, rights, repeated calls.

Second, intents and queries through the system. Since iOS 27 there's a testing framework for App Intents that runs them in the real app by name. This finds wrong registration and missing dependencies.

Third, the Shortcuts app by hand: do title and fields read like a sentence, in every language that we support?

Fourth, Siri itself with real sentences: polite, short, incomplete, with two people of the same name, with a locked phone, and with headphones only. The answers vary, so I run each several times and note a rate, not a yes or no.

I repeat the last layer with each system beta.

### Q10. (Senior) Your product manager wants "full Siri support" for a niche app by spring. What do you propose?

I'd first translate "full". Which three things would people say while their hands are busy? For a shift plan: when's my next shift, clock me in, offer my shift.

Then I show who can use what today: phrases for nearly everyone, search and opening through Apple's general schemas for people with Siri AI, and custom actions only as a preview. I add our own numbers for phone, language and region.

My plan has steps that each stand alone. One core function for each action. App Shortcuts for the three. Entities in Spotlight, with deletion at logout. Then tools, tested internally, ready for the moment when Apple opens them.

I'd promise the first steps with a date and the last without one, because the date is Apple's.

### Q11. (Senior) Siri performed the right action on the wrong record, and a customer is angry. How do you follow it up?

First I put it right for the customer, and I stop the harm if others could be affected: a remote switch turns this intent into "please open the app".

Then I need the path. My log for intents holds the intent's name, the ids, how many matches the query had, whether a confirmation was shown, and the result. No spoken text, because I don't have it and don't need it.

Usually it's one of three: the query returned only the first of several matches, a view had an old identifier, or the confirmation showed too little, "Offer the shift?" without name and day.

The fix is a rule for all intents that reach other people: several matches always lead to a question, and the confirmation names person and time. Both become tests. Then I check the other intents for the same gap.

## Problem solving

### Problem 1: Plan the first release

A library app has loans, reservations and opening hours. Its users: 40 percent in the EU, 35 percent with an iPhone 15 Pro or newer. The team has two weeks. What do you build, and what do you leave?

#### Solution

At most 35 percent have a phone for Siri AI, and the EU part of them can't use it on the iPhone. If phones are spread evenly, that leaves about 21 percent (0.35 times 0.60), before you look at languages. So the first release must be good without Siri AI.

1. **Core functions:** `myLoans`, `extend(loan)`, `search(text)`, each with its checks and safe to repeat.
2. **App Shortcuts** for "my loans" and "extend my loans". They work for all, also from Spotlight and the Action button.
3. **`LoanEntity` with a query**, and books in the Spotlight index. Delete them at logout, because loans say a lot about a person.
4. **The general search schema**, because the app already has a search screen. This serves the 21 percent.

Leave out custom tools, and note it in the plan with the date when you read Apple's page. Leave out the books domain too, if the wish was Siri: its schemas serve only the Shortcuts app.

Opening hours need no login and are fine on a locked phone. Loans aren't: require authentication.

## Recap

- Three ways to Siri: phrases for nearly everybody, schemas for people with Siri AI, custom tools as a preview (December 2026).
- An intent is a form. Title, descriptions and fields are what the model reads.
- Where tools are active, one of them switches off the app's phrases in Siri. Move them at the same time.
- Names become stable ids through entities and queries. Several matches always lead to a question.
- Siri searches the Spotlight index. Keep it fresh and delete it at logout.
- Annotate what the screen shows, so that "this" has a meaning.
- `perform()` runs without your screens, for about 30 seconds, perhaps on a locked phone.
- Confirm with names and times before anything that reaches others.
- Test in four layers: logic, intents from outside, the Shortcuts app, real sentences.
