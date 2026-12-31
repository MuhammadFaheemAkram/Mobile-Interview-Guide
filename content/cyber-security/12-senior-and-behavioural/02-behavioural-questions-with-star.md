---
title: Behavioural Questions with STAR
summary: "How engineers without a security title find true stories about alerts, outages and hard conversations, how to tell them without overclaiming, and 14 behavioural questions for security roles with invented samples to adapt."
level: senior
tags: [cyber-security, behavioural, star, communication, career]
checked: 2026-12-30
---

## Overview

> "I worked two years on the night shift, and I never missed a real attack."
>
> "How do you know?"

The candidate looks for an answer and finds none, because there isn't one. If they had missed an attack, they'd have learned it months later from somebody else, or never.

The sentence was meant to show reliability. What the interviewer heard is a person who treats "I saw nothing" as "there was nothing". In security, that habit is expensive. A much better sentence would have been: "I know of one that I closed too early. A colleague found it two days later."

**Behavioural questions** ask what you did in a real situation. For jobs in cyber security, they look for a few things that no technical round shows. Do you say what you know, and what you only assume? Do you act without a complete picture, and stay calm? Can people come to you with a mistake? Do you respect others when you have access to their mail and their logs?

You don't need a security title for these answers. Whoever has been on call, has found a strange login, has persuaded a tired team to change something, or has stopped a deploy, has material. This page shows how to find it and how to tell it exactly. Then it goes through 14 questions.

> [!WARNING]
> **Every sample answer on this page is invented.** The people, companies and numbers don't exist. They show tone and structure. Tell only your own true stories. This job is built on trust, and a borrowed story falls apart at the third question.

## How it works: STAR, with a line between facts and guesses

**STAR** means Situation, Task, Action, Result, plus a **lesson**. The topic with the same title in the Python track explains the method. The one in App & API Security adds what matters for holes that you found in software. For defenders, one more thing decides whether a story is believed:

| Part | Add this |
| --- | --- |
| Situation | What you saw, and where. Not yet what it was |
| Task | What you were allowed to decide, and what not |
| Action | What you checked first, whom you called, what it cost others |
| Result | What turned out to be true, and what nobody ever found out |
| Lesson | What was changed so that the next person has it easier |

### Weak and strong

Weak:

> "We had a hacker attack on our server. I reacted immediately, blocked everything, and prevented a data leak. Management was very happy."

Strong (invented):

> "At about nine in the evening, our API for a parking app got slower. In the log I saw 11,000 requests for password resets in half an hour, from about 300 addresses. That was the fact. My guess was that somebody was testing which e-mail addresses have an account with us.
>
> I was on call for the API, not for security. So I limited resets to three an hour for each source address, which I was allowed to do, and called our IT lead. I told him that real customers might be hit, too. Seven were, and support wrote to them.
>
> We changed the answer of that page, so that it no longer reveals who has an account. Whether they got a list before that, we don't know. Up to 900 customers' addresses could have been confirmed. I wrote that number into the report, although some would have liked to leave it out."

The strong one has a fact, a guess that's called a guess, a limit of authority, a price for others, and an open end.

### What they listen for

- **Exact words:** "I saw", "I assumed", "we never found out".
- **Speed with a reason:** why you acted before you were sure, or why you waited.
- **Others:** who was hit by your measure, and who told them.
- **Discretion:** you leave out names and private things without being asked.
- **Calm:** you describe a bad night without heroes.

### What you may tell

An incident is somebody's bad day, and often a confidential one. Ask before you use a story: was it made public? Could a listener guess the company? Did I sign something? If in doubt, change the industry and say so. "I've changed some details, because the company never published it" makes a good impression, not a bad one.

## Find your own stories

### Where they are

A developer looks into the Git history. For this field, other places are richer:

| Where to look | What you find there |
| --- | --- |
| Your on-call calendar | Nights with a decision |
| Postmortems with your name | What you saw, when, and what was wrong at first |
| Messages that begin "is it just me, or" | Something that didn't fit |
| Tickets that you reopened | A cause that wasn't the cause |
| Mails to a whole department | A change that you had to explain |
| The day when somebody left the company | Accounts, access, handover |

### The same work under another name

| You called it | In a security interview it is |
| --- | --- |
| "Strange traffic, turned out to be a partner" | Triage, with a harmless explanation proved |
| Blocking one customer's broken script | Containment, with a price |
| Two-factor for the whole team | A roll-out with resistance |
| Old accounts deleted before an audit | Leavers, access review |
| "Please don't use the shared login" | A difficult conversation about a habit |
| Restore after a wrong delete | Recovery with the clock running |

### Write it in five lines

Before you make it sound good, write down what's true:

```text
Saw        11,000 resets in 30 minutes, 300 addresses
Thought    somebody checks who has an account
Did        limit of 3 an hour, called IT lead, told support
Cost       7 real customers blocked for an evening
Not known  whether up to 900 customers were confirmed before
```

If the last line is empty, think again. Nearly every real case has one.

### Six stories for this field

| Story | Fits questions about |
| --- | --- |
| You acted before you were sure | Decisions, pressure |
| You missed something or closed it too early | Honesty, learning |
| Your measure hurt somebody | Judgement, responsibility |
| You changed a habit of many people | Influence, patience |
| You had to give bad news upwards | Courage, clear words |
| You found it by a detail that didn't fit | Curiosity, method |

> [!NOTE]
> **Coming from mobile or backend:** an outage is a good story for a security role if you add one sentence: "At first we didn't know whether it was a fault or an attack, and this is how we decided."

## Pitfalls and interview traps

> [!TRAP]
> **"We were attacked by professionals."** How do you know who it was? Say what you saw. The group behind it is a question that even specialists answer carefully.

> [!TRAP]
> **The hero of the night.** You alone, against everyone, until dawn. They ask themselves who made the mistakes at five in the morning, and why nobody relieved you.

> [!TRAP]
> **Stupid users.** "They click on everything." You'll need these people to report the next mail. Whoever talks like this about them doesn't get told.

> [!TRAP]
> **Interesting private details.** What you found in a colleague's mailbox during a case stays out, also when it would make the story better. It's the detail that makes them decide against you.

> [!TRAP]
> **No price.** A story in which your measure cost nobody anything sounds as if you hadn't asked.

> [!SENIOR]
> Prepare one story in which you decided **not** to act, watched for a day, and were right or wrong. Most candidates tell only of fast action. Waiting on purpose, with a reason and a deadline, is the more difficult skill.

## Interview questions

Each answer says first what they want to find out. Then comes an invented sample, and at the end how to adapt it.

### Q1. Why do you want to work in defence, and not in attack, like penetration testing?

**They want:** a real interest in the slower, less visible part.

**Sample (invented):** "I like the moment when three small things that nobody connected make one picture. On call for our booking system, I once noticed that a slow page, a full disk and a strange user agent belonged together. It was only a crawler that had gone wild. But I remember that I enjoyed the searching more than the repair.

Testing somebody's system for two weeks and leaving again wouldn't suit me. I want to be there when it's better a year later.

I also know what I'd be choosing: many alerts that are nothing, changes that take months, and success that looks like a quiet week. I've run systems for a long time, and quiet weeks are something I've learned to be proud of."

**Adapt it:** name one moment of searching that you enjoyed. Say one dull thing about the job, so that they believe you've looked at it.

### Q2. Tell me about a time when you had to act before you knew what was going on.

**They want:** which facts were enough for you, and how you kept a way back.

**Sample (invented):** "In a shop for bicycle parts, our payment provider told us by mail that calls with our key came from an unknown country. It was a Saturday, and it could have been a false alarm, because we'd just moved servers.

I had two options. Change the key now, and risk that a forgotten service stops working. Or check first, and risk that someone keeps using it. What I knew: a wrong change costs us an hour of orders. A real theft could cost much more, and I couldn't say how much.

So I set the key to inactive instead of deleting it. That could be undone in a minute. The shop kept running with the new key, and one report failed. The calls from the unknown country went on for a day, now with an error, and no service of ours was missing them. So it hadn't been us.

What I took from it: I don't look for certainty. I look for the step that I can take back."

**Adapt it:** say what both mistakes would have cost, and what your way back was.

### Q3. Tell me about something that you missed or closed too early.

**They want:** honesty without drama, and a change that doesn't rely on "more attention".

**Sample (invented):** "A monitoring mail said that a disk on our file server was filling up faster than usual. I looked, saw a large export folder, thought 'that's the finance team again', and closed it.

Four days later, a colleague asked why that folder contained contracts. An intern had copied the whole archive there, to sort it, and the folder was readable for all 300 employees. No attacker, but salary data was among it.

I'd stopped at the first explanation that fitted. I hadn't asked who created the folder. That's one command.

I told my manager on the same day that the mail had come to me first. Since then, I write one sentence when I close something: 'I think it's X, because I checked Y.' If I can't fill in Y, I'm not finished. Two colleagues have taken over the sentence. It's slower by a minute, and I've reopened three things because of it."

**Adapt it:** say how long it stayed unnoticed and who found it. The best detail is the one check that you left out.

### Q4. Tell me about a time when a protective measure of yours caused damage.

**They want:** that you take responsibility for the other side of your work.

**Sample (invented):** "I ran the network for a group of three dental practices. After a warning, I blocked all remote maintenance tools at the firewall. It took ten minutes, and I was satisfied.

At eight the next morning, the X-ray software in one practice didn't start. It asks the manufacturer's server for its licence, through exactly such a tool. Nine patients were sent home.

I opened that one connection again within half an hour. Then I drove there, because I thought that a mail wouldn't be enough. The dentist wasn't angry about the block. She was angry that nobody had told her.

I'd written an announcement for my own team, and none for the people who treat patients. Now such a change goes first to one practice, on an afternoon, and somebody there knows my number. The block itself is still in place. It was right. The way in which I did it wasn't."

**Adapt it:** keep both halves: the measure was sensible, and the damage was yours.

### Q5. Tell me about a time when you had to give bad news to management.

**They want:** clear words, early, with a next step.

**Sample (invented):** "We'd told our largest customer that backups were tested every quarter. When I took over the system, I looked for the last test. It was from two years ago, and it had failed at the end.

I could have repeated the test quietly and hoped. Instead I asked for 15 minutes with the managing director on the same day. I'd prepared three sentences: we promised something that isn't true. If the server fails tonight, I don't know whether we get the data back. I can know it by Thursday, and I need the weekend team for that.

He asked who was to blame. I said that I'd rather look for that after Thursday. He accepted it.

The restore worked, with six hours instead of the promised two. We told the customer the correct number ourselves. They weren't pleased, and they stayed.

I've learned to begin with the worst sentence. Everything before it only makes people nervous."

**Adapt it:** tell which sentence came first. If you waited too long at the time, that's a good story as well.

### Q6. Tell me about a time when somebody came to you with a mistake that they had made.

**They want:** would people tell you? It's the cheapest alarm system that a company has.

**Sample (invented):** "A colleague from sales stood at my desk on a Friday at half past four. She'd typed her password into a page that looked like our login, an hour earlier. She'd already packed her things and nearly gone home without saying it.

The first thing that I said was 'good that you came'. Then we did it together with our administrator: block the account, end all sessions, look for strange mail rules and login methods, set a new password, look at the logins since then. There was one from an unknown address, 20 minutes after the page. It had read some mails. So the hour mattered, and it would have been a whole weekend.

On Monday I asked whether I might tell the story to her department. She told it herself. In the following month, eleven people reported something, and before it had been one or two.

My part was small. But I've seen how the same moment goes when somebody sighs first."

**Adapt it:** quote your first sentence. That's the answer to their question.

### Q7. Tell me about a disagreement with an operations or IT team about a security change.

**They want:** respect for people who are responsible for running systems.

**Sample (invented):** "I wanted updates on our servers within seven days. The operations lead of our ticketing system said: impossible, every update costs him a Sunday.

I'd brought a chart about risks. He brought his calendar. That was more convincing. He had 40 servers, no test system, and two people.

So I asked what he'd need. A copy of the system for tests, and permission to restart one half in the afternoon while the other half works. I helped to build the copy, that took two weeks, and I went to the manager with him for the permission.

After three months, updates took nine days on average, down from 50. Not seven. For holes that are already being used, we agreed on 48 hours, and he offered that himself.

What changed my view was his calendar. I'd asked for a number, and he'd have paid for it with his weekends."

**Adapt it:** show what you learned from the other side. Give a result that isn't perfect.

### Q8. Tell me about a time when you got many people to change a habit.

**They want:** patience, small steps, and an eye for those for whom it's hard.

**Sample (invented):** "A school association with 140 staff was to use a second factor. The first letter had gone out before my time. After six weeks, 30 people had done it.

I didn't write a second letter. I sat in three staff rooms with coffee and asked. The answers were practical: some didn't want a work app on their private phone, two had no smartphone, and many were afraid of standing in front of a class without access.

So there were small keys for those who didn't want to use their phone. In every school, one person could help on the spot. And we did it school by school, never in the week of reports.

It took four months instead of the planned one. At the end, 137 had it. For the last three, there was a conversation with their head and not with me.

I'd planned the technology for a week and the people for an afternoon. Next time I'd do it the other way round."

**Adapt it:** give the first failed attempt and the real reasons. "They didn't want to" is never the reason.

### Q9. Tell me about a time when you had access to something private.

**They want:** restraint, without somebody watching you.

**Sample (invented):** "I had to find out why mails from a colleague were sent to an unknown address. For that I got read access to his mailbox, with the approval of HR, for two days.

I made myself a rule before I opened it: only the settings, and only the headers of the mails that had been forwarded. No contents. To help me keep it, I asked a colleague from HR to sit next to me. It was slower, and I was glad about it.

We found a forwarding rule that he'd set up himself, years ago, to his old private address. He'd forgotten it.

On the way, I saw the subject of a mail that was none of my business. I've never mentioned it to anybody. In my report there are four lines about the rule and no word about anything else.

After two days I had my access removed, and I checked that it was gone."

**Adapt it:** describe the limit that you set for yourself. Never tell what you saw.

### Q10. Tell me about a long night or a long incident. How did you keep going?

**They want:** that you look after your head and the people around you, not that you can stay awake.

**Sample (invented):** "A regional newspaper, a broken storage system, two days before an election. We were four people, and at the beginning we all worked on the same thing.

After five hours I noticed that I'd read the same log twice. I said it aloud, and suggested that two go home until six in the morning. Nobody wanted to be one of them. So we decided by the distance to home.

Before they left, we wrote ten lines: what we know, what we've tried, what must not be done. It took a quarter of an hour that nobody wanted to spend. At three o'clock, one of these lines kept me from restarting a server that held the last good copy.

The newspaper appeared, with eight pages fewer. In the review we didn't talk much about storage. We made a rule: after six hours, somebody goes to sleep, and the one who leads says who."

**Adapt it:** tell the moment when you noticed that you were tired, and what the handover looked like.

### Q11. Tell me about a supplier or partner who didn't tell you the whole truth.

**They want:** friendly persistence, with facts.

**Sample (invented):** "The company that ran our time-tracking system wrote: 'There was a short disruption for security reasons. Your data was safe at all times.' It was one paragraph.

Two things didn't fit. All our users had to choose new passwords, and their status page had been offline for nine hours. For a short disruption, that's a lot.

I didn't accuse them. I sent five questions: since when, which systems, was our data in them, how do you know that, who else has looked at it? I set a friendly deadline of two days and mentioned the paragraph in our contract.

On the third day they called. Somebody had been in their support system, and exports from us were in there, with the names and working hours of 210 people. They didn't know whether they'd been read.

Our data protection officer had been informed since my first mail, so we lost no time. I'm still working with them. Today we get a call and not a paragraph."

**Adapt it:** name the two details that made you suspicious, and the questions word for word.

### Q12. Tell me about something that you had to understand very quickly.

**They want:** a method for learning, and that you know where your knowledge ends.

**Sample (invented):** "I came from backend development, and our Windows administrator fell ill for six weeks. The first request came on day two: is it bad that an account has locked itself out 40 times?

I didn't know what a domain controller writes down. So I gave myself one evening with one question only: what's a failed login, and where do I see where it comes from? I drew it on one page. The next morning I called an administrator from our service provider, showed him the page, and asked what's wrong with it. Two things were.

The cause was an old phone with an old password. I found it by the name of the machine in the log entry.

What helped was the narrow question. If I'd started with 'Windows security', I'd still be reading today. And I'd told my manager what I couldn't judge: everything about group policies stayed untouched until he was back."

**Adapt it:** name the one question with which you began, and who corrected you.

### Q13. Tell me about a security tool or project that you stopped.

**They want:** that you can let go of your own idea.

**Sample (invented):** "I'd set up a system that watches changes to files on our servers. It had been my idea, and I'd worked on it for a month. After half a year I looked at the numbers: 2,600 messages, of which five were interesting. Two of these we'd have seen in the deployment log anyway.

I'd become the only person who read them. During my holiday nobody had, and nobody had missed it.

I put two options in front of the team. Reduce it to twelve files where a change is always strange, such as the list of administrators. Or switch it off. They chose the twelve files. We get about one message a month now, and somebody calls each time.

It wasn't pleasant to say in front of everybody that 95% of my month could go away. But a tool that nobody reads is worse than none, because on paper we were covered."

**Adapt it:** give the number that convinced you, and who else had been waiting for you to say it.

### Q14. How do you deal with the fact that you can never be sure whether you've overlooked something?

**They want:** a calm relation to uncertainty. Neither panic nor indifference.

**Sample (invented):** "It bothered me a lot in my first year on call. I used to check the dashboards at home, on Sundays, without a reason.

What helped was to separate two things. For what I can influence, I have fixed habits: I write down why I closed something, once a month I look at ten of my own old decisions, and we test our alerts with harmless events. If a test fails, that's good news, because we found it.

For the rest, I need colleagues and an end to my working day. If the company depends on me not overlooking anything, it's built wrongly. Then I'd say that, and not work more.

I still find mistakes in my old notes. In the last round it was one in ten. I tell the team about it, and others have started to do the same."

**Adapt it:** say what it's like for you in truth, and name one habit that really exists. If you say "I don't worry", they'll worry.

## Problem solving

### Problem 1: Take the overclaims out

A candidate's story, word for word: "Last year hackers from abroad attacked our web shop with a brute-force attack. I recognised it at once and blocked their IPs, and so I prevented them from stealing 50,000 customer records." Which parts would an interviewer doubt, and how could it be told?

#### Solution

**Doubtful, one by one:**

- "Hackers from abroad": the addresses were abroad. That says little about the people.
- "Brute-force attack": many wrong passwords for one account, or one stolen password each for many accounts? The second is common in shops, and the defence is different.
- "At once": how long after the beginning?
- "Blocked their IPs": did they come back from others? They usually do.
- "Prevented 50,000 records": that's the size of the database. Nothing shows that they would have got it.
- Missing: did any login succeed?

**Told exactly (invented numbers):**

> "On a Tuesday, our shop had about 80,000 failed logins in three hours. Normal is 2,000 a day. I noticed it after 50 minutes, because support asked about locked accounts.
>
> I blocked the largest sources first. It helped for a quarter of an hour, then they came from others. So I put a limit on the login and an extra check for unknown devices.
>
> Then came the more important question: did any succeed? 63 did. We ended these sessions, set new passwords, and wrote to the people. In nine accounts, the address had been looked at. We found no orders.
>
> Since then I look at successful logins first."

It's a smaller story, and a much better one. It contains a mistake in the order of things, a number that hurts, and a habit that stayed.

### Problem 2: Choose from a week

You've been a backend developer for years and need three stories by Thursday. This is what you remember from one busy week last autumn. Which three do you take, for which questions, and which one do you leave out?

1. Turned off an old admin page after seeing logins from a former colleague. It was really him, and he wanted to download his reference letter.
2. Reviewed 14 pull requests.
3. A partner's script called our API 200,000 times. You blocked it, and the partner's warehouse stood still for two hours.
4. Learned from a friend at another company that they had a break-in, with details.
5. Persuaded the team to give up the shared login for the shipping portal.

#### Solution

**3** is the strongest. It fits "your measure caused damage" and "act before you know". Write down: what did you see, what did you think it was, whom could you have called before the block, and who told the warehouse?

**1** fits "something that didn't fit" and "access that should have ended". It also shows fairness, because the explanation was human. Tell it without anything that identifies him. The lasting change must be in it: who now ends access on the last day?

**5** fits "changing a habit". Small, but it's about people, and most candidates forget such stories. What did the others say against it, and what made it easy for them?

**Leave out 4**, in any case. A friend told you something in confidence. If you use it, you show what you'd do with your next employer's secrets. It isn't your story anyway.

**2** is work and no story. If in one of the 14 something important came up, that one review could be a story.

**Until Thursday:** write the five lines for each, with "not known" filled in. Say each one aloud in two minutes. Have somebody ask "how do you know?" after every sentence.

## Recap

- "How do you know?" is the question behind all others. Say what you saw, what you assumed and what stayed open.
- Material is in on-call nights, postmortems, reopened tickets and mails to a whole department.
- Write five lines first: saw, thought, did, cost, not known.
- Tell what your measure cost others, and who told them.
- The first sentence to somebody with a mistake decides whether the next one comes to you.
- Set a limit for yourself when you have access to private things, and never tell what you saw.
- Confidential cases stay confidential, also those of friends.
- Prepare six: acted early, missed, caused damage, changed a habit, bad news, a detail that didn't fit.
- All samples here are invented. Only your own true story survives the third question.
