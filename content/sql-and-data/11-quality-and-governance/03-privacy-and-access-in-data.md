---
title: Privacy and Access in Data
summary: "Delete one person from raw files, tables and an Iceberg copy, and see what survives each step. Then masking, hashing, access by role, and a design in which deletion is one row."
level: advanced
tags: [privacy, gdpr, deletion, iceberg, masking, access-control]
checked: 2026-12-30
---

## Overview

A customer asks to be deleted. On Monday a data engineer runs three statements and closes the ticket:

```sql
delete from stg_customers where id = 3;
delete from mart_customers where id = 3;
delete from lake.customers where id = 3;
```

On Tuesday somebody changes a model and rebuilds everything from the raw files. On Wednesday the marketing list goes out, and Chloe is on it again, with her address and her two orders.

The three deletes were right. But staging and mart are only **results**. The raw file from the first of May still has her line, and each rebuild reads it.

A warehouse is built to remember: it copies, it keeps history, and it can go back in time. Privacy asks for the opposite. The Privacy and Data Protection topic in the Cyber Security track has the rules, the retention job and the question of backups. This page is about the part that is special in data platforms: **where the copies are, what "deleted" means in each engine, and who may see which column.**

Interviewers ask "How do you delete one user from a data lake?" and then keep asking "and where else?" They also like "Is a hashed e-mail address anonymous?" The strongest answers change the design, so that there's little left to delete.

## How it works under the hood

### Why it's harder than in the app's database

In the app, a person has a few rows, and foreign keys lead you to them. In a data platform:

- **Copies are the method.** Raw, staging, mart, an extract for a dashboard, a training set.
- **Nothing is overwritten.** Files are immutable. A delete writes new files and leaves the old ones for a while.
- **History is a feature.** Snapshots of dimensions keep the old address on purpose.
- **Many people read.** Analysts, a dashboard tool, partners. Far more than have access to the shop's database.

### One place for the person, a number everywhere else

The best deletion is one row. So keep names, addresses and phone numbers in **one** table, and let all other tables carry only the customer's number:

```mermaid
flowchart TD
  A["Raw customers, 30 days"] --> B["customer_private: name, mail"]
  C["Raw orders, no names"] --> D["Orders with customer number"]
  B --> E["View for support"]
  D --> F["Tables for analysts"]
```

If that row goes, the orders stay as numbers without a person, and last year's revenue doesn't change. Whether the leftover is anonymous is a question for the lawyer. The number is still in the shop, in the invoices. For the warehouse, the risk has become much smaller.

Do it at the entrance. If the names go through ten tables first, you have ten tables to clean.

There's a variant for files that you can't rewrite: encrypt each person's fields with a key of their own, and destroy the key. It needs a key per person and a lookup for each read, and you should ask your data protection officer if it counts as deletion.

### When is a deleted row really gone?

After `delete`, no query shows the row. The bytes stay until several clocks have run out:

| System | What keeps it | Gone after |
| --- | --- | --- |
| Snowflake | Time Travel, then 7 days Fail-safe | 8 days by default, up to 97 |
| BigQuery | Time travel, then 7 days fail-safe | 14 days, 9 at best |
| Delta Lake | Old files, until `vacuum` | 7 days after the purge |
| Iceberg | Old snapshots | Never, if nobody expires them |

These are the defaults in December 2026. With 90 days of Time Travel in Snowflake, a person's data lives three months longer than the ticket says. For tables with personal data, choose the short setting.

Two formats need one step more. With **deletion vectors** in Delta, or **merge-on-read** in Iceberg, a delete only writes a note "ignore row 17". The data file isn't touched until something rewrites it: `reorg table ... apply (purge)` in Delta, `rewrite_data_files` in Iceberg. The second one picks files by its own rules, unless you set its option `rewrite-all`. So check that yours was among them.

### Everything else that keeps a copy

Before you promise a date, walk through this list: raw files, staging, marts, snapshots of dimensions, the quarantine table, extracts for dashboards, clones of tables, search index, feature tables and training sets, topics in a queue, exports to partners, the development copy, backups.

Queues have a trick. In a compacted topic, a message with the same key and null as its value, a **tombstone**, makes Kafka remove the older ones after a while. In a normal topic, the data goes when the retention time ends.

The order matters: source first, then raw, then what's built from it. Otherwise the next load brings the person back.

### Masking, hashing, pseudonyms

| Method | Example | Still possible |
| --- | --- | --- |
| Masking | `c***` | Rare combinations point to a person |
| Hash | `a7f3...` | Joining, and guessing the address |
| Hash with a secret key | `91bc...` | Joining, guessing only with the key |
| Random token | `T-48213` | Joining. The list that maps it is the secret |
| Totals only | 3 customers in DE | Small groups give people away |

A **hash** always gives the same result for the same input. So anybody with a list of addresses can hash the list and compare. All methods in the first four lines give **pseudonymous** data. It's better protected, and it's still personal data for you.

### Who may see what

Three levels, from coarse to fine:

1. **Table or schema.** Analysts may read `marts`, not `raw`. This does most of the work.
2. **Column.** The address is masked, except for the support role.
3. **Row.** The team in France sees French customers.

Snowflake has masking and row policies in the Enterprise edition. BigQuery has column masking and row policies too. Everywhere, a view does the same for simple cases. Attach such rules to a **tag** such as "personal", if the platform can. A new column with the tag is then protected from the first day.

The hole in many companies is the dashboard tool. It logs in with **one** technical user that may read everything. Then all your roles end at its door, and who sees what is decided by who has the link.

## In practice

### Three deletes, and what they leave

The setup is small: a raw file, two DuckDB tables built from it, and a copy as an Iceberg table, written with `pyiceberg`. In Iceberg:

```python
t.delete("id = 3")

her = "email = 'chloe@example.com'"
print(t.scan(row_filter=her).to_arrow().num_rows)
for s in t.metadata.snapshots:
    old = t.scan(row_filter=her, snapshot_id=s.snapshot_id)
    print(s.summary.operation.value, old.to_arrow().num_rows)
```

```text
0
append 1
overwrite 0
```

Zero rows now. But the first snapshot still answers with one, so anybody with read access can ask for yesterday.

I counted her rows in each place after each step:

```text
step                   raw  tables  iceberg  its files
start                   1      1       1         1
three deletes           1      0       0         1
rebuild from raw        1      1       0         1
raw cleaned, rebuilt    0      0       0         1
old snapshot expired    0      0       0         1
old file removed        0      0       0         0
```

"Tables" are staging and mart, which behaved the same. Two lines are worth a closer look.

**Line three** is Tuesday from the opening: she's back in both tables.

**Line five** surprises people. The snapshot is gone, no query can reach her, and her data still lies in the storage. In `pyiceberg` 0.12, expiring removes the snapshot from the table's metadata and leaves the file. Spark's `expire_snapshots` procedure deletes files that no remaining snapshot needs. So know which tool does your maintenance, and look at the bucket once.

### Don't check with a text search

After the three deletes I searched the files for her address:

```text
$ grep -rlF chloe@example.com raw lake shop.duckdb
raw/customers_2026-05-01.jsonl
shop.duckdb
```

Two finds, and both are honest. The JSON file is text. The DuckDB file still has the bytes, although the rows are deleted: like most databases, it marks space as free and reuses it later.

What's missing is the interesting part. The old Parquet file in `lake` **does** contain her, and `grep` doesn't see it, because Parquet compresses its pages. It would find Hana there, by luck: the smallest and the largest value of a column also stand in the file's statistics, as plain text. So a clean text search over a data lake proves nothing. Read each file with a reader:

```sql
select filename, count(*) as rows
from read_parquet('lake/**/*.parquet', filename = true)
where email = 'chloe@example.com'
group by filename;
```

### Make it stick

A small table remembers who must stay out. It holds only the number and the date:

```sql
create table deleted_customers (
  customer_id int primary key,
  requested_on date not null
);

create or replace table stg_customers as
select
  r.id,
  lower(r.email) as email,
  r.country
from read_json('raw/customers_*.jsonl') r
where not exists (
  select 1
  from deleted_customers d
  where d.customer_id = r.id);
```

Now a rebuild, a restore from backup or a file that's delivered again can't bring her back into staging, as long as the list itself isn't set back to an older state. A file that knows only the address needs a second list, with a keyed hash of it.

This protects against the return. It doesn't replace the cleaning of the raw files.

For raw there are two ways. Rewrite the files that contain the person, which is slow and needs a list of files. Or keep raw personal data only for a short time, for example 30 days, and let the storage delete it. The second works without anybody's help, and it fits the usual answer time of one month if the job starts on the day of the request.

A deletion job then does this for each request, and writes down the result of each step:

1. Add the number to `deleted_customers`.
2. Delete in the private customer table and in every table on the list.
3. Rewrite files where only a delete note was written.
4. Expire snapshots of these tables. Remove files that nobody needs.
5. Wait for the clocks of the platform: Time Travel, fail-safe.
6. Search each place for the number **and** the address. Zero rows, or a red ticket.

Collect requests and run it once or twice a week. One rewrite for 50 people costs about the same as for one.

### A view that shows less

On Postgres, a view can decide by role what a column shows:

```sql
create view marts.customers as
select
  id,
  case
    when pg_has_role(current_user, 'support', 'member')
      then email
    else left(email, 1) || '***'
  end as email,
  country,
  date_trunc('month', created_at)::date as joined_month
from customers;
grant usage on schema marts to analyst, support;
grant select on marts.customers to analyst, support;
```

Nina is an analyst:

```text
 id | email | country | joined_month
----+-------+---------+--------------
  1 | a***  | PT      | 2026-01-01
  2 | b***  | DE      | 2026-01-01
  3 | c***  | FR      | 2026-02-01
...

select email from customers;
ERROR:  permission denied for table customers
```

Sam from support gets the full addresses from the same view. Nina can't search either: `where email like 'chloe%'` gives her no row, because the filter sees the masked value.

This works because a view in Postgres reads with the rights of its **owner**. With `security_invoker = true` that would change. The Postgres pages of this track go deeper into roles and row-level security.

And masked isn't anonymous: if you know that Chloe is French and joined in February, row 3 is hers.

### A hash is guessed in no time

```python
import hashlib

def h(text):
    return hashlib.sha256(text.encode()).hexdigest()

shared = {h("chloe@example.com"): 2, h("emil@example.com"): 1}
for name in ["anna", "ben", "chloe", "david", "emil"]:
    key = h(f"{name}@example.com")
    if key in shared:
        print(name, "placed", shared[key], "orders")
```

```text
chloe placed 2 orders
emil placed 1 orders
```

`shared` is a file "without personal data" for a partner. Anybody with a customer list of their own can read it. A keyed hash (HMAC) with a secret that the partner doesn't have stops this guessing. A random token stops it as well.

## Pitfalls and interview traps

> [!TRAP]
> **"We ran `delete`, so it's done."** Ask three things. Can an older version of the table be read? Which files still hold it? What does the next rebuild read?

> [!TRAP]
> **Expiring snapshots and trusting it.** Depending on the tool, files stay in the storage. And a tag or a branch on a table keeps its snapshot alive.

> [!TRAP]
> **"It's hashed, so it's anonymous."** Same input, same hash. Everybody with a list of addresses can match it.

> [!TRAP]
> **Row rules that hide data without a word.** In BigQuery, a table with any row policy shows zero rows to a person who's on no list, and no error. Somebody will report "sales are zero" before they think of access.

> [!SENIOR]
> Move the talk from deleting to not copying. "Of 140 tables with an e-mail column, six need it. We gave the others the customer number, and the deletion job went from 140 steps to six." It costs a few weeks once, and it makes each later request, audit and leak smaller.

## Interview questions

### Q1. How do you delete one user from a data lake?

I start before the lake: the source has to delete first, or the next load brings the person back.

Then I work from raw to the end. Raw files are rewritten without the person, or they have a short life and expire. Staging and marts are rebuilt or get a delete. In Iceberg or Delta I also have to rewrite files, if deletes were only noted, and expire old snapshots, because older versions can still be read. Then I check that the old files are really gone from the bucket.

I put the customer's number on a list, and the first step after raw leaves those out. So a rebuild or a restore can't undo it.

At the end I search every place for the number and the address, with a reader for Parquet, not with a text search.

And I'd say how long it takes. With time travel and fail-safe, it's days to weeks. The better plan is a design where names are in one table only.

### Q2. What does "deleted" mean in a cloud warehouse?

That queries on the current table don't show the row any more. The data is still stored for a while, because tables are made of files that aren't changed in place, and because the platform lets you go back.

In Snowflake a permanent table keeps it for Time Travel, one day by default and up to 90, and then seven days of Fail-safe. BigQuery has seven days of time travel, which you can lower to two, plus seven days of fail-safe. Iceberg itself has no clock. Snapshots stay until somebody runs the expiry, or a managed service does it.

For normal work that's a great safety net. For a deletion request it means that I tell the truth about the date.

So tables with personal data get the short setting. And I don't mix them with tables where we want 90 days of history, because the setting belongs to the table.

### Q3. Is a hashed e-mail address still personal data?

For us, yes. We can calculate the same hash from our customer list at any time, so it points to a person. It's called pseudonymous.

It's also weak for others. The hash of an address is the same everywhere. A partner who has a list of addresses can hash them and compare, and learns which of their people buy from us. For phone numbers it's worse, because one can simply try all of them.

If I need to join tables without showing the address, I use a random token, with the mapping in a protected table. Or a keyed hash, where the key stays with us. With different keys for different partners, they can't combine their files.

It's still useful to hash. It reduces what somebody sees by accident. But I'd never write "anonymous" on it, and it gets deleted like other personal data.

### Q4. How would you give analysts access to customer data?

First I ask which questions they answer. Usually they need country, joining month and behaviour, and not who it is. So the tables for analysts have the customer's number and no name, no address, no exact birth date.

They get a role with read access to that schema only, not to raw. People are added to the role through the company's groups, so a leaver loses it automatically.

If a few tables must have the address, it's masked for normal roles, and support sees it in full. The rule hangs on the column or its tag, not in each query.

For the rare case where somebody needs real addresses, there's a request with a reason, an end date and a log.

Then I check the side door: the dashboard tool. If it uses one powerful account, everybody with a dashboard link has that account's rights. It should pass on who the user is, or read only the safe tables.

### Q5. What is the difference between masking, pseudonymisation and anonymisation?

Masking changes what's shown: `c***` for some roles, the full address for others. The original is still there.

Pseudonymisation replaces the name with a code, and somebody can turn it back, with a mapping table or a key. It lowers the risk if a table leaks. For us, who can turn it back, it stays personal data with all the duties.

Anonymisation means that nobody can find the person any more, even with other information. That's hard with single rows. A postcode, a birth date and a gender are often enough. Usually only totals over larger groups come near it.

In practice I use all three. Analysts get pseudonymous tables, support sees masked or full values by role, and what we publish or keep for ever are totals.

The mistake I'd correct in a review is the word "anonymised" on a table that has one line for each customer.

### Q6. A deletion worked, and two weeks later the person is back in the warehouse. How can that happen?

Something loaded the person again from a place that we forgot.

The most common ones: a full rebuild from raw files that still have the row. A backfill for an old month. A partner's file that contains the person and is delivered every week. A restore of a backup. Or the shop itself never deleted the customer, so the next sync brings it back as if it were new.

I'd find the way by looking at when the row appeared and which job wrote it.

Then two repairs. The place gets cleaned and goes onto the list for the deletion job. And I add a guard: a small table of deleted numbers that the first step after raw always excludes. With it, a forgotten copy can't reach the reports.

I'd also run a check each night: does any deleted number appear in any table? It should find zero, and it shows the next forgotten place before the customer does.

### Q7. What is wrong with this answer to a deletion request?

```text
Ticket 4471  Delete customer 3
- deleted from stg_customers, mart_customers        done
- customers table in the lake is Iceberg, deleted   done
- grep over the bucket for the e-mail: no hits      done
- told the customer: all data has been removed      done
```

The check doesn't prove anything. The lake has Parquet files, and they're compressed, so a text search doesn't find an address that is in there. One has to read the files, or query the older snapshots.

In Iceberg the delete made a new snapshot. The old one still shows the customer until it's expired, and the old file has to disappear from the storage too.

The raw files aren't mentioned. If they have the person, the next rebuild brings everything back.

Nor are exports, the dashboard's extract, dimension snapshots or backups. And did the shop delete the source?

So the message to the customer was too early. I'd say what's deleted now, what follows by which date, and what stays for a legal reason, such as invoices.

### Q8. Your warehouse keeps 90 days of history for safety, but people must be deleted within a month. What do you do?

I separate the data, because it's two needs for two kinds of tables.

Names, addresses and other direct data go into a few tables with a short history, a day or two. All large tables hold only the customer's number and keep the 90 days. If I then delete a person, the number stays in old versions, but there's nothing left in the warehouse that turns it into a name.

If I can't change the design quickly, I'd reduce the history on the tables with personal data and copy what we need for safety in another way, for example a daily export without those columns.

I'd check what remains with our data protection officer: how long does fail-safe keep it, who can read it, and is that written in our records? A documented short delay in a protected place is usually seen differently from 90 days that any analyst can query.

And I'd ask why we have 90 days. Often nobody has ever used more than three.

### Q9. How do you find all tables with personal data in a warehouse with 4,000 tables?

I use the system's own lists first. The catalog of columns gives me names such as `email`, `phone`, `birth`, `address`. That takes minutes and finds the obvious ones.

Then lineage from the known sources. The shop's customer table is personal, so everything that's built from its columns may be too. That finds the column that somebody renamed to `contact_1`.

Then a sample of values for text columns: does it look like an address or a phone number? I expect false alarms, and I look at the share of matching rows. Free text needs a human eye.

The result is tags on columns, not a spreadsheet. Then masking and deletion can use the tags.

In a warehouse of that size, many tables aren't used by anyone. I'd check the query log and delete those first. For the rest I make it part of the build: a new column that looks personal and has no tag turns the pull request red.

### Q10. How do you protect small groups in a report?

A total isn't automatically safe. "Customers in Sweden: 1, average order 129.00" is one person's order.

So I set a smallest group size, for example 10 distinct people, and count people, not rows. Below that, the report shows "fewer than 10" or joins it with others.

One hidden value isn't enough. If the total is 40 and all other countries add up to 39, everybody can calculate the missing one. So a second small group has to be hidden too, or the total is rounded.

And several reports together can give away what each one hides: last week 24 customers, this week 25, and one new person with known data. For internal reports I accept that. For something public I'd use rounding, and for serious cases a method that adds measured noise, with somebody who knows how to do it.

I'd put the limit into the view, so that no one has to remember it in each query.

### Q11. The machine learning team wants a copy of all customer data for training. What do you say?

I'd ask what the model should predict, and then talk about columns. A model for "who will order again" needs dates, amounts and categories. It doesn't need names or addresses, and free text only with a good reason.

So they get a table with a customer number and the features, in our platform and not in a private bucket. With an end date, and in the same list as all other tables for deletion.

Then the legal side: were people told about this purpose, and is it covered? That's for our data protection officer, before the copy exists.

Deleting later needs a plan. The training table can drop a person. A trained model can't easily forget one. We'd train again regularly from the cleaned table, and old model versions expire. For models that learn from text, I'd be stricter, because they can repeat what they saw.

I'd make the good way easy. If the safe table is there on the same day, nobody asks for a dump.

## Problem solving

### Problem 1: Write the deletion plan

A gym chain has: an app database, nightly raw files as JSON in a bucket (kept for ever), a Snowflake warehouse with staging and marts (Time Travel 30 days), a history table of member addresses, a weekly file for a newsletter company, and a dashboard tool with its own extract. A member asks for deletion. Write the order and the date you can promise.

#### Solution

**Order:** app database, then the number goes on the deleted list. Then raw files, history table, staging, marts, extract, newsletter company.

- **Raw, kept for ever** is the real problem. For this request: find the files with the member's number and rewrite them. For the future: 30 days, then the storage deletes them. If old raw data is needed, keep a version without names.
- **History table:** delete all versions of this member, not only the current one.
- **Snowflake:** 30 days of Time Travel plus 7 of Fail-safe makes 37 days. That's too long for a promise of one month. Set the tables with personal data to one day: then it's 8.
- **Extract:** rebuild it on the same day. Some tools keep old versions, so look.
- **Newsletter company:** they act on your behalf. Tell them to delete, and ask for a confirmation.

**Promise:** no use in the app and in mails from now on. Gone from the warehouse within about two weeks. Backups expire after their fixed time. Invoices stay for as long as tax law asks.

Afterwards, one search over all places with the number and the address.

### Problem 2: The analyst's request

An analyst writes: "I need e-mail addresses in the orders table, to check if the same person has two accounts." Find a way that doesn't give out the addresses.

#### Solution

The question is about **sameness**, not about addresses. So compute the answer where the addresses are, and give out only the result.

In the protected schema, build a column `person_key`: a random token for each distinct address, after `lower` and `trim`. Accounts with the same address get the same token. The analyst sees customer number and `person_key`, and can count persons with two accounts.

```sql
select person_key, count(*) as accounts
from analytics.customer_person
group by person_key
having count(*) > 1;
```

Limits to tell: people with two accounts often use two addresses, so this finds only a part. Phone number or card token could add more, computed in the same protected place.

The table still is personal data, so it's on the deletion list. And if the answer is needed only once, one number in a mail is better than a new table.

## Recap

- Staging and marts are results. If raw still has the person, a rebuild brings them back.
- Order: source, raw, then what's built from it. A list of deleted numbers guards the entrance.
- "Deleted" has a clock: 8 days in Snowflake by default, 14 in BigQuery, no end in Iceberg without expiry.
- Expire snapshots, and check that the files are gone too.
- A text search doesn't see into Parquet. Read the files.
- Best design: names in one table, a number everywhere else.
- A plain hash can be guessed and matched. It's pseudonymous.
- Rights by schema first, then columns and rows. Check which user the dashboard tool logs in as.
- Small groups give people away, even in totals.
