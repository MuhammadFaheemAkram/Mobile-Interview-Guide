---
title: Rapid-Fire Revision
summary: "45 short questions with answers you can say in ten seconds, in the order of the track, plus the numbers and sums to have ready before a mobile AI interview."
level: senior
tags: [ai, mobile, revision, flashcards, on-device, interview]
checked: 2026-12-31
---

## Overview

"I read out four errors, you say whether the app tries again."

```text
rateLimited
refusal
concurrentRequests
BUSY
```

"Yes, with growing pauses", says the candidate, to all four. For the first and the last, that's about right. The second is the model's no to this text, and the same text usually gets the same no. The third is a bug in the app: somebody can tap the button twice.

The candidate knew what a retry is. What was missing is the habit of asking how long a problem lasts.

This page is for the evening before. It doesn't teach. It has 45 questions with short answers, in the order of the track. When a group feels weak, open the topic behind it and read its Overview, its Traps and its Recap.

Interviewers use such quick questions to find the spot where they'll dig. So answer in one or two sentences, stop, and have the reason ready.

## Numbers to know

Nobody expects all of them. Say "in December 2026" with each product number, because the next system version may change it.

| Fact | Value (December 2026) |
| --- | --- |
| Oldest iPhone with a system model | 15 Pro, not the plain 15 |
| Apple's context on the phone | 4K or 8K tokens, read `contextSize` |
| Gemini Nano's limit | Typically 4,000 tokens, input and output together |
| Apple's server model | 32,000 tokens |
| Prewarm before a request | At least 1 second |
| App Intent in the background | About 30 seconds |
| Text recognition with ML Kit | 16 pixels per character |
| Phased release, App Store | 1, 2, 5, 10, 20, 50, 100 percent in 7 days |
| AppFunctions | Android 16 and higher |
| EU AI Act, Article 50 | Applies since 2 August 2026 |

These sums turn a feeling into an answer:

| Situation | Result |
| --- | --- |
| 600 million weights, 8 bits each | About 600 MB |
| 100 tokens less to write, at 20 a second | 5 seconds saved |
| 100 tokens less to read, at 500 a second | 0.2 seconds saved |
| One hour of speech | About 12,000 tokens |
| 15,000 vectors of 256 numbers, 4 bytes each | About 15 MB |
| 100 requests a minute, all day | 144,000 from one account |
| 30 test cases, an error in 1 of 20 | Seen in 79 percent of runs |

Words that sound alike and get mixed up under time pressure:

| Pair | The difference |
| --- | --- |
| Instructions, prompt | From you, with more weight. One request, may hold a user's text |
| Snapshot, piece | The whole answer so far, replace it. Only the new part, append it |
| Refusal, guardrail | The model says no. A separate safety check stops input or output |
| Weights, context | Fixed size, given by the file. Grows with the length you allow |
| First token, tokens a second | Loading plus reading. Speed of writing |
| Schema, tool for Siri | A form designed by Apple. An action that you describe yourself |
| App version, model version | You ship it. A system update can change it |
| App Attest, App Check | Apple's proof. Firebase's part that verifies such proofs |

> [!SENIOR]
> A short answer sounds senior when it holds a decision and its limit: "Undo, because it costs nothing in the normal case. For a payment, a screen." Two sentences, and the interviewer can choose which half to dig into.

## Pitfalls and interview traps

> [!TRAP]
> **A product name as the answer.** "I'd use Foundation Models" invites the question about everybody else's phone. Say what the feature needs, who has it, and what the others get.

> [!TRAP]
> **"On the device" as a synonym for private, free and offline.** The request is. The crash report, the test work and the download of the model aren't.

> [!TRAP]
> **One rule for both platforms.** Apple streams snapshots, ML Kit streams pieces. Apple forces the form of a typed answer, Android's can fail. Name the platform in the same sentence.

> [!TRAP]
> **A number without its date.** Device lists and limits change several times a year. "In December 2026 it was 4K or 8K, and I read it at run time" is a stronger answer than a bare number.

## Interview questions

### Phone or cloud

### Q1. Which three questions come up about nearly every AI feature in an app?

What do people get whose phone has no model? How do you know that the answers are good, and on which phone? What leaves the phone, and what have you told people about it?

### Q2. What do you test before any model?

The simple rule: a word list, a date format, a check digit. It's the baseline that a model must beat, and later it's the fallback.

### Q3. When do you set the quality limit for a model?

Before the first test run, on 100 to 200 real inputs. A limit set afterwards ends up just below the candidate you like.

### Q4. "71 percent of the phones sold this year can run it." What do you answer?

That's about sold phones, not about our users. I count the state in our own app, with language and region, and weight it by use.

### Q5. Is a request to the phone's own model free?

The request is. Tests for each model version, a second prompt and support cost work, and for small text features that's usually more than a cloud bill.

### Q6. What does attestation prove, and what doesn't it prove?

It says that a request comes from our app. It doesn't say which person sent it, or whether the 400th request today is reasonable. For that I need login and limits.

### Q7. A limit of 100 requests a minute: what's missing?

A limit per day in the unit of the feature, and a total in money. A limit per minute protects the server, not the bill.

### Q8. What does an app send to its AI endpoint?

The feature, the input, an id for this tap and the version of the format that it can read. Prompt, model and length are chosen by the server.

### Q9. What makes an answer slow: a long prompt or a long answer?

Usually the long answer. The chip reads many tokens at once and writes them one by one. "At most 20 words" is a performance setting.

### Q10. A clock time in the first line of the instructions. What does it cost?

The cache. When something at the beginning changes, everything after it has to be read again. Changing things go to the end.

### Q11. How do you say what an AI feature costs in battery?

In seconds of model work a day. One answer is nothing, a batch of a quarter of an hour is several percent. A long job stops when the phone gets hot.

### Models in the system

### Q12. What does a model know in a Foundation Models session?

Only what's in the transcript: instructions, tools, prompts, tool results and answers. It reads this document for each request, and the document has a fixed maximum size.

### Q13. Why does a user's text never belong in the instructions?

The model follows instructions more strongly than prompts. A stranger's sentence in there gets the developer's authority.

### Q14. Which errors of an on-device model deserve a second try?

Those that pass with time: a rate limit, a busy service, once a timeout. A full context needs a shorter input. A refusal or a safety stop for the same text needs another way.

### Q15. Why ask for a typed answer if you only need one string?

On Apple's framework, a refusal then arrives as an error. In a plain string it looks like a normal answer and gets saved as the title of a note.

### Q16. What do you do with a partial answer from a stream?

Show it, and nothing else. Saving, sending and enabling a button wait for the final value.

### Q17. A model calls a tool "book court". Who books?

A tap. The tool only proposes, and the button runs the same code as the normal screen. A model can call a tool twice, at the same time or with wrong values.

### Q18. No court is free. Does the tool throw an error?

No, it returns a short text. On Apple's framework, an error ends the request, and by default the transcript goes back to an earlier state. With a text, the model can offer another day.

### Q19. What does Apple's server model cost an app?

No key and no bill, but conditions: the Small Business Program, an entitlement, a daily limit per person. And the text leaves the phone, so "stays on your device" is no longer true.

### Q20. Gemini Nano is "unavailable" at the first start. Do you save that?

No. On a fresh phone, AICore may still be fetching its configuration. Ask again at the next start.

### Q21. Can Gemini Nano shorten 300 texts overnight?

Not with the Prompt API: calls from the background are blocked. Do the work when a text is opened, and store the result with prompt version and model name.

### Your own models

### Q22. In which order do you look for a solution to an input problem?

A rule, a ready function of the system, a small model of your own, a language model. Take the first one that does the job.

### Q23. Right on the laptop, wrong on the phone. What do you compare?

The input numbers, for one photo: size, crop, colour order, range, rotation. Nothing fails when they're wrong, so golden pictures belong in the tests.

### Q24. A classifier says 0.93. Is it right in 93 percent of cases?

Nobody knows until it's measured. The score isn't a probability by itself. I choose the limit from what each kind of mistake costs.

### Q25. The camera is faster than the model. What do you do with the frames?

Drop them, and continue with the newest. In a queue, the result on the screen gets older every second.

### Q26. What needs memory besides the weights of a language model?

The cache for the conversation and some working space. The cache grows with the allowed length, so a form filled from a short note shouldn't get 4,096 tokens.

### Q27. How do you notice that loading a model kills the app?

I write a mark before loading and remove it afterwards. If the mark is still there at the next start, the attempt was lost. After two of them the app stops trying.

### Q28. A hash or a signature for a downloaded model?

Both. The hash finds a damaged or mixed file, the signature finds one that somebody replaced on purpose. The file gets its final name only after the check.

### Q29. How do you go back to the old model within minutes?

Two versions side by side and a small value that says which one is current. Going back means changing this value, as long as the old file is still there.

### Q30. When does a notes app need a vector database?

Hardly ever. For some ten thousand vectors, comparing with all of them is exact and takes milliseconds in native code. One SQLite file is enough.

### Siri and Gemini

### Q31. Which text in an App Intent does the assistant's model read?

Title, description and the fields. They're part of the program: "Asks a colleague to take one of your shifts" can be chosen, "Shift action" can't.

### Q32. Two people called Mila. What does your intent do?

It lets the person choose, with something that tells the two apart, such as the team. No match means saying so, never taking the nearest name.

### Q33. When is a default value in a voice action dangerous?

When a wrong value hurts and nobody sees it. A quantity of 1 is fine. "Today" for a missing date becomes a wrong booking.

### Q34. Does your Kotlin default value reach an assistant's AppFunction call?

No. A missing number arrives as 0. I use a nullable parameter and choose the default inside the function.

### Q35. Why is "toggle the light" a bad action for an assistant?

A repeat undoes it. "Set the light to on" gives the same result after one call and after two.

### Q36. Confirmation or undo?

Undo where it truly works, because it costs nothing in the normal case. A question when others notice the step or it's hard to take back, with names and times from our own data.

### Flutter and React Native

### Q37. An answer in Flutter shows repeated words on iOS only. What's the cause?

Apple sends the whole text so far, ML Kit sends only the new piece. The Dart code adds both up. Choose snapshots as the contract and convert in the native layer.

### Q38. Why does a blocking model call need an isolate of its own in Flutter?

A foreign call blocks the isolate that makes it, and then nothing is drawn. The isolate lives long, so that the model isn't loaded for each question.

### Q39. How often do you send a streamed answer to JavaScript?

About every 50 to 100 milliseconds, collected on the native side. Crossing with JSI is cheap. A render for each token isn't.

### Quality and trust

### Q40. What does a UI test with the real model check?

Identifiers, states and time, never the words. Good and bad texts come from a scripted model behind our own interface.

### Q41. The quality run is green on a phone without a model. Good news?

No, the tests skipped themselves. In the lane with real models, a missing model must count as a failure.

### Q42. The kill switch can't be loaded. Is the feature on or off?

Off, and off is a finished screen. If the default is on, the switch fails exactly on phones that are offline or blocked.

### Q43. "We store nothing." Which question comes next?

Whether the provider does. For Apple's label, data is collected when somebody keeps access to it for longer than the request needs. For Google, leaving the device is enough.

### Design and judgement

### Q44. A receipt's total was read with a score of 0.98. Can you book it?

Not on the score alone, it only speaks about the characters. Net plus tax must give the total, or the card payment must agree. If nothing proves it, ask the person with the paper.

### Q45. What do you say when a good demo exists and nobody has measured anything?

"I like it. Give me a week, 100 real inputs and three phones, one without a model." Then I bring a number, what the others get, and a date for the decision.

## Recap

- Say each answer aloud before you read it. Reading feels like knowing.
- Take one group at a time, and write down only what you missed. What you miss twice needs its topic.
- Practise the pairs: snapshot and piece, hash and signature, score and proof, attestation and limit, undo and confirmation.
- For every error, ask how long it lasts: seconds, this text, this phone, or until you repair your own code.
- Learn the sums rather than the product numbers. A limit can be looked up. Weights times bits has to happen in your head.
- Put "in December 2026" next to a limit or a device, and look the most important ones up again in the morning.
- Have one number from your own app or practice project: the share of users with a model, or the seconds to the first word on a weak phone.
- Stop an hour before bed.
