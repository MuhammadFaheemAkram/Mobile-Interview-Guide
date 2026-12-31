---
title: Behavioural Questions with STAR
summary: "How a developer finds true security stories in code reviews, fixes and pentest reports, how to tell them without giving away a hole, and 14 behavioural questions with invented sample answers to adapt."
level: senior
tags: [application-security, behavioural, star, communication, career]
checked: 2026-12-27
---

## Overview

> "Tell me about a vulnerability that you found."
>
> "At my gym, the contract opens with a link that has a number in it. I changed the number and saw somebody else's contract. I looked at about 200 of them, to be sure. Then I wrote to them, and they fixed it."
>
> "Who had allowed you to do that?"

The candidate meant well, and the gym is safer now. For this job, the story still counts against them. After the first foreign contract there was nothing left to prove. The other 199 were private data of people who hadn't been asked, and nobody had given permission for any of it.

**Behavioural questions** ask what you did in a real situation. In security interviews they test something that no code review can show. You'd get access to nearly everything. Do you know when to stop? Can you tell people about a mistake without making them small? Do you say it when you were wrong?

They have weight. Amazon's page for security engineers says that each interviewer asks two or three of them (read in December 2026). Others have a round of their own, often with somebody from a product team.

Most people who come from development say "I have no security stories". They usually have five and have filed them under "bug fix". This page shows how to find them, how to tell them without revealing a hole, and then goes through 14 questions.

> [!WARNING]
> **Every sample answer on this page is invented.** The people, companies and numbers don't exist. They show tone and structure. Tell only your own true stories. In a job that is built on trust, a borrowed story is worse than none.

## How it works: STAR for security

**STAR** means Situation, Task, Action, Result, plus a **lesson**. The topic with the same title in the Python track explains the method and has a template for notes. In a security story, these details make it believable:

| Part | Add this |
| --- | --- |
| Situation | Who could have been hurt, and how you got to see it |
| Task | Your role, and what you were allowed to do |
| Action | What you did before you told anyone, and whom you told first |
| Result | What was closed, how fast, and whether anybody had used it |
| Lesson | Why this kind of mistake can't easily come back |

### Weak and strong

Weak:

> "I found an IDOR in our API. The developer hadn't checked permissions. I reported it, and it was fixed. I also told the team to be more careful."

Strong (invented):

> "I was building the screen for appointment exports in a clinic app. While testing I noticed that the request contained the number of the clinic. I had two test clinics, so I swapped the numbers. It worked, and that was bad.
>
> I stopped there and called the backend lead before I wrote it down anywhere. We switched the export off within the hour. The logs showed no foreign downloads in 90 days, and they didn't go back further, which I also told our manager.
>
> The repair was one condition. What took me two days was a test that calls all 34 routes with the wrong clinic. It found one more. New routes are now in that test by default."

The strong one shows how it was found with permission, whom it reached first, what isn't known, and what stays.

### What they listen for

- **Limits:** you stop when the point is proven.
- **Care:** the right people hear it first, and the wrong ones don't.
- **No blame:** "the route had no check", not "Tom forgot it".
- **Repair:** you help to close it and don't only report it.
- **Doubt:** you say what you don't know.

### Tell it without giving anything away

A security story can harm somebody a second time. Before you use one, ask four questions:

1. Is the hole closed? If you aren't sure, leave it out.
2. Can a listener work out which company it was? Then change the industry and the details, and say that you've done so.
3. Did you sign something about it? Then take another story.
4. Would the people concerned be fine with hearing you tell it like this?

"I can't tell you the details, because the company could be recognised. I can tell you how I decided" is an excellent sentence. It answers half of the question by itself.

## Find your own stories

### The same work under another name

| You called it | In a security interview it is |
| --- | --- |
| "The export showed too much" | Finding a missing permission check |
| Token no longer in the crash report | Removing secrets from logs |
| Key moved from the app to the server | Taking a secret out of the client |
| "Please don't log that" in a review | Security review, and how to say it |
| Answers for the penetration testers | Working with findings |
| Library update on a Friday | Reacting to a known hole |
| "Do we need their birth date at all?" | Collecting less data |
| Log out all devices | Ending sessions, account takeover |

### Ask your history

In a repository that you know well and may still use:

```bash
git log --all --author=dev@example.com --date=short --format='%ad %s' \
  -i -E --grep='token|permission|secret|key|password|webview|export|role|leak'
```

```text
2026-04-02 Log out other devices after password change
2026-01-15 Open links only on our own domain in WebView
2025-09-03 Move map key behind our server
2025-06-12 Check clinic id in appointment export
2025-02-18 Remove access token from crash reports
```

That's one line for nearly every section of this track. Other places: reviews in which you asked a question and the code changed, the last penetration test report, tickets with "GDPR" in the title.

Take notes about what you did. Leave customer names, reports and code where they are. If you no longer work there, use your memory, not the old company's systems.

### From a line to a story

```mermaid
flowchart TD
  A["Commit: remove token from crash reports"] --> B["Who could have used it?"]
  B --> C["How did I notice? Was I allowed to look?"]
  C --> D["Whom did I tell, in which order?"]
  D --> E["Why can't it come back?"]
  E --> F{"Is it closed, and may I tell it?"}
  F -->|yes| G["Into the story bank"]
  F -->|no| H["Take another line"]
```

### Six stories for this field

| Story | Fits questions about |
| --- | --- |
| You found something in your own product | Curiosity, limits, telling others |
| You made a security mistake | Honesty, learning |
| Somebody else found your mistake | Reaction to criticism |
| You convinced people who had no time | Influence, trade-offs |
| You took less security than you wanted | Judgement |
| You raised an alarm and were wrong | Doubt, trust |

Work on your own practice app can fill a gap if you say so: "In my own project I left out the owner check without noticing, and found it with a second test user." That's a good sentence, if it happened.

## Pitfalls and interview traps

> [!TRAP]
> **A hole that you had no permission to look for.** Good intentions don't repair it. If it's your only story, tell how you stopped at once and reported it, or choose a different one.

> [!TRAP]
> **Laughing at developers.** "You wouldn't believe what they had written" may get a smile. Then the product manager in the room imagines you reviewing their team.

> [!TRAP]
> **Details of an open hole.** If you tell a stranger where your employer is weak today, they know what you'll tell others about them next year.

> [!TRAP]
> **Only finding, no repairing.** A list of ten finds without one lasting change describes half of the job.

> [!TRAP]
> **Drama.** "The company would have been finished" makes people doubtful. Say how many people, which data, for how long.

> [!SENIOR]
> Have one story ready in which you decided **against** a security measure. It shows more judgement than ten in which you demanded one.

## Interview questions

Each answer says first what they want to find out. Then comes an invented sample, and at the end how to adapt it.

### Q1. Why do you want to move from development into security?

**They want:** a reason from your work, and signs that you know the dull parts.

**Sample (invented):** "In my last team I was the one who asked in reviews: who else can call this? At first it was a habit. Then I found an export that any customer could have used for any other customer, and I noticed how much I cared about how it had got there.

After that I took over the talks with our penetration testers, because nobody else wanted to. I liked it. A finding is a puzzle about code and also about people: why did it look right to everyone?

I know that the job isn't hunting for holes all day. It's lists of old libraries, questionnaires from customers, and explaining the same thing for the fifth time. I've done a bit of each, and I still want it."

**Adapt it:** name one moment that really happened. Leave out films, hackers and salary.

### Q2. Tell me about a vulnerability that you found.

**They want:** how you came across it, where you stopped, whom you told.

**Sample (invented):** "In a library app I was testing push messages on my own test phone. After I'd logged out and logged in as a second test user, I still got messages for the first one: 'Your book about ... is ready.' For most books that's harmless. For some it's very private.

I checked with my two test accounts that it was repeatable, and then I told the backend lead and our product manager, in this order, by phone. The app had never told the server about the logout.

We repaired it on both sides. The app removes its registration on logout, and the server also drops it when another user logs in on the same phone, because an app can be offline at logout.

The change that lasted is a line in our definition of done: what happens on a shared phone?"

**Adapt it:** say with which accounts you tested. It answers the question about permission before they ask it.

### Q3. Tell me about a security mistake that you made yourself.

**They want:** a real one, told calmly, without an excuse.

**Sample (invented):** "I wrote a helper that logged every failed request in our delivery app, to find a rare error. It logged the headers too. So users' login tokens ended up in our log system, and about 25 colleagues could read it.

Another developer noticed it after nine days. I'd have liked to say that the tokens were short-lived. The access tokens were. The refresh tokens, which our app sent in a header of its own, were valid for months.

I removed the line, we deleted the entries, and we ended the sessions that were in there, about 1,400. Those people had to log in again. I wrote the notice for support myself.

What I changed is the helper: it now has a list of what may be logged, and everything else is left out. Before, I'd had a list of what to hide, and 'Authorization' simply wasn't on it."

**Adapt it:** the best lessons are about a default that was the wrong way round. Give the number of people affected, also when it's unpleasant.

### Q4. Tell me about a time when you convinced people to do security work although they had no time.

**They want:** to see that you can convince people without scaring them or using your rank.

**Sample (invented):** "Our booking app kept the login token in plain storage. I wanted to move it, and the product manager had a fair in five weeks. My first attempt was a list with standards. It was refused politely.

For the second one, I took a test phone and a cable and showed it on the screen: here's the file, here's the token, and now I'm logged in as this person on my laptop. That took two minutes. Then I said what I needed: three days, and nothing at the fair would change.

I also brought the order: before the fair the token for new logins, after it the migration of existing ones. So the risk for the date was small.

I got the three days. What I learned is that I'd talked about rules, and they needed to see what happens."

**Adapt it:** show the first attempt that failed. Demonstrate only on your own devices and accounts.

### Q5. Tell me about a time when you accepted less security than you wanted.

**They want:** judgement, and that you can live with a decision.

**Sample (invented):** "For an app of a sports club, I wanted a second factor for all members. The club said that a third of them are over seventy and call the office when a button moves.

I thought about what we were protecting. A normal member can see training times and their own address. The treasurer can see bank details of 2,000 people. That's not the same.

So we made it mandatory for the eleven people with special rights, and I sat down with each of them for ten minutes. The others got it as an option, plus a message when someone logs in from a new device.

About 6% switched it on. I'd hoped for more. But the office had no wave of calls, and the accounts that could hurt others are protected. Today I'd offer passkeys to everyone, because they'd be easier than the password."

**Adapt it:** say what you gave up and who carries the rest of the risk.

### Q6. Tell me about a time when you raised an alarm and were wrong.

**They want:** that you check before you shout, and that a mistake doesn't silence you.

**Sample (invented):** "One evening I saw 3,000 failed logins in an hour, from one address. I was sure that somebody was trying stolen passwords. I called two colleagues at home, and we blocked the address.

Forty minutes later, support had angry calls. It was a school. All pupils shared one address to the internet, and a teacher had sent an old link with an expired login to all classes.

I told both colleagues the same evening, and wrote it down the next day, including what I'd skipped: I hadn't looked at how many different accounts it was, and whether they were known on this address before. That's one query.

We built these two numbers into the alert. A few months later there was a real case, and it looked completely different.

I'd still call. But I'd look for two minutes longer first."

**Adapt it:** name the check that you left out, and tell who paid for the mistake.

### Q7. Tell me about a security finding against your own code.

**They want:** no defence, no drama. How do you behave when you're the one who is criticised?

**Sample (invented):** "A penetration test of our insurance app reported that our screen lock could be passed. I'd built it with the fingerprint check and was rather proud. My first thought was: they've tested on a rooted phone, that doesn't count.

I read it again the next morning, and they were right on the point that mattered. My code asked the system 'is it the right finger?' and got yes or no. The yes wasn't connected to anything. On a phone under somebody else's control, you just turn the no into a yes.

I called the tester with two questions, and they took half an hour for me. Then I changed it so that the fingerprint releases a key, and without the key the data can't be read.

I sent the tester the new version myself. And I told my team about it, because two others were about to copy my old code."

**Adapt it:** keep the first, defensive thought in the story. Everyone knows it, and it makes the rest credible.

### Q8. Tell me about a time when something secret leaked.

**They want:** order under pressure: first make it worthless, then clean up, then ask why.

**Sample (invented):** "A colleague wrote to me on a Sunday: he'd pushed a config file with the key for our mail service to a public repository. It had been there for twenty minutes, and he had already deleted it.

I thanked him, and then I said that deleting isn't enough, because such keys are found by programs within minutes. We made a new key, put it into our system, and switched the old one off. That took 35 minutes, because the key was in three places and we knew only two.

Then we looked at what had happened with it. Somebody had tried it twice, from an unknown address, with an error. We were lucky with the time.

On Monday I told the team without his name. The result was a check that stops such files before the push, and one single place for the key. Later he told the others himself that it had been him."

**Adapt it:** give the order and the minutes. And say how the person was treated.

### Q9. Tell me about a disagreement with a security team or an auditor.

**They want:** that you know the other side of the table and stayed fair.

**Sample (invented):** "As mobile lead, I got a rule from our security team: the app must not start on rooted phones. I thought it was wrong. We'd lose about 1% of the customers, and people who mean harm can get around such a check.

I didn't refuse. I asked what they were afraid of. It was one thing: that malware on such a phone reads the stored login. That's a fair worry.

So I proposed something else: on these phones the login isn't stored, transfers above a limit need a second confirmation, and the server learns about it. I brought the number of customers and a two-page comparison.

We talked twice. They also wanted a visible warning. I'd have left it out, and we did it.

They told me later that most teams bring them a complaint, and few bring a proposal."

**Adapt it:** name the fear behind the rule. If you lost the argument, tell that version, and how you still did it well.

### Q10. Tell me about a time when you taught others to work more securely.

**They want:** that your effect is larger than your own hands.

**Sample (invented):** "Our team of nine had a yearly online course about security. Nobody could name anything from it.

I asked for 30 minutes every second Thursday. Each time I brought one real piece of our own code, without the author's name and with the author's agreement, and asked one question: what could a normal user do here that we don't want? The first two times it was quiet. The third time, somebody found something that I hadn't seen.

After half a year I counted. In reviews, questions about rights came from seven people. Before, they'd come from me. And in the next external test there was no finding about permissions, after four the year before. That may partly be luck.

I handed the meeting over to a colleague. It's different with her, more about design, and it still runs."

**Adapt it:** show an effect that doesn't need you. Be careful with cause and effect, as in this sample.

### Q11. Tell me about a time when you noticed that somebody had access that they shouldn't have had.

**They want:** discretion and fairness, including towards the person.

**Sample (invented):** "I was cleaning up test accounts and saw that a former trainee still had admin rights in our customer system. He'd left seven months before. The account had been used the week before.

My first idea was unpleasant. I didn't write to him and I didn't tell the team. I went to my manager and to the person responsible for data protection, showed them the two lines, and we blocked the account that same hour.

The explanation was simple. A colleague in the office had used his login for a report, because hers didn't have the right. She wasn't hiding it. She'd asked twice for the right and got no answer.

So we had two problems, and neither was the trainee. Accounts didn't end when people left, and people didn't get rights that they needed. We repaired both. I was glad that I hadn't said any name aloud on the first day."

**Adapt it:** show whom you told and whom you didn't. Leave out everything that would identify the person.

### Q12. Tell me about something that you removed to make a product safer.

**They want:** that you see deletion as a tool, and that you can defend it.

**Sample (invented):** "In our app for pharmacies, users had to enter their date of birth when they registered. I was asked to encrypt this field.

Before I started, I asked what we did with it. Marketing thought that the pharmacy needed it. The pharmacy thought it was for marketing. The only real use was a birthday mail that had been switched off two years earlier.

So I proposed to delete it. There was some resistance: 'maybe we'll need it one day'. I offered a trade: we ask again when there's a use, and then we know why. The person for data protection was very much on my side.

We removed the field, and later the stored dates of about 80,000 people. Registration got shorter, and slightly more people finished it.

Encrypting would have been four days of work and a key to look after. Deleting took one and a half."

**Adapt it:** any field, permission, old API or library works. Say who was against it and what convinced them.

### Q13. Tell me about a time when you had to keep something from your colleagues.

**They want:** that you can keep a secret without lying.

**Sample (invented):** "A researcher had reported a hole in our login to us, and we'd agreed on two weeks until publication. Only five people knew. I was one of them, and my own team was planning a change in exactly that place.

If I said nothing, they'd build on something that was about to change. But I couldn't tell them why. So I asked our security lead what I may say. The result was one sentence: 'Please leave the login alone until the 14th. There's a reason, and I'll tell you on the 15th.'

One colleague asked straight out if it was a hole. I said: 'I can't answer that, and I'd say the same if it were nothing.' He accepted it, not very happily.

On the 15th I told them everything, as promised, and also why I hadn't been allowed to. Keeping that date mattered more to them than the secret."

**Adapt it:** any confidential matter works, such as a reorganisation. The core is that you didn't lie and that you kept your promise afterwards.

### Q14. A colleague asks you to share your admin login "just for five minutes". What do you do?

**They want:** your natural reaction, and whether you stay helpful. If you've had a real case, tell that one.

**Sample (invented):** "I say no to the login and yes to the problem. 'I can't give you my account, but let's look at it now. What do you need?'

Usually it's one action. Then I do it myself, while they watch, and it's in the log under my name, because I did it.

If they need it more often, the missing right is the real issue. I help with the request, and I ask for the smallest right that covers it, with an end date if it's for a project.

I don't make it a lecture. The person is blocked, and it's five in the evening. If I only quote the rule, next time they'll ask somebody who says yes.

And if I get the same question from three people in a month, our process for rights is too slow. I'd take that to the team that owns it, with the three examples."

**Adapt it:** show both halves, the clear no and the help. One without the other isn't enough.

## Problem solving

### Problem 1: Turn three commits into an answer

A developer finds these lines. The question is: "Tell me about a time when you improved security." Which story is in there, what's missing, and what must be clear before it may be told?

```text
2026-03-19 Test: every document route rejects a foreign account
2026-03-11 Hide document links after contract ends
2026-03-10 Stop serving /files without login
```

#### Solution

The order tells it. On 10 March, something was closed in a hurry: files could be read without a login. A day later came the second half, old links that still worked. Nine days later, somebody made sure with a test that it stays closed.

**What's missing and must come from memory:**

- How was it noticed, and by whom? A customer, a tester, by chance?
- Since when was it open, and which documents were concerned?
- Did anybody look at the access logs, and how far back did they go?
- Who was told: the manager, data protection, the customers?
- What was the developer's own part? Three commits are easily the work of three people.

**Before it's told:** the hole must be closed, and the company shouldn't be recognisable. If customers were informed at the time, it's easier. If they never were, this is a difficult story, because the next question will be "and what did you tell the customers?".

**A first sentence that works:** "For some time, our document links worked without a login, and I'd built part of that myself." Then the hour in which it was closed, then the honest gap in the logs, and at the end the test. The nine days between the repair and the test are worth a sentence too: many teams stop on day two.

### Problem 2: Repair a hero story

"In my last company, the developers had no idea about security. I found 47 vulnerabilities in my first month and sent the list to the CEO. After that they finally took it seriously." What will the interviewer think, and how could the same facts be told?

#### Solution

They'll think of their own developers, who'd be the next ones on such a list. 47 findings to the CEO, past the teams, in the first month: the teams will remember that for years. And nothing in the story says that anything was repaired.

The facts can stay if the speaker is honest about the way:

> "In my first month I found 47 problems with a scanner and by reading code. I made a mistake with them: I sent the list to the CEO, because I thought that would be fast. It was fast, and two teams didn't talk to me for weeks.
>
> I then went to each team and sorted the list with them. 47 became 19 that were real, and six that were urgent. We did those six together within two weeks, and I wrote two of the changes.
>
> Today the first person who hears about a finding is the one who can repair it. The next year, the same teams called me before they built something. That was worth more than the list."

Tell it like this only if it was like this. If the relationship never recovered, say so, and say what you'd do on the first day now.

## Recap

- Stop when the point is proven, and say in the story what you were allowed to do.
- "I have no security story" usually means that you've filed it under bug fix. Search your history for token, export, role, key.
- Add to STAR: who could be hurt, whom you told first, what you don't know, why it can't come back.
- Never tell an open hole or a recognisable company. "I can't give details, but here's how I decided" is a good answer.
- No blame and no jokes about developers.
- Prepare six: found, caused, was corrected, convinced, gave way, was wrong.
- After a leak: make it worthless first, then clean up, then ask why.
- Say no to the shared login and yes to the problem behind it.
- All samples here are invented. Only your own story survives the third question.
