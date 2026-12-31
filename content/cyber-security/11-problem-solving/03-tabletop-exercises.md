---
title: Tabletop Exercises
summary: "Five incidents to play in rounds, alone or with your team, each with news that changes the picture and a model answer. And how to run such an exercise so that something gets repaired afterwards."
level: senior
tags: [incident-response, tabletop, exercise, ransomware, decision-making]
checked: 2026-12-30
---

## Overview

Minute twelve of an exercise. The scenario: files on the servers are being encrypted.

```text
Lead        We follow the incident plan. Where is it?
IT          On the file share.
Moderator   The file share is encrypted.
IT          There's a copy in the wiki.
Moderator   The wiki uses single sign-on. You switched that
            off in minute eight.
Lead        Then let's call the insurance company.
Finance     The number is in the contract. On the file share.
```

Nobody in this room is bad at their job. They had a plan, and it lived inside the thing that was on fire. The repair costs two sheets of paper in three people's homes. Finding it out on a real night costs hours.

A **tabletop exercise** is a conversation about an invented incident. No system is touched. A **moderator** describes a situation, the group says what it would do, and then comes an **inject**: a new piece of news that makes it harder. After 60 to 90 minutes you have a list of things that wouldn't have worked.

Interviewers use the same form: "It's Friday, 22:40, you get this message. Go." They want to hear order, decisions without full knowledge, and whom you'd call. They also ask how you'd run one yourself.

Play the five cases below before you open the solution. Say your answer aloud, with a clock running: three minutes for each round.

## How it works under the hood

### What it can test, and what not

| Exercise | Tests | Doesn't test |
| --- | --- | --- |
| Tabletop | Decisions, roles, phone numbers, law | If the backup really restores |
| Technical drill | One skill: restore, isolate, rotate a key | Management and communication |
| Red team | If attacks are seen and stopped | The hours after, usually |

A tabletop finds gaps between people. When somebody says "then we restore", nobody has proved that it works. Write it on the list as a claim to test.

### The shape of a good one

```mermaid
flowchart TD
  A["Goal: one decision to practise"] --> B["Situation"]
  B --> C["Team decides, clock runs"]
  C --> D["Inject: the picture changes"]
  D --> C
  D --> E["Last round: tell the outside"]
  E --> F["Review, 20 minutes"]
  F --> G["3 to 5 repairs with owner and date"]
```

- **One goal.** "Can we decide within 30 minutes to cut the network?" is a goal. "Test our readiness" isn't.
- **A case that fits.** Use your own systems, names and suppliers. Ask one engineer beforehand if it could happen that way.
- **Injects take something away:** a person, a tool, a certainty. More alerts only make it louder.
- **One person writes,** and doesn't play.
- **The review comes at once,** while people remember the silence after "who has that number?"

### Rules for the room

It's safe to be wrong. Say it at the start: we test the plan, not you. "I'd call the network team" isn't accepted, "I call Priya, her number is here" is. Nobody argues with the scenario for longer than one minute. And bosses speak last, or the others only nod.

> [!NOTE]
> **Coming from mobile or backend:** it's a code review for your incident plan. You execute it by hand, line by line, with input that the author didn't expect. The topic Incidents and Postmortems in the DevOps track gives you the roles that we use here: one person leads, one works, one talks.

## Pitfalls and interview traps

> [!TRAP]
> **Naming tools and no people.** "We'd isolate it with the EDR." Who, at 22:40, with which right, and who told the warehouse?

> [!TRAP]
> **Waiting for certainty.** Each case below has a moment where you must decide with half of the facts. Say what you know, what you assume, what you do, and what would change your mind.

> [!TRAP]
> **Forgetting the clocks.** Law, contracts and insurance have their own times. Call legal in the first hour, even if you don't know yet whether they're needed.

> [!TRAP]
> **Twenty findings.** An exercise with 20 open points and no owner is a nice afternoon. Choose the three that hurt most.

> [!SENIOR]
> Play one round in which **you** aren't available. If the group can't act without its best engineer, that's the finding, and it's the hardest one to see from your own chair.

## Problem solving

Each case has three rounds. Stop after the questions of a round and answer before you read on.

### Problem 1: Friday, 22:40, the bakery wholesaler

**Company:** 180 people. Orders come in until 23:00, trucks load from 02:00. Two IT people, one on call: you.

**Round 1.** The warehouse calls: "The order program is gone, and there's a text file on the screen that says our files are encrypted." The second warehouse still works.

- What are your first three actions, and whom do you call?
- Do you switch the second warehouse off?

**Round 2 (22:55).** The backup console shows no backups. Somebody deleted them at 21:30, with your colleague's administrator account. Your colleague is on a plane.

- What does the account tell you?
- Where could a copy still be?

**Round 3 (23:40).** You find a disk from the monthly offline copy, nine days old. The note says: pay in 72 hours or we publish customer data. The managing director says: "Can we just pay and open on Monday?"

- What do you answer?
- What do you restore first, and where?
- Who must be told, and when?

#### Solution

**Round 1.** Stop the spread before you understand it.

1. Separate the network: second warehouse, office, internet. Yes, cut off the part that still works. It's reachable from the infected part, so it's next. You lose some hours of orders and keep a working system.
2. Take the backup system off the network, so that nobody can delete more.
3. Call the managing director and an incident response company. If you have cyber insurance, use its hotline: many policies expect to be called first and bring their own responders.

Don't restart or switch off encrypted machines if you can isolate them: memory holds evidence. Pull the cable instead. Tell the warehouse to work with paper: yesterday's delivery lists are a good guess for tomorrow's bread.

**Round 2.** The account's owner is on a plane, so assume that the login is stolen. Block the account and end its sessions. The attacker has administrator rights in your main system. That means every password there is suspect, yours too. Don't log in to more machines with an admin account.

Look for copies that this account couldn't reach: disks in a cupboard, the snapshots of the storage system, the cloud provider's own recovery period for deleted data, the supplier of the order program.

**Round 3.** To the director: "It's your decision, with a lawyer, the insurer and the police. What I can tell you: payment doesn't reopen us on Monday. Decrypting is slow, sometimes damaged, and we'd still have to rebuild, because they were inside. It also doesn't prove that they delete the data. If the group is under sanctions, paying can be illegal. And we have a copy from nine days ago."

**Restore** into a clean, separate network, never next to the attackers. Order: login service or a few new local accounts, the order program, printing of delivery notes. Mail can wait. The disk is your only copy. Connect it to a clean, separate machine, read-only if possible, make a second copy and work with that one. Then check it for the attacker's traces: they may have been inside for longer than nine days.

Nine days of orders are missing. Customers have their order confirmations, and the accounting supplier may have the invoices.

**Tell:** personal data of customers and staff is probably affected, so in the EU or UK the authority hears it within 72 hours of awareness. Being unable to use the data can count too. A food wholesaler may also fall under NIS2, with a first warning in 24 hours. Customers get a short text before 02:00: deliveries come, late, on paper.

**What the exercise shows:** the backup console used the same login as everything else. One change makes this case half as bad: a copy that no daily administrator can delete.

### Problem 2: Salaries go to the wrong account

**Company:** a school trust with nine schools and 700 employees. Office mail in the cloud. Salaries are paid on the 25th.

**Round 1 (24th, 15:10).** A teacher asks payroll why she got a text message confirming her "new bank details". She didn't change anything. Payroll finds a mail from her own address, sent yesterday.

- What do you ask payroll to do in the next ten minutes?
- What do you do with the teacher's account, and in which order?

**Round 2 (15:50).** There were eleven changes of bank details this week. Six came from the real mailboxes of people who had signed in on a false page, sent to them as a "shared document". An inbox rule moves replies with "bank" into an archive folder.

- How do you find out if there are more than six?
- What do you do about the payment run that starts at 18:00?

**Round 3 (16:30).** You run the incident in a video call. Fourteen people are in it, and you know twelve. Then somebody writes in the chat: "Can you share the list of affected accounts?"

- What do you do in this moment?
- What do you tell the staff today?

#### Solution

**Round 1.** Payroll stops **all** changes of bank details since the last payday and marks them as unconfirmed. They look for similar mails. They don't reply to them, they call.

For the account: block sign-in, end all sessions, note and then remove what she doesn't know (login methods, mail rules, app permissions, devices), set a new password, then open it again and watch it. If you only change the password, a stolen session goes on. Save the sign-in log and the mail first, or in parallel.

**Round 2.** Search for the attacker, not for the victims you know. Take the addresses, device names and times of the six sign-ins, and search for them in **all** sign-in logs. Search all mailboxes for rules with "bank" or "payroll", and for the mail with the shared document: who received it, who clicked. Expect more than six.

The payment run: hold back the changed people, pay the rest on time. For the eleven and everybody else with a change this month, payroll calls the number from the personnel file. If that can't be finished by 18:00, those people are paid tomorrow by a separate run. Nearly all 700 people get their money, and a few wait a day. Stopping everything would be the easy and expensive decision.

If money has already gone, call the bank first, now, then the police.

**Round 3.** Don't answer in the chat. Say aloud: "I need everyone to give their name and role with the camera on." Remove who doesn't. It's known that attackers join such calls to listen, and they may be in the mailbox from which the invitation was sent. Move to a prepared channel outside of the school's login, and phone people to get them there.

**To all staff today,** by a channel that isn't only mail, for example through the head of each school: what the mail looked like, what to do if you entered your password ("call, it's fine, we need to know"), and that payroll will never change an account because of a mail.

Personal data was reachable in the mailboxes, some of it about children. So legal and the data protection officer should have been in since round 1.

**What the exercise shows:** two rules. A bank change needs a call to a known number. And login needs a method that a false page can't pass on, first for payroll, IT and heads of school.

### Problem 3: The supplier writes on Sunday

**Company:** you make booking software for 900 hair salons. Your support team uses a ticket tool from another company, connected to your product with an API token.

**Round 1 (Sunday, 09:20).** A mail from the tool's maker: "We identified unauthorised access affecting a limited number of customers. We have no evidence that you're affected. No action is required."

- Do you wait? What do you do today?
- What is in that tool? Who knows?

**Round 2 (11:00).** The token between the tool and your product can read all salons' customers. Your log shows calls with it from a new address since Thursday, 40 times the normal number.

- What do you do first?
- Is this now their incident or yours?

**Round 3 (14:00).** A journalist asks: "Can you confirm that data of 900 salons was stolen?" At the same time a salon owner writes: "Do I have to tell my clients?" The supplier hasn't answered your call.

- What do you say to each?
- What do you send to the 900 salons, and when?

#### Solution

**Round 1.** "No evidence" isn't "no". You don't know what they looked for. Today:

1. Find out what connects you: tokens, single sign-on, webhooks, files. The person who set it up is probably no longer in the team, so look in the product's list of tokens.
2. Look at your own logs, because that's evidence that you control.
3. Replace the token. It costs an hour of support. Doing it "unnecessarily" is cheap.
4. Ask the supplier concrete questions in writing: since when, which systems, which data types, how they'd know if we were affected.

In the tool itself: tickets with names, screenshots, perhaps passwords that salon owners typed. Take a sample of fifty and look.

**Round 2.** Revoke the token now, if you didn't replace it in round 1. Save the logs. Then count: which calls, which salons, which fields, from Thursday on.

It's yours. The door was at the supplier, but the token had your name on it and the data belongs to your customers. You're a processor for 900 salons, which are the controllers. So you inform them without undue delay, and their clock for the authority depends on your message.

Also ask what else the attacker could reach with what they read. Were passwords in the tickets?

**Round 3.** One person speaks to the press, with a prepared line that's true: "We found unauthorised access to a connection between our product and a service provider. We've closed it. We're informing our customers directly today and will publish what we know." No number, no "stolen", and no blaming the supplier.

To the salon owner: "You'll get the facts about your salon today: which data, how many of your clients. You decide with your adviser whether to report. Here's the form of your authority, and a draft that you can use." 900 small businesses don't have a lawyer. Help makes the difference between an angry customer and one who stays.

The first message goes to all salons this afternoon, with what's known and the time of the next one. The second has each salon's own numbers.

**What the exercise shows:** a token that can read everything, for a tool that needs names of salon owners. A list of all such connections, with owner and rights, would have saved the first two hours.

### Problem 4: The good colleague who leaves

**Company:** a maker of medical devices, 400 people. A sales manager leaves for a competitor in two weeks.

**Round 1.** An alert: this person downloaded 6,200 customer records yesterday at 21:00. The usual number is 30 a day. The head of sales says: "I knew it. Lock everything and call the police."

- What do you do in the next hour, and what don't you do?
- Who has to be in the room?

**Round 2.** You see a second fact: the download was made with a report that this person builds each quarter, for the regional plan. The quarter ends this week. There's also an upload of 1.2 GB to a private cloud folder, on the same evening. You can see the name of the folder: "wedding photos".

- What do you know now, and what not?
- May you look into the private folder?

**Round 3.** HR talks with the person. They say: "The report is my job. I needed the photos off my work laptop before I return it." In the log you find that 40 files named `offer_*.pdf` were in the same upload.

- What does the company do now?
- What would you change afterwards?

#### Solution

**Round 1.** An alert about a person isn't a verdict. Save the logs quietly, and limit the damage in a way that doesn't accuse anybody: no bulk export for this account, while normal work continues. Don't lock everything, don't search the desk, don't tell colleagues.

In the room: HR, legal, the head of security. In some countries the staff representatives too. The head of sales isn't in it as a judge. It's a small group, because if the suspicion is wrong, a rumour does lasting harm.

**Round 2.** You know that a report was made for which there's a good reason, and that 1.2 GB went to a private place. You don't know if the two belong together.

You may not log in to the private folder, even if the browser on the work laptop is still signed in. It's their account, not the company's. What you can use are the company's own records: names and sizes of uploaded files from the company's own device, if policy and law allow that monitoring. Legal says yes or no before you look.

**Round 3.** Now there's something concrete: 40 offers that belong to the company. Check too if the 6,200 records were in the same upload. The normal way is a talk with HR and legal: the person returns the files, deletes their copy in their presence, and confirms it in writing. If they refuse, or the files were passed on, lawyers take over. Going to the police is a decision for management and legal, not for IT.

The tone matters. "We found 40 offers in your upload. How did they get there?" It may be a folder that was copied without looking. It may not.

Offers can contain personal data of customers. If they left the company's control, legal and the data protection officer look at whether it's a breach to report.

**Afterwards:**

1. When somebody resigns, a normal step starts for **everyone**: exports limited, a talk about what may be taken, a legitimate way to get private photos off the laptop. No suspicion, just routine.
2. Nobody in sales needs 6,200 records in a file. The plan can live in the reporting tool.
3. The alert gets the context "quarter end, usual report", so that the next analyst sees it.

**What the exercise shows:** the hardest part of an insider case is to be fair and fast at once. Agree on the group and the steps before there's a name.

### Problem 5: No patch, no proof

**Company:** a logistics firm, 1,100 people. 600 of them work through a VPN device at the edge of the network. It's Wednesday, 10:15.

**Round 1.** The maker of the device publishes: a hole that allows running code without a login, already used in attacks. No patch yet, "expected in two days". A setting that lowers the risk exists and switches off one function. Your monitoring shows nothing unusual.

- Do you switch the VPN off? What does it cost?
- What do you need to know, and from whom, in 30 minutes?

**Round 2 (13:00).** The device keeps its own logs for two days, and they were never sent anywhere else. In your firewall log, somebody finds a connection **from** the VPN device to an unknown address, each night for six nights.

- What does that change?
- What do you do before anybody repairs the device?

**Round 3 (Friday, 09:00).** The patch is there. The head of operations says: "Install it and turn everything back on. We've lost two days."

- What do you answer?
- What do you check in the rest of the network?

#### Solution

**Round 1.** Compare the two damages for the next two days, aloud. Off: 600 people can't work remotely, perhaps dispatch for the night too. On: somebody may run code on a machine that sits between the internet and everything else.

Ask: does the setting really close this hole, or only one path? Who is truly needed? Can those people work another way, such as cloud tools without the VPN, or from the office?

A reasonable decision: apply the setting now, move the 60 people who run dispatch to another path today, and switch it off tonight unless the maker confirms the protection. Another team may decide to switch off at once. What matters is that a named person decides by 10:45, with the reason written down.

"Our monitoring shows nothing" has little weight. Few companies see what happens inside such a device.

**Round 2.** Almost everything. Ask the maker one question: is this address your own update or statistics service? Until there's a clear yes, treat it as an incident. A device that opens connections each night, before the news was public, was probably attacked before the advisory.

Take the device off the network now, whatever you decided in round 1, but leave it switched on: its memory is evidence. Then save its logs and memory or a full copy, following the maker's or a responder's instructions. The oldest log lines disappear every hour, and the first four nights are already gone. Copy the firewall logs of the past months to a safe place. An update or a reset now would destroy the evidence and might leave the attacker's changes in place.

Call an incident response firm. Legal starts to look at reporting duties.

**Round 3.** "The patch closes the hole. It doesn't remove somebody who came through it a week ago or earlier. If we turn it on today, we may invite them back with our own help."

The device is replaced or rebuilt from the maker's clean image, not only updated. Everything it knew is new: administrator passwords, the certificate's private key, the account that it uses to read the directory, the shared secrets. All sessions end, and all users who logged in during that time get a new password.

**In the rest of the network:** where did the device's directory account log in? New administrators, new scheduled jobs, connections from the device's internal address to servers that it never talked to, the same unknown address in other logs.

For operations, offer a date and an interim solution, not only a no: "Dispatch has worked since yesterday. The first 200 people get access through the new way on Monday."

**What the exercise shows:** logs of edge devices belong in a central place, for more than two days. And a company should know beforehand how it works for a week without its VPN.

## Interview questions

### Q1. What is a tabletop exercise, and what is it good for?

It's a moderated conversation about an invented incident. The group says step by step what it would do, and the moderator adds news that makes it harder. No system is touched.

It's good for finding gaps between people: who may decide to cut off a warehouse, who has the lawyer's number, what we tell customers after two hours, which plan nobody can open when the login is down. It's cheap: 90 minutes for eight people.

It doesn't show that the technology works. If somebody says "we restore from backup in four hours", that's a claim. I write it down and test it in a separate drill.

So I use both. A tabletop twice a year with management and the people on call, and small technical drills more often. The tabletop tells me which drill is most needed.

### Q2. You've never had an exercise in your company. How do you run the first one?

Small and soon. I choose one case that everyone finds believable, usually ransomware or a hijacked mailbox, and one goal, such as "do we know who decides?"

I talk to one engineer beforehand, so that the details are right. I write a situation and three injects on one page. I invite six to eight people: on call, IT lead, someone from management, communication, legal or data protection. 90 minutes, 20 of them for the review.

At the start I say that we test the plan and not people. I moderate, a second person writes, and I ask "who exactly, and how do you reach them?" again and again.

At the end the group picks three to five repairs, each with a name and a date. After six weeks I check them.

There are free packages with ready cases, for example from CISA in the US and the NCSC in the UK. I'd use them for ideas and put our own systems in.

### Q3. What makes a good inject, the news that a moderator adds during a tabletop exercise?

It takes away something the team was relying on. A person is on a plane. The log goes back only two days. The backup is there and nine days old. The supplier doesn't answer. A journalist calls.

A bad inject only adds volume: ten more servers, five more alerts. The team does the same again, more loudly.

It should force a decision, and both options should cost something. "Do you stop the payment run for 700 people because of eleven changes?" is a good one, because somebody has to find the middle way.

It must be believable. If people say "that can't happen here" and they're right, I've lost the room. So I check it with an engineer first.

And I keep one or two in reserve. If the team is fast, I take away their strongest player. If they're stuck, I give them a fact. The aim is that they reach the hard decision, not that they fail.

### Q4. What is wrong with this plan for an incident exercise?

```text
Title:     Cyber readiness 2027
People:    35, from all departments
Time:      3 hours, once a year
Scenario:  hackers attack all systems, the power fails,
           and the CEO is kidnapped
Result:    a certificate for everybody
```

35 people can't have a conversation. Five will talk, thirty will read mail. I'd take eight and choose them by the decision that we want to practise.

The scenario has everything in it, so nobody believes it and there's no decision to make. One realistic event with three turns is harder.

There's no goal. "Readiness" can't be answered with yes or no. "Can we reach customers within two hours if mail is down?" can.

The result is a certificate. It should be a list of three to five repairs with owner and date, and a check after some weeks.

And once a year for three hours is too rare to build a habit. I'd do 60 to 90 minutes twice a year, with short rounds inside the technical team in between.

### Q5. In a tabletop exercise, the infrastructure lead says: "No problem, we restore from backup." What do you ask?

I ask questions until it's a plan or a gap.

Which backup, from when? Who can start it, and does that person's login still work now? Is the backup console reachable from the network that we just cut? Could the attacker's account have deleted it? Where do we restore to, since we can't use the infected servers?

How long does it take for the largest system, measured, not guessed? In which order, because the application needs the login service and the database first? How do we know that the backup doesn't contain the attacker's changes?

And who tells the business that the last 14 hours of orders are missing?

I'd do it in a friendly voice. The aim isn't to catch the person. Usually we find two or three things that nobody has tried. I write "restore of the order system, measured, by March, owner X" on the list, and that sentence is worth the whole meeting.

### Q6. Your tabletop exercise went perfectly. Everybody knew what to do. Are you happy?

I'd be suspicious. Either we're good, or it was too easy.

I'd check a few things. Did somebody know the scenario before? Did one experienced person answer every question? Did we accept sentences like "we'd inform the authority" without asking who writes it and where? Was everyone available, on a weekday morning, with all tools working?

Next time I take away the comfort. The strongest person is on holiday and only listens. It's Saturday night. The chat system is part of the incident. The attack comes through a supplier.

I'd also test the claims from this round in reality. If they said that isolating a laptop takes five minutes, we do it on Thursday with a test laptop and a clock.

If the harder one goes well too, I'm happy and say so. People should hear when they're good. Then I'd choose another kind of case, not a fourth ransomware.

### Q7. How do you make sure that a tabletop exercise changes something?

By leaving the room with few, small, owned repairs. At the end the group chooses three to five, not me alone. Each has one name and a date, and goes into the normal backlog.

I sort by what blocked us longest. If the group lost ten minutes because nobody could open the plan, the printed copy is first, even if it looks less impressive than a new tool.

I send one page the same day: what we played, what worked, what didn't, who does what. No names next to mistakes.

After six weeks I look at the list. What's open goes to the management member who was in the room. That's one reason why I want one there.

And the next exercise begins with the last one's findings. If we again can't find the insurer's number, everybody feels it. For an audit, this page and the closed items are also good evidence that we practise.

### Q8. During a tabletop exercise, a director gets angry with an engineer who gives a wrong answer. What do you do?

I step in at once and calmly: "Good that we see it here and not in the night. The question is why the plan doesn't answer it. What would have helped you?" That moves the attention from the person to the plan.

In the break I speak with the director alone. I explain that the next wrong idea won't be said aloud if this one is punished, and then we find it in the real incident. Most understand it quickly. I may ask them to say something in the second half, such as one thing that they didn't know themselves.

Afterwards I talk to the engineer too, so that they don't leave with that moment.

To prevent it, I tell the leaders beforehand what their role is: speak last, ask instead of judging, and decide when it's your turn. And I open with a sentence from the top person: "I expect gaps today. If we find none, we've wasted the time."

### Q9. An interviewer plays an incident with you and keeps adding bad news. How do you handle it?

I treat it as a real one and talk aloud. First I ask two or three questions: what do we see, since when, who is affected? Then I say what I assume and act, because waiting for every detail is a wrong answer too.

I keep an order: limit the damage, save evidence, find the extent, inform people, repair, learn. For each step I name who does it, since I wouldn't do all of it alone.

When the interviewer takes something away, such as the endpoint logs, I don't argue. I say what I lose and what else could tell me: network logs, the login system, the user.

I say "I don't know" when it's true, and how I'd find out. And I name the decisions that aren't mine, like paying a ransom or informing the authority, and what facts I'd bring.

At the end I summarise in three sentences where we stand. In a real call people need exactly that, and it shows that I still have the overview.

### Q10. An attacker might be listening to your incident call. How do you prevent that?

It's a known behaviour: official advice from 2025 on one group warns that its members join such calls to learn how defenders react.

As soon as one of our own accounts is taken over, I assume that chat and mail are read. So the team moves to a channel outside our normal login, prepared before: another tenant or a messenger group, with the phone numbers on paper.

At the start, the lead does a roll call: name and role, camera on. Unknown entries are removed, and a colleague who knows the person calls them back. The link isn't posted in an open channel. Latecomers go through a waiting room.

New passwords and the list of affected accounts never go into the chat.

I'd practise this in every exercise by adding one unknown participant. The first time, usually nobody asks. After that, somebody always does.

### Q11. How do you convince management to spend 90 minutes on an incident exercise?

I'd avoid the word cyber and take a business question: "If orders are down on Friday evening, who may tell the drivers to go home, and what do we tell the supermarkets?" Management owns that decision, and most haven't talked about it.

I say what I need: one date, eight people, 90 minutes, and what they get: three concrete repairs and a clear answer to who decides.

I use an official example. The British retailer Co-op told Parliament how it cut its own access quickly in April 2025 and avoided the encryption. Such a decision needs somebody who knows that they may take it.

There are outside reasons too. Customers, insurers and auditors ask if we practise, and under rules such as NIS2 the management itself is responsible for the measures.

If they still hesitate, I offer 30 minutes at the end of an existing meeting, with one round. In my view, the first silence after "who decides?" convinces better than any slide.

## Recap

- A tabletop tests decisions, roles and phone numbers. Claims such as "we restore" need a technical drill.
- One goal, one believable case, three injects that take something away, six to eight people.
- Ask "who exactly, and how do you reach them?" until there's a name and a number.
- Keep plan, numbers and a second channel outside the systems that may fail.
- Cut off what still works if it can be reached from the infected part.
- Save evidence before an update, a reset or a rebuild. A patch doesn't remove an attacker.
- Check who is in the call. Speak to the press with one voice and only with facts.
- With people under suspicion: a small group, fair steps, no look into private accounts.
- Finish with three to five repairs, one owner and a date each. Start the next exercise with them.
