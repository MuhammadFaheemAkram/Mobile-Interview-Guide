---
title: Behavioural Questions with STAR
summary: "The STAR method, a story bank template, 15 common questions with sample answers to adapt, the career-change question and good questions to ask back."
level: senior
tags: [behavioural, star, communication, career, leadership]
checked: 2026-12-23
---

## Overview

A **behavioural question** asks about something you did: "Tell me about a time when you disagreed with your team." The idea is simple. What you did before is the best sign of what you will do next.

At senior level this round often decides the level and the offer. Two people with equal technical results are separated here.

Most engineers do worse than they should, for one reason: they search for a story while they speak. The answer becomes long, "we" is everywhere, and the result is missing. The cure is preparation. You need about eight true stories, short and well built.

> [!WARNING]
> **Every sample answer on this page is invented.** The people, projects and numbers don't exist. Use them to hear the structure and the tone, then put in your own true story. Interviewers ask three or four follow-up questions, and a borrowed story breaks at the second one. It is also simply dishonest.

## How it works: STAR and a lesson

**STAR** means Situation, Task, Action, Result. For senior roles, add a **lesson** at the end.

| Part | What you say | Time |
| --- | --- | --- |
| Situation | Where, who, why it mattered | 15 s |
| Task | What **you** were responsible for | 10 s |
| Action | Three or four steps, each with its reason | 60 s |
| Result | What changed, with a number if you have one | 20 s |
| Lesson | What you do differently since then | 15 s |

That is two minutes. Then stop. The interviewer will ask about the part that interests them.

### One story, two versions

Here is the same invented story twice. First the weak version:

> "We had many problems with the app crashing. It was very stressful, and the management was unhappy. So we worked hard and fixed a lot of bugs, and in the end it was much better."

There is no person, no decision and no number in it. Now the strong version:

> "Our delivery app crashed for about 1 in 50 sessions after a redesign. I led the mobile team of four, and it was my job to get it stable before a holiday campaign, five weeks away.
>
> I grouped the crashes by cause. Two causes made up most of them. So I stopped new features for one week and put two people on each cause. I explained the pause to the product manager with the number of lost orders.
>
> After three weeks we were at 1 in 400 sessions, and the campaign ran without an incident. Since then, a release stops automatically if the crash rate goes up. I should have built that before the redesign, not after."

It has a role, a choice, a cost, a number and an honest last sentence.

### What they listen for

- **Ownership:** you did something that nobody told you to do.
- **Judgement:** you knew there was another option, and say why you didn't take it.
- **Respect:** the other person in the story is not stupid.
- **Learning:** something changed in how you work.
- **Level:** the problem was as big as the job you want.

> [!TIP]
> **Coming from Swift, Kotlin or Dart:** mobile stories are fully valid in a backend interview. Pick the ones about contracts, releases, incidents and people. Explain one mobile word if you use it: "a staged rollout means that only some users get the new version".

## Build your story bank

### Eight stories to prepare

| Story | Questions it answers |
| --- | --- |
| Hard technical problem | Proudest work, complexity, deep dive |
| Mistake of your own | Failure, feedback, learning |
| Disagreement | Conflict, influence |
| Project with unclear goals | Ambiguity, initiative |
| Tight deadline | Priorities, saying no |
| Person you helped | Mentoring, leadership |
| Work across teams | Communication, influence |
| Learning something new fast | Career change, motivation |

One story often fits three questions. Change the beginning and the lesson, not the facts.

### The template

Copy this for each story and fill it with short notes. Don't write full sentences, or you will sound like you are reading:

```text
Title:      (three words, so you can find it under stress)
When:       year, company size, your role
Situation:  what was going on, why it mattered
My part:    what was my job, not the team's
Options:    what else could we have done?
Actions:    1.  2.  3.   (each with "because")
Result:     number, and how it was measured
Lesson:     what I do differently now
Follow-ups: who disagreed? what did it cost? what failed?
```

The follow-up line is the most valuable one. If you can't answer "who disagreed?", you don't know the story well enough yet.

### From question to answer

```mermaid
flowchart TD
  A["Hear the question"] --> B["Name the theme: conflict, failure, influence"]
  B --> C{"Do I have a story?"}
  C -->|yes| D["Say the headline first"]
  C -->|no| E["Say so, offer the closest one"]
  D --> F["Two minutes, then stop"]
  E --> F
```

It is fine to think for ten seconds. Say "let me choose a good example". Silence with a purpose looks calm.

## Pitfalls and interview traps

> [!TRAP]
> **"We" in every sentence.** Use "we" for the situation and "I" for the actions. If a decision was shared, say what your part was.

> [!TRAP]
> **A failure that is a hidden success.** "I care too much about quality" is not a failure. Choose a real mistake with a real cost, own it in one sentence, and spend the time on what changed.

> [!TRAP]
> **"I would..." instead of "I did...".** They asked for a past event. If you have none, say it: "I haven't had that exact case. The closest is...".

> [!TRAP]
> **Speaking badly about people.** If your old manager was the problem, tell the facts and what you did. The interviewer imagines being in your next story.

> [!TRAP]
> **Breaking confidentiality.** Leave out client names, secret products and internal numbers. "A large retail client" and "about a third fewer errors" are enough.

## Interview questions

Each answer starts with what the interviewer wants to find out. The sample is invented, and the last line tells you how to adapt it.

### Q1. Tell me about yourself.

**They want:** a clear direction, not your whole CV. Take 60 to 90 seconds: now, before, next.

**Sample (invented):** "I'm a mobile lead with a team of five, working on an app for booking sports courts. My main work is the architecture, the releases and helping two younger engineers grow. Before that, I built apps for clients, mostly in retail.

In the last year I moved closer to the server. I kept meeting problems that we could only solve in the API, so I learned Python and built and deployed a few practice services. Now I'm looking for a role where I own features on both sides. That is why this position caught my eye: your team works from the database to the app."

**Adapt it:** the last sentence must name something real about **this** company.

### Q2. Why do you want to move from mobile leadership to backend or full stack?

**They want:** a pull towards something, not an escape. They also check that you know what you give up.

**Sample (invented):** "For me it isn't leaving mobile, it's following the problem. In my last project, the slow screen wasn't slow because of the app. The API sent forty small responses. I could describe the fix, but I couldn't build it, and that bothered me.

So I started with Python and FastAPI, first in the evenings, and then I deployed small services myself. I like that one decision there helps all clients at once.

I know what I give up. I'll be slower at first, and I'll ask basic questions in some areas. What I bring from day one is design, testing, release discipline and work with people."

**Adapt it:** use the real moment when you became curious. Avoid "mobile is dying" and "backend pays more".

### Q3. Would you accept a role without a lead title?

**They want:** to know if you will be unhappy, or give orders in an area you are still learning.

**Sample answer:** "Yes, if I can grow into more. I'd like to earn trust in this stack before I lead others in it. I don't need the title to help: I can review, write things down, and support younger people from the first week.

What matters to me is the path. How do you decide here when someone is ready for more scope?"

**Adapt it:** decide before the interview what you truly accept, including the salary. Saying yes and regretting it after half a year is bad for both sides. If it is a no, say it kindly and say what you are looking for.

### Q4. Tell me about the hardest technical problem you solved.

**They want:** your way of thinking, in depth. Expect ten minutes of follow-up questions.

**Sample (invented):** "In a note-taking app, some users lost text when they used two devices. It happened to about one user in a thousand, and nobody could reproduce it. I owned the sync part.

I didn't guess. I added a small log of sync events with versions, for users who agreed to it. After a week I saw the pattern: the phone was offline, the tablet saved, and then the phone overwrote everything, because the server kept the last write.

There were two options: merge the texts, or refuse the old version. I chose to refuse and to show both versions, because a wrong automatic merge would lose text again. The server compared a version number on each save.

The reports stopped within two releases. I learned to ask 'what if two clients write?' at the start of every design."

**Adapt it:** pick a story you can draw. It should have a wrong first idea, a measurement and a trade-off.

### Q5. Tell me about a mistake that reached production.

**They want:** ownership without drama, and proof that you changed something.

**Sample (invented):** "I changed the format of a date field in a shared library. The tests passed. I didn't ask who else used it. The next morning, invoices of one region had the wrong month, about 300 of them.

It was my change, and I said so in the channel at once. We rolled back in 20 minutes. Then I wrote a script to find the wrong invoices, and a colleague from finance checked the list before we corrected it. I also wrote the text for customer support.

Afterwards I added a contract test between the library and its users, and a list of owners for shared code. What stayed with me is a question I now ask before each change: 'who reads this besides me?'"

**Adapt it:** say "my change", not "a change was made". Give the real cost, then spend more than half the time on what followed.

### Q6. Tell me about a disagreement with another engineer.

**They want:** that you can argue about ideas, and support a decision that isn't yours.

**Sample (invented):** "A senior colleague wanted to split our API into four services. I thought we were too small for that: five engineers and one database. The discussion in the chat became sharp.

I asked for a call and let my colleague explain first. The real pain was that our deploys blocked each other. I hadn't understood that. So we wrote both options on one page, with the goal at the top: 'deploy without waiting for each other'.

We tried modules with clear borders and faster tests for one month, and agreed on what would prove me wrong. It worked for three parts. The fourth, image processing, became its own service, as my colleague had suggested.

I learned to ask for the pain before I argue about the solution."

**Adapt it:** the best stories end with both people partly right.

### Q7. Tell me about a time you said no to a stakeholder.

**They want:** courage with respect, and a way forward.

**Sample (invented):** "Two weeks before a launch, the sales lead wanted a second payment method, because a big customer had asked for it. I was responsible for the release.

I didn't start with no. I asked what the customer needed on day one. Then I showed the cost: about eight days, and the refund flow would launch without proper tests.

I offered two choices. Launch on time with one method, and add the second three weeks later, with the date in writing for the customer. Or move the launch by two weeks. The sales lead called the customer, and they took the first one.

We delivered the second method on the promised date. Since then I bring at least two options whenever I say no."

**Adapt it:** show the numbers you used. "I protected my team" alone sounds like a wall.

### Q8. Tell me about a project with unclear requirements.

**They want:** that you create clarity, and don't wait for it.

**Sample (invented):** "I was asked to 'make onboarding better'. That was the whole task.

First I looked for facts. I went through the numbers of each step, and saw that a third of new users left at the document upload. I watched five recorded support calls, too. Then I wrote half a page: the problem, a goal, and what we would not touch. The product manager changed two things and agreed.

We built the smallest useful change first: people could skip the upload and do it later. It took one week, and the drop at that step went from about 33% to 15%. Only then did we plan the bigger redesign, and it became much smaller than expected.

I learned that people correct a concrete draft faster than they answer an open question."

**Adapt it:** say what you decided **not** to do. That is the senior part.

### Q9. Tell me about a deadline that was in danger.

**They want:** early warning, priorities, and care for the people.

**Sample (invented):** "We had ten weeks to connect to a new tax service, and the date was fixed by law. In week four I saw that we would need thirteen.

I told my manager the same day, with a list of what the law required and what we had added ourselves. The nice report pages were ours, so they moved to later. I also asked for one engineer who already knew the old system, for two weeks only.

We ran old and new in parallel for the last ten days and compared the results every morning. We went live two days early. Nobody worked on a weekend.

The mistake was mine as well: the first plan had no time for the approval process of the tax office. Now I ask for outside dependencies on the first day."

**Adapt it:** if you missed the date, tell it that way. When you warned, and how you limited the damage, counts more.

### Q10. Tell me about someone you helped to grow.

**They want:** that you can make others stronger, and give credit.

**Sample (invented):** "An engineer in my team wrote very good code but never spoke in design meetings. The manager's feedback was 'be more visible', and that didn't help.

I asked what made it hard. The answer was speed: by the time a thought was ready, the topic had changed. So we changed two things. Designs were sent out a day before the meeting, with written comments. And this engineer led the design of one small feature, with me as the reviewer before the meeting, not in it.

After four months they ran the design of our search feature alone, and two other people asked them for reviews. The early documents helped everyone, so we kept them.

I learned to look at the process before I ask a person to change."

**Adapt it:** describe the person with respect, as if they could hear you.

### Q11. Tell me about a time you influenced a team that didn't report to you.

**They want:** influence through usefulness, not through a title.

**Sample (invented):** "Our app broke three times in one quarter because the API changed without a warning. The backend team was another department.

I could have complained to their manager. Instead I asked to join their planning for half an hour, and showed what a changed field does to people who can't update for weeks. They didn't know how slowly app versions disappear.

Then I offered work, not only a wish. I wrote a check that compared the API description of each pull request with the last release, and it only warned about breaking changes. They ran it for two weeks without blocking anything, and then made it required themselves.

We had no such incident in the next half year. What worked was making the right thing cheap for them."

**Adapt it:** this story suits a mobile to backend move very well, if you have a true one like it.

### Q12. Tell me about hard feedback you received.

**They want:** that you can hear it, check it and change.

**Sample (invented):** "In a yearly review I heard that people found my code reviews discouraging. I was surprised. I thought I was being precise.

I asked for two examples and read my comments again a week later. I had written 25 comments on one small change, all in the same tone, with no difference between a bug and a matter of taste. I would not have enjoyed it either.

I changed three things. Each comment now says if it must be fixed or is only an idea. Style went to the linter. And for more than ten comments, I call the person instead.

Half a year later I asked the same people. Two said they now ask me for reviews on purpose. I also learned that surprise is a signal: I had not asked for feedback for too long."

**Adapt it:** don't defend yourself in the story, not even in a half sentence.

### Q13. Tell me about something you had to learn quickly.

**They want:** your learning method. For a career changer, this may be the most important question.

**Sample (invented):** "Our only backend engineer left, and a small Python service for push messages had no owner. I knew almost no Python then.

I gave myself a week to be safe, not to be good. On day one I only learned how to deploy and roll back. Then I drew the path of one message through the code, and wrote tests for what I saw. I asked an engineer from another team for 30 minutes twice a week, and I brought written questions.

In week three a queue got stuck, and I fixed it, slowly, with the logs. By the end of the quarter I had replaced the part that caused most errors.

My method since then: first learn how to undo, then follow one real request, then change something small."

**Adapt it:** name the method. "I'm a fast learner" is a claim. A method is evidence.

### Q14. Describe a decision you would make differently today.

**They want:** honest reflection on a decision that made sense at the time.

**Sample (invented):** "I introduced a strict layered architecture in a new app: four layers for each feature. I came from a big code base, where it had helped.

But we were three people, and we were still searching for the product. For a simple screen we changed seven files. After two months, new features took longer, and I heard jokes about it before I heard a complaint.

I took it back in steps: two layers as the default, more only where the rules were complex. I also wrote down when to add a layer.

At the time I had good reasons. What I didn't ask was 'how sure are we about the product?'. Now I choose the structure for the next year, not for the company I came from."

**Adapt it:** explain why it looked right **then**. Otherwise it only sounds careless.

### Q15. Do you have any questions for us?

**They want:** real interest. "No, everything is clear" is a missed chance.

I choose three or four, depending on who is in the room, and I ask about things I need for my own decision.

- **To an engineer:** "What happened in your last incident, and what did you change afterwards?" "What slows you down most in a normal week?"
- **To the manager:** "What should the person in this role have achieved after six months?" "How do people here move between mobile and backend work?"
- **To someone from product:** "How do you decide what is not built?"
- **To everyone:** "What would you change here if you could?"

I listen and ask one follow-up question. The answer to the incident question tells more about the culture than a page about values.

> [!SENIOR]
> Use what you heard before. "Earlier, your colleague said that deploys happen once a week. What keeps you from doing it daily?" It shows that you listen, and it starts a talk between colleagues, not an exam.

## Problem solving

### Problem 1: Repair this answer

Question: "Tell me about a conflict." The candidate says:

> "Our backend guys never documented anything, so we were always blocked. We told management many times. Finally they hired somebody better, and then it worked."

What is wrong? Rebuild it with the template.

#### Solution

Problems in it:

- "Never", "always" and "guys" blame a whole group.
- There is no "I". The candidate only complained and waited.
- Somebody else solved it, and nothing was learned.
- The interviewer now wonders how this person will speak about **them**.

A rebuilt outline, again invented:

- **Situation:** the app team lost about two days per feature, because we learned about API changes too late.
- **My part:** I planned the work of the app team.
- **Action:** I asked the backend lead what made documentation hard. The answer was time pressure. I suggested that we agree on an example response **before** both sides start, and I wrote the first two myself.
- **Result:** after two months, waiting time was no longer a topic in our retrospectives.
- **Lesson:** I had seen it as carelessness, but it was missing time. I ask earlier now.

If the true story really ended with "we complained and waited", choose another story.

### Problem 2: Three stories, six questions

You have three true stories ready: a wrong migration that you caused, a colleague you mentored, and a release you stopped one day before the launch. The interviewer asks six questions. Which story fits each one?

1. "Tell me about a failure."
2. "When did you take a risk?"
3. "How do you deal with pressure?"
4. "When did you change somebody's mind?"
5. "What are you proud of?"
6. "How do you keep quality high?"

#### Solution

| Question | Story | Start with |
| --- | --- | --- |
| 1. Failure | Migration | "It was my change" |
| 2. Risk | Stopped release | What you risked by stopping it |
| 3. Pressure | Migration or release | How you decided what to do first |
| 4. Change a mind | Stopped release | The person who wanted to go live |
| 5. Proud | Mentoring | Where the colleague is today |
| 6. Quality | Migration | The check you added afterwards |

In one interview, don't use the same story more than twice. If several people interview you, tell the later ones: "I told your colleague about this one already, I can take another". They compare notes afterwards.

Now do it with your own list. If one story has to answer everything, write two more.

## Recap

- Prepare about eight true stories as short notes, and practise them out loud with a timer.
- STAR plus a lesson, two minutes, then stop and let them ask.
- "We" for the situation, "I" for the actions, and a number you can explain.
- Tell failures plainly: my mistake, its cost, what I changed.
- Be fair to the other people in the story. The best conflicts end with both partly right.
- For the career change: a pull towards the new work, honest gaps, clear strengths you bring.
- Mobile stories are valid. Choose the ones about contracts, incidents, releases and people.
- The samples here are invented. Copy the structure, never the facts.
- Ask questions that help **you** decide.
