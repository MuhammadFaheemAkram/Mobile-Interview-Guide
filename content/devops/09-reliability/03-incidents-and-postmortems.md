---
title: Incidents and Postmortems
summary: "How a calm team handles an outage: who leads, what happens in the first fifteen minutes, why the cause can wait, what to tell customers, and a review that changes something."
level: senior
tags: [reliability, incidents, postmortem, on-call, communication]
checked: 2026-12-27
---

## Overview

Three good engineers, one channel, nine minutes:

```text
14:06  alerts    checkout errors 31%
14:08  A         looking
14:09  B         me too, restarting payment-api
14:10  C         rolled back this morning's config
14:10  A         doubled the database pool, let's see
14:14  alerts    checkout errors 2%
14:15  support   can we tell the customers something?
```

It works again, and nobody knows why. Was it the restart, the rollback or the pool? Which of the three has to stay? Is the bigger pool the next incident? And for nine minutes, support told every caller something else.

Nobody made a technical mistake. What was missing is coordination. An **incident** is any problem that hurts users now and needs more than one person's normal work. Handling it is a skill of its own, and you can learn it like an API.

It has three parts: **get users working again**, **keep everybody informed**, and later, calmly, **learn from it**. The most common error is to start with a fourth thing, the search for the cause.

In interviews this comes as a role play ("errors at 30%, go") or as a question about your last outage. They listen for order: impact first, then a safe action, then the cause. They also listen for how you talk about the person who made the change.

## How it works under the hood

### Declare it early

Say "this is an incident" sooner than feels comfortable. It costs nothing to close one after ten minutes. An hour in which four people each think that somebody else is in charge costs a lot.

Help people with fixed levels, so that nobody has to argue at night:

| Level | What it means | Reaction |
| --- | --- | --- |
| 1 | Most users can't do the main thing, or data is at risk | Everybody needed, now, also at night |
| 2 | An important part is broken, or many users are slow | On-call team now |
| 3 | Small group affected, or there's a way around | Working hours |

Use the number of affected users and the damage, not the technical part. "The database is at 100%" isn't a level. "Nobody can pay" is.

If you're unsure between two, take the higher one. You can lower it later.

### Roles, even with three people

The person who leads doesn't repair. That's the most useful rule here, and it's the hardest to keep.

| Role | Does | Doesn't |
| --- | --- | --- |
| Incident commander | Decides, gives out tasks, keeps the overview | Read logs |
| Operations | Looks and changes the system | Answer questions from outside |
| Communication | Writes updates, protects the others from questions | Guess the cause |

A fourth person can write the timeline. With two people, one repairs, the other does everything else. With one person, you are all of them, so your first task is to call a second one.

The commander isn't the most senior person, but the one who has the role now. A new colleague can lead, and a director in the call follows. When somebody hands over the role, they say it aloud and get a yes: "You have command." "I have command."

### The first fifteen minutes

```mermaid
flowchart TD
  A["Who is affected, how badly, since when?"] --> B["Declare it, take roles"]
  B --> C{"Did something change?"}
  C -->|yes| D["Undo it"]
  C -->|no| E["Limit the damage"]
  D --> F{"Do users see it better?"}
  E --> F
  F -->|no| G["Undo your step, try the next"]
  F -->|yes| H["Watch, tell people, then find the cause"]
```

"Since when" is worth more than any log line. Put that minute next to the list of changes: releases, settings, flags, infrastructure, certificates, a campaign from marketing, a partner's maintenance. Most outages begin with a change, and undoing it is the fastest repair.

### Stop the pain before you know the cause

A doctor stops the bleeding first and asks later how it happened. In our work this is called **mitigation**. These steps work without knowing the cause:

| Step | Good when | Be careful |
| --- | --- | --- |
| Roll back | A release came just before | Did it change data? |
| Turn off a flag | One feature is guilty | Fastest and safest, if it exists |
| Take one zone or server out | Only that one is bad | Can the others carry the load? |
| Refuse part of the traffic | Overload | Decide whom you refuse |
| Add capacity | Real growth in traffic | Useless if the database is the limit |
| Restart | Stuck or full memory | Destroys the evidence |

Three habits make them safe:

1. **Say it before you do it.** "I'm rolling back to 411 now." Then wait for the commander's yes.
2. **One change at a time**, and look at the result for two or three minutes. That's exactly what went wrong in the opening.
3. **If it didn't help, undo it.** Otherwise you repair one problem and collect three new ones.

Before a restart, take one minute for evidence, if users can bear it: a thread dump, the last logs, a screenshot of the graphs, the output of the one query that explains it.

### Tell people, even when you know nothing

Silence makes people call. A short message at fixed times prevents most questions, also when nothing is new.

A good update has four parts: what users notice, what we're doing, what they can do meanwhile, when the next update comes.

```text
Tracking is not available at the moment (since 09:02).
Parcels are still being delivered. We are working on it.
Drivers: please use the paper list. Next update: 09:40.
```

It names no cause, because you might be wrong. It promises no end, for the same reason. It promises the next message, and that's a promise that you can keep.

Inside the company, the text can be more technical, but it keeps the same rhythm: every 15 to 30 minutes for a serious incident.

### The review: how did it make sense?

After the incident comes the **postmortem**: a short document and a meeting within a few days, while people remember.

It's **blameless**. That isn't politeness. If people are punished, they hide details, and without details you can't repair the system. It starts from one assumption: everybody did what looked right to them at that moment. So the question is why it looked right.

| Instead of | Write |
| --- | --- |
| Sam broke the database | The migration took a lock and waited |
| He should have checked | The pipeline doesn't show running queries |
| Be more careful next time | Migrations stop after 2 s without a lock |

"Human error" is where the investigation starts, never the result. If one tired person can stop the shop with one command, the command is the problem.

Don't look for the one root cause. Real outages need several things together, and each of them is a place where you could have stopped it.

### Actions that get done

Most reviews produce ten good ideas, and nothing happens. Better rules:

- Three to five actions, not fifteen.
- Each has **one** person, a date, and lives in the normal backlog, not in the document.
- Prefer what works without people remembering it. A limit in the system beats an automatic check, a check beats a warning, a warning beats a sentence in the wiki.
- Cover three questions: how do we prevent it, how do we notice it sooner, how do we recover faster?

> [!NOTE]
> **Coming from mobile or backend:** you know this from a bad app release. You stop the rollout first and read the crash later. The difference on a server is speed: a rollback reaches everybody in minutes. An app that is already on phones doesn't come back, so there the "mitigation" is a flag or a change on the server.

## In practice

### One incident from start to finish

A delivery company, a parcel service with a Postgres database. The times and people are invented. The database behaves exactly like this, and the output is from a real run.

**09:02.** Release 412 starts. It begins with a small migration: one new column.

**09:04.** The alert says that 91% of the requests for parcels fail with a timeout. The rest comes from a cache. The on-call engineer confirms it from a phone: tracking doesn't load.

**09:06.** The engineer declares level 1, opens a channel and takes command. A second engineer does operations, the support lead does communication.

**09:08.** What changed? Release 412, two minutes before the errors. "Rolling back to 411." "Yes, go."

**09:12.** The rollback is through. Errors are still at 91%. This is the moment when many teams get nervous and start to change everything. The commander asks a simple question instead: "What are the requests waiting for?"

**09:14.** Operations asks the database:

```sql
SELECT pid, application_name AS app, wait_event_type AS waits,
       pg_blocking_pids(pid) AS blocked_by,
       left(query, 38) AS query
FROM pg_stat_activity
WHERE backend_type = 'client backend' AND state <> 'idle'
  AND pid <> pg_backend_pid()
ORDER BY query_start;
```

```text
 pid | app       | waits   | blocked_by | query
-----+-----------+---------+------------+---------------------------
  91 | report    |         | {}         | begin; select count(*) ...
  98 | migration | Lock    | {91}       | alter table parcels add ...
 106 | api       | Lock    | {98}       | select status from parce...
 113 | api       | Lock    | {98}       | select status from parce...
 ...
```

Read it from the bottom. The API waits for process 98. Process 98 is the migration, and it waits for 91, a long report that somebody started at 08:50. The report waits for nothing: it's busy counting.

The `ALTER TABLE` needs the table for itself, for a few milliseconds. The report only reads, but it holds a weak lock, so the migration has to wait. And everybody who comes after a waiting `ALTER` stands in line behind it, even simple reads. The rollback replaced the app. The migration was a separate job and kept waiting.

**09:16.** "I'm cancelling the migration, process 98. It has changed nothing yet." "Yes."

```sql
SELECT pg_cancel_backend(98);
```

**09:17.** The line is gone within a second. Errors fall to zero. The report still runs and doesn't disturb anybody.

**09:19.** Update to customers: tracking works again, we're watching it. **09:45.** Closed. Deployments for this service are stopped until the migration is changed.

### The review of that morning

```text
Impact     09:02 to 09:17. About 9 of 10 tracking requests failed.
           Deliveries were not affected. No data lost.
Noticed    By an alert, 2 minutes after the start.
Worked     Declared after 4 minutes. One change at a time.
Didn't     The rollback cost 6 minutes and couldn't help,
           because the migration runs as its own job.
Luck       The report would have run until about 10:30.
```

What had to come together:

1. A long report ran on the main database.
2. The migration had no limit for waiting.
3. On the test system, no report runs, so the test was green.
4. Nobody could see in the pipeline that the migration was stuck.

And the actions:

| Action | Owner | Until |
| --- | --- | --- |
| Migrations run with `lock_timeout = '2s'` and are repeated | Platform | Friday |
| Reports use the read replica | Data team | In 2 weeks |
| The pipeline shows and alerts on a migration over 60 s | Platform | In 3 weeks |
| Runbook: "requests wait for locks", with the query | On-call | Tomorrow |

The first one alone would have been enough. With it, the same situation looks like this. The line behind the migration lasts two seconds at most, then it moves again:

```text
SET lock_timeout = '2s';
ALTER TABLE parcels ADD COLUMN note text;
ERROR:  canceling statement due to lock timeout
```

The Alembic topic in the Python track shows how to write such migrations. What matters here is the way to it: not one line in the review says that somebody should have been more careful.

## Pitfalls and interview traps

> [!TRAP]
> **"First I look for the root cause."** Users don't care about the cause. In the role play, say how you'd stop the damage, then how you'd find out. The cause can wait until tomorrow, the checkout can't.

> [!TRAP]
> **The strongest engineer leads and repairs at the same time.** After five minutes they're deep in a log file, and nobody decides anything. If you're the one who can fix it, give the lead away.

> [!TRAP]
> **"It's fixed" after the first green minute.** Queues still have to empty, caches are cold, and the change may only have hidden it. Watch it for at least one normal cycle, and say "we're watching" before you say "solved".

> [!TRAP]
> **Average repair time as a goal.** A few long incidents dominate the average, and people start to close early or not declare at all. Look at each serious one, and ask which step took longest: noticing, deciding, or repairing.

## Interview questions

### Q1. You get an alert: 30% of requests fail. What do you do in the first ten minutes?

I confirm the impact from the user's side: what doesn't work, for whom, since when. One minute, not ten.

Then I declare an incident and get a second person. One of us leads and talks, the other works on the system.

The start time is my best clue. I compare it with every change: releases, flags, settings, infrastructure, a partner. If there was a release five minutes before, I roll it back without waiting for proof, provided that it didn't change data in a way the old version can't read.

If nothing changed, I limit the damage. Is it one zone or one server? Take it out. One feature? Turn it off. Too much traffic? Refuse the less important part.

One change at a time, said aloud before, and two minutes to look at the effect. If it doesn't help, I undo it. After ten minutes at the latest, a short message goes out to support and customers. Only when users are fine do I start to look for the real cause.

### Q2. What does an incident commander do?

The commander keeps the overview and makes decisions. They ask what users notice, decide the next step, give each task to one named person, set a time for the next check, and make sure that somebody informs the outside.

They don't read logs and don't type commands. As soon as they do, nobody leads.

It's a role, not a rank. The first person on call has it automatically and can hand it over, aloud and with a confirmation. A more senior person who joins doesn't take over just by talking.

Good commanders say simple things: "What do we know? What do we try next, and what do we do if it doesn't work? Who does it? We look again in five minutes." They also send people away for food and sleep in a long incident.

Even in a team of three I'd use it. The person who doesn't type is the commander.

### Q3. Why fix the symptom before the cause? Isn't that sloppy?

Because users suffer from the symptom. If a rollback brings the checkout back in four minutes, finding the bug first would only make the outage longer.

It isn't sloppy, because the search isn't cancelled, only moved. After the mitigation I have time, a calm head, and the bad version for testing somewhere else.

There are limits. I don't take a step that can make things worse if I guess wrong: switching databases, deleting data, a rollback over a data change. There I need more certainty first.

And I save evidence before I destroy it. A restart can hide a memory leak for ever. So I take a dump or a copy of the output first, if it costs less than a minute.

### Q4. How do you decide how serious an incident is?

By what users can't do, and by what we could lose. Not by which component is red.

I like three levels. One: most users can't do the main thing, or data or money is at risk. Two: an important function is broken or slow for many. Three: a small group, or there's a workaround. Each level has a fixed reaction: who gets woken up, how often we send updates, if a review is required.

The levels need examples from our own product, so that nobody has to think at night: "Payment fails for more than 5% for five minutes is level one."

If it's unclear, I take the higher level and lower it later. Being called for nothing once is cheaper than an hour of delay. And security problems follow their own path, because there we may not want to write everything in an open channel.

### Q5. What do you write to customers during an outage?

Short and honest: what doesn't work, since when, what still works, what they can do now, and when they'll hear from us again.

For example: "Since 09:02, parcel tracking isn't available. Deliveries continue as planned. We're working on it. Next update at 09:40."

I leave out the cause, because the first theory is often wrong, and I leave out a time for the repair. If I say "in 30 minutes" and it takes two hours, nobody believes the next message.

I keep the promised time, even if I can only write "still working on it, no news". Silence is what makes people angry.

At the end, I say that it's solved, and for something big we publish a short report later: what happened, whom it affected, what we change. No excuses, and never "a third party was at fault" as the whole explanation. Customers chose us, not our supplier.

### Q6. What does "blameless" mean? Doesn't it mean that nobody is responsible?

It means that we ask why an action made sense at that moment, instead of asking who is guilty.

The reason is practical. If the person who typed the command fears for their job, they'll tell us half of it. Then we repair the wrong thing, and it happens again to somebody else.

Responsibility stays. The team is responsible for the system, and each action from the review has one name and a date. What we drop is punishment for an honest mistake.

In a meeting it sounds like this: not "why didn't you check?" but "what did you see on the screen, and what did you expect?" Usually we find that the tool showed something misleading, or that production and test look the same.

There are rare cases outside of this, like somebody who acts with bad intent. That's for HR, not for a postmortem.

### Q7. What is wrong with this postmortem?

```text
Root cause: human error. An engineer deleted the wrong table.
Impact:     some users had problems.
Actions:    - Everybody must be more careful in production.
            - Improve monitoring.
            - Remind the team of the rules.
```

It stops where it should begin. "Human error" explains nothing. Why could one person delete a table in production with one command? Did production look like staging in their terminal? Was there a review?

The impact has no numbers: how many users, how long, which data, how much was restored.

There's no timeline, so we can't see how long we needed to notice and to decide.

And none of the actions can be finished. "Be careful" isn't a change. I'd write: normal accounts can't delete tables in production, by Friday, one name. Deletes go through a reviewed script. A restore from backup took three hours, so we practise it and look for a faster way. An alert when the number of rows falls suddenly.

A good test for an action: would it still help if a new colleague, tired and alone, did the same thing next month?

### Q8. How do you choose good actions after an incident?

I look at the timeline and ask three questions. What would have prevented it? What would have shown it sooner? What would have made the repair faster? Often the last two are cheaper and help with other incidents too.

Then I prefer changes that work without memory. A technical limit is best: a lock timeout, a missing permission, a quota. Next comes a check in the pipeline. A page in the wiki is the weakest.

I take at most five. Each one gets one owner, a date and a place in the normal backlog. For the rest I write down that we decided not to do it, and why. That's honest, and it helps when it comes back.

I also check that we don't only add. A new alert or approval for each incident makes the system slower and louder every month. Sometimes the best action is to remove a component.

### Q9. You rolled back the last release, and the errors stay. What now?

First, I check that the rollback really happened: which version answers, on all servers?

If yes, there are three explanations. The release did something that the app's rollback doesn't undo: a migration that still runs, changed data, a changed setting, a full queue, an emptied cache. Or the cause was another change at the same time. Or the system now keeps itself down through retries.

So I stop guessing and ask what the failing requests are waiting for. I take one slow request and follow it: trace, thread dump, active queries with who blocks whom. That usually takes three minutes.

At the same time I widen the list of changes: infrastructure, DNS, certificates, partners, a scheduled job that started then.

I also say it clearly in the channel: "The rollback didn't help. We stay on the old version, so that's one thing less." Then everybody has the same picture. And we don't roll forward in a hurry, since that would add a second change.

### Q10. Two hours into an outage, nobody has an idea, and people are tired. You take over. What do you do?

I stop all changes for five minutes. Then I collect what we know on one page: facts, what we tried and what it did, theories. In a long incident, people often believe things that nobody has checked.

I ask about the changes that were made in these two hours. Everything that didn't help gets undone, one after the other, because the system may now have a second problem of our own making.

Then I divide the work. One group gets users going again with less: read-only mode, half of the features, a second region, an older copy of the data. The other looks for the cause by cutting the path in halves: does the request reach the load balancer, the app, the database?

I bring in fresh eyes, maybe the vendor's support, and I send the first people home for some hours.

And I change the communication. After two hours, customers need something to plan with: "don't expect it before noon, here's the manual way." I tell management the same, with the next decision point and what it depends on.

### Q11. During an incident, a director joins the call and starts to give orders to the engineers. How do you react?

Friendly and at once. Something like: "Good that you're here. I'm leading this one. In one sentence: payments are down since 14:02, we're rolling back, and we'll know in three minutes. What do you need from us?"

Usually they want two things: to know how bad it is, and to help. So I give both. The communication lead gets them their own short updates, and I may ask for something that only they can do: allow a cost, call the partner's boss, talk to a large customer.

If they still give orders, I ask directly: "Do you want to take command? Then I'll hand it over now." Most say no, and then it's clear for everybody.

I'd explain the roles to the leadership in a quiet week and invite them to an exercise.

### Q12. Your team writes good postmortems, but the actions are never done. How do you change that?

I'd look at why. Usually it's not laziness. There are too many, nobody owns them, and they compete with features that a manager asks for each week.

So I reduce first: three to five for each incident, each one worth doing. Then they go into the same backlog as all other work, with one name and a date. A list in a document doesn't exist.

Then I need a rule with the product manager, before the next incident. For example, the top action of every level one incident goes into the next two weeks and isn't up for discussion. Or a fixed part of the time for reliability.

I make it visible: once a month, ten minutes, open actions by age. An old action is either done, or somebody says aloud that we accept the risk.

And I bring the cost: "This happened three times in the quarter, 14 hours of work for five people, and 2,300 failed orders. The fix is four days." That's a business decision that most people make quickly.

### Q13. How do you find out if a company gets better at handling incidents?

Not with one average. Repair times are very uneven, so one long night changes the number for the whole year, and as soon as it's a goal, people stop declaring.

I look at the steps for the serious ones: how long until we noticed, until somebody led, until users were fine again. If we notice from customer calls, alerts are the topic. If it's the decision that takes long, it's roles and practice.

I also look at repeats. The same cause twice means that our reviews don't work. And I look at the number of small incidents that people declare. If it goes up at first, that's a good sign: they trust the process.

Then there are the people: how often is somebody woken up, and do new colleagues dare to lead?

Practice shows the most. Twice a quarter, I let someone invent an outage and play it for 45 minutes. After three rounds you see the difference without any dashboard.

## Problem solving

### Problem 1: Turn the chat into a timeline

Go back to the chat in the Overview. You learn later: the errors began at 14:03, the config of that morning was released at 09:30, and payment-api had been waiting for connections to its database since 14:02. Write what you can say for sure, what you can't, and what you'd do now.

#### Solution

**Sure:** errors from 14:03 to about 14:14, up to 31% at checkout. Three changes were made between 14:09 and 14:10. Customers got no message for at least 12 minutes.

**Not sure:** which change helped. The config is unlikely, because it had run for four and a half hours without a problem. The restart gave up all old connections, and the bigger pool allows more. Both fit "waiting for connections". It may also have ended by itself.

**Now:**

1. Look at what the connections were waiting for at 14:02: slow queries, locks, database CPU. The metrics are still there.
2. Bring back the morning's config in a quiet hour, since it's probably innocent and somebody needed it.
3. Decide about the pool with a calculation: copies times pool size against the limit of the database. Until then, treat it as an open risk and write that down.
4. In the review, the first point isn't technical: nobody led, and three changes ran at the same time.

### Problem 2: Five facts, one decision

You lead. It's minute five. You know: (a) 40% of orders fail, since 18:00. (b) A release went out at 17:20. (c) A push campaign to 800,000 people went out at 17:58. (d) The database is at 100% CPU, normally 35%. (e) Someone suggests moving to a database twice as big, which needs a two-minute restart. What do you do, in which order?

#### Solution

The time points at the campaign, not at the release. 17:58 to 18:00 fits, 17:20 doesn't, unless the release added a slow query that only hurts under load. So both can be true.

1. **Reduce the load now.** Stop the rest of the campaign, if it's still sending. Turn off the heaviest features that aren't needed to order, such as recommendations. Refuse a part of the visitors on the campaign page and keep the checkout free.
2. **Look at the top queries**, one person, five minutes. If one new query from the 17:20 release leads the list, roll the release back or turn off its flag.
3. **Prepare the bigger database, but don't switch yet.** Two minutes of complete outage plus empty caches, at the highest load of the evening, can make it worse. It's the plan if steps 1 and 2 don't bring us below 80% in ten minutes.
4. **Tell people**: "Ordering is slow and sometimes fails. Your basket is saved. Next update 18:20."

A strong answer names the check for each step: after step 1, CPU and failed orders should fall within two minutes. If they don't, the theory is wrong.

## Recap

- Declare early, and take the higher level when in doubt.
- The leader doesn't repair. Say handovers aloud.
- Ask who is affected and since when, then put that minute next to the list of changes.
- Stop the damage before you search the cause: roll back, flag off, take out, refuse.
- One announced change at a time. Undo what didn't help. Save evidence before a restart.
- Updates at fixed times: what users notice, what they can do, when you'll write again. No guesses.
- A rollback of the app doesn't undo migrations, data, queues or caches.
- Blameless means: why did it make sense? "Human error" is the start of the analysis.
- Few actions, one owner, a date, in the normal backlog. Limits in the system beat good intentions.
