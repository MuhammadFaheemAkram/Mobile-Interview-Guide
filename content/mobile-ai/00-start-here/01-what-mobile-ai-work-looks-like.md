---
title: What Mobile AI Work Looks Like
summary: "The job behind AI features in an app, what interviews ask, which phones have which model in December 2026, twelve words you need, and three routes through 23 topics with hours."
level: core
tags: [ai, mobile, on-device, interview, study-plan, career]
checked: 2026-12-31
---

## Overview

The interviewer has installed the candidate's app from the store and puts their own phone on the table. It's an iPhone 15. "Show me the summary you talk about in your CV."

The button isn't there. The app did what it should. Its log says:

```text
model unavailable: deviceNotEligible
```

The iPhone 15 **Pro** has Apple's language model. The iPhone 15 doesn't. The interviewer isn't disappointed. This is the question they wanted to ask: "So what does your app do for me?"

Calling a model takes an afternoon. The job is everything around it: phones without a model, phones with another one, a system update that changes the answers overnight, a promise about privacy, a battery, a store review, a bill.

**This track** is for iOS, Android, Flutter and React Native engineers who will own AI features in an app. It starts where the topic On-Device AI for Mobile Apps in the AI Engineering track ends. Read that one first if you've never called a model from an app. You need no knowledge of machine learning.

### Your first hour

1. Read this page up to "Twelve words".
2. Read Phone, Cloud, Both or None. The other topics build on its questions.
3. Look up in your own app's statistics how many users have a phone with a system model. You'll use that number in every interview.

## The job

It's mostly a senior mobile role in which somebody has to own these features. Read the duties in the advert, not the title.

| Part of the work | A typical task |
| --- | --- |
| Deciding | Phone, cloud, both, or a simple rule? |
| Building | Streams on screen, states, cancel, a way without AI |
| Protecting | Keys, limits per user, what may leave the phone |
| Testing | The same cases on each model that users have |
| Running | Switches by phone type, a worse answer after an update |
| Explaining | To product, legal, support and the store's reviewer |

Training large models isn't part of it.

What you bring from app work is worth more than it seems. People from the server side have to learn slow networks, lost permissions and old versions in the field.

What's new is one thing above all. **The same input can give another answer,** on another phone, next month, or right now. Tests, releases and support change because of it.

## The interviews

Few companies publish what they ask, so take this as a common pattern and ask your recruiter.

| Round | What they look at |
| --- | --- |
| Your feature, in depth | Which phones, which number, what failed |
| Platform knowledge | Availability, errors, memory, background rules |
| Design | One feature from the phone to the server, with old devices |
| Live coding | A streaming screen with cancel, or a routing rule with tests |
| Behavioural | A worse answer after an update, a no to product |

Three questions come nearly always, in some form:

- What do users get who don't have the model?
- How do you know that the answers are good, and on which phone?
- What leaves the phone, and what have you told people about it?

Prepare them with numbers from your own app or practice project.

## A map of the track

| Section | What you can do afterwards |
| --- | --- |
| 01 Phone or Cloud | Decide with numbers, call a cloud model safely, plan memory and heat |
| 02 Models in the System | Use Apple's and Google's models, with all their errors |
| 03 Your Own Models | Camera models, own language models, downloads, offline search |
| 04 Siri and Gemini | Let the phone's assistant use your app, within limits |
| 05 Flutter and React Native | Bridges, streams and state without stutter |
| 06 Quality and Trust | Test, release, watch, pass the store review |
| 07 Design Cases | Private voice notes, an expense scanner |
| 08 Senior and Behavioural | True stories, 45 quick questions |

Eight topics are marked as must-know: all three in section 01, Apple's Foundation Models in Depth, Gemini Nano in Depth, App Intents for Siri, Testing AI in an App, and Privacy and Store Rules.

## Which phones have which model

This table is from the platforms' own pages in **December 2026**. It'll be out of date first, so learn the shape: a few recent phones, more than one model, and no choice for your app.

| Model | Phones (examples) | Good to know |
| --- | --- | --- |
| Apple, small (3 billion weights) | iPhone 15 Pro, all 16, 17, 17e | 4K tokens, 8K from iOS 27.2 |
| Apple, large (20 billion) | iPhone 17 Pro, 18 Pro, Air, Duo | 8K tokens |
| Gemini Nano 4 | Pixel 10 and 11, Galaxy S25 and S26 | Typically 4,000 tokens, read the limit |
| Gemini Nano 3 | Pixel 9 series | A newer phone can have an older model |
| Gemini Nano 2 | Xiaomi 15 and 17 | Fewer features, for example no system instructions |

Everything else has no language model from the system: an iPhone 15 or 14, most mid-range Android phones, and phones on which the model isn't downloaded yet. Classic models for text, barcodes and pictures run nearly everywhere.

An eligible phone can still say no. Language, region, free storage and a model that is still loading all count. So the list helps you plan, and the check at run time decides.

> [!TIP]
> Don't learn device lists by heart. Say: "Apple's from the 15 Pro on, Gemini Nano on recent high-end phones. I'd read the current list, and count my own users."

## Twelve words

| Word | In plain words |
| --- | --- |
| Token | A piece of text, often a part of a word. Limits and prices are counted in tokens |
| Context | Everything the model sees at once: rules, history, your text and its answer |
| System model | A model that belongs to the phone's system. Apps borrow it |
| Weights | The numbers that make up a model. Their count decides the file size |
| Quantising | Storing the weights with fewer bits. Smaller file, slightly worse answers |
| First token | The moment when the first piece of the answer arrives. What users feel as "fast" |
| Typed answer | The model fills a form that you defined, in place of free text |
| Embedding | A list of numbers for the meaning of a text. Used for search |
| NPU | A chip for neural networks. Fast and frugal, and not in every phone |
| Attestation | Proof from Apple or Google that a request comes from your real app |
| Golden set | Fixed test cases with known good answers, run again and again |
| Fallback | What the user gets when the model isn't there |

**Foundation Models** is Apple's framework for its models. **AICore** is the Android service that holds Gemini Nano.

## Three routes

A topic takes about 40 minutes if you read it once and answer its questions aloud. The whole track is about 15 hours.

### Route 1: interview in a few days, about 6 hours

The eight must-know topics, then Rapid-Fire Revision the evening before. If you apply for a role on one platform only, read the topic of the other system quickly.

| Day | Read |
| --- | --- |
| 1 | Phone, Cloud, Both or None. Cloud Models from an App |
| 2 | Memory, Battery and Heat. The model of your platform |
| 3 | The model of the other platform. App Intents for Siri |
| 4 | Testing AI in an App. Privacy and Store Rules |
| 5 | Rapid-Fire Revision, two of your own stories |

### Route 2: you'll build such a feature natively, about 8 hours

| Both | iOS | Android |
| --- | --- | --- |
| Section 01 | Apple's Foundation Models in Depth | Gemini Nano in Depth |
| Small Classic Models | Tools, Images and Larger Models on iOS | AppFunctions for Gemini |
| Section 06 | App Intents for Siri | Actions an Assistant May Take |
| Both design cases | | |

Add section 03 when somebody says "we'll ship our own model".

### Route 3: Flutter or React Native, about 6 hours

1. AI in a Flutter App, or AI in a React Native App. It shows where the bridge is.
2. Section 01, because these decisions are the same for you.
3. Both system models, Apple's and Google's. You own both sides of the bridge.
4. Testing AI in an App, and Privacy and Store Rules.
5. One design case, spoken aloud in 45 minutes.

### How to study

Build one small thing beside the reading. A note field that suggests a title is enough, if it has five states: ready, loading, not on this phone, busy, wrong answer. Then test 30 notes and write down the result per phone.

If you have no phone with a system model, build it with a fake model and all states.

## Pitfalls and interview traps

> [!TRAP]
> **Showing only the happy phone.** They'll ask about the others. Show the version without the model yourself, before they find it.

> [!TRAP]
> **Reciting product names.** Names and limits change several times a year. Say what a thing does and when you last checked it.

> [!SENIOR]
> Bring one number that nobody asked for: the share of your users with a model, the seconds until the first word on your weakest phone, or the cost of a year. It moves the talk from products to decisions, and that's where senior people are chosen.

## Interview questions

These open many conversations. The technical ones are in the other topics.

### Q1. What does a mobile engineer do on an AI feature, apart from calling the API?

Decide where the model runs, and what people get who don't have it. Build a screen that copes with slow, partial, missing and wrong answers. Protect the key and the bill. Test the same cases on each model that our users have. Watch the feature after the release, because a system update can change the model without us.

The call itself is a small part. In a finished feature, most of the code handles the cases in which the model isn't ready, isn't allowed or isn't right.

### Q2. Which phones can run a language model from the system today?

As of December 2026: iPhones from the 15 Pro on, but not the plain 15. The newer Pro models and the Air use a larger one. On Android, Gemini Nano is on recent high-end phones, such as the Pixel 9 to 11 and the Galaxy S25 and S26, in different versions.

The list changes, so in the app I never compare model names. I ask the system each time the screen opens. The answer also depends on language, region, storage and a finished download.

For planning, I count our own active users, because a banking app and a game have very different phones.

### Q3. The interviewer's phone doesn't support your AI feature. What does the app do?

It works, without the extra. If the feature suggests a title for a note, there's a normal title field, and the model fills it in on phones that can.

If the phone will never have the model, the button isn't there. If the model is still loading, I say so, because that solves itself.

A cloud model can be the way for these phones, if the data may leave the phone and the user knows it. I design this version first, since it's often the one that most people see.

### Q4. You have never shipped an AI feature. Why should we trust you with one?

"Because I've shipped the hard half. I've built features that depend on hardware that isn't always there, handled slow and failing services, and switched things off remotely when they went wrong.

For the new half I've built a small app for myself. It sorts notes, it has a screen for each state, and I tested it with 40 notes on three phones. On the oldest one it was wrong three times as often, so it's off there.

What I haven't seen is this with a hundred thousand users. In the first weeks I'd want to look at your numbers after a release with somebody who has."

The numbers in this answer have to be your own.

### Q5. On-device or cloud: what is your default?

I have no default model. I have a default question: can it be done without one? Rules and small classic models are faster, cheaper and easier to test.

If it needs a language model, I look at the task. Short, private or needed offline speaks for the phone. Long documents, knowledge about the world or the same quality for everybody speaks for the cloud.

Then I count who has a phone with a model, and test both with the same cases. Using both is the most expensive answer, because two systems have to be tested. So I'd start with one.

### Q6. How is testing an AI feature different from testing a normal one?

A normal test compares with one right answer. Here the text differs each time, and a wrong answer looks as tidy as a right one.

So I split it. The app around the model is tested as usual, with a fake that streams, fails, refuses or answers nonsense. The model is tested with fixed cases on real phones, one run for each model that our users have. I check facts by code, such as "the date is the one from the note", and never whole sentences.

And the tests run again without a change of mine, for each beta of a new system version, because the model may be another one.

### Q7. What would you ask us about your AI feature?

Five things:

- "Which share of your users has it, and what do the others see?"
- "How did you notice the last time that answers got worse?"
- "Who may switch it off on a Saturday?"
- "What have you promised users about their data, and who checked it?"
- "Which AI feature did you remove, and why?"

If nobody knows who may switch it off, I've found my first task.

### Q8. How do you keep up when the platforms change every few months?

I read few sources on fixed days: the release notes, the documentation of the parts that we use, and the betas in summer.

More important is that the app can take a change. The model is behind our own small interface, limits are read at run time, and there's a remote switch. The test cases run on every beta.

And I note the date next to a fact. "Typically 4,000 tokens, read in December" is useful next year. "The limit is 4,000" isn't.

### Q9. (Senior) You get two weeks to find out if an AI feature is worth building. What do you do?

In the first days I look for the need: how often do people do this task, and how long does it take?

Then I count: active users with a model on their phone, how private the data is, what a cloud version would cost in a year.

Then a test without an app. Fifty real cases, solved by a simple rule, by the phone's model and by a cloud model. A person marks what's usable.

In the second week I build the smallest version, for one screen, and watch five people use it.

At the end there's one page: need, reach, quality, cost and my advice. "Leave it" is a good result too.

### Q10. (Senior) How would you introduce AI features in an app with six developers and no experience?

With one small feature that's worth something without AI, and all the parts that later ones need. A suggested category is a good candidate.

What I'd build once for everybody: the interface around the model, a fake for tests, the remote switch, a log without content, and a set of test cases that lives in the repository.

Two people do it together, so that the knowledge isn't in one head.

After two months we decide on the next one, with numbers. I'd wait with a chat window. It's the most visible idea and the hardest to test.

## Recap

- The call to the model is an afternoon. Missing models, other models, updates, privacy and cost are the job.
- Three questions come nearly always: what do the others get, how do you know it's good, what leaves the phone?
- Know the share of your own users with a system model.
- Device lists age fast. Learn the shape, and check at run time.
- Eight must-know topics take about five and a half hours, the whole track about 15.
- Build one small feature with all its states, and test it on more than one phone.
