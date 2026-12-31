---
title: Behavioural Questions with STAR
summary: "A story bank for AI work, 15 behavioural questions with invented sample answers to adapt, an honest answer to 'you have no AI title yet' and good questions to ask back."
level: senior
tags: [ai, behavioural, star, communication, career]
checked: 2026-12-23
---

## Overview

A **behavioural question** asks what you did in a real situation: "Tell me about a time when something went wrong after a release." The interviewer uses your past to guess your future.

In AI roles this round has a special flavour. Models are sometimes wrong, results are hard to prove, and expectations are often too high. So they listen for a certain kind of person: someone who measures instead of believing, says "I don't know" early, and can tell a manager that a great demo isn't a product.

Think of a doctor who explains an uncertain treatment. You trust the one who says what is known, what isn't, and what happens if it doesn't work. That tone is what they want to hear.

> [!WARNING]
> **Every sample answer on this page is invented.** The people, companies and numbers don't exist. Use them to hear the structure, then tell your own true story. Interviewers ask three or four follow-up questions, and a borrowed story breaks at the second one. It would also be dishonest.

## How it works: STAR for AI stories

**STAR** stands for Situation, Task, Action, Result. Add a **lesson** at the end. The topic with the same title in the Python track explains the method, the timing and a template for notes. Here is what changes when the story is about AI:

| Part | Add this |
| --- | --- |
| Situation | What a wrong answer would cost |
| Task | How "good" was defined, and by whom |
| Action | What you measured before you changed something |
| Result | A number with its size: "26 of 30" |
| Lesson | What you now do before you start |

### The same story, weak and strong

Weak:

> "I built an AI assistant for our support team with a very advanced model. Everybody was impressed, and it saved a lot of time."

Strong:

> "Our support team at a tool rental company searched manuals for about two hours a day. I built an assistant that suggests an answer with the page number. First I collected 40 real questions with the team. The first version got 24 right, which was too few. Most errors came from tables, so I changed how we read them, and it reached 34.
>
> We released it as a suggestion that a person sends. After six weeks, about half of the suggestions were sent without a change. I had expected more, and I should have asked earlier which questions they find annoying."

The strong one has a cost, a measure, a disappointment and a decision. It never says "advanced".

### What they listen for

- **Honest numbers:** you know the size of your test, and you say it.
- **Care for the person at the other end:** who suffers from a wrong answer?
- **Restraint:** you know a case where AI wasn't the answer.
- **Speed of learning:** you changed your mind because of evidence.
- **Plain words:** a product manager could follow your story.

## Build a story bank for AI work

### Six stories to prepare

| Story | Questions it answers |
| --- | --- |
| A feature you measured and improved | Proud work, depth |
| Something that was wrong for real users | Failure, incident |
| A time you chose the simple solution | Judgement, saying no |
| A person with too high hopes | Communication, stakeholders |
| A risk you raised: data, money, safety | Integrity |
| A thing you learned in weeks | Career change, curiosity |

A practice project counts for the first, third and last row, if you say that it's practice. For the others, use your normal work.

### Your mobile stories already fit

You don't need an AI story for every question. The same skill often has another name:

| You did this in mobile | Say it as |
| --- | --- |
| Staged rollout, stopped at a crash spike | Releasing something you can't fully test |
| Offline mode and conflict handling | Designing for an unreliable partner |
| Chasing a crash that nobody could reproduce | Working from traces, not guesses |
| Explaining store review delays | Managing expectations |
| Replacing a slow third-party SDK | Depending on a vendor, with a way out |

Tell the true mobile story, and close with one sentence that builds the bridge: "I treat a new model version like that today: a few users first, one number to watch, a way back."

### From question to answer

```mermaid
flowchart TD
  A["Hear the question"] --> B{"Do I have a true AI story?"}
  B -->|yes| C["Tell it, say if it was practice"]
  B -->|no| D["Tell a true story from other work"]
  D --> E["One sentence: how this helps with AI"]
  C --> F["Two minutes, then stop"]
  E --> F
```

## Pitfalls and interview traps

> [!TRAP]
> **Presenting practice as production.** "We had thousands of users" about a weekend project is a lie that one question reveals: "What did your on-call look like?" Say "a practice project with 30 test questions". That is respectable.

> [!TRAP]
> **Percentages without a size.** "95% accuracy" invites the question "of what?". Say "38 of 40 questions, written by two colleagues".

> [!TRAP]
> **The model as the hero.** "Then we switched to a bigger model and it worked" shows no skill. Say what you found out, what you tried first and why the switch was the right step.

> [!TRAP]
> **Making fun of people who fear or love AI.** A colleague who worries about their job, or a manager who believes every headline, has reasons. Show that you listened to them.

> [!TRAP]
> **Naming the client.** AI stories often involve private texts. "A company that rents tools" is enough. Never quote a real customer message.

## Interview questions

Each answer starts with what the interviewer wants to find out. The sample is invented, and the last line tells you how to adapt it.

### Q1. You have no AI title yet. Why should we hire you for this role?

**They want:** honesty without apology, and evidence. This is the question to practise most.

**Sample (invented):** "You're right, my title says mobile lead. What I can show is work. I've built two practice projects. One answers questions about a public building code with sources, and it gets 31 of 40 test questions right. I can show you the nine misses.

The part I've done for years is everything around the model: releases, failures, private data, design that people understand, and leading a team through it. Most problems of AI products that I read about are there.

What I don't have is experience with large traffic on models. I'd need help there in the first months. I'd suggest that you test me on the part that worries you most."

**Adapt it:** use your real project and your real misses. Name one real gap, not three.

### Q2. Why do you want to work with AI, and why now?

**They want:** a reason that survives the next change of fashion.

**Sample (invented):** "It started with something small. In our app for rental bikes, people wrote free text when a bike was broken, and two employees sorted these messages every morning. I tried a model on 50 old messages, and it sorted 44 like they had done. That surprised me.

The six wrong ones interested me more. One was sarcastic, two had no clear answer even for the employees. I realised that the interesting work isn't the model. It's to decide what to do when you can't be sure.

I like building things that people use, and this makes it possible for small companies that could never pay for such software before."

**Adapt it:** find your own small moment. Leave out "AI is the future" and "I don't want to be left behind".

### Q3. Tell me about an AI project you are proud of.

**They want:** depth. They will pick one sentence and dig for ten minutes.

**Sample (invented):** "A practice project: an assistant that reads a photo of a gym's course plan and writes calendar entries. I'm proud of one decision, not of the model.

The first version was right for 17 of 25 plans. I could have hidden that behind a nice screen. I looked at the eight failures instead, and five had the same cause: courses that go over two rows.

I tried three things, and measured each. A longer prompt changed nothing. Sending the picture in two halves made it worse. What helped was to ask for the row and column first and the course second. That gave 22 of 25. For the rest, the app marks the entry as uncertain and shows the piece of the photo next to it."

**Adapt it:** prepare the failed attempts as well. "What didn't work?" is the most likely next question.

### Q4. Tell me about a time when an automated system gave users a wrong answer.

**They want:** ownership, damage control, a lasting change.

**Sample (invented):** "I was responsible for the help section of an app for parking tickets. We had an automatic reply for common questions, and after a price change it told people the old price for two days. About 70 people were affected.

I found out from a customer, not from a system, and that bothered me most. I switched the reply off within ten minutes, before I knew the cause. Then we wrote to the 70 people and paid back the difference.

The cause was simple: the price stood in two places. We moved it to one. I also added a daily check that asks ten known questions and compares the answers with the price list.

What stayed with me: the switch to turn something off is the first thing I build now, and not the last."

**Adapt it:** any wrong automation works here, not only AI. Say how you noticed.

### Q5. Tell me about a time you decided against using AI.

**They want:** judgement. For many interviewers this is the best question of the round.

**Sample (invented):** "A driving school asked my former team for a chatbot that tells students when their next lesson is. The owner had seen one somewhere and was excited.

I asked to see the last 100 messages. 82 of them were the same question: 'When is my next lesson?' That answer was in their calendar. So I suggested a page with the lessons and a reminder the evening before.

It took four days. I said openly that it was less exciting, and I kept the idea of a bot for the remaining 18 messages. Three months later they had about a quarter of the old message volume, and nobody asked for the bot any more.

I learned to ask for the last 100 messages before I talk about any technology."

**Adapt it:** show how you kept the relationship. "I told them it was nonsense" is another story.

### Q6. A colleague wanted to release after a good demo. You didn't. What happened?

**They want:** that you can slow something down with facts, and without being the person who always says no.

**Sample (invented):** "A colleague had built a feature that writes product descriptions for a furniture shop. The demo was excellent, and the head of sales wanted it online that week.

I didn't argue about the feature. I asked for one afternoon and took 30 products at random. My colleague and I read them together. 24 were very good. In six, the text invented something: a material, a size. My colleague saw it as fast as I did.

So we agreed on a middle way. It went online the same week, but as a draft that the shop staff approve. The sizes came from the database, not from the model.

We both presented it to sales. Later we counted the corrections, and after two months the simple products no longer needed approval."

**Adapt it:** give your colleague credit. The test, not you, should win the argument.

### Q7. How did you explain uncertainty to someone who wanted a guarantee?

**They want:** plain language and a proposal, not a lecture about statistics.

**Sample (invented):** "The owner of a small travel agency asked me: 'Can you guarantee that it never says something wrong?' I said no, and I saw that this was the wrong start.

So I asked a question back: 'What is the worst wrong answer?' That was easy for them: a wrong visa rule. A slightly wrong opening hour was annoying, but not terrible.

Then I could make real promises. Visa questions always go to a person, that is a rule in the code and not a hope. For the rest, I showed 50 test questions with 46 correct, and we read the four others together.

They signed two days later. I learned that people don't need zero errors. They need to know which errors can't happen."

**Adapt it:** have one sentence ready that you'd really say to a client.

### Q8. Tell me about a project where nobody could say what "good" means.

**They want:** that you create a definition, together with the people who know.

**Sample (invented):** "We were asked to summarise phone notes for a team that visits elderly people at home. 'Short and helpful' was the whole description.

I wrote three different summaries of the same note and showed them to four team members. They disagreed at once, and that was the most useful hour of the project. Two wanted every medicine named. One said: 'If a fall is missing, the summary is dangerous.'

From this we made five yes-or-no questions, for example 'Is every fall mentioned?'. Then the team answered them for 40 summaries. Falls were missing in three, so we fixed that first and ignored the style.

I learned that people can't describe good, but they can choose between two examples in seconds."

**Adapt it:** this works for design work and app reviews too, if you have no AI example.

### Q9. Tell me about a cost or performance problem you had to solve quickly.

**They want:** measuring first, then the largest item.

**Sample (invented):** "Our cloud bill for push messages and image processing doubled in a month, and nobody knew why. I was the lead of the app team, and I offered to find out within two days.

I made a list of costs per feature instead of per service. 70% came from one job that created five sizes of each picture, also for pictures that nobody ever opened. The app needed two sizes.

I had a clever idea with lazy processing, but I put it aside. We created two sizes and stopped the rest, that was one day of work. The bill went down by about 40%.

With models I'd do the same: cost per task first, then the largest line, then the simplest change."

**Adapt it:** the last sentence is the bridge. Keep it only if the story isn't about AI already.

### Q10. Describe a moment when you raised a privacy or safety concern.

**They want:** courage at an uncomfortable time, and a solution in the same breath.

**Sample (invented):** "Shortly before a release I saw that our new assistant for a school sent the whole student record to the model provider, including notes about health. The task was only to write a reminder about a missing form.

It was a Thursday, and the release was on Monday. I wrote down what was sent, for which purpose, and what the task needed: a first name and the name of the form. I showed it to the product manager the same hour.

I came with the fix, not only with the problem. We sent two fields, and replaced the name with a placeholder that our code filled in afterwards. It took one day, and we released on Tuesday.

After that we added one line to our checklist: 'Which fields leave our system, and why?'"

**Adapt it:** say who you told and when. "I had a bad feeling, but I said nothing" can also be a strong story, if you changed since then.

### Q11. Tell me about a time you changed your mind because of evidence.

**They want:** that results are stronger than your pride.

**Sample (invented):** "For a practice project with 60 pages of rules, I was sure that I needed a vector search. I had read about it for weeks, and I spent five evenings on it.

Then I did what I should have done first. I put all 60 pages into the prompt and ran the same 40 questions. The simple version got 36, mine got 33. Mine missed questions that needed two chapters at once.

I was a bit embarrassed. I removed the search and kept the test set, which was the most valuable part of those five evenings.

Now I start with the simplest thing that could work, and I give it an honest chance to win. When the rules grow to a thousand pages, I still have the search in the git history."

**Adapt it:** choose a case where you had invested time. That makes the change believable.

### Q12. How did you bring a sceptical team along?

**They want:** patience and respect. Pressure doesn't count as leadership.

**Sample (invented):** "I wanted my team of six to use automatic checks for screen layouts. Two people had tried it years before and had suffered from false alarms. Their answer was a clear no.

I asked them what exactly had gone wrong, and I took notes. It was the alarms at night for changes of one pixel. So I asked the most critical of the two to define when a check may complain. We tried it on three screens for a month, only as information.

It found two real errors. More important, the rules were theirs. After the month, they suggested adding more screens.

I'd go the same way with AI tools: start small, let the critics write the rules, and stop if it doesn't help."

**Adapt it:** say what the critics were **right** about.

### Q13. Your work automated a part of someone's job. How did you deal with it?

**They want:** that you see the person. There is no perfect answer.

**Sample (invented):** "I built a tool that prepares replies for a customer desk of three people. In the first meeting one of them was very quiet. I asked afterwards, and they said: 'You are building my replacement.'

I couldn't promise anything about jobs, that wasn't my decision, and I said so. But I asked the manager to talk with the team openly before we went on, and that happened the same week.

What I could influence was the tool. The three of them decided which messages it may prepare, and they could switch it off. The quiet person knew the difficult cases best, and became the one who checks the quality each week.

I learned to have this talk at the start. People notice anyway, and silence makes it worse."

**Adapt it:** don't invent a happy end. "I still think about it" is allowed.

### Q14. Tell me about a problem that came from code written with an AI assistant.

**They want:** realistic habits. They don't expect enthusiasm, and they don't expect refusal.

**Sample (invented):** "A younger engineer in my team delivered a large change very quickly. The review looked fine to me. In production, a date was wrong for users in two time zones.

The code used a function in a way that looks right and isn't. The engineer told me honestly that an assistant had written it, and that they hadn't understood that part. But I had approved it. So it was my mistake too.

We didn't forbid the tool. We agreed on two rules. You can explain every line that you send for review. And a change with dates, money or permissions needs a test that you wrote yourself, before the code.

The changes became smaller again, and that helped the reviews more than anything."

**Adapt it:** no blame for the tool or the person. The rule afterwards is the point.

### Q15. Do you have questions for us?

**They want:** real interest. I choose three or four things that I need for my own decision.

- "How do you know today that your AI feature is good? Who reads the failures?"
- "Tell me about the last change that made the quality worse. How did you notice?"
- "What did you decide **not** to build with AI?"
- "Who can stop a release, and has it happened?"
- "What would I own after six months? How much of it is AI, and how much is normal backend or app work?"
- "What happens to customer data in your prompts and logs?"

I listen for concrete examples. If nobody can say how they measure quality, building that will be my first job. That can be exciting, but I want to know it before I sign.

> [!SENIOR]
> Use something you heard earlier: "Your colleague said that support reads the bad answers. Do they decide what gets fixed, too?" It shows that you listen, and the interview becomes a talk between colleagues.

## Problem solving

### Problem 1: Repair a hype answer

Question: "Tell me about your AI project." The candidate says:

> "I built a revolutionary multi-agent platform with the newest models. It understands everything, answers with 99% accuracy and will replace the whole support team."

What is wrong? Rebuild it as a short answer.

#### Solution

- "Revolutionary" and "understands everything" are advertising. An experienced listener trusts the rest less.
- 99% of how many questions, and who decided what is right?
- "Multi-agent" is a design without a reason.
- "Replace the whole team" ignores people, and it's almost certainly not true.
- There is no "I decided", no problem and no failure.

A rebuilt version, again invented:

> "It's a practice project for an imaginary shop for musical instruments. Customers ask about repairs, and the assistant answers from 30 pages, with the source.
>
> I tested it with 50 questions. 41 were right. Five of the nine misses were questions that the pages don't answer, and it guessed. I now ask for a quote and check it in code, and it's down to two guesses.
>
> I started with two agents and went back to one call, because it was faster and just as good. I'd let a person check the answers about prices before anyone uses it."

It is shorter, smaller, and far more convincing.

### Problem 2: Turn a mobile story into an answer

You have this true kind of story: "Our app had a payment screen that failed for some users of older phones. We released to 5% of the users first, saw the error rate rise, stopped the release and fixed it." The interviewer asks: "How would you handle a new model version that might behave differently?" Build the answer.

#### Solution

Don't claim that you have done it with a model. Use the story as proof of a habit, then transfer it step by step.

1. **Open with the story,** 40 seconds: the 5% release, the number you watched, the stop, the fix.
2. **Name the principle:** "I assume that I can't find everything before the release. So I limit who is affected, and I decide beforehand which number stops it."
3. **Transfer it:** "For a new model version I'd first run our test set on both versions and read the cases that changed. Then a few users, with the share of corrected answers as the number to watch. And the old version stays one setting away."
4. **Say what is different:** "A crash is visible at once. A worse answer isn't. So I'd also read a sample of answers each day in the first week."

Point 4 is the senior part. It shows that you know where the comparison ends.

## Recap

- Prepare six stories. Practice projects count, if you call them practice.
- Add to STAR: what a wrong answer costs, how "good" was defined, a number with its size.
- For "no AI title": work you can show, strengths you bring, one real gap.
- Have a story in which AI was **not** the answer.
- Mobile stories fit. Tell them truthfully and add one sentence as a bridge.
- Speak with respect about people who fear, love or doubt AI.
- The samples here are invented. Copy the structure, never the facts.
- Ask how they measure quality. The answer tells you most about the job.
