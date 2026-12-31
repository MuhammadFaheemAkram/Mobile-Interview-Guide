---
title: Behavioural Questions with STAR
summary: "How a mobile or backend engineer finds true operations stories in Git, chat and release notes, and 14 behavioural questions of DevOps and SRE rounds with invented sample answers to adapt."
level: senior
tags: [devops, behavioural, star, communication, career]
checked: 2026-12-27
---

## Overview

```text
CV, line 14   Owned releases of a parcel app: 2 a month, 300,000 devices
Question      "Tell me about an outage that you handled."
Answer        "I haven't run servers, so I don't have one."
```

The answer is honest, and it's wrong. Someone who is responsible for 300,000 devices has stopped a rollout, turned off a feature remotely, or explained to support at ten in the evening what customers should do now. That's an outage. It only has another name in the app world.

**Behavioural questions** ask what you did in a real situation. In DevOps and SRE interviews they circle around a few themes: something broke, something was boring and you automated it, two teams didn't agree, a risk was accepted, a night was short. They want to know if they'd like to have you next to them in a bad hour.

They count. On its page for senior software engineers, Amazon says that each interviewer in the final loop asks two or three of them (read in December 2026). Others have a round of their own.

This page shows how to find your own stories in work that never had "DevOps" in its title. Then come 14 questions with samples.

> [!WARNING]
> **Every sample answer on this page is invented.** The people, companies and numbers don't exist. They show structure and tone. Tell only your own true stories: the third follow-up question breaks a borrowed one, and it would be dishonest.

## How it works: STAR for operations

**STAR** means Situation, Task, Action, Result, plus a **lesson**. The topic with the same title in the Python track explains the method and has a template for notes. In an operations story, five details make it believable:

| Part | Add this |
| --- | --- |
| Situation | Who noticed, how, and since when it was broken |
| Task | Your role: leading, repairing, informing |
| Action | What you did **first**, before you knew the cause |
| Result | Minutes, users, and what customers still felt |
| Lesson | What works today without anybody remembering it |

### Weak and strong

Weak:

> "We had a big outage because someone made a mistake in the configuration. I found it quickly and fixed it. After that we were more careful."

Strong (invented):

> "On a Friday evening, support told us that people couldn't open lockers with our app. We had no alert for it, so it had been broken for 50 minutes. I took the lead because I was there. First I turned the new Bluetooth code off with a remote flag, though I wasn't sure that it was the reason. Within ten minutes most lockers opened again.
>
> The cause was a timeout that was too short for older phones. About 1,900 people had stood in front of a closed locker. On Monday we added a number for 'opened at the first try' and an alert on it. What bothers me still is that support knew it before we did."

The strong one has a time, a first safe step, a number of people and an uncomfortable last sentence. It blames nobody.

### What they listen for

- **Order under stress:** users first, cause second.
- **No blame:** "the check was missing", not "he forgot it".
- **Dislike of repeated work:** you did it twice, and then you changed it.
- **Care for the next person:** notes, handover, a quiet night for somebody else.
- **Honest limits:** what you didn't know, and whom you called.

## Find your own stories

### The same work under another name

| In your work | In their words |
| --- | --- |
| Stopped a staged rollout after a crash spike | Canary release and halt |
| Turned a feature off from the server | Mitigation without a deploy |
| Hotfix while the store review took a day | Recovery with a slow way back |
| Build from 30 to 12 minutes | Improving the pipeline |
| Signing keys moved off one laptop | Handling secrets, removing a single person |
| Old app versions still call the old API | Changes that stay compatible |
| Crash that appeared only on one phone model | Finding a fault from signals |
| Retry loop in the app that hurt the server | Overload caused by retries |
| Release checklist turned into a script | Reducing toil |

**Toil** is manual work that repeats and brings nothing lasting. Everybody has it, so everybody has at least one story about removing it.

### Ask your history, not your memory

Memory gives you the two stories that you always tell. Git gives you the forgotten ones. In a repository you know well:

```bash
git log --all --author=dev@example.com --date=short --format='%ad %s' \
  -i -E --grep='revert|hotfix|rollback|timeout|flag|build|cache|migrat'
```

```text
2026-04-08 Cache dependencies, build 31 to 12 minutes
2025-10-14 Turn off chat by remote flag
2025-09-02 Move signing keys out of the build machine
2025-06-20 Hotfix: timeout for label printer call
2025-03-11 Revert "Load map tiles in parallel"
```

Five lines, five possible stories. Each revert has a reason, and each hotfix an evening. Four more places to look:

- the chat channel for releases or problems: search for "rollback", "down", "sorry"
- your calendar: meetings called "urgent" or "sync about ..."
- release notes with only one bug fix
- the crash tool: the largest spike of the last two years

Take notes about what **you** did. Leave customer names, internal figures and code where they are. If you no longer work there, use your memory and your own notes, not the old company's systems.

### From five lines to one story

```mermaid
flowchart TD
  A["Commit: turn off chat by remote flag"] --> B["What did users see? Since when?"]
  B --> C["What did I do first, and why that?"]
  C --> D["What did it cost? Who disagreed?"]
  D --> E["What is different since then?"]
  E --> F{"Can I answer three follow-ups?"}
  F -->|yes| G["Into the story bank"]
  F -->|no| H["Take another commit"]
```

### Six stories for this field

| Story | Fits questions about |
| --- | --- |
| Something broke for users | Outage, pressure, communication |
| You went back although you wanted to go forward | Judgement, risk |
| You automated a boring thing | Toil, initiative |
| A fault between two teams | Debugging, working together |
| A tool or change that people didn't want | Influence, failure |
| Something that only you knew | Handover, team health |

Practice projects can fill gaps, if you call them that: "On my own small server, I deleted the volume on purpose and timed the restore: 40 minutes, and the first try failed." That's a good sentence if it's true. So do it once.

## Pitfalls and interview traps

> [!TRAP]
> **"I have no such story."** Often it means that you're searching for the wrong word. Ask for ten seconds, think of releases, and then say: "Not with servers. The closest is a bad app release. May I take that?"

> [!TRAP]
> **Selling practice as production.** "I run Kubernetes in production" about three containers at home ends with the first question about traffic. "At home, to learn it" is fine.

> [!TRAP]
> **Blame in a friendly form.** "The junior didn't know better" is still blame. Say what the system allowed, and what you changed so that it can't happen to anybody.

> [!TRAP]
> **All technology, no people.** If your outage story has six tools and nobody who waited for an answer, you've left out half of the job.

> [!TRAP]
> **Proud of no sleep.** "I worked for 30 hours" sounds like a team without a plan. Say when you handed over, or that you should have.

> [!SENIOR]
> Choose stories where the effect lasts without you: the alert, the limit, the page that others use. "They still use it, and I've been in another team for a year" is one of the strongest results that you can give.

## Interview questions

Each answer says first what they want to find out. Then comes an invented sample, and at the end how to adapt it.

### Q1. Why do you want to move from app or backend work to DevOps?

**They want:** a reason that comes from your work, and signs that you know the boring parts too.

**Sample (invented):** "In my last team, we finished features in three days, and then they waited eleven days to reach users. I was the one who got annoyed enough to look into it. I moved the build to clean machines and automated the store upload, and the eleven days became four. Nobody had asked me, and it was the most useful thing I did that year.

Since then I've been drawn to that part: how software gets to people and keeps running. I set up my own small services with containers and alerts, to feel the other side.

I know that it isn't only building. It's upgrades, permissions and being woken. I've had a taste of that with app releases, and I like the calm work that makes such nights rare."

**Adapt it:** name one moment that really happened. Leave out salary and "DevOps is the future".

### Q2. Tell me about an outage that you handled.

**They want:** order, communication, and a change that lasted.

**Sample (invented):** "Our app for school meals couldn't load the menu on Android phones one morning. A parent wrote it in a review. I was the mobile lead, and the backend colleague was on a plane.

I opened a call, asked support how many people had written, and put a message into the app through our remote settings: 'Orders from yesterday are safe.' That took away most of the fear.

Then I compared times. It had begun at 06:00, and at 06:00 a job renewed the certificate of the menu server. The new one lacked a part of the chain. Browsers and iPhones accepted it, our Android app didn't. I called the hosting partner, and they installed the complete one. In total, 95 minutes.

Afterwards we added a check from outside that connects as strictly as an Android phone does. I also wrote down whom to call when somebody is on a plane."

**Adapt it:** say how you noticed, what you did first, and one thing that you'd do faster today.

### Q3. Tell me about a time when you rolled something back although you wanted to fix it.

**They want:** discipline. Every engineer believes that the fix is five minutes away.

**Sample (invented):** "We released a new search for a library app to 5% of the users. After two hours, the crash rate of that group was four times higher. I had the cause within minutes: a missing check for books without an author. The fix was one line.

I wanted to send it at once. But the review by the store could take a day, and I'd been sure of the first version too. So I stopped the rollout and turned the new search off with its flag. That took three minutes.

The next morning we looked at it calmly and found a second case that my one line didn't cover: authors without a first name. Both went into the next version.

We lost two days. My rule since then is simple: first go back, then be clever."

**Adapt it:** the second bug is what makes such a story good. If yours didn't have one, say honestly that the quick fix would have worked, and why you'd still go back.

### Q4. Tell me about something boring that you automated.

**They want:** that repeated work bothers you, and that you know when automation pays.

**Sample (invented):** "Each release of our delivery app needed a list of changes for three groups: support, testers, the store. Every second Thursday, one of us spent about two hours on it, and something was always missing.

I didn't start with a big tool. First I counted for a month what we really did. Half of the time went into asking people what their change meant. So the first step wasn't a script. It was one more line in the pull request form: 'What does the user notice?'

Then I wrote a small script that collects these lines and makes three drafts. It took me a day and a half. The two hours became 15 minutes, because a person still reads it.

I kept the reading on purpose. Once, a line said 'fix for the thing with Anna', and that shouldn't go to customers."

**Adapt it:** give time before, time after, and what you did **not** automate.

### Q5. Tell me about a problem where each team said that it's the other team's fault.

**They want:** facts instead of a fight, and somebody who takes the problem although it isn't theirs.

**Sample (invented):** "Drivers reported that photos of parcels didn't upload in the evening. The backend team saw no errors. We in the app team saw timeouts. For two weeks each side was right.

I suggested that nobody argues about the cause until we have one single upload from both sides. I added an id to each upload that the server logged too. The next evening we had it: the request left the phone and never arrived at the server.

So it was between us. The office of the depot had a new proxy that stopped requests above 5 MB. Neither team had known about it. The network colleague changed it in ten minutes.

I kept the id in every request. It has answered the question 'yours or ours?' many times since then, in about a minute."

**Adapt it:** end with the thing that makes the next argument shorter.

### Q6. Tell me about an alert, report or dashboard that nobody looked at.

**They want:** a feeling for noise, and the courage to delete.

**Sample (invented):** "Our crash tool sent an e-mail for each new type of crash. Forty people got them, about 30 a day. I asked in a meeting who reads them. Nobody did, me included.

I looked at the last three months. Out of about 2,700 mails, eleven had led to work. All eleven were crashes that hit more than 1 in 1,000 sessions.

So I turned the mails off and made one rule: above that number, one message goes to the person who is on duty that week. The others are in a list that we read on Mondays.

Two colleagues were worried, and I took that seriously. We agreed to compare after six weeks what we'd have missed. It was one case, on a tablet with 40 users. We lived with that.

Since then I ask of each alert: who does what when it comes?"

**Adapt it:** show how you handled the fear of missing something.

### Q7. Tell me about a time when you had to act without knowing enough.

**They want:** a safe first step, a time limit, and openness about being unsure.

**Sample (invented):** "On a Saturday, some users of our clinic app saw an empty list of appointments. I couldn't tell if the data was gone or only not shown. The person who knew the database didn't answer.

I decided by asking what would be worst. If people see an empty list, they book again, and we get double appointments. So I turned off booking in the app and showed the phone number of the clinic. I told the clinic at once, and said that I wasn't sure about the cause.

Then I gave myself 30 minutes before I'd call the head of the department. After 20, I found that the data was complete, and that a filter had the wrong time zone.

Booking was off for 70 minutes. It would have been possible to keep it on. With what I knew then, I'd do the same again."

**Adapt it:** say what you knew, what you didn't, and why your step was easy to take back.

### Q8. Tell me about a tool or process that you introduced and nobody used.

**They want:** a real failure, and that you didn't blame the users.

**Sample (invented):** "I built a command that created a complete test environment for a pull request. I was proud of it. After two months, three people had used it, and one of them was me.

At first I sent reminders. Then I sat next to two colleagues for an afternoon and watched them work. The environment took nine minutes to start. For most changes they needed only an app with fixed test data, and that took one minute.

I'd solved the problem that I found interesting. So I removed most of it. What stayed is a button in the pull request that makes a build with test data. It's less impressive, and about half of the pull requests use it.

I should have watched them before I wrote the first line. Today I look for two people who want it before I build anything for forty."

**Adapt it:** pick a real failure and give the number that showed it.

### Q9. Tell me about a time when you stopped or changed something because it wasn't secure.

**They want:** that you act, explain it well, and offer a way that people can use.

**Sample (invented):** "In a code review I saw that our app contained a key for the map service with rights for the whole account. Anybody could take it out of the app. The release was planned for the next day.

I spoke to the colleague first, not in the big channel. We looked together at what the key could do. It could create new keys and see the bills.

I suggested two steps. Before the release, a new key with one right only, limited to our app. That took an hour. And in the next month, the calls would go through our server. We kept the date.

The old key was in versions that people already had. So we couldn't just delete it. We watched which versions still used it, asked people to update, and switched it off after six weeks.

I also added a scan for keys to the pipeline. In the first week it found one of mine."

**Adapt it:** describe the danger in general words. Never give details about a hole that may still be open.

### Q10. Tell me about something that only you knew how to do.

**They want:** that you see yourself as a risk, and do something about it.

**Sample (invented):** "For two years, I was the only one who could publish our app. The keys were on my laptop, and the steps were in my head. I found it practical. Then I lay in bed with a fever of 39 in the week of a planned release, and a colleague had to call me for each step.

When I was back, I didn't write a long document. I let the colleague do the next release while I sat next to them with my hands off the keyboard. Each time they had to ask, we wrote a line. There were 23 questions.

After that we moved the keys to the build system and turned most of the 23 lines into steps of the pipeline. The third release was done by someone who had never seen it before. I was on holiday, on purpose.

I had confused being needed with being useful."

**Adapt it:** nearly every mobile engineer has this story, because of signing keys. Tell how others could do it afterwards.

### Q11. Tell me about a migration or upgrade that took much longer than planned.

**They want:** realism, early warning, and how you brought it to an end.

**Sample (invented):** "We wanted to move our app from one push service to another. I estimated five weeks. It took five months.

I had planned for our code, and that part was done in week four. What I hadn't seen were the old versions. A third of our users didn't update for months, and they were still registered with the old service. So we had to send through both.

I told the product manager in week five, with a graph of the versions in use and two options: cut off old versions in week eight, or pay for both services until the share was below 3%. We chose the second for the medical reminders and the first for advertising.

To make sure that it ended, I put the graph into our weekly meeting. We switched the old one off with 2.6% left.

Today my first question for each migration is: who doesn't move by themselves?"

**Adapt it:** say what your estimate had missed, in one sentence.

### Q12. Tell me about a time when you followed a decision that you didn't agree with.

**They want:** that you argue before, and carry it after.

**Sample (invented):** "Our head of technology wanted releases every week and no longer every month. I was against it. We tested by hand for three days each time, and I thought we'd drown.

I said so in the meeting and brought the numbers. The answer was: 'Then the three days are what we have to change.' I wasn't convinced, but it was a clear decision.

So I made the plan for it. We listed the 140 manual tests and asked of each one when it had last found something. For 80 of them the answer was 'never'. We automated 35 and kept 25 by hand, spread over the week.

The first two months were hard. After that, our hotfixes went down, because each release was smaller. I'd been wrong, and I said that in the same round in which I had argued against it.

I still speak up. But now I also ask what would have to be true for the other idea to work."

**Adapt it:** the decision may also have turned out badly. Then show that you worked for it honestly.

### Q13. How do you deal with being on call and being woken at night?

**They want:** a realistic picture. They ask this to protect the team and also you.

**Sample (invented):** "I've had release duty for an app, with some calls in the evening, but no rota with regular nights. So I can only tell you how I'd approach it.

I'd prepare: read the runbooks, try the access beforehand, know whom I can call. At night, I follow the page and don't try to be brilliant. I take the safe step, write down what I did, and look for the cause in daylight. If I'm stuck after a fixed time, I call the second person and don't feel bad about it.

What I need from the team is that the pages are real, that there's a second person, and that I can start later after a bad night. And that we get time to remove the cause.

May I ask how many pages you had last month, and how many of them needed a person?"

**Adapt it:** say what's true for you, including limits such as small children. It's better to discuss it now than in the third month.

### Q14. Do you have any questions about our work here?

**They want:** to see what matters to you. For infrastructure roles, your questions show experience.

**Good questions:**

- "How does a change of one line get to production, and how long does it take?"
- "When did you last restore a backup, and what did you learn?"
- "How many pages did the team have last week? What happened after the last one?"
- "What do you run yourselves that you'd rather buy?"
- "Which part of the system do people avoid touching?"
- "Who decides when reliability and a new feature need the same week?"
- "What should be different after my first half year?"

Pick three, and listen for what isn't said. If nobody knows when the last restore was, you've found your first task. If on-call has twelve pages a night and the answer is "you get used to it", you have learned something too.

**Adapt it:** ask one question about something that they told you in the interview. It shows that you listened.

## Problem solving

### Problem 1: Turn a commit into an answer

A backend engineer finds these three lines in the history. The interview question is: "Tell me about a time when you improved reliability."

```text
2026-02-03 Limit retries in the invoice client to 2, add random pause
2026-02-02 Revert "Retry failed invoices up to 10 times"
2026-01-28 Retry failed invoices up to 10 times
```

Which story is hidden here? Write down the five notes: situation, task, action, result, lesson. What's missing and must come from memory?

#### Solution

The lines tell a story about good intentions. On 28 January, the client got ten tries for failed invoices. Five days later, somebody took this back, and one day after that came a careful version. Something happened on 2 February.

**Notes:**

- **Situation:** the tax service was slow on the first working day of the month. Our client tried each invoice up to ten times and made it worse, until nothing went through.
- **Task:** it was my change, and I was on duty.
- **Action:** revert first, on the same day. The next day two tries with a random pause, and the rest waits in a queue.
- **Result:** needs a number.
- **Lesson:** a retry is extra load at the worst moment. Ask what happens when **all** clients do it.

**From memory:** who noticed it, how long it lasted, how many invoices were late, what the other team said, how you tested the new version. The situation above is only a guess from three lines. If it was different, the true version is the one to tell.

The strong first sentence is: "I made a service less reliable by trying to make it more reliable." Many people in the room have done that once.

### Problem 2: Repair a hero story

"Production was down on Christmas Eve. Nobody reached the others, so I logged in from my parents' house and worked until four in the morning. I found a full disk, deleted old files and saved the business. My boss was very thankful." What will an experienced interviewer think, and how would you tell it?

#### Solution

They'll think: no alert at 80%, no rota, one person with all the rights, files deleted at night without a second pair of eyes. The story shows weaknesses, and the speaker doesn't seem to notice them.

The facts can stay. What changes is the view:

> "On Christmas Eve our order system stopped. There was no rota, so it was luck that I saw a customer's message. The disk was full. I moved the old exports to another disk and didn't delete them, because I was alone and tired. After 40 minutes orders worked again, and I told the two people who had written to us.
>
> The cause took longer, and that's where I made a mistake: I kept searching until four in the morning. That could have waited.
>
> In January I proposed three things: an alert that warns days before a disk is full, exports with an end date, and a small rota with a paid day off. It took two talks to get the last one. The next Christmas was quiet, and it wasn't my turn."

Tell it like this only if it was like this. If you did delete the files, say so, and say what you'd do today. The honest mistake is worth more than the thanks of the boss.

## Recap

- "I have no outage story" usually means that you call it something else: a stopped rollout, a flag, a hotfix.
- Search your Git history for reverts, hotfixes, flags and build changes. Then ask what users saw.
- In an operations story: who noticed, what you did first, how long, how many people, what works alone today.
- Go back first, and search the cause later. Say it even if it cost you two days.
- Use "I" for your actions and no names for mistakes. The check was missing, not the person.
- Say what was practice and what was production.
- A failed tool or a wrong estimate makes a good story, if you give the number that showed it.
- Hero stories show a missing rota. Tell what changed in January.
- Ask about pages, restores and the way of one line to production.
- All samples here are invented. Only your own story survives the third question.
