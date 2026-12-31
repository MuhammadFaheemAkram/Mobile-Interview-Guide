---
title: Behavioural Questions with STAR
summary: "True stories about AI features in apps: which phone, which number, what the user saw when it failed. Twelve questions, what a good answer holds, the follow-up that comes next, and two invented samples."
level: senior
tags: [ai, mobile, behavioural, star, career]
checked: 2026-12-31
---

## Overview

> "We added an AI summary to the app. Quality was 87 percent."
>
> "On which phone?"

The candidate thinks about it. The 87 percent came from 30 texts on his own phone, the newest one on the market. He doesn't know what the others got. Some had an older model behind the same button, and many had no button.

It was a good project and an honest number. What was missing is what makes this field different: **an AI feature in an app is several features at once.** It runs with one model on this phone, with another on that phone, and without any on a third. A story that knows only the first one sounds like a demo.

**Behavioural questions** ask what you did in a real situation. For this kind of role they circle around a few themes: you decided where the model runs, something got worse without a release, a promise about privacy was at risk, a manager wanted it for everybody by autumn.

The Python track explains the STAR method, and the AI Engineering track has questions about AI work in general, such as "you have no AI title yet". This page is about the phone.

> [!WARNING]
> **The two samples on this page are invented.** The people, apps and numbers don't exist. They show length and structure. Tell only what you did yourself. "Which phone did you measure that on?" has no good answer in a borrowed story.

## How it works: STAR, with a phone in it

**STAR** means Situation, Task, Action, Result, and I'd add a **lesson**. For stories about AI in an app, put one more thing into each part:

| Part | Add this |
| --- | --- |
| Situation | What the user does, and which share of users has a model |
| Task | What you decided, and what somebody else decided |
| Action | What people without the model got |
| Result | A number per phone type, and one thing that stayed bad |
| Lesson | What you now check before the first line of code |

Speak for about two minutes. Then stop. The follow-up questions are where you win, so leave some facts for them.

### Weak and strong

Weak:

> "I integrated an on-device LLM with streaming and structured output. It improved engagement."

Strong (invented):

> "In an app for plant nurseries, workers write a line about each sick plant. I built a button that sorts the note into six kinds. 45 percent of their phones had a system model. For the others I kept the list with six choices, and it stayed one tap away for everybody.
>
> After two months, people with the button corrected every ninth suggestion. On the older model it was every fifth, so I switched it off there. Writing a note became about eight seconds faster. That's less than I'd hoped."

The strong one has a user, a share, a way without AI, a number per model and a decision that hurt a little.

### Find your stories

You may have more than you think, also without a language model in the app:

| You did this | It fits questions about |
| --- | --- |
| Text recognition, barcode or camera feature | Thresholds, bad light, cheap phones |
| A feature that only some devices support | Coverage, a way without it |
| A large download in the app | Consent, Wi-Fi, failed updates |
| A remote switch that you used in an emergency | Release, courage |
| A discussion about tracking or logs | Privacy |
| A prototype that never shipped | Saying no, with numbers |

A **practice project** is fine if you call it that. "I built it for myself, tested it on three borrowed phones, and nobody else uses it" is a clean start. It also invites good questions.

Write each story down in five lines before the interview:

```text
Who, doing what     nursery workers, a note about a sick plant
Phones              45% with a system model, 55% without
I decided           same screen for all, list stays one tap away
Number              corrected 1 in 9, on the older model 1 in 5
Still bad           only 8 seconds saved, German notes with Latin names
```

If the line "Phones" is empty, find out. That's the first thing they'll ask.

> [!SENIOR]
> Prepare one story in which you **removed or refused** an AI feature. For a senior role it says more than three launches: you had a number, you had a person who wanted it, and you still work well together.

## Pitfalls and interview traps

> [!TRAP]
> **One quality number for all phones.** Say the model, the phone and how many cases. "38 of 45 on the smaller Apple model" beats "about 85 percent".

> [!TRAP]
> **"The model was bad."** You chose it, you tested it, or you didn't. Say which signal you had and when you looked at it.

> [!TRAP]
> **Private texts as an example.** "One user wrote about her divorce" shows how you treat other people's data. Describe the kind of text and never quote it.

> [!TRAP]
> **"We" in the whole story.** Name the team once, then say what you decided, wrote or stopped.

> [!TRAP]
> **Rejections by the store as bad luck.** "Apple was unfair" closes the topic. Say what the reviewer couldn't see and what you changed.

## Interview questions

Each answer says what they want to find out, what belongs in, and which question comes next. Questions 1 and 4 have a full sample.

### Q1. Tell me about an AI feature that you brought into an app.

**They want** to see if you think beyond the call to the model: users, phones, failure, result.

**Sample (invented):** "An app for driving instructors has a field for notes after each lesson. They dictated long texts and nobody read them again. I was the only mobile developer on it.

I suggested three lines: what went well, what didn't, what's next. First I counted: 38 percent of our instructors had a phone with a system model. So the three lines became normal fields for everybody, and the model only filled them in.

I tested with 60 old notes that two instructors had sorted by hand. On the small Apple model 49 were right, on Gemini Nano 44. 'What's next' was often invented, so that field stays empty unless the note mentions it.

After six weeks, two thirds of the notes had all three lines. To my surprise, that was nearly the same with and without the model. The fields had helped more than the AI.

Since then I build the version without the model first, and measure it."

**Adapt it:** say the share of phones, the size of your test and one thing that surprised you.

### Q2. Tell me about a time when something worked on your phone and not on your users' phones.

**They want** to know whether you test where the users are, and how quickly you found the difference.

Put in: how you heard about it (a review, a support mail, a number), what differed (memory, chip, system version, language, light), and how you got such a phone into your hand. Buying a used one for 90 euros is a good detail. So is a colleague's old phone.

Then the repair, and what you changed for the future: a cheap phone on your desk, a list of test devices taken from real statistics, a number per phone type on the dashboard.

Avoid the end "we raised the minimum version" unless you can say how many people that left out and who agreed.

**Next question:** "How do you choose your test devices today?" Have a real answer: which three or four, and why those.

### Q3. Tell me about a decision between a model on the phone and one in the cloud.

**They want** a decision with criteria, and respect for the option that lost.

Put in the two or three facts that mattered: the share of phones with a model, how private the text was, the quality of both on the same test, the cost per month, whether it must work offline. Say who disagreed and what their best argument was.

Then how you decided. A small test with both, for a week, is a stronger story than a discussion that you won.

End with the price of your choice: "We gave up the long documents", or "We now have two systems to test". And say what would make you decide differently today, because models have changed since then.

**Next question:** "What did you tell the users?" If something left the phone, there should be a sentence on the screen, and you should remember it.

### Q4. Tell me about a time when quality got worse although you had released nothing.

**They want** to see that you can work with a part that isn't yours, calmly.

**Sample (invented):** "Our app for choirs suggests a short title for each rehearsal recording from the notes. In October, the share of titles that people changed rose from 12 to 30 percent within ten days. Our last release was five weeks old.

I'm responsible for that feature, so I looked first at what had changed around it. We log the system version with each suggestion, without the text. All of the rise came from phones with the new system. The model there was a new one.

I switched the suggestion off for that version, with a remote switch that we had. That took ten minutes. Then I ran my 50 test notes on a phone with the new system. The new model wrote whole sentences where the old one had written three words.

I added two examples to the instruction and a limit by code: more than five words means no suggestion. On both versions, 45 of 50 were fine. Three days later it was on again.

What I'd missed: the beta had been available all summer. Since then, that test runs on each beta, and it's in my calendar."

**Adapt it:** say which signal you saw first, how you narrowed it down, and what you do earlier now. An app without AI has such stories too: a changed keyboard, map or payment page.

### Q5. Tell me about a time when you argued against an AI feature.

**They want** judgement, and a way of saying no that people can live with.

Start with the wish and take it seriously: who wanted it, and what they hoped to reach. Then what you found out, in one or two days, not in a month: a rule solves 80 percent, only a fifth of the phones could run it, a wrong answer costs more than a missing one.

Say what you offered instead. The best stories end with something smaller that was built: a filter, a better form, a search that works offline.

Be fair about the result. If the feature came later anyway and did well, that's a good story too, and it shows that you can be wrong in public.

**Next question:** "And if they had insisted?" A good answer: you'd have asked for a small group of users, a number that decides and a date, and then built it properly.

### Q6. Tell me about a time when a promise to users about their data was at risk.

**They want** to see that you notice it yourself, and that you act before a lawyer has to.

Typical places in AI features: texts in crash reports, prompts in analytics, a quick fallback to a server although the screen says "on your phone", a new package that sends more than you thought.

Put in how you found it, for example by watching the network traffic of the app for an hour. Say whom you told and on which day. Then what you did at once, and what took longer, such as deleting data that had already arrived somewhere.

Name the disagreement if there was one. "It was only for debugging" is a sentence that you'll have heard.

**Next question:** "How do you know that it won't happen again?" A test that fails when text goes to a log is a strong answer. A mail to the team is a weak one.

### Q7. Tell me about a release that the app store rejected or delayed.

**They want** calm, exact reading, and planning with a review that isn't in your hands.

Put in what the reviewer wrote, in one sentence, and what they had seen on their screen. Often they can't see what you know. The AI button was missing on their phone, a permission text was vague, or the button for reporting bad answers was hard to find.

Then your answer to them: short, with a video or steps, a test account, and the change if they were right. Say how long it took and whom you warned about the date.

The lesson is usually a habit: notes for the reviewer with every release, the consent screen shown to somebody outside the team, two spare days before a fixed date.

**Next question:** "Was the reviewer right?" Say yes when it's true.

### Q8. Tell me about a feature that made the app slow, hot or crash.

**They want** measuring before changing, on a phone that isn't yours.

Say what users noticed: the app closed after the third photo, the phone got warm in the pocket, scrolling stuttered while the answer came in. Then how you made it happen again. "Ten times in a row on a phone with 4 GB" is the kind of sentence that convinces.

Then one cause with a number: memory before and after, seconds until the first word, frames lost. Mention the first idea that was wrong, because everybody has one.

For the repair, say what you gave up: a shorter limit for the input, a smaller model, no feature on weak phones, a pause when the phone is warm.

**Next question:** "How would you notice it earlier today?" Name the number and the limit at which somebody gets a message.

### Q9. Tell me about a cost or abuse problem with something your app calls.

**They want** to know if you see the app as something that strangers can take apart.

Good material: a key found in the app, a bill that tripled, a script that called your endpoint, a map or message service with the same problem. It needn't be AI.

Put in how you noticed, what the worst day would have cost, and what you did in which order. First limit the damage with a switch or a daily limit. Then find the cause. Then change the design, so that the key is on a server and limits are per user.

Mention the old app versions. They keep the old key for months, and what you did about them shows real experience.

**Next question:** "Who decided the limit?" It's best if it came from a normal user's behaviour and a sum that the company could bear.

### Q10. Tell me about a feature that you switched off or removed.

**They want** to see if a number can beat your own work.

Say what you had agreed before the launch: "If fewer than one in ten uses it a second time, it goes." If there was no such agreement, say that this was the mistake.

Then the number, who was disappointed, and how you removed it well: the data that people had made with it stays, a message a few weeks before, the code deleted and not only hidden.

A half success is good material. Perhaps the feature went, and one part stayed because people liked it.

Avoid blaming the users. "They didn't understand it" usually means that they had no need for it.

**Next question:** "What did you learn about choosing features?" Name the cheap test that you'd do first today, for example a button that leads to a manual version.

### Q11. Tell me about working with a data scientist or a backend team on one feature.

**They want** to hear that you can agree on a border and keep it.

The best stories are about a gap. The model was good on their machine and bad on the phone, because the pictures were turned. The server changed a field name, and the app from last month broke. Each side was right in its own tests.

Say how you found it together: the same five inputs on both sides, compared step by step. Then what you agreed on: a written format with a number, a few golden examples that both sides test, a person who announces changes.

Give the other side credit for something that you hadn't known. It costs nothing, and it's usually true.

**Next question:** "Who owns quality?" A good answer: one test set, owned by both, and one name per release.

### Q12. Tell me about a launch with a fixed date, such as a new system version in autumn.

**They want** to see what you left out, and whether you said it early.

Put in the date and why it couldn't move. Then the list of what the feature needed and your order: first the version without a model, then the states "loading" and "not on this phone", then the clever part. Say what you cut, when, and to whom you said it. "Six weeks before" sounds different from "in the last week".

Tell them how you dealt with a beta that still changed: one phone with it, a test each time, no promise about the parts that weren't stable.

Finish with the first week after the launch: what you watched, what you repaired, what came in the next version.

**Next question:** "What would you cut first today?" Have one thing in mind that turned out to be unnecessary.

## Recap

- An AI feature in an app is several features: one per model, and one without.
- Know the share of phones, the size of your test and a number per phone type.
- Say what people without the model got.
- Two minutes, then stop. Leave facts for the follow-up.
- Have one story in which you refused or removed something.
- A practice project is fine when you call it one.
- Never quote private texts, not even as a funny example.
- End with what you check earlier today.
