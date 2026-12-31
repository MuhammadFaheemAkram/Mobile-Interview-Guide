---
title: The Customer Case Round
summary: "A vague client problem, a person who plays the client, and 45 to 60 minutes: what is scored, a method with a clock, a full worked dialogue, and how to deliver bad news."
level: senior
tags: [ai, interview, career, forward-deployed, clients, communication]
checked: 2026-12-27
---

## Overview

> "I run operations at a company that sells spare parts for restaurant kitchens. Our phone team is drowning, and the board wants AI. You have 50 minutes. Go."

A strong engineer stands up and draws: phone line, speech model, vector database, agent, order system. After 20 minutes it's a good drawing. Then the interviewer, still playing the client, asks: "And which of my customers would talk to that?"

Silence. Nobody had asked who is calling.

This is the **customer case round**. It looks like a design round, but the first thing under test is whether you find the right problem before you solve one. The AI System Design Framework topic starts when the task is clear. This page is about the 20 minutes before that, and about the harder conversation later, when the result is worse than promised.

It belongs to interviews for forward deployed and solutions roles, and it's just as useful for a lead interview. For real clients, the Freelance and Portfolio Projects topic adds scope, price and handover.

## The job behind the round

A **forward deployed engineer** works for a product company, but inside the customer's problem. They find out what the customer needs, cut it to a first version, build it with real data on the customer's systems, and stay until people use it. Then they carry what they learned back to the product team.

It is real engineering, with production code. It's also meetings, unclear goals, old systems, and a customer who is waiting while something is broken. In postings read in December 2026, OpenAI asks for up to 50% travel and Anthropic for 25 to 50%. One Databricks posting says a trip every four to eight weeks, as needed. If you don't want that life, say so early.

A **solutions** engineer or architect is usually closer to the sale: discovery, demos, advice, sometimes a prototype. Titles vary: read the duties.

## How the round runs

Few companies publish the details. This is what could be found in December 2026, with the kind of source:

| Source | What it says |
| --- | --- |
| Palantir's career pages | Open-ended technical questions are a key part of the process |
| Databricks, prep sheet for solutions architects (April 2025) | One-hour presentation: you act as the architect, ask about needs, then pitch |
| Prep sites | Open case of 45 to 60 minutes; some companies add a role-play of about 45 |
| Candidate reports | A made-up company, some preparation time, then "the customer call" |

Prep sites sell courses, and reports get old. So ask your recruiter: "Is there a case with a customer? Will somebody play the client? May I use a whiteboard, and are AI tools allowed?" That's normal to ask.

### What is scored

No official score sheet is public. Guides and reports agree on these points, and they make sense for the job:

| Area | Weak | Strong |
| --- | --- | --- |
| Discovery | Solution in minute three | Finds who suffers, and why now |
| Focus | Solves everything | One number, one first version |
| Data and reality | "We connect to your system" | Asks who owns it and how clean it is |
| Technical judgement | AI for each box | AI only where it's needed |
| Honesty | Promises 95% | Names risk and how to measure |
| Communication | Talks at the client | Checks, sums up, plain words |

One guide calls jumping to a solution the most common reason for rejection. It shows no data for that, but it fits the job: a client pays most for the wrong thing built well.

## The method: seven steps with a clock

For 50 minutes. Keep the order, and bend the times.

| Step | Minutes | You finish with |
| --- | --- | --- |
| 1. The business and who suffers | 8 | "So the people hurt are ..." |
| 2. How it works today | 7 | Volume, time, steps |
| 3. The one number | 4 | "From 20% to under 5%" |
| 4. Data, systems, people | 6 | What exists, who says yes |
| 5. First version | 13 | A thin path that runs in weeks |
| 6. Risks and measurement | 7 | What could fail, how we'd see it |
| 7. Close | 5 | Summary, next steps, their part |

**Ask few questions, but good ones.** Each should be able to change your plan. "How many calls a day?" can. "Which cloud do you use?" usually can't, not in minute two. Explain why you ask, so it doesn't feel like a form.

**Sum up aloud after step 3.** "Let me check that I understood." It costs 20 seconds and saves the round when you went the wrong way.

**Say when you decide without a fact.** "I'll assume two years of orders are in the system. If not, my first week changes." An assumption that you name is professional. A hidden one is an error waiting.

**The first version has a rule:** one user group, one case, one place, with a person who can correct it. If it needs three departments to say yes, it isn't the first version.

> [!NOTE]
> **Coming from mobile or backend:** you know this from product work. A stakeholder asks for a push notification, and the real problem is that nobody finds the delivery time. The new part is doing it aloud, against a clock.

## A full case, as a dialogue

The parts company again. The interviewer plays the operations director. Read the lines aloud once.

### Minutes 0 to 8: who suffers?

**You:** "Before I say anything about AI: who calls you, and what has just happened to them?"

**Client:** "Restaurants, mostly. Something is broken. An oven, a dishwasher."

**You:** "So they lose money while they wait on the line. What happens when nobody answers?"

**Client:** "They call our competitor. About one in five gives up."

**You:** "Is that new? Why are we talking now?"

**Client:** "We bought a smaller company in spring. Same phone team, twice the products."

*Why it works.* Three questions, and the picture has changed. The problem isn't "we need AI". It's lost orders since the spring. "Why now?" is the cheapest good question you have.

### Minutes 8 to 15: how does it work today?

**You:** "How many calls a day, and what are they about?"

**Client:** "Around 900. We listened to a few hundred. Nearly half only ask where their order is."

**You:** "And the others?"

**Client:** "About a third want to know which part fits their machine. The rest is returns, complaints, prices."

**You:** "Which kind takes longest?"

**Client:** "Finding the part. Ten minutes, sometimes. New colleagues ask the two people who know everything."

*Why it works.* You now have two different problems under one name. One is a lookup. The other is expert knowledge in two heads.

### Minutes 15 to 19: the one number

**You:** "Let me check. 900 calls, and 180 of them give up. Every one of those may be a lost order. If we could move one number in three months, I'd choose that: callers who give up, from 20% to under 5%. Would your board agree?"

**Client:** "The board said 'automate 50% of calls'."

**You:** "That tells us how much we built, not if it helped. We could automate half and still lose the same customers. May I keep it as a second number?"

**Client:** "Fine. I'd rather explain lost orders to them anyway."

*Why it works.* You disagreed with the board's number politely, with a reason, and gave the client words to use upstairs.

### Minutes 19 to 25: data, systems, people

**You:** "Where does 'where is my order' live?"

**Client:** "In the order system. The carrier sends us the tracking."

**You:** "Good. And the part knowledge?"

**Client:** "Catalogues as PDFs. The new company's are a mess. And those two colleagues."

**You:** "Would they give us an hour a week? And who decides about access to the order system?"

**Client:** "They would, if it means fewer interruptions. Access is our IT lead. She's careful."

**You:** "Then I'd like to meet her in week one, not in week six."

*Why it works.* Projects like this often wait for access, not for the model. You found the person who can stop it, and you treat her as a partner.

### Minutes 25 to 38: the first version

**You:** "I'd do two things, and the first has no AI. When an order leaves, the customer gets a text message with the delivery time. On the phone, 'press 1' sends the same message again. Nearly half of 900 calls are about this, so roughly 400. If only half of those disappear, that's 200 calls a day. Today 180 callers give up. It's worth trying first."

**Client:** "The board will ask where the AI is."

**You:** "In the second part. For 'which part fits', I'd build a helper for **your team**, not for the caller. The colleague types the machine and the problem, or gets a photo of the plate on the machine. The helper shows three likely parts, each with the catalogue page. The colleague decides."

**Client:** "Why not let it talk to the customers?"

**You:** "Because a wrong part means a kitchen that stays closed for two more days. Your colleague sees a wrong suggestion in a second, a customer doesn't. Once it's right often enough for one group of machines, we can talk about opening it for customers."

A simple picture is enough here:

```mermaid
flowchart TD
  A["Call comes in"] --> B{"Order status?"}
  B -->|press 1| C["Text message, no AI"]
  B -->|no| D["Colleague answers"]
  D --> E["Helper: 3 parts with catalogue page"]
  E --> F["Colleague confirms"]
  F --> G["Right or wrong is saved"]
```

**You:** "Start: one team, four colleagues, the 20 most common machine models. Messages could run in about three weeks, the helper as a pilot in six, if we get access in week one."

*Why it works.* The boring part moves the number, and the AI part is small, visible and safe. You said "if", so the date has a condition. And you did the sum aloud, with their numbers.

### Minutes 38 to 45: risks and how we'd know

**You:** "Three things could go wrong. The new company's catalogues may be too messy. I'd check 50 real requests in the first week, before we build. Second, colleagues may trust a wrong suggestion, so the page is always shown next to it. Third, your two experts could feel replaced. I'd ask them to choose the test cases, and I'd like you to tell them what this is for."

**Client:** "And how do I know that it works?"

**You:** "Each Monday you get three numbers: callers who gave up, minutes per part request, and wrong parts sent back. If the last one rises, we stop the helper that day."

### Minutes 45 to 50: the close

**You:** "To sum up: customers hang up because the team spends its day on delivery questions and part searches. We take the first away with messages and shorten the second with a helper. The goal is under 5% giving up in three months. From you I'd need the IT lead this week, 50 old requests, and one hour a week from your experts. By Friday you get one page with this plan. What did I miss?"

*Why it works.* "What did I miss?" is a real question. It gives the interviewer an easy way to hand you the point you forgot.

## The second part: bad news

Some rounds turn. The interviewer says: "It's eight weeks later. You promised 90%. Your pilot is at 71%. I'm the client. Tell me."

### Prepare one minute, then speak

Ask for a minute. Then know five things: **the fact, the reason, what it means for them, options, your advice.** Say the fact in your first sentence.

**You:** "The helper finds the right part in 71% of the test requests. We wanted 90, so we missed it. I'd like to show you why, and what I suggest."

**Client:** "71! We paid for 90."

**You:** "Yes. And I should have warned you two weeks ago, when I saw the first numbers. Here are the 200 tests. 142 right, 58 wrong. Of those 58, 26 are machines that aren't in the catalogues we received. 17 are photos nobody can read. 15 are real mistakes of the helper."

**Client:** "So it's our fault?"

**You:** "No. I should have checked those catalogues before we agreed on a number. What matters is that the three groups need different work. A better model helps only with the 15."

**Client:** "Will we get to 90?"

**You:** "I can't promise that. If we add the missing catalogues and all 26 turn right, we're at 84%. Probably some won't. So I'd expect a bit above 80, and I'd test it on new requests before I say more."

**Client:** "Then what do I do with it?"

**You:** "There are three ways. One: your team uses it now for the machines in the catalogue. There it's right in 8 of 10, and they confirm each part anyway. Two: we spend three weeks on the catalogues first. Three: we stop, and you keep the report and the data. I'd do one and two together, for one team, and decide again on the 14th. If it doesn't save time by then, I'd tell you to stop."

Look at the order. No long introduction, no blame, no "but". The numbers add up, and the client gets a decision to make.

### What to say, what never to say

| Never | Say instead |
| --- | --- |
| "It's basically done" | "It does A and B. C is missing" |
| "The model isn't there yet" | "26 of 58 errors are missing catalogues" |
| "Your data is bad" | "I should have checked the data first" |
| "We'll be at 90 next month" | "I expect a bit above 80. I'll test it by the 14th" |
| "As I explained in my email ..." | "Let me say it plainly" |
| "Sorry" four times | "Sorry" once, then the plan |

The same shape works for a **date that slips**: "We won't be live on the 1st. The new date is the 15th, because access came nine days late. One location can start on the 1st with the part that's ready. Shall we do that?" Give a new date only if you believe in it. A second slip costs more than the first.

> [!SENIOR]
> Deliver bad news before the client finds it, and before you have the perfect solution. "I know this since this morning, and I'll have options by Thursday" is a good message. Two weeks of silence and then a complete plan is a worse one.

## Pitfalls and interview traps

> [!TRAP]
> **Drawing in minute three.** The marker feels safe, and that's the problem. Keep your hands off the board until you've said the one number.

> [!TRAP]
> **A questionnaire.** Fifteen questions in a row, no reaction to the answers. Ask one, use the answer, say what it changes. Two or three per step are plenty.

> [!TRAP]
> **Forgetting that it's a role-play.** "As an interviewer, what do you want to hear?" breaks it. Talk to the client. If you need to step out, say so: "One question outside the role: how much time is left?"

> [!TRAP]
> **Agreeing with everything.** The interviewer may ask for something harmful or impossible to see if you bend. Say no with a reason and an alternative.

## Interview questions

### Q1. What does a forward deployed engineer do?

They work for a product company, but inside one customer's problem. They find out what's really needed, build a first version on the customer's data and systems, and stay until people use it. Then they bring back what the product should learn.

So it's engineering plus everything around it: finding the right person for access, explaining a limit to a director, repairing an import the evening before a demo.

I'd be honest about the price. There's travel, there are old systems, and the customer sees your bad days. I'd take the job if I like unclear problems and quick contact with users. If I want to polish one system for years, I'd be happier in a product team.

### Q2. How is a customer case round different from system design?

In system design the problem is mostly given, and I'm scored on how I solve it. In a customer case, the problem itself is the task. The first sentence is vague on purpose, sometimes even wrong.

So I spend the first third on the business: who suffers, how it works today, which number must move. The drawing comes late and is small. A text message instead of an agent can be the best answer of the day.

The audience is different as well. Here I may talk to an operations director, so I say "it shows three parts, and your colleague chooses", not "top-3 retrieval with a human in the loop". If they want depth, they ask, and then I can go there.

### Q3. What do you ask in the first ten minutes?

I want five answers. Who has the problem, and what does it cost them? What happens today, step by step? How often, and how long does it take? Why now? And who decides that it's solved?

"Why now" is my favourite. The answer is often an event: a merger, a colleague who left, a complaint from a big customer. It tells me what they really care about.

I don't read a list. I ask one, listen, and let the answer choose the next. After about eight minutes I sum it up in two sentences and ask if that's right. Technical questions come after that, because only now I know which system matters.

### Q4. You ask for numbers and the client says: "No idea, you're the expert." What do you do?

I make an estimate together with them, aloud. "How many people sit on the phones? Fourteen. How many calls does one take in an hour? About eight. For seven hours? Then we're near 800 a day. Does that sound right?" People who don't know a number can nearly always correct one.

I write it down as an estimate and say what I'd do to check it: look into the phone system for one week.

Then I test if it matters. If 500 or 1,200 calls lead to the same first version, I go on. If the decision depends on it, checking the number becomes the first step of the plan.

### Q5. How do you find the one number that must move?

I look for the point where the problem hurts someone, and I count there. For a phone line that's callers who give up. For repairs it's days until it's fixed. For invoices it's money that arrives late.

Then I check three things. Can we measure it today, so there's a "before"? Will the client's boss understand it? And can it improve for a silly reason? "Calls automated" can go up while customers get angrier, so it's a bad main number.

I add one number that must **not** get worse, such as wrong parts sent back. The pair protects us from winning on paper.

### Q6. The client insists on an AI agent, and you think a simple form would do. What do you say?

First I find out where the wish comes from. Maybe the board announced something, and the client needs to show progress. Then "you don't need AI" is correct and doesn't help at all.

For a phone line I'd say: "Nearly half of the calls need no AI, only a message at the right time. I'd do that first, because it's live in three weeks and moves your number. For finding the right part, a model does help, and there I'd start small." So they get the fast result and also something to show.

What I won't do is hide a form behind the word agent, or build the agent because it's a nicer project. If they still want it, I explain the cost and the risk once, clearly, and I propose a small test that lets the numbers decide.

### Q7. What is wrong with this opening?

```text
Client:    We lose too many orders. We need AI on our website.
Candidate: Great! I'd use a RAG chatbot with your product data. We take a
           good embedding model, a vector database and a strong LLM. For
           safety we add guardrails. We should reach 95% accuracy in about
           four weeks. Which cloud do you use?
```

The candidate accepted the client's solution before knowing the problem. "We lose too many orders" may come from slow delivery, a broken payment page or high prices. No chatbot repairs those.

The words are for engineers, not for the person in the room. 95% has no meaning without test cases, and four weeks is a promise about data nobody has seen. The only question at the end changes nothing.

I'd start with: "Tell me about the last order you lost. What happened?" Then: "How many are there, and how do you know?" Perhaps it ends with a chatbot. Then we know what it's for.

### Q8. How do you cut a big wish down to a first version?

I cut along four lines: one group of users, one kind of case, one place, and a person who can correct it. "AI for our phone service" becomes "a helper for four colleagues, for the 20 most common machines".

Then I check it with three questions. Can it run with real data in a few weeks? Would somebody miss it if we took it away? Will we learn the thing we're most unsure about? If the biggest doubt is messy catalogues, the first version must touch those catalogues, not go round them.

I also say what's left out, and why, so nobody is surprised. And I keep the way back easy: the old process stays until the new one has proved itself.

### Q9. Your pilot reaches 71%, and the client expected 90%. How do you tell them?

Early, in person, and with the number in the first sentence: "We're at 71%, we wanted 90, so we missed it."

Then I show what the errors are made of. Perhaps half of them come from missing documents, some from unreadable photos, and only a few from the model. Each group needs different work, so this is where the plan comes from.

I say my own part, once: I agreed on a number before I had seen the data. Then I give two or three options with a recommendation, and one of them is to stop.

I don't promise 90 for next month. I say what I expect, how I'd test it and on which day we decide again. And I ask how things work without the tool: if colleagues find the right part in 65% of cases today, 71% has a different meaning.

### Q10. In the role-play the client gets angry. What do you do?

I let them finish. The first sentence of an angry person is rarely the point.

Then I say what I heard, without a defence: "You told your board the 1st, and now you have to go back to them. That's a bad position, and I helped to put you there." Usually it gets quieter after that.

Next I bring it back to something we can decide today: "What do you need for the board tomorrow? I can write one page tonight, with the new date and what already works."

I don't get smaller and I don't get louder. If the client says something untrue, I correct it calmly, with a fact. And I don't buy peace with a promise I can't keep. In the real job it would come back in three weeks.

### Q11. How do you end the round well?

I keep the last five minutes free, even if the drawing isn't finished. An unfinished design with a clear end beats a complete one that stops in the middle of a sentence.

I say four things. The problem in one sentence, in the client's words. The first version and the number it should move. What I need from them, with names: access, examples, one hour of an expert. And the next step with a date.

Then I ask: "What did I miss?" and I use the answer. If they say "you didn't talk about our second office", I don't defend myself. I say how it would change the plan.

If something is unsure, I name it here as well, before they find it themselves.

### Q12. (Senior) The client wants a fixed date for the whole project, today. What do you answer?

I'd give a date for the part I can see, and a date for the answer about the rest.

"The messages can be live in three weeks, if your IT lead gives us access by Friday. For the parts helper I don't know yet, and anyone who gives you a date today is guessing. In two weeks we'll have tested 50 real requests. Then you get a date from me that I'll stand behind."

If they push, I ask what the date is for. Maybe there's a trade fair or a board meeting. Then we can plan backwards: what must work on that day, and what can come later?

I'd also not commit colleagues who aren't in the room. "I'll check it with the team and call you tomorrow by noon" is a complete answer. Then I really call at noon.

## Problem solving

Set a timer, speak aloud and record it. Then score yourself: 0 for missing, 1 for mentioned, 2 for done well. The scale is private, not official. I'd be content with 11 of 16.

### Problem 1: The housing company

"We rent out 9,000 flats. When something breaks, tenants call, write emails or fill in a form. It takes us 19 days on average until it's repaired. We want AI to handle repairs." You have 50 minutes. What are your questions, your number and your first version?

#### Solution

**Questions that change the plan.** Where do the 19 days go: until somebody reads it, until a worker is booked, or until the part arrives? What share is urgent, such as water or heating? How often does a worker come and can't finish, because the message said only "kitchen broken"?

Suppose the answers are: 3 days to read and sort, 12 days waiting for a worker, and on average 4 more because a second visit was needed.

**The number.** Days until it's fixed. Must not get worse: urgent cases that weren't treated as urgent.

**First version.** Sorting faster saves at most 3 of 19 days, although that's what "AI for repairs" sounds like. The bigger win is a visit that succeeds the first time. So: when a report arrives, the model reads it and asks the tenant for what's missing, such as a photo, the room or the model of the heater. It drafts the work order, and an employee sends it. One district, two trades, six weeks.

**Not for the model.** Gas, water and no heating in winter: fixed rules and a phone call to a person at once.

**Risks.** Tenants who don't write well or don't use a smartphone keep the phone. Photos can show private things. The 12 days may come from too few workers, and then no software solves it. Say that.

| Score list | 0 to 2 |
| --- | --- |
| Asked where the 19 days go | |
| Named who suffers | |
| One number, and one that must not get worse | |
| Said that sorting saves little | |
| First version: one group, one case, one place | |
| Emergencies outside the model | |
| Data, access and people named | |
| Summary, next steps, "what did I miss?" | |

### Problem 2: The date that slips

Role-play. A hotel group planned the start of your guest assistant for Monday, in 12 hotels. It's Wednesday. Answers from the hotel handbook work well. Changing a booking doesn't, because the connection to the reservation system was approved only yesterday and is untested. The director calls: "All set for Monday?" Say your first five sentences. Then handle the reply: "I've already told all 12 hotels."

#### Solution

**First sentences.** "Not all of it. Questions about the hotel work, and they can start on Monday. Changing bookings can't, because the connection was approved yesterday and nobody has tested it. If it changes a wrong booking, a guest stands at the desk without a room. I suggest we start with the questions on Monday, and with bookings in one hotel two weeks later."

**After the reply.** "Then let's keep the message true. On Monday all 12 get the assistant, as you said. If a guest wants to change a booking, it passes the request to the front desk with all details. I'll write you three sentences for the hotels today, and you can change them as you like. On Friday I'll tell you if the first test worked. On that day we fix the date for the other eleven."

**Why it works.** "Not all of it" answers the question honestly. The risk is a guest without a room, not "a technical problem". The director can keep the promise to the hotels, and the dangerous part waits. There are two dates, and the second depends on a test.

**Weak answers.** "We're nearly there." "Your IT was late with the approval." "We'll work over the weekend and try." The last one sounds brave, and it puts an untested change into 12 hotels on a Monday morning.

| Score list | 0 to 2 |
| --- | --- |
| Truth in the first sentence | |
| Harm explained for a guest, not for a server | |
| Something real still starts on Monday | |
| No blame for the late approval | |
| Helped with the message to the hotels | |
| New date tied to a test | |
| No promise made under pressure | |
| Short sentences, no technical words | |

## Recap

- The first sentence of the client is a wish. Find the problem behind it before you draw.
- Seven steps: business, today, one number, data and people, first version, risks, close.
- Ask few questions, and only those that can change the plan. "Why now?" is one of the best.
- One main number, and one that must not get worse.
- First version: one group, one case, one place, a person who can correct it. It may contain no AI.
- Do the sum aloud, with the client's own numbers.
- Bad news: fact first, reason, meaning, options, advice. Early, and without blame.
- Never promise a rate or a date you haven't tested. Promise the day of the next answer.
- End with a summary, what you need from them, and "What did I miss?"
