---
title: Law, Communication and Lessons
summary: "Which clocks start in a breach and when, what an engineer hands to the lawyers, how to write to customers and staff without guessing, and a report that changes something without blaming anyone."
level: senior
tags: [gdpr, nis2, dora, breach-notification, communication, lessons-learned]
checked: 2026-12-30
---

## Overview

Two sentences from the same incident at a dental chain. The first is from the official note, the second from the on-call chat:

```text
note   Mon 7 Dec 09:00   Incident confirmed. 72 hours start now.
chat   Fri 4 Dec 16:40   the export folder is public. I can open letters
                         of patients, about 1,900. closing it
```

The manager wants to report by Thursday morning. The lawyer reads the chat and disagrees. On Friday at 16:40, an engineer had seen with their own eyes that patient letters were open. If that's the moment when the company "knew", the 72 hours end on Monday at 16:40, and it's Monday noon.

Nobody hid anything. The engineer fixed the problem in ten minutes and went home, and the word "patients" sat in a chat all weekend.

The technical part of an incident is half of the work. The other half is telling the right people the right thing in time, and changing something afterwards. This page gives you the **outline of the law**, so that you call the lawyers early. It isn't legal advice, and the decision is theirs: **ask your lawyers**.

Interviewers ask this of senior people. "Who has to know?" "What do you write on day one?" "How do you run the review if someone clicked the link?"

## How it works under the hood

### What an engineer needs to know about the law

Three things: that there are clocks, what starts each one, and which facts the lawyers need. Everything else is their job.

A **personal data breach** is broader than most engineers think. Data that was stolen counts. So does data that was changed, deleted or can't be reached any more. A clinic whose files are encrypted has a breach, even if not one byte left the building.

### The clocks

This is the state of December 2026, in outline. Each country and sector can add its own rules.

| Rule | For whom | The clock |
| --- | --- | --- |
| GDPR | Who holds personal data, EU | Authority: 72 hours after becoming aware |
| NIS2 | Medium and large firms in listed sectors, EU | 24 hours warning, 72 hours report, 1 month final |
| DORA | Banks, insurers, payment firms, EU | 4 hours after rating it major, 24 at most |
| SEC rule | Companies listed in the US | 4 business days after deciding it's material |

The clocks start at **different events**:

- **GDPR:** when the company is reasonably certain that personal data was affected. A short check is allowed, a long wait isn't. No report is needed if a risk for the people is unlikely. If the risk is high, the people themselves are told as well, without undue delay.
- **NIS2:** when it knows of a significant incident. It's a directive, so each country has its own law and its own reporting office. In December 2026, not every country has finished it.
- **DORA:** the short clock begins with the **rating**, but the first notice must be out 24 hours after the company knew of the incident. If the rating comes later than that, it's four hours from the rating. An update follows within 72 hours of the first notice, the final report within a month after the update.
- **SEC:** the clock begins with the **decision** that investors would care. That decision may not be delayed without reason.

If you **sell software or devices** in the EU, add the Cyber Resilience Act. Since September 2026, the maker reports a severe incident or an actively exploited hole in a product: a warning within 24 hours, a notification within 72.

One incident can start several clocks. A payment company listed in the US that loses customer data may have three offices to talk to, with three forms.

There are also the clocks that you signed yourself. Customer contracts often say "within 24 hours", and the insurance policy says "at once". They can be shorter than any law.

### If you work for somebody else's data

Many software companies hold data for their customers. In GDPR words, the customer is the **controller**, you are the **processor**. Then you tell the customer without undue delay, and the customer decides about the authority.

This needs preparation that engineers can do: which customers are affected by this table, and who's their contact at night? If the answer takes three days to find, your customer learns too late.

### What the lawyers need from you

They ask the same questions each time, so have a sheet ready:

```text
What happened, in two sentences
Since when, until when. Who found it, when, how (exact time)
Which data: kinds, how many people, which countries
Encrypted? Is the key safe?
Seen by strangers: proven, likely, unlikely. Why?
What is stopped, since when
What we don't know, and when we will
```

Mark facts and guesses. "1,900 letters were reachable from 2 November to 4 December. The log shows downloads of 212 of them by two addresses we don't know" is something to work with. "Probably nothing happened" isn't.

Lawyers may also want to lead the investigation themselves, so that reports are protected from being handed to an opponent in court. That protection is called **privilege**, and it differs a lot between countries. So ask before the outside firm writes its first report, not after.

### Who hears what, and in which order

```mermaid
flowchart TD
  A["Incident lead: facts"] --> B["Legal and management"]
  B --> C["Authorities, insurer, police"]
  B --> D["Own staff, support first"]
  D --> E["Customers and partners"]
  E --> F["Public and press"]
```

Support must know the text before the customers call. Employees shouldn't learn from the news that their employer was attacked. And one person speaks to the press, nobody else.

If mail or chat may be read by the attacker, these messages go another way.

### What to write, and what to leave out

A useful message to customers answers five questions: what happened, what of **mine** is affected, what have you done, what should I do, where can I ask? The page When Something Leaks in the App and API Security track has a full example.

Some sentences cause trouble again and again:

| Don't write | Because |
| --- | --- |
| "No data was affected" on day one | You can't know yet |
| "We take security very seriously" | It says nothing and annoys |
| "A highly sophisticated attack" | The report will show an old password |
| "A supplier was at fault" | Customers chose you |

Write "we don't know yet, and we'll tell you on Thursday". Then tell them on Thursday, also if you still don't know.

### The report without blame

Some weeks later comes the review, with the same rules as after an outage: a timeline, several causes, few actions with one owner each. The topic Incidents and Postmortems in the DevOps track explains it. A security incident is harder in three ways.

**Somebody clicked.** The person feels guilty already. If the review punishes them, the next person may not report, and you lose the hours that count most. Ask what made the mail believable and why one click was enough.

**It's sensitive.** The full report describes your weak points. So make two: a detailed one for a small group, and a short one for everybody. Legal reads both before they go out.

**The technical story isn't the whole story.** Ask how long until we noticed, who had to be called twice, which decision waited for a person who slept, which log was missing.

## In practice

### Calculate the deadlines on day one

One invented incident, four rules. A payment company notices it on Friday, rates it as major that evening, and on Thursday decides that investors should know:

```python
from datetime import UTC, date, datetime, timedelta
from zoneinfo import ZoneInfo

ZONE = ZoneInfo("Europe/Amsterdam")


def after(start, hours):        # real hours, also when the clocks change
    return (start.astimezone(UTC) + timedelta(hours=hours)).astimezone(ZONE)


def dora_first(aware, major):   # rated later than 24 hours: 4 hours from then
    day_one, rated = after(aware, 24), after(major, 4)
    return rated if major > day_one else min(rated, day_one)


def business_days_after(day, count, closed=()):
    while count:
        day += timedelta(days=1)
        if day.weekday() < 5 and day not in closed:
            count -= 1
    return day


aware = datetime(2026, 12, 4, 16, 40, tzinfo=ZONE)
major = datetime(2026, 12, 4, 21, 15, tzinfo=ZONE)
material = date(2026, 12, 10)

for name, due in [
    ("DORA first notice", dora_first(aware, major)),
    ("NIS2 early warning", after(aware, 24)),
    ("NIS2 notification", after(aware, 72)),
    ("GDPR authority", after(aware, 72)),
]:
    print(f"{name:20} {due:%a %d %b %H:%M}")
print(f"{'SEC 8-K item 1.05':20} {business_days_after(material, 4):%a %d %b}")
```

```text
DORA first notice    Sat 05 Dec 01:15
NIS2 early warning   Sat 05 Dec 16:40
NIS2 notification    Mon 07 Dec 16:40
GDPR authority       Mon 07 Dec 16:40
SEC 8-K item 1.05    Wed 16 Dec
```

The first notice is due at a quarter past one at night. Three of the other four fall on the weekend or on Monday. So the real question for your company is: **who from legal answers the phone on a Saturday?**

The first function adds real hours. On the last weekend of October, when the clocks change, plain addition would give a deadline one hour too late.

Two honest limits. A bank under DORA normally reports under DORA instead of NIS2, so the list shows how the clocks run, not a real duty of one company. And weekend rules differ. DORA gives some firms until noon of the next working day, but not banks. A general EU regulation says that a period of two days or more includes at least two working days, so a deadline on Monday may really be later. Leave that argument to the lawyers, and plan as if weekends count.

### A first message that promises little

Hour six, to all staff:

> Since this morning, we've been dealing with a security incident. The booking system is off, because we switched it off. Phones and mail work.
>
> Please don't use the USB sticks from the front desk, and don't restart any computer that shows a strange message. Call 4040 instead.
>
> If customers ask: "Our booking system is down. We can take bookings by phone. We'll know more tomorrow at 10." Please send journalists to Ines.
>
> Next message: today at 17:00, even if there's nothing new.

Expect that every internal message ends up outside, so write only what you could read in a newspaper.

### Two versions of the same finding

```text
Bad     The receptionist opened a phishing mail and entered the password.
        Action: train staff.

Better  A mail that looked like our shift plan led to a false login page.
        With that one password, a folder with 1,900 patient letters was
        opened to the internet. It took 32 days until we noticed,
        because nobody gets an alert when that happens.
        Actions
        1 Login with passkeys for all, front desk first   (IT, 31 Jan)
        2 Public folders blocked for the whole company    (IT, 15 Jan)
        3 Export folder deleted after 7 days by itself    (Data, 31 Jan)
```

The second one doesn't need a person at all. Look at the actions: the first two would help even if the next mail is perfect. Training can be a fourth action, never the only one.

> [!NOTE]
> **Coming from mobile or backend:** a deadline from an authority is like a store review during a critical fix: you can't speed up the other side. So have the form, the facts and the login ready before you need them.

## Pitfalls and interview traps

> [!TRAP]
> **"The 72 hours start when we've finished the analysis."** They start when the company is reasonably certain that personal data was affected. A first report may be incomplete. The rest is added later.

> [!TRAP]
> **"It was only encrypted, nothing was stolen, so it isn't a breach."** Data that can't be reached is a breach of availability. Whether it must be reported depends on the risk, for example for patients. Legal decides.

> [!TRAP]
> **Naming clocks as if they all began at discovery.** The SEC's four business days begin with the decision that it's material. DORA's four hours begin with the rating. Mixing them up is worse than saying "legal has the list".

> [!SENIOR]
> Show that you know which part is yours. You deliver times, numbers and what's unknown. Legal decides about reporting, management about risk, one person speaks to the outside. And you make sure before the incident that all of them can be reached on a Saturday, because that's an engineering problem: a contact list, an on-call plan and a test call.

## Interview questions

### Q1. What should an engineer know about reporting a data breach?

That there are deadlines, that they can start with my own chat message, and that I'm not the one who decides.

If personal data in the EU is affected, the company has 72 hours after becoming aware to tell the authority, unless a risk for the people is unlikely. If the risk is high, the people are told too. Other sectors and countries have shorter or different clocks, and contracts with customers often have their own.

So I call legal as soon as I see that personal data may be involved, also on a Friday evening, and also if I've already closed the hole. I give them facts with times: which data, how many people, since when, who could see it, what's closed, what I don't know.

I avoid big words in tickets and chats, such as "massive breach" or "nothing happened". I write what I saw and when. That record will be read by people who weren't there.

### Q2. When do the 72 hours of the GDPR begin?

When the company has a reasonable degree of certainty that personal data was compromised. That's the usual reading by the European data protection authorities.

An alert alone usually isn't enough. The company may check first, but it must start at once and be quick. If an engineer opens a folder and sees customers' letters lying in public, it's hard to argue on Monday that nobody knew.

The report can come in parts. The first one says what happened, roughly how many people, what we've done and what's still open. Later than 72 hours is possible, with a reason for the delay.

For practice, I'd assume that the clock starts at the first serious sign, note that time, and let legal decide about the exact moment. It's much easier to explain that we were early.

### Q3. Ransomware encrypted your patient files. Nothing was stolen. Do you have to tell anyone?

Possibly, and I'd call legal at once. Under the GDPR, losing access to personal data is a breach as well. If a clinic can't see allergies or appointments, people can be harmed, so the risk may even be high.

If there's a fresh backup and everything is back in two hours, the answer may be different. The breach still goes into the internal list, because each one has to be recorded.

I'd also question the first sentence. "Nothing was stolen" needs proof. Today, most of these attackers copy data before they encrypt it. Do we have logs of outgoing traffic, and for how long? If not, I'd say "we can't rule it out", and the assessment changes.

Depending on the sector, other duties come on top, such as NIS2 for hospitals of a certain size, with a first warning within 24 hours. And there are the insurer and the police. That's a list for the lawyers, and my part is to deliver facts within the first hours.

### Q4. What's the difference between NIS2 and the GDPR for an incident?

They protect different things. The GDPR protects people's data. NIS2 is about keeping important services running, such as energy, health, transport, digital services.

So an attack that stops a water company without touching personal data is a case for NIS2 and not for the GDPR. A leaked customer list of a small shop is one for the GDPR and not for NIS2, because the shop isn't in its scope. A hospital can easily have both.

The clocks differ too. The GDPR has one report within 72 hours. NIS2 has steps: an early warning within 24 hours, a notification within 72, and a final report a month later.

NIS2 is a directive, so each country writes its own law, with its own office. The GDPR is one text for the whole EU, and you report to a data protection authority.

### Q5. What is wrong with this message to customers?

```text
We were the victim of a highly sophisticated cyber attack.
The security of your data is our highest priority.
There is no indication that data was misused.
We recommend that you change your password.
```

A customer reads it and knows nothing. When did it happen? What of mine is affected? What have you done?

"Highly sophisticated" is an excuse, and it falls back on us if the cause was an old password. The second sentence is empty.

"No indication of misuse" is the dangerous one. It hides the question if data was **taken**. If they know that data was copied, they must say it. If they don't know, they should say that, and when they'll know.

The advice doesn't fit either. If passwords weren't affected, it frightens people. If they were, it's too weak, because then we'd reset them.

I'd write: from when to when, which data of yours, what's closed, what you should do, for example be careful with calls about your last order, and a phone number with a person. And legal reads it before it goes out.

### Q6. How do you run a review when an employee entered their password on a phishing page?

I talk to the person first, alone, before the meeting. I thank them for reporting, and I tell them that the report won't contain their name.

In the meeting, the question is how it made sense. What did the mail look like, what was the person waiting for, why did the page look right? Often there's a good reason: the real shift plan comes in exactly such a mail.

Then I move to the system. Why was one password enough? Why could this account see so much? How long did we need to notice, and who would have been able to notice sooner?

The actions follow from that: login that can't be phished, fewer rights, an alert, a simple button for reporting.

If a manager wants to punish somebody, I explain the price. The next person may stay silent for a day, and that day can cost more than all training. Acting with bad intent would be a different matter, and that's for HR and lawyers, outside of this meeting.

### Q7. Your company processes data for 300 business customers. An intruder read one database. What do you do about them?

First I need the list: which customers have data in this database, and which data. If the tables have a customer id, that's a query. If the access log shows which rows were read, it can be shorter. If we don't know, all of them count.

Legally we're probably the processor, so we have to inform these customers without undue delay, and they decide about their authority. Their 72 hours depend on when we tell them. The contract may name a shorter time, so legal checks that at the same moment.

The message goes to the agreed security contact of each customer: what happened, which of their data, since when, what's stopped, what we still check, next update at a fixed time. I'd offer a call for the large ones and a page with all updates for everyone.

I don't wait for a perfect picture. An early message with open points is more useful for them than a complete one after two weeks. And they shouldn't hear it from another customer first.

### Q8. Should you call the police after a cyber attack?

Usually yes, and the management decides with the lawyer. I'd recommend it.

What it brings: a case number for the insurer and the bank, sometimes information about this group or a key from an earlier operation, and a better chance to freeze stolen money. In the US, early contact with law enforcement also counts in a company's favour if a payment later touches a sanctioned group. In some cases, there's a duty anyway.

What people fear: that officers carry the servers away and everything stands still. In practice, a copy of the evidence is often enough, and the police want the company to work again. I'd still ask that question in the first call.

Reporting to the police isn't the same as informing the data protection authority or a sector regulator. Those are separate duties with their own times.

It helps to know the contact beforehand. Many countries have a special unit for companies.

### Q9. During an incident, a journalist calls you directly because you're on the team page. What do you do?

I stay friendly and say nothing about the matter, not even a small correction. "Please contact our press office. I'll give you the number, and I'll tell them that you called." Then I write down the name, the medium and the question, and inform the communication lead at once.

The question itself is valuable. If the journalist knows a detail that we haven't published, somebody is talking, or the attackers have contacted the press themselves. Then the plan for informing customers may have to move forward by a day.

I don't say "no comment", because it sounds like a confession, and I don't say "nothing happened".

The same goes for customers who write to me privately, and for posts online. One voice speaks, with one text.

For the team, I'd repeat it on day one of each incident in two sentences.

### Q10. Management wants to keep an incident quiet: "We fixed it, nobody noticed." You believe customer data was read. What do you do?

I don't argue about morals first. I make the facts visible in writing: which data, how many people, since when, what the log shows, what's unclear. I send it to the person responsible for data protection and to legal, since it's their job to judge it.

Then I explain the risk in one sentence. The breach can come out through a customer, an employee or the attackers, and then the company has to explain the silence as well as the breach.

I don't inform the authority or the press on my own in the first step. There are people inside whose task this is. And I don't change or delete anything in the log, even if someone asks me to.

If legal looks at it and decides with reasons that no report is needed, I accept that. It's recorded, and I may be wrong about the law. If nobody looks at it, or I'm told to write something untrue, I'd get advice for myself. Many countries protect people who report such things.

### Q11. How do you make sure that the lessons of an incident really change something?

By having few of them. After a serious incident, people propose thirty measures. I pick the three to five that would have changed this story the most: what would have prevented it, what would have shown it days earlier, what would have halved the recovery time.

Each has one owner, a date, a budget and a way to check it. "Improve monitoring" can't be checked. "An alert within five minutes when a storage folder becomes public, tested on the 15th" can.

The management accepts the list in the same meeting in which it hears the report. Four weeks later, attention is gone, so I use the first two weeks.

I look at it again after 90 days, with a small test: we do the harmless version of the same attack and see what happens.

I also write down what we decided not to do and who accepted that risk. And I collect small lessons during the incident, in a list on the side.

### Q12. You become head of security at a company with customers in the EU and the US. How do you prepare the reporting side in your first month?

I'd ask legal for one page: which laws and contracts apply to us, what starts each clock, who reports, on which website or form, with which login. If that page doesn't exist, we write it together. The logins get tested, because some authorities need a registration that takes days.

Then the people: names and replacements for legal, management, communication and data protection, with phone numbers, also for weekends. One test call on a Saturday tells me more than the list.

Then the facts. For each important system: which personal data, how many people, which countries, which customers, and does a log show who read what? Those are the questions of the first six hours.

I'd prepare drafts for a first report, a message to staff and one to customers, all with empty fields and checked by legal.

Then we play one case for 90 minutes: a leak found on a Friday afternoon. I'd measure one thing, the time from the first engineer's message until legal knows. If it's longer than an hour, that's my first project.

## Problem solving

### Problem 1: Sort the Friday afternoon

It's Friday, 15:30. A developer writes: "FYI, the test server had a copy of the production database since Monday. It was open to the internet without a password. I've just turned it off. No harm done, I think. Have a nice weekend!" The company sells fitness courses in four EU countries and has 60,000 customers. Write down what happens until 18:00 and what you say to the developer.

#### Solution

**15:32, developer.** "Thank you, good that you wrote. Please don't delete the server or the disk. Can you stay until six?" They're needed, and they were right to report.

**15:35, save.** Snapshot of the disk, export of the server's connection log, the cloud's network log, the time of the switch-off. "Turned off" already cost the memory.

**15:45, legal and management by phone.** "Since Monday, a copy of 60,000 customer records was reachable without a password. Closed at 15:30. We're checking whether anyone took it." Whether 15:30 is the start of the clock is for them to say. I note it as the first known time.

**Until 17:30, facts.** Which columns: names, mail, health notes about injuries? Such notes are sensitive and change the risk. Which addresses connected since Monday, and how much was sent? If there's no such log, the honest answer is that a copy must be assumed: open databases are found by scanners quickly.

**17:45, second call.** Facts, open points, who works on Saturday. Legal prepares a first report, which can be completed later.

**Until 18:00:** passwords and keys from that database are changed.

**The review next week** doesn't ask who copied the data. It asks why production data could be copied to a test server at all.

### Problem 2: Repair the summary for the board

A colleague gives you this for the board. Rewrite it in at most eight lines and say what's missing.

```text
Due to a zero-day exploit chain in the VPN appliance (CVE pending), threat
actors achieved initial access and moved laterally via NTLM relay to DC01.
EDR telemetry was insufficient. IOCs were blocked. Root cause: missing patch.
Recommendation: invest in XDR.
```

#### Solution

> **What happened:** Attackers entered through our remote access device on 3 November and controlled our central login system for six days. We noticed on 9 November.
>
> **Damage:** Sales stood still for two days, about 210,000 euros. Files of 340 employees were copied. The authority and the employees have been informed.
>
> **Why it was possible:** An update for the device was missing for five weeks, and one stolen account was enough to reach everything.
>
> **What we propose:** 1. Second factor for all remote access, January, 12,000 euros. 2. Separate accounts and computers for administrators, March. 3. A service that watches alerts at night, 60,000 euros a year.
>
> **What remains:** Until March, a stolen administrator account would still be serious. We ask you to accept that until then, or to approve more people.

The numbers are examples. The first version contains none: no dates, no damage, no affected people, no decision. It also contradicts itself, since a "zero-day" has no patch that could have been missing. Clear that up before you say either. And a product at the end ("invest in XDR") isn't connected with any cause.

## Recap

- Call legal when you see that personal data may be affected, also when the hole is closed.
- Clocks start at different events: GDPR when aware, DORA with the rating, SEC with the decision that it's material.
- Lost access to data is a breach too. Every breach is recorded.
- First reports may be incomplete. Mark facts, guesses and open points.
- As a processor, tell your customers without undue delay. Their clock depends on you.
- Order: legal and management, authorities, staff, customers, public. One voice to the outside.
- Never promise "no data affected" on day one. Promise the time of the next update.
- Review without blame, two versions, three to five actions that work even against a perfect mail.
- The law here is an outline for December 2026. Ask your lawyers.
