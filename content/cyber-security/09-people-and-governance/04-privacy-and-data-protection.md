---
title: Privacy and Data Protection
summary: "Know what personal data you have, keep less of it, delete it on time and prove it: classification, a discovery check with its false alarms, a retention job with a dry run, and the GDPR basics an engineer needs."
level: advanced
tags: [privacy, gdpr, retention, data-discovery, dlp, classification]
checked: 2026-12-30
---

## Overview

A swimming school gets a request: "Please delete everything you have about me." A developer removes the row in `customers`, checks that the login fails, and closes the ticket with "done".

A colleague then searches the exports of all systems for the same mail address:

```text
$ grep -rlF 'ada.brook@example.com' . | sort
./app/app.log.3
./backup/2026-11-30.sql
./finance/invoices.csv
./newsletter/members.csv
./support/export_for_anna.csv
./support/tickets.jsonl
./warehouse/customers_2025.csv
```

Seven places. Two of them are fine, if you can explain them: tax law may require the invoice, and the backup expires. The other five are work that nobody had planned, and one is a file that somebody once made for Anna.

That's **privacy** from an engineer's side. **Data protection** law gives people rights over data about them. To respect those rights you have to know what you hold, where, why, and until when. Security keeps strangers out. Privacy also asks if **you** should have the data at all.

Interviewers ask "How would you delete a user?", "Marketing wants to keep everything, what now?" and a few facts about the GDPR. The privacy topic in the AI Engineering track covers prompts and model providers. This page is about the whole company.

## How it works under the hood

### Four classes are enough

**Classification** means that each kind of data has a label, and the label says how to treat it. Four work:

| Class | Example | What follows |
| --- | --- | --- |
| Public | Timetable, prices | Nothing |
| Internal | Plans, wiki | Login needed |
| Confidential | Customers, contracts | Named groups, logged, encrypted |
| Restricted | Health notes, salaries, keys | Few people, each access logged, no exports |

The **default** is "internal", so that unlabelled data isn't public. The label sits on the **system or the column**, not on each file that a person must remember to mark. And every class has an effect that a machine can enforce.

### What counts as personal data

More than names. **Personal data** is anything about a person who can be identified, directly or with other information: a mail address, a customer number, an IP address in a log, the location of a delivery van that one driver uses.

Some kinds are **special categories**: health, religion, ethnic origin, political opinions, sexual orientation, biometric identification and a few more. They need an additional legal reason. "Has epilepsy, teacher stays at the edge" in a notes field is health data, whether you planned the field for it or not.

**Pseudonymous** data has a code instead of the name, and somebody can turn it back. For you, who can turn it back, it's still personal data. In September 2025 the EU's highest court made clear that coded data isn't always personal data for a receiver, if that receiver has no realistic way to identify people. That's a question for lawyers in each case, not a reason to skip protection.

**Anonymous** means that nobody can find the person again. It's hard: a birth date, a postcode and a gender together often point to one human being.

### The GDPR for engineers

The General Data Protection Regulation is EU law. The UK has its own, similar version. Seven ideas cover most of what you'll meet:

| Idea | What it means in a system |
| --- | --- |
| Legal basis | Each purpose has one: contract, legal duty, consent, legitimate interest and two rarer ones |
| Purpose limitation | Collected for lessons, not for selling holidays |
| Data minimisation | No field without a use |
| Storage limitation | An end date for each kind |
| Rights | See, export, correct, object, delete. Answer usually within one month |
| Design and default | The private setting is the one you start with |
| Accountability | You can prove all this |

Two roles decide who has which duty. The **controller** decides why and how data is used: the swimming school. A **processor** works on its instructions: the hosting company, the newsletter tool. There's a contract between them, a **data processing agreement**.

Consent isn't the magic word. A school needs no consent to store who booked a lesson, because the contract requires it. For a photo of a child on the website, it normally asks the parents. Consent can also be taken back, so a system built on it needs an off switch for everything that depends on it.

For a high risk, such as health data on a large scale or systematic monitoring, you write a **data protection impact assessment** before you build. Think of a threat model from the person's point of view: what could go wrong **for them**?

After a breach, the authority hears it within 72 hours of awareness, unless a risk to people is unlikely. In late 2026 the EU is negotiating changes to several of these rules. Until something is adopted, the current text counts. Engineers prepare facts. Management decides, with a lawyer and the **data protection officer**, who advises and checks.

### The cheapest protection is less data

Data that you don't have can't leak, needs no search and no deletion. Four questions for a new field:

1. Which screen or decision uses it? "Maybe later" is a no.
2. Would something less exact do? An age group and not a birth date, a district and not an address.
3. Who has to see it? The teacher needs "stays at the edge", not the diagnosis.
4. When does it go?

The same goes for copies: an export, a test system filled with production data, a log.

### Retention: an end date that really comes

A **retention schedule** is a table: kind of data, purpose, how long, why this long, what happens at the end. Law pulls in both directions. Tax rules may demand that you keep an invoice for years, and privacy law demands that you don't keep the rest.

```mermaid
flowchart TD
  A["Row is older than its limit"] --> B{"Legal hold?"}
  B -->|yes| C["Keep, note the reason"]
  B -->|no| D{"Law needs part of it?"}
  D -->|yes| E["Keep that part, remove the rest"]
  D -->|no| F["Delete"]
  E --> G["Same in copies"]
  F --> G
```

A **legal hold** stops the deletion for certain people or cases, because a court case or an investigation needs the data. A job without this check destroys evidence on schedule.

**Backups** are the usual question. Changing old backups is risky and often impossible. Common practice: they expire after a fixed time, nobody uses them for anything else, and after a restore you **run the deletions again** from a list of ids. In 2025, 32 European authorities asked 764 organisations how they delete. Half of those authorities had concerns about backups, for example that companies had no procedure and just waited for them to expire. So write yours down. They also found data called "anonymised" that was only masked.

### DLP, honestly

**Data loss prevention** tools look at mail, uploads and USB copies, and warn or block when a label or pattern says that the data is sensitive.

They're good against accidents: the salary list to the wrong Anna, the export in a private cloud folder. They're weak against intent, because somebody who wants to take data finds a form that no pattern knows.

They also read what employees write, so in many countries staff representatives have a say. And a tool that blocks normal work ten times a day teaches people a way around it. Begin with "warn and let me explain", for the two or three kinds of data that would really hurt.

## In practice

### Where is personal data hiding?

Before you can delete, you need a map. A first version can come from a small script that reads each text column and tries a few patterns. Run it on a copy or a replica, never on the live system at noon.

```python
import re

def luhn(text):
    digits = [int(c) for c in text if c.isdigit()][::-1]
    total = sum(d if i % 2 == 0 else d * 2 - 9 * (d > 4)
                for i, d in enumerate(digits))
    return 13 <= len(digits) <= 19 and total % 10 == 0

CHECKS = {
    "email": (r"[\w.+-]+@[\w-]+\.[\w.-]+", None),
    "phone": (r"\+\d[\d ]{8,15}\d", None),
    "card":  (r"(?<!\d)\d{13,19}(?!\d)", luhn),
    "ip":    (r"(?<![\d.])(?:\d{1,3}\.){3}\d{1,3}(?![\d.])", None),
}
NAMES = re.compile(r"name|birth|address|phone|mail|gender|passport", re.I)
```

Card numbers have a check digit, the **Luhn** rule, so the script tests it. The rest is a loop over all tables and columns: count the matching values, divide by all values, print only the first three characters of an example. A discovery report full of real addresses would be one more leak.

On an invented database of the swimming school:

```text
column               found     rows   share  example
app_log.line         email      160    5.3%  nor...
app_log.line         ip          28    0.9%  192...
customers.name       (name)     400
customers.contact    email      324   81.0%  hug...
customers.contact    phone       76   19.0%  +44...
customers.birth_date (name)     400
devices.serial       card         6   10.0%  485...
devices.firmware     ip          60  100.0%  10....
invoices.number      card       111    9.2%  202...
invoices.address     (name)    1200
lessons.notes        phone       20    1.0%  +44...
```

### Reading the result

**False alarms.** There are no card numbers in this database. The invoice numbers have 13 digits, and about one in ten random numbers passes the Luhn test. The share gives it away: a real card column would be near 100%, a random one is near 10%. `devices.firmware` holds versions such as `10.3.12.4`, which look like addresses. And of the 160 mail addresses in the log, 92 are the school's own `noreply@example.com`.

**Real finds that nobody expected.** 68 addresses of customers in the application log. Twenty phone numbers in `lessons.notes`: a teacher typed "mother is ill, call aunt on ...".

**What it missed.** Nine notes say "has epilepsy". That's the most sensitive data in the whole database, and no pattern matched. Card numbers written with spaces would be missed as well. A language model might find these and miss the next kind. Read a sample of every free text column yourself, and ask the people who fill it.

So the output is a list of questions, not an inventory. The owner of each table answers them once, and the answer goes into the data map.

### A retention job that you can trust

Three rules for the school. The limits are examples, not legal advice:

```python
RULES = [   # name, table, action, which rows, days to keep
    ("app log", "app_log", "DELETE FROM app_log", "at < :limit", 60),
    ("lesson notes", "lessons", "UPDATE lessons SET notes = ''",
     "notes <> '' AND starts_at < :limit AND customer_id NOT IN held",
     180),
    ("old customers", "customers",
     "UPDATE customers SET name = 'removed', contact = NULL, "
     "birth_date = NULL",
     "name <> 'removed' AND updated_at < :limit AND id NOT IN held",
     1095),
]
```

The job counts, compares the count with a limit, acts, and only then decides if it keeps the result (`opt` holds the command line options):

```python
db.execute("BEGIN IMMEDIATE")
db.execute("CREATE TEMP TABLE held AS SELECT customer_id FROM main.holds")
print("APPLY" if opt.apply else "DRY RUN", "as of", opt.today)
stop = False
for name, table, action, rows, days in RULES:
    limit = {"limit": str(opt.today - timedelta(days=days))}
    total = db.execute(f"SELECT count(*) FROM {table}").fetchone()[0]
    count = db.execute(
        f"SELECT count(*) FROM {table} WHERE {rows}", limit).fetchone()[0]
    too_many = count > opt.max_share * total
    stop = stop or too_many
    print(f"{name:<14}before {limit['limit']}{count:>6} of {total}"
          f"{'  OVER THE LIMIT' if too_many else ''}")
    db.execute(f"{action} WHERE {rows}", limit)
done = opt.apply and not stop
db.execute("COMMIT" if done else "ROLLBACK")
print("committed" if done else "rolled back, nothing is changed")
```

Two traps sit in the legal hold. If one row in `holds` has no customer id, `NOT IN` matches nothing at all, and both rules quietly stop deleting: make that column `NOT NULL`. And the log has no customer column, so a hold that covers logs means switching that rule off.

Without `--apply` it's a dry run. The usual limit is 5% of a table, `--max-share 0.05`:

```text
$ python retention.py school.db
DRY RUN as of 2026-12-30
app log       before 2026-10-31  1023 of 3000  OVER THE LIMIT
lesson notes  before 2026-07-03   943 of 2000  OVER THE LIMIT
old customers before 2023-12-31   161 of 400  OVER THE LIMIT
rolled back, nothing is changed
```

The first run has years to clear. So a person reads the list, looks at ten of the rows, and runs it once with `--max-share 0.5 --apply`. From the next day on it runs by itself, with the small limit.

Here the server's clock is wrong, and the limit saves the data:

```text
APPLY as of 2062-12-30
app log       before 2062-10-31  1977 of 1977  OVER THE LIMIT
...
old customers before 2059-12-31   238 of 400  OVER THE LIMIT
rolled back, nothing is changed
```

This dry run really makes the changes and takes them back, so it holds a write lock meanwhile. For large tables, let the dry run only count, and delete in batches of some thousand rows. Then there's no final rollback, and the check before the first batch becomes the important one.

`updated_at` is a poor sign of life: a nightly job that touches each row makes everyone young again. Use the last login, lesson or payment. And "removed" isn't anonymous yet. The invoice still has the address and the same customer id. That's allowed while the law needs the invoice, and a later rule has to remove it.

## Pitfalls and interview traps

> [!TRAP]
> **"We ask for consent, so we're fine."** Consent is one of six legal bases, and often the wrong one. If people can't really say no, or the contract needs the data anyway, it isn't valid or isn't needed.

> [!TRAP]
> **"We hash the mail address, so it's anonymous."** Anyone with a list of addresses can hash them and compare. It's pseudonymous at best.

> [!TRAP]
> **Soft delete as the answer to a deletion request.** `deleted_at = now()` hides the row from users. The data is still there, for you and for an attacker. It can be a step, with a real deletion some days later.

> [!TRAP]
> **Copying production into the test system.** All the data, half the protection, and three suppliers with access. Generate test data, or mask it before it leaves production.

> [!SENIOR]
> When the business wants to keep everything "for AI later", talk about cost on both sides. "Five years of inactive customers bring no revenue, and they multiply the number of people we'd have to write to after a breach by five. Let's keep monthly totals, which is what the forecast uses."

## Interview questions

### Q1. What is the difference between security and privacy?

Security protects data from people who shouldn't have it. Privacy asks if we should have it ourselves, for what purpose, how long, and what the person can demand.

You can have perfect security and poor privacy: a well-encrypted database with the location of each user for ten years, collected for an app that shows the weather. Nobody broke in, and it's still wrong.

The other way round doesn't work. Without security there's no privacy, because any promise about use ends when somebody copies the table.

### Q2. How would you build "delete my account" so that it's really true?

I start with a map: every place where this person's data lives. Main database, search index, caches, logs, analytics, newsletter tool, support tool, files, backups, suppliers.

Then one deletion job with a record for each request. It verifies the person, checks for a legal hold, and starts a step for each system. Each step can be repeated safely, reports success or failure, and somebody gets an alert if it hangs. Suppliers get a call through their API.

Some data stays for a legal reason, such as invoices. That part is separated, with its own end date, and I tell the user.

Backups expire after a fixed time. I keep a list of deleted ids, so that a restore runs the deletions again before the system goes live.

Finally a test: create a user, use every feature, delete, then search all systems for that address. I'd run it regularly, because each new integration adds a place. The person normally gets an answer within one month, so somebody watches the open requests.

### Q3. What are the controller and the processor, and why should an engineer care?

The controller decides why and how personal data is used. The processor handles it on the controller's instructions. A clinic is a controller. The company that hosts its booking system is a processor.

It matters because the duties differ. The controller needs a legal basis, informs people, answers their requests and reports a breach to the authority. The processor follows instructions, protects the data, helps with requests, and tells the controller about a breach without undue delay.

One company can be both. As a software provider we're a processor for our customers' patients, and a controller for our own employees.

If we use customers' data to improve our own product, we decide a purpose of our own, and may become a controller for that. So "let's just train on it" isn't a technical decision.

### Q4. How do you handle personal data in backups when someone asks for deletion?

I don't edit old backups. It's risky, often technically impossible, and it breaks the thing we need in an emergency.

What I do: live systems are deleted now. Backups have a fixed lifetime, say 35 days, and then they're gone. During that time they're encrypted, few people can open them, and nobody uses them for anything except a restore. I keep a small list of deleted ids with dates, and the restore procedure has a step that applies it before the system is opened again. We practise this in the restore test, or it will be forgotten.

I tell the person honestly that copies in backups disappear within that time.

European authorities looked at exactly this in 2025 and were often not satisfied. So I'd have the procedure in writing and agreed with our data protection officer.

### Q5. What is wrong with this table?

```sql
CREATE TABLE members (
  id          bigserial PRIMARY KEY,
  full_name   text NOT NULL,
  birth_date  date NOT NULL,
  gender      text NOT NULL,
  religion    text,
  notes       text,
  deleted     boolean DEFAULT false
);
-- used by: gym check-in screen
```

The purpose is a check-in screen. For that I need a name or number and whether the membership is valid.

`birth_date` is required, perhaps for an age limit. "Over 16" as a boolean would do, or the date in the contract system only. `gender` is mandatory without a visible use. `religion` is a special category with much stricter rules. I'd remove it unless somebody shows me a legal reason.

`notes` is the dangerous one. People will write "bad back, depressed" there. I'd replace it with a few fixed choices, or limit who can read it and give it a short life.

`deleted` hides a row and deletes nothing. There's no date either, so no job can clean up. I'd add when the membership ended, and a retention rule.

### Q6. How do you find personal data in a company with 300 databases?

In three passes, and without trying to be complete at first.

First, people. I ask each system's owner four questions: which people is it about, what do you store, where does it go, when is it deleted? Half an hour each, starting with customer-facing systems. That gives a rough map in weeks.

Then a scan that samples columns and looks for patterns and names. It finds the surprises: phone numbers in a comment field, addresses in logs. I expect many false alarms. Order numbers pass the card check about one time in ten, so I look at the share of matching rows, not at single hits.

Then free text and files, by reading samples, since patterns miss the most sensitive parts.

To keep it true, new tables need a class and an owner in the migration, and the pipeline checks it. Otherwise the map is outdated in half a year.

### Q7. Your retention job deleted the wrong rows last night. What happened, and how do you prevent it?

First I stop the job everywhere, and check how far the mistake spread: replicas, search index, suppliers. Then I restore the affected rows from backup into a separate database and copy back only those. If personal data is lost for people who need it, that can be a reportable breach too, because loss counts. So the data protection officer hears it today.

Typical causes: a date field that means something else, a wrong time zone or clock, a join that matched more than expected, a legal hold that wasn't checked.

To prevent it, the job starts as a dry run that prints counts and some examples. It stops if it would touch more than a small share of a table. It writes what it did: rule, limit date, number of rows. A second person reviews each new rule like a migration.

For risky tables I mark first and remove after two weeks. That gives time to notice. I also alert on the opposite: zero rows for a month probably means a broken job.

### Q8. Do you recommend a DLP product? What does it solve?

It solves accidents, if we keep the scope small. Somebody sends the salary list to a wrong address or uploads a customer export to a private folder. A warning at that moment prevents most of it.

It doesn't stop a person who wants to take data. For that I rely on fewer people with access, no bulk export for normal roles, and an alert on unusual downloads.

It also has a cost: false alarms and staff who feel watched. So employee representatives and legal have to be in from the start.

So I'd begin without a product. Who can export the customer table today, and who needs to? Closing that is free. Then the functions that our mail and office suite already has, in "warn" mode, for two kinds of data. If it has caught only noise after three months, I turn it off.

### Q9. Marketing wants to keep the data of all former customers, "because it may be useful". How do you answer?

I ask what they want to do with it. Usually there's a real goal behind it: win people back, or understand why they leave.

For winning back, a year or two may be reasonable, with an easy way to object, if legal agrees with the advertising mails. For the analysis they don't need names. Monthly numbers by region and product answer it, and those we can keep for ever.

Then I show the other side. In a breach we have to consider everyone in the table. If four out of five are former customers, we write to five times as many people, most of whom had forgotten us.

And I say clearly that "maybe useful" isn't a purpose under the GDPR. Without a purpose there's no right to keep it. They set the period together with our data protection officer.

I'd leave with a proposal: names go after two years, totals stay, a list of those who said "don't contact me" stays in a minimal form.

### Q10. How do you give developers realistic test data without using production data?

The best way is generated data. We know the shape: number of customers, distribution of orders, long names, umlauts, empty fields. A script builds it, it has no risk, and it includes cases that are rare in production.

Sometimes a bug needs the real distribution. Then I'd copy with masking, and the masking runs **inside** production, so the raw data never leaves. Names, contacts and free text are replaced, dates moved, and keys mapped so that tables still fit together.

The result is pseudonymised, not anonymous, because rare combinations can still point to a person. So it keeps access rules and an end date.

What I'd forbid is the silent dump on a laptop. To make that stick, the good way must be faster: one command that gives a fresh database in five minutes.

### Q11. You join a company that has never deleted anything. What do you do in the first six months?

I'd begin with new data, because each day adds more. New tables need an owner, a purpose and an end date before they're merged.

Then I'd look for the quick wins that nobody will miss: old exports, copies in test systems, application logs older than some months, former employees' mailboxes after legal agrees.

In parallel I make the retention schedule with legal, finance and the business owners. One page, ten kinds of data. Tax and contract periods first, since they set the lower limit.

Then I take one important system, probably the customer database, and build the job properly: dry run, limits, legal holds, log. The first real run is an event with the owner present and a tested backup.

After six months I want to show three numbers: kinds of data with an end date, people in the customer table compared with active customers, and days per deletion request.

## Problem solving

### Problem 1: The request for a copy

A former employee of a clinic asks for "a copy of all data about me". You find: the HR file, 4,100 mails they sent or received, door badge logs, and a performance note that a manager wrote about them and a colleague. What do you deliver, what do you check, and what would you prepare for next time?

#### Solution

**First:** confirm who is asking, in proportion. A mail from the address on file plus one more check, not a full copy of a passport. Note the date, because the answer is due within one month. It can be extended by two more for complex cases, if you tell the person why within the first month.

**Then, with HR and the data protection officer:**

- **HR file and badge logs:** their data, deliver.
- **Mails:** the right is about personal data, not about each document. Ask what they're looking for. They don't have to narrow it, but often it helps both sides. Others' data in the mails has to be protected.
- **Performance note:** it's about them, so it isn't excluded because it's unpleasant. The colleague's part is blacked out.
- **Patient data in the mails** must not go out.

Deliver through a protected download, not as an attachment. Record what was given, what was left out, and why.

**For next time:** a shorter period for old mail and badge logs. What's deleted on schedule doesn't have to be searched.

Don't delete anything of theirs now that a request is open.

### Problem 2: Judge the scan

A discovery tool reports for four columns: (a) `orders.reference`, "card number", 9.8% of rows. (b) `payments.token`, "card number", 99.7% of rows. (c) `support.message`, "passport number", 3 of 80,000 rows. (d) `sensors.location`, nothing found. What does each result mean, and what do you do first?

#### Solution

**(b) first.** 99.7% passing a check that one in ten random numbers passes isn't chance. Either somebody stored real card numbers, or the tokens are built to look like cards, which some kinds are. Ask the payment provider today. If they're real, card industry rules apply, to the backups too. Until you know, limit access, find out who writes the column, and tell the person responsible for payments.

**(a) false alarm.** Close to 10% is what chance produces. Look at twenty values, then mark the column as checked, with your name and date, so that the next scan stays quiet.

**(c) look at the three rows.** Three hits can be nonsense or three real scans of an ID that customers typed or pasted. If they're real, the number is small and the content isn't. Delete them, and change the form so that people aren't tempted to send it.

**(d) don't trust "nothing".** A sensor's location looks like two harmless numbers. If the sensor sits in one person's home or car, it's a movement profile. The tool looks for patterns and doesn't know what a row means. Ask the owner.

## Recap

- Know the places before you promise deletion: logs, exports, suppliers, test systems, backups.
- Four classes, a safe default, and an effect that a machine enforces.
- Personal data is more than names. Free text holds the most sensitive parts.
- Each kind of data needs a purpose, an owner and an end date. "Maybe useful" isn't a purpose.
- About one in ten random numbers passes the card check. Look at the share of rows.
- A retention job has a dry run, a limit, legal holds, a log, and an alert when it deletes nothing.
- Backups expire, and a restore runs the deletions again.
- Hashed or masked is pseudonymous at best. Soft delete hides, it doesn't delete.
- Engineers bring facts. Management decides, advised by legal and the data protection officer.
