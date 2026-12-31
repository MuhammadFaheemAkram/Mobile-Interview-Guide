---
title: Joiners, Movers, Leavers and Insiders
summary: "The life of an account from the first day to the last: how to find what was forgotten, how to split dangerous rights between two people, and how to deal with insider risk without spying on colleagues."
level: core
tags: [access-reviews, offboarding, segregation-of-duties, insider-risk]
checked: 2026-12-30
---

## Overview

The auditor is content. Every manager has confirmed the rights of their people, and the tool can prove it:

```text
campaign   Q4 access review
reviewer   m.lindqvist
started    2026-12-14 16:52:07
finished   2026-12-14 16:53:41
decisions  212 approved, 0 removed
```

That's 94 seconds for 212 decisions, less than half a second each. One of the approved lines is a payroll account of Jonas, who left on 28 November. His directory account was closed on time. The payroll system has its own user list, and nobody told it.

The manager isn't lazy. The list said `PAY_RPT_02` and `ERP-ROLE-117`, and the button "approve all" was at the top. A control that nobody can perform properly produces signatures, not safety.

People arrive, change jobs and leave: **joiners, movers, leavers**. Each step should add or remove access. In most companies adding works, because the person complains. Removing fails in silence.

An **insider** is anyone who already has access: staff, contractors, suppliers. **Insider risk** is the harm they can do, by mistake far more often than on purpose.

Interviewers ask how fast a leaver loses access, how you'd run a review that finds something, what segregation of duties is, and how you'd handle a colleague under suspicion.

## How it works under the hood

### The life of an account

```mermaid
stateDiagram-v2
  [*] --> Prepared: contract signed
  Prepared --> Active: first day, identity checked
  Active --> Active: new job, old rights end
  Active --> Paused: long leave
  Paused --> Active: back again
  Active --> Closed: last day
  Closed --> [*]: data handed over, deleted
```

The trigger for each arrow should be the HR system, not an email to IT. HR knows the last day, because the salary depends on it. A form that somebody must remember to fill in will be forgotten in the busiest week.

HR doesn't know everybody. Freelancers, interns of a partner, cleaning staff with a door card and the supplier's technician are often missing. For them, each account needs a **sponsor** inside the company and an end date. No renewal by the sponsor means that it closes.

### Joiners: is it the right person?

Two things can go wrong on the first day.

**The first credential.** A new person has nothing to prove who they are with. If a password is sent to a private mail address, whoever reads that mailbox starts work first. Better: HR checks the identity document at the start, in person or by video, and hands over a short-lived pass. In Entra that's a Temporary Access Pass, valid for one hour by default. With it the person registers a passkey. Set the pass to **one-time use**: by default it works again and again until its time is over.

**The person.** For remote jobs, "is this really who we interviewed?" has become a security question. In July 2025 the FBI published advice about North Korean IT workers who get jobs under stolen or borrowed identities, with an update in October 2026. It suggests checking documents and earlier employers directly, sending the laptop only to the address in the identity document, and giving no access before the background check is finished.

Apply such checks to **everybody** in the same way. Picking people by name, accent or origin is illegal in many countries, and it finds the wrong ones.

### Movers: the forgotten case

Lucia worked in purchasing and could create suppliers. In July she moved to accounts payable and got the right to approve payments. Nobody took away the first right, because she still helped her old team for a while.

After ten years and four jobs, some people can do nearly everything. It's called **access creep**. Those accounts are more valuable to an attacker than many administrators, and nobody watches them.

The rule that works: a move is a leave plus a join. Old rights end on a date, for example after 14 days. If the old team still needs help, someone asks for an extension, with an end.

### Leavers: more than one switch

For a normal departure, the work starts before the last day. What has to be handed over? For a dismissal, access ends **while** the conversation takes place, and HR, the manager and IT agree on the minute.

What has to end, roughly in this order:

1. The central account, so that no new login works.
2. Sessions that are already open, on laptop, phone and in applications.
3. Tokens, API keys, SSH keys, app passwords.
4. Accounts in systems with their own user list.
5. Shared secrets that the person knew: change them.
6. Devices and door cards back.

And what has to be **kept**: files, the mailbox for as long as law and policy say, and everything that runs under the person's name. The report that goes to the bank every month may start from Jonas's account. Look for such jobs before you switch it off, or the first sign is an angry call in January.

**Don't delete at once.** Disable first. Deleting can destroy evidence and data, and in many systems a new person with the same name can inherit things that still point at the old one.

### Reviews that find something

An **access review** (recertification) asks regularly: does this person still need this? To make it more than a signature:

| Weak | Better |
| --- | --- |
| Whole list, once a year | Strong rights every quarter, the rest yearly |
| Names such as `ERP-ROLE-117` | "Can approve payments up to 50,000" |
| Manager decides alone | Owner of the data decides, manager confirms the job |
| "Approve all" button | Preselected: remove what wasn't used for 90 days |
| No answer means keep | No answer means remove, after a reminder |

Before asking people anything, let a program do what needs no opinion: close the accounts of leavers, and take away rights that nobody has used, after a notice. Accounts without an owner go on a list of their own, because one of them may run the payroll. What's left is short enough to think about.

### Two people for one dangerous thing

**Segregation of duties** means that no single person can start and finish an action that could hurt the company. The classic pair: whoever creates a supplier can't approve payments to it. Otherwise one person can invent a supplier and pay it.

Engineers know the same idea: the author doesn't approve their own pull request, and the person who can delete the servers can't delete the backups.

It stops three things at once. A thief needs a partner. A mistake meets a second pair of eyes. And an attacker with **one** stolen account can't finish the job.

In a small company one person often has both rights. Then use a **compensating control**: a second person looks at all payments to new accounts afterwards, every week, and signs. That's weaker, and it's honest.

### Insider risk, with respect

Think in four groups, because each needs another answer:

| Who | Example | What helps |
| --- | --- | --- |
| Mistake | Mail to the wrong customer | Better tools, undo, warnings |
| Shortcut | Files in a private cloud | An official way that's as easy |
| Taken over | Stolen account | Everything in the rest of this section |
| On purpose | Copies the price list | Few rights, two people, logs |

The last group is small and gets nearly all the attention. Yet the measures that work against it don't need suspicion: few rights, no single person with everything, logs of access to the most sensitive data, and a clean exit.

Watching people is another matter. In the EU and the UK, monitoring at work needs a clear purpose, must be no more than necessary, and people must be told. In some countries, such as Germany, the works council has a say where there is one. Secret monitoring is for rare, serious cases with a lawyer involved.

So: watch **data and systems**, not people. "Who exported more than 10,000 customer records?" is a fair rule that applies to everyone. "Send me everything Lucia does" isn't yours to start.

> [!SENIOR]
> Security never runs an inquiry about a person alone. HR, legal and one named manager decide, security delivers facts. It protects the employee, who may be innocent, and it protects the case, because evidence collected without permission may be useless later.

## In practice

### A review that takes one second

Most systems can export a list of users. Three small CSV files are enough to find what the quarterly campaign missed. `people.csv` comes from HR, the other two from the applications:

```text
people.csv      person, name, manager, end_date
accounts.csv    system, account, person, enabled, last_used
grants.csv      system, account, right
```

First the small parts: which rights don't belong together, and who has left?

```python
import csv
from datetime import date

TODAY = date(2026, 12, 30)
CONFLICTS = [{"supplier.create", "payment.approve"},
             {"payment.create", "payment.approve"}]


def rows(path):
    with open(path, newline="", encoding="utf-8-sig") as file:
        return list(csv.DictReader(file))


def gone_since(person, people):
    """None if employed today. A person hired again has two rows."""
    ends = [row["end_date"] for row in people if row["person"] == person]
    if any(not end or date.fromisoformat(end) >= TODAY for end in ends):
        return None
    return max(ends)
```

`TODAY` is fixed here so that the output below can be repeated. `utf-8-sig` swallows the invisible mark that Excel puts at the start of a file. Lucia has two rows, because she left in June and came back.

```python
def review(people, accounts, grants):
    known = {row["person"] for row in people}
    rights = {}
    for row in accounts:
        if row["enabled"] != "yes":
            continue
        who, where = row["person"], f'{row["system"]}/{row["account"]}'
        if who not in known:
            yield "NO OWNER", where, f"person id {who or 'missing'}"
            continue
        if since := gone_since(who, people):
            late = "USED AFTER " if row["last_used"] > since else ""
            last = row["last_used"] or "never"
            yield "LEFT", where, f"{late}{since}, last used {last}"
        held = {g["right"] for g in grants
                if (g["system"], g["account"]) == (row["system"], row["account"])}
        rights.setdefault(who, set()).update(held)
    for who, held in rights.items():
        for pair in CONFLICTS:
            if pair <= held:
                yield "CONFLICT", f"person {who}", " + ".join(sorted(pair))
```

Called with the three files, and with the lines sorted, it prints:

```text
CONFLICT  person 103       payment.approve + supplier.create
LEFT      payroll/jweber   USED AFTER 2026-11-28, last used 2026-12-14
NO OWNER  crm/k.novak      person id 117
NO OWNER  erp/import-old   person id missing
```

Rights are collected **per person across all systems**. A conflict often hides because one half is in the accounting tool and the other in the bank's portal.

### Reading the result calmly

- **USED AFTER** doesn't prove that Jonas did something. A colleague may have used his login to finish the payroll, or a phone kept synchronising. Close the account now, then ask, with the login's address in hand.
- **NO OWNER, id 117** is somebody whom HR doesn't know. Probably a contractor. Find the sponsor today, or disable it tomorrow.
- **NO OWNER, missing** is an import job, and `grants.csv` says that it may approve payments. That's the worst line of the four: no person, and the strongest right.
- **CONFLICT** needs a decision by the head of finance, not by IT.

Run it every night. Three new lines get read. 212 lines once a quarter get approved.

The join is the weak point. It works on a person number, not on names or mail addresses, which change with a marriage or a new brand. If an application can't store the number, keep a small mapping table by hand.

### The leaver's page

What the help desk gets, with a name behind each line:

```text
LEAVER  Jonas Weber (102)   last day 28.11., 17:00   owner: HR (P. Brandt)
[ ] 17:00  directory account disabled, sessions revoked        IT
[ ] 17:00  phone: company data removed, private data untouched IT
[ ] 17:15  systems with own users: payroll, bank portal, CRM   system owners
[ ] 17:30  keys and tokens under his name listed, then revoked IT + team
[ ] day 0  shared secrets he could read: changed               team lead
[ ] day 0  scheduled jobs and shared files moved to: Amira     team lead
[ ] day 1  laptop and card received                            office
[ ] day 7  log search: any use of his accounts since 17:00     security
```

The last line is the proof. Everything above it is a claim.

## Pitfalls and interview traps

> [!TRAP]
> **"We disable the directory account, so everything is closed."** It closes new logins through that directory. Open sessions, API keys, a payroll tool with its own users and a shared password still work.

> [!TRAP]
> **Reviewing what the list shows.** A review can only find what's on it. Accounts without an owner, service accounts and applications bought by a department are missing from most campaigns. Ask first which systems aren't connected.

> [!TRAP]
> **Two roles, one person, both used.** Segregation on paper fails when the approver lends their login during a holiday. Give deputies their own right for two weeks, or people will share passwords.

> [!TRAP]
> **Treating the last week as proof of guilt.** Many people copy files before they leave: contacts, pay slips, their own presentations. Say early and clearly what they may take, and offer help with it. That prevents more than any alarm.

> [!WARNING]
> Never search a colleague's mailbox because a manager asks you to. Without a written basis from HR and legal, you may be the one who breaks the law.

## Interview questions

### Q1. What do joiner, mover and leaver mean, and which step fails most often?

They're the three moments when access must change: someone starts, changes job, or leaves.

Joiners work best, because a person without access complains. Leavers are half solved: the main account is closed, but the tools with their own user list and the API keys are forgotten.

Movers fail most quietly. The new rights arrive and the old ones stay, since the person "still helps out". After a few moves they can do things that nobody ever planned together, such as creating a supplier and paying it.

My fix is to treat a move as a leave plus a join. Old rights get an end date two weeks later, and keeping one needs a request. The trigger comes from HR data, because HR usually knows about a change of job first, and IT may hear about it months later.

### Q2. An employee's last day is today, 17:00. In which order do you close their access?

At 17:00 I disable the central account, so no new login works. Right after that I end the open sessions, because disabling alone often leaves a browser or phone logged in for a while.

Then tokens and keys under their name: API keys, SSH keys, app passwords. Then the systems with their own user lists, from a list that I made before this day. Then the shared secrets that they could read are changed.

Some work comes **before** 17:00: which scheduled jobs, files and approvals hang on this account, and who takes them over.

I disable and don't delete. The data may be needed, and I can undo a mistake.

A week later I search the logs for any use of these accounts after 17:00. That tells me if the list was complete. If the person is being dismissed, the same steps run during the conversation, not after it.

### Q3. Managers get a list of all rights once a year and confirm it. Nothing is ever removed. How do you make this review useful?

I don't start with training the managers. The task is impossible: hundreds of cryptic names and no hint what matters.

First I let a program do what needs no judgement: close the accounts of leavers, and remove rights unused for 90 days after a notice, since some work happens once a year. Accounts without an owner get their own list.

Then I translate the rest into sentences such as "can approve payments up to 50,000". If nobody can explain a role, that's a finding.

I split by danger. The strong rights every quarter, decided by the owner of the data, because the manager often doesn't know what a role allows. The rest once a year. "Approve all" disappears, and no answer means removal after a reminder.

I'd measure how many rights each round removes, and test the process: we plant a few wrong rights and see if they're found. A round with zero removals isn't a good result. It's a reason to check the review.

### Q4. What is segregation of duties? Give an example outside finance.

No single person can start and complete an action that could seriously hurt the company.

In software: the author of a change can't approve it, and the pipeline deploys only approved changes. In operations: whoever manages the servers can't delete the backups, so one stolen administrator account can't destroy both. In identity: the person who asks for a strong right isn't the one who grants it.

It protects against theft, mistakes and stolen accounts at the same time. That last point convinces engineers most.

The cost is speed and people. In a team of three it can't be done everywhere. There I choose the few actions that would really hurt, and use a check afterwards for the rest: the second person reads a weekly list of what was done alone.

I'd also check that no administrator can give themselves both roles.

### Q5. What is wrong with this query for accounts of former employees?

```sql
SELECT a.system, a.login
FROM accounts a
JOIN people p ON p.email = a.email
WHERE p.status = 'left' AND a.enabled = 1;
```

It finds only those leavers whose mail address is the same in both tables. The dangerous ones are the rows that don't match.

An account with an old mail address, from before a marriage or a new company name, has no partner row and drops out of the `JOIN`. So do contractors whom HR never had, and technical accounts without an address. On a small test with three such accounts, this query returned nothing.

It also trusts `status`, which somebody may set days later. An end date is better.

I'd turn the question round: start from all enabled accounts, use a `LEFT JOIN` on a stable person number, and report every account for which I can't find a currently employed person. Then the unknown ones appear in the list, and the list being empty finally means something.

### Q6. How do you deal with insider risk without spying on people?

I reduce what one person can do, and that needs no suspicion: few rights, two people for dangerous actions, time limits for strong rights, and a clean exit.

Then I watch the data that matters. A rule such as "more than 10,000 customer records exported" or "someone opened patient records outside their department" applies to everyone and is easy to explain. I don't score people or read their messages.

I say openly what is logged and why. It's a legal duty in many countries, and it also works better: most harm comes from mistakes and shortcuts, and people who aren't afraid report their own mistakes early.

If a case does concern a person, HR and legal lead it. I deliver facts for the exact question they ask, and as few people as possible know.

> [!SENIOR]
> The best question about insiders is boring: why did someone need this shortcut? If ten people send files to a private cloud, the official tool is broken. Fixing it removes more risk than ten warnings.

### Q7. A colleague who resigned copies 8,000 files in their last week. What do you do?

I don't confront them, and I don't assume theft. First I check facts quietly, within what my role allows: which files, copied to where, is this normal for their job? A designer who hands over projects may copy that much on request.

If it goes to a private drive or a USB stick and contains customer data or designs, I tell my lead, and we bring in HR and legal the same day. They decide what happens. I propose options: end access earlier, ask the person, ask for the return of the data in writing.

I keep the logs with their times and don't look into private folders on my own.

Often a conversation solves it. Many people think that their work belongs to them.

Afterwards I'd ask if bulk copies to private places should be possible at all for this kind of data, for anybody and not only in the last week.

### Q8. Your company hires engineers fully remotely. How do you make sure the person who starts is the person who was hired?

I add checks at three moments, the same for every candidate.

Before the contract: identity document compared with the face on a live video, and earlier employers called on numbers that we found ourselves, not on those in the CV.

At the start: the laptop goes only to an address that HR has checked against the documents. The first credential is handed over in a video call by HR, who compares the face with the interview. It's valid for an hour and used to register a passkey.

In the first weeks and later: little access, more as the job needs it. Signals such as a laptop that is always reached by a remote control tool, or a face that never appears, go to HR.

The FBI has warned since 2025 about North Korean workers in remote jobs under false identities. Its update of October 2026 says that they test stolen identities at identity check services first, so one check before the contract isn't enough.

I'd make sure the process doesn't target origin or accent. It's unfair and illegal in many places, and the fraud uses local helpers anyway.

### Q9. Contractors and supplier staff aren't in the HR system. How do you control their access?

Each external person has a sponsor inside, a purpose and an end date, at most a few months away. When the date comes, the account closes by itself. The sponsor gets a mail before and can extend it with a click and a reason.

They get their own accounts, never a shared "supplier" login. Otherwise I can't say who did something, and I don't notice when one of their people leaves.

They come in through a narrow way: only the systems they maintain, strong login, a time window if possible, and for sensitive systems a recording that they know about.

The contract says that the supplier tells us within a day when someone leaves. I don't rely on it, so once a quarter each supplier confirms its list of names. That's where the names of people who left last year turn up.

### Q10. Which numbers tell you that the leaver process works?

First, time: hours from the official end until the last account is closed. I look at the slowest cases, since the average hides the payroll tool that took four weeks.

Second, completeness: the number of enabled accounts whose owner no longer works here, counted every night across all systems, including those without automatic closing.

Third, use: logins or API calls after the end date. That should be zero, and each one gets looked at.

Fourth, coverage: how many applications are connected to the central directory, and how many still need a hand.

To check the numbers themselves, I'd use a test person. HR "hires" them, they get access to several tools, and then they leave. After an hour somebody tries the session, the API key and the payroll login.

### Q11. On 1 January, 400 people change department in a reorganisation. How do you handle access?

The danger is that all old rights stay "for the transition" and nobody comes back to it.

In November I get the target list from HR, with old and new job per person. From this I compute three lists: rights to add, rights to remove, and rights where nobody can say if they belong to the new job. The third list goes to the data owners. It's usually short once the first two are out.

On the day, new rights arrive. Old rights get an end date in the first week of February, set automatically, one group of departments a day and not all in one night. I announce it twice, with the exact dates. Whoever needs longer asks for a named right, until a named date.

I check conflicts beforehand, because a reorganisation creates new pairs of rights, above all in finance.

The help desk knows about that week. Afterwards I'd report how many rights were removed and how many extended. If 80% are extended, the reorganisation hasn't really happened yet.

### Q12. The administrator who built most of your systems is being dismissed. How do you plan it?

With very few people: HR, legal, the manager and one engineer who isn't close to the person. I assume neither revenge nor good will.

Before the day, I list what they can reach: personal administrator accounts, shared root passwords, the domain registrar, cloud accounts, backups, the emergency accounts, and jobs or certificates under their name. And I check that somebody else **has** a working administrator login for each. The bigger risk is often that we lock ourselves out.

At the start of the conversation, the engineer disables the accounts, ends sessions, and changes the shared secrets in order of danger: identity, backups, cloud, registrar.

In the days after, we watch for logins with old names and look through recent changes for new accounts or scheduled jobs. It's a routine check, written down as such.

I'd also ask for a fair handover, paid and supervised. And I'd fix the cause: one person should never be the only one who knows.

## Problem solving

### Problem 1: Eight people, no separation

A dental practice has eight people. One office manager creates suppliers, enters invoices and releases payments at the bank. She has worked there for 14 years, and everyone trusts her. The owner asks if they should worry. What do you propose?

#### Solution

**Start with how you say it.** This isn't about her honesty. Whoever steals **her** login can empty the account alone. And if she makes a mistake or falls ill, nobody can step in.

**One change with a large effect:** the bank allows two people to release a payment. She prepares, the owner or a dentist releases on their own phone. It takes five minutes, twice a week. Set it for every payment to a new account and every payment above, say, 1,000 euros. Small regular ones can stay single.

**For changes of bank details:** call the supplier on the number from an old invoice, and write the call down.

**As a check afterwards:** once a month the accountant outside the practice gets the list of new suppliers and compares it with the invoices.

**What I'd leave alone:** the rest of her rights in the practice software. Splitting everything between eight people slows them down and pushes them to share passwords.

### Problem 2: The review comes back

Your nightly script reports 340 enabled accounts of former employees in 22 systems. Your team has two people. How do you work through it?

#### Solution

1. **Sort by danger, not by age.** Accounts that were **used** after the last day come first: they may be an incident. Then systems with money, personal data or administration. Then everything reachable from the internet.
2. **Look at the used ones by hand.** From where, doing what? A sync by a phone is different from an export. Keep the logs before you close the account.
3. **Disable the rest in batches**, one system at a time, after telling its owner. Wait a week between disabling and anything final, because some account will turn out to run a report.
4. **Find the cause per system.** Probably 3 or 4 of the 22 make most of the list, since they aren't connected to the directory. Connect these first. For the others, name an owner who gets a mail from HR's list on each departure.
5. **Report the trend**: 340 today, and the date by which each group will be zero.

The mistake to avoid is a clean-up weekend without step 4. In a year the list would be back.

## Recap

- HR data should trigger every change. People outside HR need a sponsor and an end date.
- Joiners: check the person, then give a pass that lives for an hour and works once.
- Movers: a move is a leave plus a join. Old rights get an end date.
- Leavers: account, sessions, keys, own-user systems, shared secrets, and then a log search as proof.
- A review works when the list is short, written in plain words and removes by default.
- Two people for actions that could hurt the company, or an honest check afterwards.
- Watch data, not people. HR and legal lead any case about a person.
- Start from the accounts and look for the owner. Starting from the people misses every account without one.
