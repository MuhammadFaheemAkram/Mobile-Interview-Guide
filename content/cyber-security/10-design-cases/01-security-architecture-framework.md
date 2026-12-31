---
title: The Security Architecture Framework
summary: "Six steps with a clock for the round where you secure a whole company: questions, what matters and who attacks, a drawing with four paths, decisions with a price, 90 days of work, and how you'd notice a failure."
level: senior
tags: [security, architecture, interview, framework, risk]
checked: 2026-12-30
---

## Overview

The security budget of a fruit wholesaler, for one year, in euros:

| Line | Cost |
| --- | --- |
| New firewall with a support contract | 28,000 |
| Outside test of the web shop | 14,000 |
| Search for the company's name on criminal forums | 10,000 |
| Training with false phishing mails | 9,000 |
| Remote login for the company that services the cold rooms | 0 |

In October, somebody signs in through the last line. It has a password, shared by six technicians, and no second factor. The cold room computer stands in the same network as the server that prints the picking lists. By morning, no lorry has left.

None of the other 61,000 euros was stupid. But nobody had asked the question that comes before a budget: **what must work tonight, and who can reach it?**

A **security architecture round** asks exactly that. You get one sentence, such as "you're the first security person at a food wholesaler with 120 people, what do you do?", and about 45 minutes. In the App & API Security track, the design round is about one product and its code. Here it's about a whole company: people, laptops, suppliers, old machines, money, and a limited number of working days.

This page gives you six steps with a clock, and the wholesaler runs through all of them. The four cases after it use the same steps.

Interviewers push in four places: "you have half the money", "that would stop the warehouse", "what do you do first?", and "how would you know that it still works in a year?"

## The six steps

### The clock

| Step | Clock | You finish with |
| --- | --- | --- |
| 1. Ask first | 0 to 7 | What the company lives from, who is there, what exists |
| 2. What matters, who attacks | 7 to 13 | Three things in order, four attackers, two or three sums |
| 3. The drawing | 13 to 20 | One picture with four paths |
| 4. Decisions with a price | 20 to 31 | Three decisions, each with the option you refused |
| 5. The first 90 days | 31 to 38 | An order of work and the reason for it |
| 6. What goes wrong | 38 to 45 | How each control fails in silence, and who notices |

```mermaid
flowchart TD
  A["Ask, then rank: 13 min"] --> B["Drawing with four paths: 7 min"]
  B --> C["Three decisions with a price: 11 min"]
  C -->|too expensive| A
  C --> D["Order of the first 90 days: 7 min"]
  D --> E["What goes wrong: 7 min"]
```

If you know the framework in the App & API Security track, steps 2 and 3 will feel familiar. Steps 5 and 6 are what makes this round different. A company can't be rebuilt in a sprint, so **the order is part of the design**.

> [!TIP]
> Say the plan first: "I'll ask what the company can't live without, name the likely attackers, draw it, and take three decisions with their price. I keep the last quarter of an hour for the first 90 days and for how I'd notice that something has stopped working." It also protects you from spending 30 minutes on firewalls.

### Step 1: Ask first

Ask only what would change the design. Six questions nearly always do.

| You ask | They answer for the wholesaler | What it changes |
| --- | --- | --- |
| What must work tonight? | Orders until 22:00, picking until 5:00 | The warehouse comes before the office |
| What does a lost night cost? | About 240,000 euros, and fruit doesn't wait | A figure to compare each price with |
| Who works on IT, and when? | Two people by day, and an outside IT firm | Nobody can watch alerts at night |
| Who else gets in? | Cold rooms, IT firm, payroll office | Three doors that nobody listed |
| What is old and can't be changed? | The software of the conveyor belt | It gets a wall around it, not an update |
| What do customers or laws demand? | One supermarket sends a yearly questionnaire | A date, and a reason to get money |

The third question is the one that candidates skip. A design that needs somebody awake at 3:00 is worthless in a company where everybody sleeps.

Then say what is out: the building's alarm system, the lorries' own electronics, attacks by a state.

### Step 2: What matters, and who attacks

Write down three things in order. For the wholesaler: **the night shift can work**, then money leaves only to the right account, then customer and staff data stay inside. Another company has another order. For a law firm, the third one comes first.

Now the attackers. Describe each by what they already have:

| Attacker | Already has | Wants |
| --- | --- | --- |
| Ransomware group | A list of open remote logins, stolen passwords | To stop the night shift and be paid |
| Fraudster | A real invoice from a supplier | One transfer to a new account |
| Whoever breaks a supplier | The supplier's way in | All of its customers |
| Somebody inside, or just gone | A working account | Data, or revenge |

A normal company of this size should expect the first two before anybody else. The third uses the door that nobody listed. In Verizon's report of 2026, a third party played some part in 48% of the breaches it looked at, though not always through a login.

Then two or three **sums, each with a decision behind it**:

- A lost night costs 240,000 euros. Suppose a rebuild takes five nights: 1.2 million. *So 60,000 a year isn't "a lot for security", and it's no reason to spend it on the wrong line either.*
- 120 people, 70 office computers, 40 hand scanners, 12 servers, three outside firms. *Small enough to list everything by hand in two weeks. So we start with a list, not with a tool.*
- 168 hours in a week, and the IT office is open for 40. *For 76% of the time, nobody looks. So watching must be bought.*

> [!SENIOR]
> Tie each of the three things to a person who can decide about it. "The warehouse manager decides how long a scanner may be offline, the finance head decides how a new bank account is confirmed." Security people advise. Owners accept risks. An architecture without owners turns into a list of wishes of one department.

### Step 3: One drawing, four paths

Most candidates draw a network with a firewall in the middle. Draw paths, because an attack follows a path:

1. **Staff:** how does a person get to their work?
2. **Power:** how does somebody with special rights get in, an administrator or a supplier?
3. **Copies:** where do backups go, and who could delete them?
4. **Eyes:** where do logs go, and who looks?

```mermaid
flowchart TD
  P["Staff laptops"] -->|1| ID["One login"]
  S["Admins, suppliers"] -->|2| ID
  ID --> O["Mail and office"]
  ID --> G["Gate to the warehouse"]
  G --> W["Warehouse systems"]
  W -->|3| B["Locked copies"]
  W -->|4| L["Logs, watched"]
```

For each arrow say three facts: who may use it, what they have to show, and the most they can reach. "A cold room technician signs in with a passkey under their own name. They reach one computer, for two hours, after our IT opens the gate. They can't see the print server."

Trace one normal case and one bad one. Normal: a clerk opens the order system. Bad: the technician's laptop is infected. How far does it get? If your finger can move from the laptop to the locked copies without meeting a check, you've found your first decision.

Don't lose time on address ranges, product names or the number of firewalls. Nobody will ask.

### Step 4: Decisions with a price

Take three. Each one gets the same card, and you can say it in about three minutes:

| On the card | Example: how do suppliers get in? |
| --- | --- |
| Choice | One gate for all: own name, passkey, one machine, opened when needed |
| Refused | A VPN for each supplier. Unless somebody maintains tight rules, it opens far more than one machine |
| Refused | No remote access. A technician drives 90 minutes while the fruit gets warm |
| Price | Suppose 4,000 a year and two days of work, plus a call for each visit |
| Stays open | A technician with bad intent can still harm that one machine |
| I'd change my mind | If a supplier needs access daily. Then a fixed time window |

The two "refused" lines are the reason for the card. A choice without an alternative sounds like the only thing you know.

The other two decisions for the wholesaler: who watches at night (a bought service, since one chair that is staffed day and night needs five or six people), and how far to separate the warehouse from the office. There I'd draw one line between the two, and a second one around the conveyor belt. Ten small zones would be better on paper, and two people can't keep the rules of ten zones correct.

> [!NOTE]
> Prices in an interview are orders of magnitude. Say "suppose", say what the price grows with (people, machines, gigabytes), and compare it with the damage. "About 15 a machine and month, 82 computers and servers, so roughly 15,000 a year" is good enough.

### Step 5: The first 90 days

"What do you do first?" has a method. List the ways in, guess the harm of each, and write down what each measure removes per day of work. Then always take the best one that's left:

```python
# yearly harm in thousands of euros: a guess, agreed in the room
ways = {"supplier's remote login": 90, "stolen staff password": 70,
        "hole in the firewall or shop": 60, "malware on a laptop": 50,
        "false invoice by mail": 30}

# measure: (days of work, share of each way that it removes)
work = {
    "close or gate remote logins": (2, {"supplier's remote login": .8}),
    "passkeys and one login": (12, {"stolen staff password": .8,
                                    "supplier's remote login": .3}),
    "patch what faces the internet": (4, {"hole in the firewall or shop": .7}),
    "watched EDR on every machine": (10, {"malware on a laptop": .7,
        "supplier's remote login": .4, "hole in the firewall or shop": .3}),
    "locked backup, tested": (8, {w: .4 for w in ways if "invoice" not in w}),
    "call back before new bank data": (1, {"false invoice by mail": .8}),
}
```

**EDR** (endpoint detection and response) is the sensor on each computer that reports what programs do and can cut the machine off. The rest is a loop:

```python
left, day = dict(ways), 0
def gain(cuts):
    return sum(left[w] * share for w, share in cuts.items())

print(f"{'start':32}{day:>4}{sum(left.values()):>6.0f}")
while work:
    name = max(work, key=lambda m: gain(work[m][1]) / work[m][0])
    days, cuts = work.pop(name)
    for w, share in cuts.items():
        left[w] *= 1 - share
    day += days
    print(f"{name:32}{day:>4}{sum(left.values()):>6.0f}")
```

```text
start                              0   300
close or gate remote logins        2   228
call back before new bank data     3   204
patch what faces the internet      7   162
locked backup, tested             15   100
passkeys and one login            27    63
watched EDR on every machine      37    35
```

After seven working days, almost half of the guessed harm is gone, and hardly anything was bought. That's typical: the first week is about closing, not about buying.

Don't believe the numbers. They're guesses, and the model says nothing about how measures depend on each other. Use it to argue about the inputs: "you think malware is worse than the remote login? Then let's change the 50 and look at the order again."

In the interview, turn it into three phases. All four cases use them:

| Phase | Weeks | For the wholesaler |
| --- | --- | --- |
| **Close** | 1 and 2 | Remote logins, call-back rule, patches at the edge, second factor for admins |
| **Build** | 3 to 8 | Locked backup, one login with passkeys, EDR with a watching service |
| **Prove** | 9 to 13 | Restore the picking system, cut the warehouse off for an hour, repeat the list of doors |

The plan differs from the loop in one point: the administrators get their second factor in the first two weeks. The model treats all 120 people alike, but for a handful of accounts it's half a day of work.

Start slow jobs early, even if they finish late. Contracts, hardware orders and talks with suppliers take weeks of waiting and an hour of work.

### Step 6: What goes wrong, and who notices

An attack is one thing that can go wrong. The other is quieter: **a control stops working and nobody sees it.** For each of your three decisions, name both.

| Control | How it fails in silence | Who notices, and how |
| --- | --- | --- |
| Gate for suppliers | A "temporary" second way in, for a holiday weekend | Weekly scan from outside, and a search for remote-support programs on the machines |
| EDR | Nine machines never got it | The list of purchases against the list in the console |
| Locked backup | Jobs are green, the restore needs a lost password | One restore a month by somebody who hasn't done it before |
| Second factor | A list of exceptions grows to 14 people | The list, with dates, in front of the manager each month |

Then finish with the risks that stay, and who accepts them. "The conveyor software can't be updated. We put a wall around it, and the warehouse manager signs that we live with the rest until the machine is replaced."

## Decisions you'll be asked to defend

### Defaults, and what moves you

| Question | Default | Move when |
| --- | --- | --- |
| Own team at night? | Buy the watching | More than a few thousand people, or a law demands it |
| Many network zones? | Three to five | People and tools exist to run more |
| Move to the cloud for security? | No, not for that alone | The old server room is itself the risk |
| Certificate such as ISO 27001? | After the basics work | A customer or a law sets a date |
| Best product of each kind? | One suite that people can run | A gap that you can prove with a test |
| Block or only report? | Report first, block with a date | Known bad things: block at once |

The last line deserves a sentence. A control that only reports for a week shows you what it would break. A control that only reports for a year is decoration.

### Sentences that help

- "This costs the warehouse 20 seconds per login. I'd ask the shift leader before I decide."
- "With half the money I'd drop the second one, and here is what then stays open."
- "I can't prevent this one. I can make sure that it costs us one night and not five."

> [!NOTE]
> **Coming from mobile or backend:** you already run this method. The order of the 90 days is a backlog sorted by value per day. A silent control is a job that hasn't run since March while its dashboard stays green. What's new is that your "users" didn't ask for the feature, so you have to win them.

## What each level sounds like

Same company, same question: "How would you protect them from ransomware?"

| Level | A typical answer |
| --- | --- |
| Mid-level | "EDR on all machines, backups, a next-generation firewall and training for the staff." |
| Senior | "They usually come through a remote login or a stolen password, so I close the supplier's login this week. The picking system gets a copy that no admin can delete, and I restore it before I call it a backup. At night a service watches, because nobody here is awake." |
| Staff | "The same, and I'd ask why one stopped server stops all lorries. Can we pick from last night's list on paper for one night? That costs 500 euros and changes what an attacker can demand." |

The first is a shopping list. The second has an order, a reason and a test. The third changes the business so that the attack is worth less.

## Pitfalls and interview traps

> [!TRAP]
> **A list of products.** "SIEM, EDR, CASB, PAM, DLP" in two minutes tells the interviewer that you've read adverts. Each tool needs somebody who runs it. Start with what must work tonight, and let a tool appear only as the answer to a named path.

> [!TRAP]
> **A design for people who aren't there.** Two IT people can't run ten zones, a log platform and a night shift. If you didn't ask who will do the work, the best drawing is wrong.

> [!TRAP]
> **Everything at once.** "In the first month we roll out MFA, EDR, segmentation and backups." With two people, that means four things half done. Name an order, and say what waits.

> [!TRAP]
> **Stopping the business to protect it.** A forced restart of scanners at 1:00 or a blocked supplier in a heatwave does the attacker's work. Ask when a change may happen and who can stop it.

> [!TRAP]
> **"Then we're secure."** Controls decay: exceptions, new machines, people who leave. If your design has no line about how you'd notice, the interviewer will ask for it, and that's the weaker way to get there.

## Interview questions

### Q1. How do you spend the 45 minutes when you're asked to secure a whole company?

Seven minutes on questions: what must work tonight, what a lost day costs, who does IT, who else gets in, what's old, and what laws or customers demand.

Six minutes to put three things in order and name the likely attackers, with two or three sums. Then seven for one drawing with four paths: staff, people with special rights, backup copies, and logs.

After that, eleven minutes for three decisions. Each has a price, an option that I refused, and what stays open. Seven more for the first 90 days in an order that I can defend.

The last seven are for what goes wrong: how each control could fail without anybody noticing. I announce the plan at the start. If time gets short, I drop the third decision. I never drop the order of work, because it's the part that a company really pays for.

### Q2. How does securing a company differ from designing a secure app?

For an app, I can decide almost everything: the code, the data, the checks. For a company, most things already exist. There's an old machine nobody may touch, a supplier with a key, and a team that has always shared one password.

So the work is less about the ideal design and more about order. What removes the most harm per day of work, with the people who are there?

The second difference is who accepts risk. In an app team, that's a product owner next to me. In a company, the owner of the warehouse and the head of finance decide about their own risks, and I have to explain them in their words.

And the third is decay. An access check in code stays where it is and has a test. A rule for people and laptops weakens each week, unless somebody looks.

### Q3. What do you ask before you draw anything?

Six things. What must work tonight or this week, or the company suffers? What does a day without it cost? Who does IT, how many, and at which hours? Who else has a way in, such as suppliers or an outside IT firm? What's old and can't be changed? And which customers, insurers or laws demand something, with a date?

Each answer moves something. If nobody works at night, I buy the watching. If a machine can't be updated, it gets a wall. If the insurer wants proof of a second factor by March, that's my budget and my first date.

I skip questions that change nothing, such as the brand of the firewall. And I listen for what people are proud of or afraid of. "Please don't touch the label printer" is often the best hint in the whole conversation.

### Q4. How do you decide what to do first in a company with many weaknesses?

I compare the harm that a measure removes with the days of work it needs. For that I list the likely ways in, guess the yearly harm of each with the people in the room, and estimate which share a measure takes away.

The result is nearly always similar. The first week closes things: open remote logins, missing second factors for administrators, unpatched machines at the edge, and a call-back rule for new bank details. They cost days, not months.

Then come the things that need building: a backup nobody can delete, one login, watched sensors on the machines.

I say openly that the figures are guesses. Their job is to make the disagreement visible. If the finance head thinks that fraud is worse than ransomware, we change one number and look at the order again. That takes ten minutes and saves a month of silent resistance.

### Q5. Which paths belong in a security drawing of a company?

Four. How staff reach their work. How power gets in: administrators, suppliers, build systems. Where copies of the data go and who could delete them. And where logs go and who looks at them.

The first is what everybody draws. The second causes much of the damage, because one login there opens many machines. The third decides if an attack costs a day or a month. The fourth decides if we hear about it from our own people or from the attacker.

For each arrow I say who may use it, what they must show, and the most they can reach.

Then I test the picture with my finger. I put it on an infected laptop and move along the arrows. If I arrive at the backups without a check on the way, the drawing has just told me my first job.

### Q6. What is wrong with this plan for a company of 120 people with two IT staff?

```text
Month 1   SIEM, EDR, new firewall, 12 network zones
Month 2   Policy set of 40 documents, training for all
Month 3   Penetration test
Later     Backups, second factor for administrators
```

The order is upside down. The two things at the bottom cost days and remove the most harm. A stolen administrator password without a second factor beats everything in month one.

The first month is too much for two people, and nobody is there to read the alerts of the SIEM, the system that collects logs and raises alarms. An alert at 2:00 on Sunday waits until Monday. Twelve zones also need rules that somebody keeps correct.

Forty documents won't be read. Five pages with the rules that matter are enough at this size.

And a test in month three will find what we already know. I'd do it when we believe that the basics work.

My version: weeks 1 and 2 for second factors, remote logins and patches. Then a locked backup, then EDR with a bought watching service. Then a restore as proof, and the outside test after that.

### Q7. The budget is halved. What do you cut?

I go back to the ways in and look at what each euro and each day removes.

I keep what costs little and closes a lot: second factors, the gate for suppliers, patches at the edge, the call-back rule, and the backup that can't be deleted. Most of that is work, not money.

I'd cut the new firewall if the old one still gets updates, the search on criminal forums, and the second and third product of a kind. The yearly test can become smaller: only the shop and the remote access.

What I try to keep is the watching at night, because nothing else covers those hours. If even that is too much, we get the alerts as phone calls to two people for serious cases only, and the managing director knows what this means.

Then I write down what we left open, with an owner. A cut is a decision about risk, and it shouldn't be hidden in a spreadsheet.

### Q8. How do you know a year later that your controls still work?

I assume that they decay, and I give each one a check that doesn't depend on its own dashboard.

For sensors on laptops, I compare the list of machines that we bought and that log in with the list in the console. For the second factor, I count the exceptions and look at their dates. For backups, somebody restores one system a month, and not always the same person. For closed doors, a scan from outside runs each week and reports anything new. It can't see remote-support programs, because they connect from the inside, so I search the machines for those.

For detection, we trigger a harmless test event and measure when the call comes.

These numbers fit on one page: machines without a sensor, exceptions, days since the last good restore, minutes until the call. I show them to the management each quarter. If I can't produce such a number for a control, I don't really know that it exists.

### Q9. A department head says your control would stop their work. What do you do?

First I believe them, since they know the work and I don't. I go there and watch. In a warehouse with gloves and cold hands, a code from a phone every 15 minutes is absurd, and it would end with one shared login on a sticky note.

Then I separate the goal from the method. The goal is that a stranger can't use a scanner. A badge on the scanner at the start of the shift may do that as well as a password.

If there's a real conflict, I bring both costs to the person who owns the risk: "this costs ten minutes a shift, and without it one stolen password reaches the picking system."

They decide, it's written down with a date, and I look again after three months. What I avoid is winning the argument and losing the people. The control that they work around is worse than the weaker one that they keep.

### Q10. How do you talk about money in a security design?

I compare three numbers: what a bad day costs, how often it might happen, and what the control costs with the people to run it.

For the first, I ask the business and don't invent it. A lost night at a fresh food wholesaler might be 240,000 euros. For the second, I say honestly that I have a guess, and I use ranges. For the third, I say what the price grows with: people, machines or gigabytes.

I avoid averages from big reports as an argument. The average breach in a survey of 600 organisations says little about 120 people with lorries.

The best argument is often a small one. "Four thousand a year closes the door through which somebody could stop the night shift" needs no model. And if a control costs more than the harm, I say no to it myself. That makes the next yes more believable.

### Q11. Would you build a security architecture on a framework such as NIST CSF or CIS Controls?

I use them as a check, not as the design.

NIST's framework has six functions: govern, identify, protect, detect, respond, recover. After I've drawn my picture, I run through them and ask what's missing. Very often it's govern, meaning nobody owns the risk, or recover, meaning nobody has ever restored anything.

For a small company, the first group of the CIS Controls is a good list of work. It has 56 safeguards, chosen for organisations with few security people. I'd still sort it by what this company fears.

What a framework can't tell me is that a cold room computer matters more than the web site. That comes from the questions at the start. If I began with the framework, I'd spend a month filling in a table while the supplier's login stays open.

### Q12. What separates a senior from a staff answer in a company-wide design?

The senior answer protects this company: right order, real prices, tested backups, a clear picture of who gets in, and a check for each control.

The staff answer also changes the conditions. Why does one server stop all lorries? Could the night run on a printed list, so that an attacker has less to sell? Can the purchasing department refuse machines that must have an open remote login, so the problem isn't bought again next year?

It also thinks about who carries this on. Which decisions can the warehouse make alone, what does the next security person find, and which three numbers does the management look at each quarter?

It isn't about bigger words. If the basic order is wrong, a talk about culture and strategy sounds like an excuse. So I'd give the solid plan first and add one or two of these thoughts at the end.

## Problem solving

### Problem 1: Score this mock answer

A candidate gets: "You're the first security person at a chain of 14 dental clinics." The answer in short:

> "First I'd do a full risk assessment following ISO 27005, which takes about three months. At the same time I'd evaluate SIEM vendors. We need zero trust, so the VPN goes. Patient data is encrypted at rest. For the staff we do yearly training. And we need a CISO report to the board."

What is good, what is missing, and how would you open?

#### Solution

**Good:** it takes patient data seriously, thinks about management, and wants to know the risks before spending.

**Nothing happens for three months.** If an administrator has no second factor today, that can't wait for a report. A rough list of risks takes two days, and the first doors close in the same week.

**No question about the business.** What must a clinic have to treat a patient at 9:00? Probably the appointment list, the X-ray pictures and the allergy notes. If those stop, 14 clinics send people home.

**No people.** Who does IT for 14 sites? Very likely an outside firm with one administrator login for all of them. That login is the biggest risk in the whole chain, and the answer doesn't mention it.

**No failure.** How long does a restore take, and has anybody tried?

**A better opening:** "I'd like to know three things: what a clinic needs at 9:00 to treat somebody, who can log in to all 14 sites at once, and when somebody last restored the patient system. I guess the outside IT firm's login comes first. I'd put a second factor and a gate on it this week, and do the larger risk list next to that."

### Problem 2: Choose with ten days

A school of 90 staff gives you ten working days before the holidays. Choose from this list, and say what you leave.

| Measure | Days |
| --- | --- |
| Second factor for the four administrators | 1 |
| Second factor for all staff | 6 |
| Move the backup to a place that school admins can't delete, and restore one system | 4 |
| Replace the firewall, which gets no more updates | 5 |
| Close remote desktop, which is open to the internet on two servers | 0.5 |
| Collect all logs in one place | 8 |

#### Solution

Two are clear: **close remote desktop (0.5)** and **administrators' second factor (1)**. Little work, and each closes a path that ends in full control. That makes 1.5 days.

8.5 days are left. The candidates are the backup (4), the firewall (5) and all staff (6). Two of them don't fit together: 4 + 5 is 9, half a day too much.

I'd take **the backup (4)**. It helps against every way in, also the ones I haven't thought of. That makes 5.5.

Now 4.5 days are left, and the firewall needs 5. A firewall without updates stands on the internet, and such devices are a favourite target. I wouldn't call it "nearly fits" and rush it on the last day before the holidays. Ask one question first: **can its risk be cut without replacing it?** Switch off its remote login and its administration page towards the internet, and order the new one now. That's perhaps one day. The other 3.5 days are enough to start the second factor for the 20 people who handle grades and payments.

Collecting logs waits. During the holidays nobody would read them.

The interviewer wants to hear two things: the sum, and a split of a measure that didn't fit.

## Recap

- Ask first what must work tonight, what a lost day costs, who does the work, and who else gets in.
- Put three things in order. Describe attackers by what they already have.
- Draw four paths: staff, power, copies, eyes. Move your finger from an infected laptop to the backups.
- Three decisions, each with a price, a refused option, what stays open, and what would change your mind.
- The order of work is part of the design: harm removed per day of work, with guesses that people can argue about.
- Close in weeks 1 and 2, build in weeks 3 to 8, prove in weeks 9 to 13.
- For each control, say how it could fail in silence and who would notice.
- Owners accept risks, security people advise. Finish with what stays open and who signed it.
