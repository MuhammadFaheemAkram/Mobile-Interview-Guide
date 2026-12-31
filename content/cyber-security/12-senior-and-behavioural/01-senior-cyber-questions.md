---
title: Senior Cyber Security Questions
summary: "Judgement for security leads: who may stop production at night, a fixed budget, a team in too many alerts, AI that closes tickets, a machine that can't be updated, a bought company, a ransom and a leaver with 9,000 files."
level: senior
tags: [cyber-security, leadership, risk, soc, trade-offs]
checked: 2026-12-30
---

## Overview

```text
03:07  Alert, high: SRV-ORDER-02 packs and copies 31,000 files
03:10  Night analyst cuts the server off from the network
03:14  Warehouse calls: scanners dead, 40 people waiting
04:44  Administrator reached: "That's my new backup script."
04:45  Server back online
```

Was the analyst wrong? In the review next morning, two people disagree. The head of the warehouse says that 95 minutes of a night shift are gone and that somebody should have asked first. The head of IT says that with real ransomware, three minutes would have been excellent.

Both are right, and that's the trouble. The mistake was made weeks earlier. Nobody had decided what a person alone at night may switch off, who must be reachable, and how a planned change gets known to the people who watch.

Senior questions in this field are nearly always of this kind. The technical part is short. The rest is about people, money and time, decided with half of the facts. The interviewer describes a situation and waits: does the candidate reach for a tool, or do they ask who pays for a wrong decision?

There's rarely one right answer. They want to hear what you'd do by default, what it costs others, who has to agree, and which fact would turn your decision round.

> [!NOTE]
> The answers are in the first person so that you can say them aloud. All situations and amounts are invented unless a source is named. Put your own true cases in their place. Questions about risk in **code**, such as a release with an open hole, are in Senior Security Questions in the App & API Security track.

## How to think about these questions

### Decide before the night

At 03:10, nobody can weigh a warehouse against a break-in. The weighing can be done in daylight, with the people who own the systems. For an alert that might be real, there are two ways to be wrong: you stop something healthy, or you wait while something burns.

If you know roughly what each costs, you can say from which probability on it's cheaper to act first:

```python
def isolate_if(stop_cost, wait_cost):
    """Share of real alarms above which cutting off first is cheaper."""
    return stop_cost / (stop_cost + wait_cost)

for name, stop, wait in [
    ("office laptop", 100, 50_000),
    ("order server, night shift", 9_000, 250_000),
    ("order server, Monday 10:00", 60_000, 250_000),
    ("packaging line control", 400_000, 250_000),
]:
    print(f"{name:27} {isolate_if(stop, wait):6.1%}")
```

```text
office laptop                 0.2%
order server, night shift     3.5%
order server, Monday 10:00   19.4%
packaging line control       61.5%
```

The amounts are guesses, and that's fine. A laptop is cut off at the slightest doubt. The order server at night too, if one alert in twenty-five of this kind is real. On Monday morning you'd want one more fact. The packaging line needs a person who knows it.

Don't show the percentages to the warehouse. Show the result: a list with a few groups of systems, and who may do what. The person on duty hears about it in every case.

```mermaid
flowchart TD
  A["Alert that may be real"] --> B{"Laptop or test system?"}
  B -->|yes| C["Cut off, then ask"]
  B -->|no| D{"Would a stop be worse?"}
  D -->|yes| E["Call the owner on duty"]
  D -->|no| F["One check, 5 minutes, then cut off"]
```

### Whose decision is it?

You own the facts, the options and a clear recommendation. The business owns the risk. Some things belong to neither of you:

| Decision | Who |
| --- | --- |
| Cut off a laptop | The analyst on duty |
| Stop the shop on a Saturday | A named manager, reachable, with a deputy |
| Pay a ransom | Managing board with lawyer and insurer |
| Search an employee's mailbox | HR and legal, and the works council where there is one |
| Tell the authority | Legal, advised by the data protection officer, on your facts |

If you're asked about one of the last three and answer it alone, that's the mistake they were looking for.

### People are the largest number

A plan that says "we monitor around the clock" is a plan about people. A year has 8,760 hours. Somebody who works 38 hours a week, with six weeks of holidays and two of illness and training, is there for 1,672. One chair that's always taken therefore needs **5.2 people**, and two chairs need more than ten. Before you propose something, say who does it on 26 December.

> [!SENIOR]
> Give your answer an end. "I'd do this for three months, and then I'd look at two numbers: how many alerts reached a person, and how long the real ones took." A plan without a date for looking back sounds like a belief.

## In practice

### One page for the board

The board has ten minutes for security, four times a year. This is enough:

```text
What could hurt us most
1 Production stops        now 4 to 6 days, in summer 2 days
                          next: full restore test in May
2 Payment to a fraudster  was open, closed since January
                          call-back rule for new bank details
3 Customer data copied    noticed after weeks, in summer after a day
                          next: night monitoring from March

We need a decision: the old machine in hall 2, new (180,000)
or behind its own wall (12,000, risk stays, look again in a year)
Known gaps: two suppliers still have shared logins
```

Three risks in the words of the business. A direction. One decision with two prices. And the gaps, named before somebody asks.

### After the wrong alarm

This is what the company from the beginning could change in one week:

```text
Before     Changes were announced in the IT channel only
Now        New scripts on servers go into the shared calendar,
           which the night analyst sees next to the alert
Before     "Isolate if in doubt"
Now        Groups of systems on one page, signed by operations
Before     The administrator's number was in a file on the server
Now        On-call list on paper and in the phone, tried monthly
Unchanged  The analyst's three minutes. We said thank you for them
```

The last line is the most important one. An analyst who's criticised for acting will wait next time, and next time it may be real.

## Pitfalls and interview traps

> [!TRAP]
> **Buying your way out.** The interviewer gives you a problem with people, and you answer with a platform. Ask first who'd work with it on a Sunday.

> [!TRAP]
> **The brave decision that isn't yours.** Paying, reading private mail, informing the press. Say who decides and what you bring to the table.

> [!TRAP]
> **Certainty about costs.** "A breach costs 4.99 million dollars" is the average of about 600 companies in IBM's study of 2026. It says nothing about a wholesaler with 90 people. Calculate one bad week of your own company.

> [!TRAP]
> **Everything at once.** Twelve measures in the first quarter means that none gets finished. Name two, and say what you leave.

> [!TRAP]
> **No cost for others.** Every measure takes something from somebody: seconds, comfort, a favourite tool. If you don't mention it, they think that you don't know.

## Interview questions

### Q1. May a security analyst alone at night cut off a production server?

Yes, for the servers for which we've decided that in advance. Without that decision, no answer is good: either they wait for a manager who's asleep, or they stop something that costs more than the attack.

So I'd sort our systems into a few groups together with operations. Laptops and test systems: cut off first, ask later. Normal servers: one quick check, five minutes at most, then cut off. Machines, medical devices, everything where a sudden stop could hurt people or cost more than the attack: call the person on duty.

The check matters. "Is there a planned change?" takes a minute if the calendar is in front of them, and it catches false alarms like a new backup script.

And I'd protect the analyst. If they follow the page and it was a false alarm, that's the price of the rule and not their mistake. If I blame them once, the whole team will hesitate for a year.

What would change my view: a system where stopping is worse than most attacks. There I'd put more money into walls around it, so that nobody has to make that choice at night.

### Q2. You get 300,000 a year for security in a company with 400 people. How do you spend it?

I'd start with what we could lose, in one conversation with the management: which three days would be the worst? Usually it's a standstill, a large false payment, and customer data in public.

Then I'd check the basics, because they cost time more than money: strong login for everybody, separate administrator accounts, updates, a protected backup. If these are missing, the first money goes there, perhaps 40,000 for keys, backup and help.

About 130,000 would go to people: one good engineer who can also automate, and part of a second position. A tool without a person is wasted. Around 60,000 for a service that watches at night, because we can't do that ourselves. 40,000 for a test and for training of finance and the help desk. And a reserve of ten percent, because something always comes up.

What I'd leave out in the first year: our own monitoring platform, and a certificate, unless a customer pays for it with a contract.

I'd give the management the list of what stays open. And I'd ask for the same amount next year before I ask for more, because a team needs to know that it will still be there.

### Q3. Would you build your own security operations centre or buy the service?

For most companies below a few thousand people, I'd buy the night and keep the judgement.

The arithmetic decides a lot. One seat that's occupied day and night needs about five people, and nobody should sit there alone. So it's ten salaries, before the first licence. And good people don't stay for a job in which nothing happens at night.

A service has ten people for many customers and sees more attacks than we do. What it lacks is knowledge about us. It doesn't know that the finance team works late at the end of the quarter. So I'd keep two or three people inside who know our systems, write our own rules, and lead when it's serious.

In the contract I'd look at four points: which sources they read, what they may do without asking, how quickly a person calls, and whether we get our rules and logs back when we leave.

I'd build it myself if we're large, if a law keeps our data inside, or if our systems are so special that an outsider can't judge an alert.

### Q4. What is wrong with this monthly security report?

```text
Attacks blocked            1,482,113   (+12%)
Alerts handled                 9,640   (+31%)
Average time per alert       2.1 min   (-40%)
Phishing test, clicked           4%    (goal: 0%)
Incidents                          0
```

None of these numbers helps anybody to decide something, and three of them reward the wrong behaviour.

"Attacks blocked" counts the noise of the internet. It rises by itself. "Alerts handled" rises when the rules get worse. Two minutes for an alert, 40% less than before, may be progress through automation. It may also mean that people close them unread. I'd take twenty closed ones and look again.

Zero clicks is a goal that nobody reaches, and it teaches people to hide a click. I'd rather count how many reported the mail, and how quickly the first one did.

Zero incidents could be the best news or the worst. Did we test in this month whether we'd notice one?

My version has four lines: how long from the first trace to a person looking at it, in the slowest case. How many of our known attack steps we can see, tested. How long the last restore took. And which weakness is open for longer than we promised, with its owner.

### Q5. A competitor was stopped for three weeks by ransomware. The board asks: "Could that happen to us?" What do you say?

"Yes, it could. What I can tell you is where we'd stop it and how long we'd stand still."

Then I'd go through what's publicly known, step by step, and only what's confirmed by the company or an authority. In the first days, much of what's in the news turns out to be wrong. For each step I'd say: we have a barrier, we'd see it, or we have nothing.

For example: they came in through a call to the help desk. Our help desk calls back since spring. We tried it in June, and one of ten attempts got through. They reached the backups. Ours are separate, and the last full restore took two days.

Then one honest gap, with a price. "Suppliers log in to our production network with shared accounts. To close that, we need 25,000 and eight weeks."

I don't say "we're better protected than they are". I don't know that, and they may have thought it as well.

And I use the moment, because in three months nobody will ask. But I ask for what was already on my list, not for a new toy.

### Q6. A machine in production runs on an operating system that gets no updates any more. The manufacturer forbids changes, and a new one costs 400,000. What do you do?

I treat it like something fragile that I can't repair: I control who can touch it.

First I find out what it really needs. Often it's two connections: it gets jobs from one server and sends data to another. Then it moves behind its own wall, and only these two are allowed. No internet, no mail, no way from the laptops. USB sticks go through a machine that checks them.

The manufacturer's remote access is the usual hole. It gets switched on for the time of a repair, with a personal login, and somebody watches.

Then I plan for the day when it still goes wrong. Do we have a copy of its disk and its settings, and has anybody tried it on a spare part? How long can the company work without it?

This costs perhaps 12,000 and lowers the risk a lot. It doesn't remove it. So it goes into the register with an owner in production and a date once a year, and the replacement goes into the investment plan. What I'd refuse is the sentence "it has always worked", because so far nobody had reached it.

### Q7. A hole in your VPN device is being used by attackers right now. The update means an hour without access, and it's the busiest day of the year. What do you do?

I'd push for doing it today, and I'd bring a way that hurts less.

First the facts, in fifteen minutes: do we have this version, is the affected function switched on, can the internet reach it? If one answer is no, there's more time.

If all are yes, I ask who needs the VPN this very hour. Often the busy part, the shop or the warehouse, doesn't use it at all. Then an hour at lunchtime is annoying and not dangerous.

If it really can't be today, we need something in between: allow only known addresses, or switch off the affected function if the vendor says that this helps. And a person who watches the device's log until tonight. "We wait until Monday" without anything isn't an option for a hole that's in use.

Before the update, we save the device's logs, and its memory if the vendor describes how, because a restart can wipe traces.

After the update, the work isn't finished. The hole was in use before we closed it, so somebody may already have been there. We end all sessions, change the passwords and keys that the device knows, and look for new accounts.

The decision about the hour belongs to the business. I'd write down who took it and what I'd recommended.

### Q8. Your team gets 900 alerts a day. Two of six people have resigned. What do you change?

Not the people first. The number is the reason why they leave.

This week I'd take the ten rules with the most alerts and count how often each one led to something in the last three months. In most teams, a few rules make most of the noise. Those without a single hit are switched off or changed to a daily summary. I'd write that down and have it signed, because it's a risk, just a small one compared with 900 unread alerts.

The next month, each remaining rule gets an owner, a reason and a first step. "Look into it" isn't a step. And the boring part of each alert, who is this person, which device, what else today, gets collected automatically.

At the same time I'd talk with the two who are leaving. They know best what's wrong, and they've nothing to lose.

For the four who stay: a day a week without alerts, to write rules or to learn. It sounds like luxury with fewer people. But it's the reason for which good people come and stay.

My measure would be the share of alerts that led to an action. If it's 1%, we're running a spam filter by hand.

### Q9. Should AI close security alerts on its own?

Some of them, and with proof. I'd divide by what happens if it's wrong.

Reported phishing mails, for example: hundreds, similar, and a wrong decision can be corrected. There I'd let it close, and a person checks a sample every week. An alert about a new domain administrator or a login of the finance director I wouldn't let it close. It may collect everything, write a proposal and save us ten minutes.

I'd be careful because of how such systems fail. In a test of October 2026, five simple set-ups with language models dismissed 40 to 70% of the real attacks. When a search came back empty, they took it as good news. That was a laboratory, not our system, but I'd look for exactly that habit.

So before it starts, I'd run it next to people for a month, on the same alerts, and I'd mix in tests of our own. I'd count the missed ones, not the hours saved.

Two rules stay. "No data" is never a reason to close. And the text in logs is partly written by attackers, so it could try to give the AI instructions.

### Q10. An employee has resigned and downloaded 9,000 files in the last week. What do you do?

I look at the facts, and I don't look at the person's private life.

First: is it unusual for this role? A designer who takes a project to a new laptop looks the same. What kind of files, where did they go, to a company device or to a private storage?

I don't talk about it in the team, and I don't confront the person myself. I go to HR and legal with half a page: what we know, what we don't, what could explain it. What we may look at next is their decision, and in some countries a works council has to agree. That protects the employee, and also us, because evidence collected without a right to it can be worthless.

What I can do without accusing anyone: the logs we already have are kept from being deleted, sharing to private accounts can be limited for everybody, and access ends on the last day as planned, or earlier if HR decides so.

Often it ends with a conversation: "You've copied files. Which ones do you need?" Many people think that their work belongs to them.

Afterwards I'd ask why the whole customer archive was open to this role at all.

### Q11. Ransomware has stopped the company. The managing director asks you: "Do we pay?" What do you answer?

"That's a decision for you with the lawyer and the insurer. I'll tell you what I know, so that it's a good one."

Then four facts. Can we restore without them, and how long does it take? Which data did they copy, and what does it mean if it's published? What do we know about this group, does its key work? And who has to be asked: the police, the insurer, the authority?

I'd say clearly what a payment buys. A key, perhaps, with which decrypting takes days as well. A promise from criminals that they'll delete data, which nobody can check. It doesn't remove them from our network.

There's also the law. Paying a group that is under sanctions can be punished, even if we didn't know who it was. In some places, public bodies may not pay at all, or a payment must be reported. The lawyer has to check that today.

I have an opinion: with working backups, no. I'd say it if asked. But I'd make sure that nobody in IT writes to the attackers before the decision, not even "to buy time".

### Q12. Your company has bought a smaller one. On Monday, both networks are to be connected. What do you do?

I'd try to turn "connected" into "able to work together". On Monday people need mail, calendars, chat and perhaps two applications. None of that needs a direct line between two networks.

So for the first day: accounts for them in our system, with our second factor, on devices that we give out or at least check. That's a week of work and not a year.

Before a line between the networks, I want to know what I'm connecting. In the first two weeks I'd look with their administrator: what can the internet reach, who has administrator rights, which systems are without updates, was there an incident in the last two years? And I'd ask for permission to run our endpoint protection on their machines, and let it look for a few weeks. It has happened that a buyer got an attacker with the purchase: Marriott bought Starwood in 2016, an intruder had been in Starwood's network since 2014, and it was noticed in 2018.

Then we connect in pieces: this system to that one, with a wall in between.

I'd treat their IT people well. They know the weak places, and they're afraid for their jobs. If the first thing they get from us is a list of their mistakes, they'll tell us nothing.

The order I'd bring to the project lead: what works on Monday, what in week six, and what I need for it.

### Q13. One vendor for everything, or the best product for each task?

For most companies, I'd take few vendors and make exceptions where I can give a reason.

Each product needs somebody who knows it, a connection to the others, and an hour a week. A team of three can run four or five tools well. If it has fifteen, each one is run badly, and the gaps are where they meet. A suite with a "good" in each subject then beats a collection of "very good" that nobody configures.

The price is dependence. If that vendor has an outage, or its update stops our machines, everything stops at once. In July 2024, one faulty update of a widely used endpoint product took millions of Windows machines down in a morning. And when the contract ends, they know that we can't leave.

So I'd keep some things apart on purpose: the backup, the emergency accounts, and a way to talk when the main system is down. I'd have updates go to a small group first, where the product allows it. And our logs and rules stay in a form that we can take with us.

The exception is where our risk is special. A bank buys its fraud detection separately, whatever the suite promises.

### Q14. A red team got full administrator rights in two days, and nobody noticed. You have to present that. What do you say, and what do you do next?

I say it in the first sentence. "They needed two days, and we didn't see them." Everything after that is more credible.

Then I tell the way as a story with three stations and without names: a call to the help desk, an old service account, an administrator who was logged in on a normal server. For each one: what would have stopped it, what would have shown it.

I'd present it as something that we bought. A real attacker wouldn't have sent a report.

For the next step I don't take the list of 34 findings from top to bottom. I ask which two changes would have broken this path and most others like it. Probably separate administrator accounts, and an alert on new members in the administrator group. Those get done in 30 days. For the rest we make a plan.

Then we repeat the same steps, together with the red team, in the same room: do we see it now? That costs two days and is worth more than the next big test.

And I'd speak with the person on the help desk before the presentation. They did what our process allowed, and they should hear it from me first.

## Problem solving

### Problem 1: Monday morning, five wishes, one team

You lead a team of three in a company with 700 people. On Monday you have five things on the table:

1. The managing director wants a statement on AI tools by Friday, "everybody's using them already".
2. Finance reports: on Friday, 48,000 went to a new account of a known supplier. Today the supplier asks where the money is.
3. A customer's questionnaire with 180 questions, due on Wednesday, contract worth 2 million.
4. The endpoint protection is missing on 60 of 900 devices.
5. A researcher writes: "Your test system shows customer names", with a screenshot.

In which order, who does what, and what do you say to whom?

#### Solution

**First 2, in the next ten minutes.** Money can sometimes still be stopped, and each hour counts. Finance calls the bank now, by phone, and asks for a recall. Then the police. In 2025, the FBI's process froze 58% of the money in the cases in which it was started. One person from the team looks at the mailboxes, ours and the thread with the supplier: a new forwarding rule, a strange login, a changed domain? If one of our mailboxes is in strange hands, this is an incident with a leader and a record.

**At the same time 5, second person.** Take the test system off the network, keep its logs, thank the researcher within the hour. Then the question whether the names are real. If so, the data protection officer has to know today, because a deadline may be running.

**Then 3, from Tuesday, the third person with sales.** 180 questions are mostly the same 60 in other words. Honest answers, gaps with dates. If Wednesday is too tight, sales asks for two days. With 2 million on the table, a customer prefers that to a wrong tick.

**4 this week, by IT.** Not all 60 are equal. Which of them are servers, which belong to administrators, which haven't been seen for months? The first two groups by Wednesday.

**1 by Friday, half a page.** Which tools are allowed with a company account, which data doesn't go in, whom to ask. An offer, not a ban. A complete policy can follow.

**What you say to the managing director at nine:** "We may have lost 48,000 through a false invoice, and we're trying to get it back. A test system showed customer data and is offline. You'll get facts on both at two o'clock. The AI page comes on Friday as agreed."

**What you learn from it:** the new bank details were accepted without a call. The rule for that is worth more than the other four things together.

### Problem 2: Defend a cut

The company has to save. Your budget goes from 400,000 to 300,000. You have two engineers (190,000), night monitoring (70,000), a yearly test (40,000), a tool for cloud settings (45,000), training (25,000), and a feed with information about attackers (30,000). What do you cut, and how do you present it?

#### Solution

**Cut: the feed, the cloud tool, and the bought training.** That's 30,000, 45,000 and 25,000: exactly 100,000.

**Why the feed goes first:** which decision did it change last year? If nobody can name one, it was reading material. The free warnings of the national authority remain.

**The cloud tool:** the providers have their own basic checks. One engineer spends two weeks on the twelve rules that matter. It's less comfortable, and it holds for a year or two. If the company lived mainly in the cloud, I'd keep the tool, cut the test instead, and find the missing 5,000 elsewhere.

**Training:** the bought course goes. The team does 15 minutes each with finance, HR and the help desk, on real cases. That may even be better.

**What stays:** the two people, because without them nothing gets repaired. The night, because attacks don't keep office hours. The test, because it's the only outside view.

**How to present it:** "With 300,000 we keep people, night watch and the yearly test. We give up three things. For two we have a replacement that costs us about five weeks of work, so the project for the suppliers' access moves from March to May. Until then, that risk stays open, and I'd like you to confirm this." Then stop talking.

The last sentence is the point. A cut has a price, and the person who decides on the cut should see it with a date.

## Recap

- Decide in daylight what may be switched off at night, by whom, for which systems.
- You own facts, options and a recommendation. Payment, private data and public statements have other owners.
- One seat around the clock is more than five people. Buy the night, keep the judgement.
- Report what helps to decide. Blocked attacks and handled alerts don't.
- Where you can't update, control who can reach it.
- After an update for a hole that's in use, look for visitors.
- AI may collect and propose widely, and close only where a mistake is cheap.
- Thank people who acted by the rule, also when it was a false alarm.
- Each plan has a price for others, an owner, and a date for looking back.
