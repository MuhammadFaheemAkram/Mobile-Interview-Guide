---
title: Contracts, Schemas and Lineage
summary: "Why a harmless change in the app breaks a report without any error, how a contract check in the pull request catches it, how to change a table that others read, and how to find out who they are."
level: advanced
tags: [data-contracts, schema-evolution, lineage, ownership, ci]
checked: 2026-12-30
---

## Overview

A pull request in the shop's repository, title "Fix spelling of canceled":

```diff
 alter table orders drop constraint orders_status_check;
+update orders set status = 'canceled' where status = 'cancelled';
 alter table orders add constraint orders_status_check
-  check (status in ('new', 'paid', 'shipped', 'cancelled'));
+  check (status in ('new', 'paid', 'shipped', 'canceled'));
```

The app's code is changed too. Tests are green, two people approve. Next morning the sales report shows one order more and 129.00 EUR more than it should. Its query says `where o.status <> 'cancelled'`, and since last night every order passes that line.

No job failed, no log has an error. The two people who approved couldn't know, because nothing in their repository says that somebody else reads this column.

That's how data often breaks: **the change is right for the one who makes it, and wrong for a reader they've never met.** Three tools work against it. A **contract** writes down what readers may rely on. A **schema check** compares each change with that promise before it's merged. **Lineage** shows who the readers are.

Interviewers ask "The app team renames a column and your pipeline breaks. What do you change?" They want to hear where a machine stops the change, and who then talks to whom.

## How it works under the hood

### Loud changes and silent ones

A **schema** is the shape of the data: columns, types, which may be empty. Some changes to it make noise. The expensive ones don't:

| Change at the source | What the reader notices |
| --- | --- |
| Column renamed or removed | Error, at once |
| Number becomes text | Error, or a wrong sort order |
| Column may be null now | Nothing. Rows vanish from filters |
| New value in a status | Nothing. Counted or lost |
| Cents become euros | Nothing. Revenue falls by 99% |
| `placed_at` is now the payment time | Nothing. Days shift a little |

Even a rename can be silent. Many copying tools add the new column and stop filling the old one, so the query runs on nulls and old values.

### A contract is a promise with an owner

A **data contract** is a file in version control that says what the producer of a table promises. It has more than columns:

- **Shape:** columns, types, which are never empty, the key.
- **Meaning:** "one row per order", "placed_at is when the customer pressed Order, in UTC", "amounts in cents, with tax".
- **Values:** the allowed statuses.
- **Service:** how fresh, how long it's kept.
- **Owner:** a team, a channel, and how a change is announced.

You know the idea from an API. The difference is that nobody designed the database tables of the shop as an API. The warehouse copied them, and from that day on they were one.

A contract covers only what readers need. If it holds all 60 columns, the shop's team can't change anything any more, and they'll fight it. Six columns that are promised, and everything else is private: that's a deal both sides can keep.

There's an open format for such files, the **Open Data Contract Standard**, version 3.2 since September 2026. Your own YAML works as well. What counts is that a machine reads it.

### Which changes are safe?

Ask one question: does a query that was written yesterday still give the right answer?

| Change | Safe? | Why |
| --- | --- | --- |
| Add an optional column | Usually | Old queries don't name it |
| Column never null any more | Yes | Stricter than before |
| Allow null | No | Joins and filters lose rows |
| Add an allowed value | No, announce it | Rules with a list miss it |
| Widen integer to bigint | Usually | Check the readers' types |
| Rename, remove, new meaning | No | Needs a new version |

"Usually" for a new column has a reason. A reader with `insert into x select * from orders` breaks on it.

Message queues with a schema registry use two words for this. **Backward compatible** means that the new schema can read old data. **Forward compatible** means that the old schema can read new data. In a table people mostly mean something simpler: old queries still work.

### Changing it anyway: both versions for a while

Sometimes the change is right and has to happen. Then you don't do it in one step:

```mermaid
flowchart TD
  A["Add the new column or view"] --> B["Fill both"]
  B --> C["Tell readers, with a date"]
  C --> D{"Does anybody still read the old one?"}
  D -->|yes| E["Talk to them"]
  E --> D
  D -->|no| F["Remove the old one"]
```

It's the same expand and contract that you use for a database under a running app. Two things differ. You don't deploy the readers, so the middle part takes weeks and not minutes. And the question in the diamond must be answered from the query log, not from a chat message with three thumbs.

### Where to check

| Place | Finds | Too late for |
| --- | --- | --- |
| Pull request of the producer | Shape, values, before the merge | Nothing |
| When a message is written | Wrong shape of an event | Changes in the database |
| When the data is loaded | Everything that really came | The source, which is live already |

The first is the best place and needs help from another team. The last one is in your own hands, so start there. Check at the door of the warehouse: are all promised columns here, with these types and values? If not, stop and keep the old table, as with any other failed quality test.

### Lineage: who gets hurt?

**Lineage** is a map: this table is built from those, and those feed this report. **Column lineage** goes one level deeper: this number comes from `quantity` and `unit_price_cents`.

You need it in two directions. **Downstream**, before a change: who reads it? **Upstream**, in an incident: where did this wrong number come from?

There are three ways to get it, and each sees something else:

- **From code.** dbt knows which model uses which. Other tools parse the SQL. Good inside the project, blind outside it.
- **From query logs.** What really ran, including the notebook from finance. Snowflake keeps a year in `access_history`, with columns (Enterprise edition). BigQuery lists the referenced tables of each job.
- **From running jobs.** Schedulers and engines send events, with **OpenLineage** as the common format.

All three miss the export into a spreadsheet and the mail attachment. For those you need the owner of the report.

### Catalog and ownership

A **catalog** is the search page for data: tables, descriptions, owners, lineage, who may see what. DataHub and OpenMetadata are open source examples, and each large platform has one built in.

A catalog that people fill by hand is soon wrong. Fill it from what exists already: the contract file, the dbt project, the query log.

**Ownership** is the hard part. The owner of a table isn't the person who wrote the query two years ago. It's a team that answers when it breaks and decides about changes. In a community survey in April 2026, half of the data people asked named unclear ownership as a top pain point. A table without an owner shouldn't feed a report that matters.

## In practice

### What the spelling fix did

This is the sales query on the small shop database, before and after the migration:

```sql
select
  count(distinct o.id) as orders,
  sum(i.quantity * i.unit_price_cents) as cents
from orders o
join order_items i on i.order_id = o.id
where o.status <> 'cancelled';
```

```text
before    9 orders   132900
after    10 orders   145800
```

The reader isn't innocent. A list of what counts, `status in ('paid', 'shipped')`, survives this change. But it has its own silent failure: a new status `returned_partly` would be missing. Neither form is safe without somebody who tells you about new values.

### The contract file

Next to the migrations, in the shop's repository. The promise covers four columns:

```yaml
apiVersion: v3.2.0
kind: DataContract
id: tarn-orders
name: Orders of the shop
version: 1.4.0
status: active
team:
  name: checkout
schema:
  - name: orders
    description: One row per order. Changes until it is shipped.
    properties:
      - name: id
        logicalType: integer
        required: true
        primaryKey: true
      - name: customer_id
        logicalType: integer
        required: true
      - name: status
        logicalType: string
        required: true
        quality:
          - metric: invalidValues
            mustBe: 0
            arguments:
              validValues: [new, paid, shipped, cancelled]
      - name: placed_at
        logicalType: timestamp
        required: true
        description: When the customer pressed Order, UTC.
```

### A check for the pull request

The idea: take the contract **from the main branch**, apply the migrations of this pull request to an empty database, and compare the two. The old promise against the new reality.

First, how to read the real shape from Postgres:

```python
import re
import sys

import psycopg
import yaml

TYPES = {"bigint": "integer", "integer": "integer", "text": "string",
         "timestamp with time zone": "timestamp"}
COLUMNS = """
    select column_name, data_type, is_nullable
    from information_schema.columns
    where table_schema = 'public' and table_name = %s"""
CHECKS = """
    select a.attname, pg_get_constraintdef(c.oid)
    from pg_constraint c
    join pg_attribute a on a.attrelid = c.conrelid
                       and c.conkey = array[a.attnum]
    where c.contype = 'c' and c.conrelid = to_regclass(%s)"""
```

Then the comparison, one promise after the other:

```python
def compare(table, columns, checks):
    for p in table["properties"]:
        name = p["name"]
        if name not in columns:
            yield f"{name} is gone"
            continue
        kind, nullable = columns[name]
        if TYPES.get(kind, kind) != p["logicalType"]:
            yield f"{name} is {kind}, promised {p['logicalType']}"
        if p.get("required") and nullable == "YES":
            yield f"{name} can be null now"
        for rule in p.get("quality", []):
            if rule.get("metric") == "invalidValues":
                promised = set(rule["arguments"]["validValues"])
                allowed = set(re.findall(r"'([^']*)'", checks.get(name, "")))
                if promised != allowed:
                    yield (f"{name}: added {sorted(allowed - promised)}, "
                           f"gone {sorted(promised - allowed)}")
```

And the part that decides if the build is red:

```python
contract = yaml.safe_load(open(sys.argv[1]))
broken = 0
with psycopg.connect(sys.argv[2]) as db:
    for table in contract["schema"]:
        rows = db.execute(COLUMNS, [table["name"]]).fetchall()
        checks = dict(db.execute(CHECKS, [table["name"]]).fetchall())
        columns = {name: (kind, null) for name, kind, null in rows}
        for problem in compare(table, columns, checks):
            print(f"BREAK {table['name']}.{problem}")
            broken += 1
print(f"{broken} broken promises")
sys.exit(broken > 0)
```

In the pipeline it's three lines:

```bash
git show origin/main:contracts/orders.odcs.yaml > promised.yaml
alembic upgrade head
python contract_check.py promised.yaml "$CI_DATABASE_URL"
```

Why from main? Otherwise a pull request that changes the table and the contract together would always be green, and nobody would ask a reader.

### What it says to six changes

```text
rename the status value
  BREAK orders.status: added ['canceled'], gone ['cancelled']
drop placed_at
  BREAK orders.placed_at is gone
rename placed_at to ordered_at
  BREAK orders.placed_at is gone
allow null in customer_id
  BREAK orders.customer_id can be null now
store placed_at as text
  BREAK orders.placed_at is text, promised timestamp
add an optional column gift_note
  0 broken promises
```

The last one passes, and that's important. A check that is red for every change gets switched off.

A red build isn't "forbidden". It means: this needs the readers' yes. For an agreed change, the contract gets a new version in a pull request of its own, which the readers approve. After that merge the check compares with the new promise.

It's a small script with limits. It reads the allowed values from a check constraint with one column. If the values live only in the app's code, it can't see them. It also can't see that `placed_at` now holds the payment time. For meaning, you need the description in the contract and a reviewer who reads it.

### Give the readers a stable view

Instead of the table, the producer can offer a view with a version in its name. The table can change behind it:

```sql
create view orders_v1 as
select
  id,
  customer_id,
  case status
    when 'canceled' then 'cancelled'
    else status
  end as status,
  placed_at
from orders;
```

The two side by side, joined on the id:

```text
 id  |  orders  | orders_v1
-----+----------+-----------
 105 | paid     | paid
 106 | canceled | cancelled
 107 | shipped  | shipped
```

In Postgres the view helps in a second way. Renaming a column of the table leaves the view's column name as it was. And dropping one that the view uses is refused:

```text
ERROR:  cannot drop column ordered_at of table orders
        because other objects depend on it
DETAIL:  view orders_v1 depends on column ordered_at ...
```

The price: views collect, so each version needs an end date. And a log-based copy of the database reads the **table**, not the view. With change data capture, the translation has to happen in the first step in the warehouse, or the app publishes its own events through an outbox table.

### Who reads it?

In a dbt project, one command lists what depends on a model. An **exposure** is an entry for something outside, such as a dashboard or a mail:

```text
$ dbt ls --select orders+ --resource-type model exposure \
    --output name
sales_mail
daily_sales
orders
```

dbt has contracts too, for the tables that your own team offers. With `contract: {enforced: true}` the build stops if a model's columns don't match the file (last column cut):

```text
| column_name | definition_type | contract_type |
| ----------- | --------------- | ------------- |
| order_id    | INTEGER         | BIGINT        |
```

It guards what you give out, not what the shop sends you.

## Pitfalls and interview traps

> [!TRAP]
> **"We need better communication between the teams."** True and useless as a fix. People change, and nobody remembers to write to a list. Name the machine that stops the merge, then the people who talk.

> [!TRAP]
> **A contract that nobody checks.** A document in the wiki is a description from last spring. If no build turns red when it's broken, it isn't a contract.

> [!TRAP]
> **"Adding a value to an enum is harmless."** It's harmless for the one who writes. Every reader with a list of values now has a case that nobody handles.

> [!TRAP]
> **Trusting lineage before you delete.** The map shows what the tool can see. A notebook, a spreadsheet export or a partner's job may be missing. Check the query log for some weeks, including a month's end.

> [!SENIOR]
> Start with one contract, for the table that hurt you last. "We had three incidents with `orders` this year. I asked the shop team for five promised columns and gave them the script. It has stopped two merges, and both took ten minutes to solve." A programme for 400 tables usually ends as a document.

## Interview questions

### Q1. What is a data contract?

It's an agreement between the team that produces a table and the teams that read it, written in a file that a machine can check.

It has the shape: columns, types, what's never empty, the key. The meaning: what one row is, which time zone, cents or euros. The allowed values. How fresh the data is. And an owner with a way to announce changes.

The useful part is the check. When the producer's pull request breaks a promise, the build turns red, and they talk to the readers before the merge, not after the wrong report.

It isn't a promise about everything. Five or ten columns that people really use are enough. The rest stays private, so the producer can still work.

It's close to a public API. The shop never meant its tables to be one, but since we copy them, people depend on them in the same way.

### Q2. The app team renames a column, and your pipeline fails at night. What do you do now, and what do you change for the future?

Now: I check what failed and what readers see. If the last good tables are still there, they show old data, and I tell the readers so. Then I map the new name to the old one in the first step after loading, run the failed part again, and compare with the source.

For the future I want this to be stopped before the merge. With the app team I agree on the few columns that we need and put them into a contract in their repository. A check in their pipeline applies the migrations to an empty database and compares. A rename then turns red, with our name as the contact.

I also keep a check at our own door, because not every source will take part. If a promised column is missing, the load stops with a clear message, and the old table stays.

### Q3. Which schema changes are safe for the readers, and which aren't?

I ask if yesterday's query still gives the right answer.

Usually safe: a new optional column, a rule that becomes stricter, a wider number type. I say "usually", because a reader with `select *` into a fixed table fails on a new column.

Not safe: removing or renaming, another type, allowing null where there was none, and any change of meaning, such as gross to net.

The one that people get wrong is a new allowed value. For the producer it's an addition. For a reader with a list such as "paid or shipped counts as sale", the new status is silently left out, or with "everything except cancelled" silently included.

The dangerous ones make no error. A removed column fails within minutes. A column that changes from cents to euros is found by the finance team, some days later. So for units and meaning, I'd rather add a new column with a new name than change the old one.

### Q4. How would you remove a column that other teams use?

In steps, over weeks.

First I find the readers: lineage from our own models, then the query log for the last two or three months, because some reports run once a month. The log shows names that no diagram has.

Then I add the replacement and fill both. I tell the readers what changes, why, what they have to do, and the date. In the catalog the old column is marked as deprecated.

Then I watch the log. When reads stop, I'm nearly done. For those who still use it, I go and talk, or send them the change as a pull request.

Before the final removal I take away access for two weeks. If somebody shouts, it's back in a minute. Then I drop it.

The cost is that both exist for a while.

### Q5. What is lineage, and how do you get it?

Lineage shows how data flows: which tables and columns go into which others, up to the dashboard.

I use it before a change, to see who depends on something, and in an incident, to walk back from a wrong number to the place where it went wrong.

There are three sources. The code: dbt knows its own dependencies, and other tools read SQL. The query log of the warehouse, which shows what really ran, including people's own queries. And events from running jobs, where OpenLineage is the common format.

Each has gaps. Code doesn't show the notebook of a colleague. The log doesn't show what happens after an export. Python code that moves data with a dictionary is hard to follow for any parser.

So I trust it for "who is affected at least", never for "nobody else uses it".

### Q6. Where should a data contract be checked?

As early as possible, and at my own door in any case.

The best place is the producer's pull request. There the change isn't live yet, and the person who made it is still working on it. The build applies the migration to an empty database and compares the result with the contract from the main branch.

For events in a queue, the schema registry can refuse a new schema that isn't compatible, before the first message is sent.

At the entrance of the warehouse I check what really arrived: columns, types, values, freshness. That works without help from anybody. But the source is already live then, so all I can do is stop, keep the old table and call them.

I'd begin with the entrance, because I can do it this week. Its reports then show which team to ask first.

### Q7. What is wrong with this contract?

```yaml
name: orders
owner: data-team@example.com
columns:
  - {name: id, type: string}
  - {name: amount, type: number}
  - {name: status, type: string}
  - {name: date, type: string}
freshness: "as soon as possible"
```

The owner is the data team, but they're the readers here. The promise has to come from the team that writes the orders. Nobody can promise something for somebody else.

It says nothing about meaning. `amount` could be cents or euros, with or without tax. `date` could be the order or the payment, in which time zone, and as text in which format? Those are the changes that make no error.

`status` has no list of values, so the check can't see a new one. Nothing says which columns are never empty, or that `id` is the key.

"As soon as possible" can't be broken, so it isn't a promise. "Yesterday's orders are there by 04:00 on 99% of the days" can be measured.

And there's no version. Without one, nobody can say "this is the old shape until March".

### Q8. A team wants to publish its database tables directly to the warehouse with change data capture. What do you think?

It's a good way to move data: complete, near real time, with little load on the database. My worry is the coupling. Each internal column becomes something that others read, and then the team can't change its own database without breaking reports.

I'd accept it with one layer between. The raw copy is private to the data team. From it we build a clean table with chosen columns and clear names, and only that one is offered to readers. If the shop renames something, we repair one place.

For the important facts, I'd prefer an event that the app publishes on purpose, such as "order placed" with the values at that time. With an outbox table it's written in the same transaction as the order. That's an interface somebody designed, and it can have a contract.

### Q9. How do you introduce contracts in a company where the app teams have never heard of them?

Not with a presentation about data contracts. I take the last incident that hurt both sides, and count: two people for a day, a wrong number for the board.

Then I ask one app team for something small. Five columns they promise, and a check that runs in their pipeline in under a minute. I write the script and the first file myself, so that it costs them an hour.

I make sure that they can still work. Only the promised columns turn the build red. When it's red, the message says what's broken, who reads it and where to ask. And I promise an answer within a day. If they wait a week for our yes, they'll remove the check, and rightly.

They also get something: a list of who uses their data, and fewer questions in the evening.

After one or two real cases, I show those to the next team. In a year I'd rather have eight tables that matter than a rule for all.

### Q10. A dashboard shows a wrong number. How do you find the place where it went wrong?

I walk upstream, one step at a time, with one concrete example.

First I pin it down: which number, which day, what should it be and who says so? Then I choose one order that's counted wrong, because an id is easier to follow than a sum.

Lineage gives me the path: dashboard, mart, two models, raw table, source. I look for this order at each station. In a chain of five I start in the middle. If it's right there, the fault is after it.

When I have the step, I look at what changed there: the code history, a schema change, a late load. "Since when is it wrong?" helps a lot, so I look at earlier versions of the table, if the warehouse keeps them.

If the row is already wrong in the raw table, it's the source, and I bring them the id and the time.

Afterwards I add a test at the first place where it could have been seen, not at the dashboard.

### Q11. Two teams both have a table called "customers", with different numbers. How do you solve it?

First I find out why they differ. Usually both are right for their purpose. Marketing counts everybody with an address, finance counts everybody who paid. That's two meanings with one name.

So I don't ask who wins. I ask each team what one row means and which decisions use it. Then I'd give them names that say it: `registered_customers` and `paying_customers`, each with one sentence, an owner, and a link to the other.

If they really mean the same, one becomes the official one. I'd choose by quality and by ownership, not by who built it first. The other becomes a view on it for a while, so nobody has to change on the same day. Then it goes.

To prevent the next pair, the catalog marks official tables, and reports for management may only use those.

## Problem solving

### Problem 1: The app wants to change the unit

The shop will sell in Japan and wants to change `order_items.unit_price_cents` (integer) to `unit_price` (decimal) plus `currency`. Twelve models and some unknown notebooks read the old column. Plan it.

#### Solution

The rename is the lucky part. It usually fails loudly. If they had kept the name and changed the meaning, sums would mix yen and cents without an error.

1. **Expand.** Add `unit_price` and `currency`, fill both for old and new rows. `unit_price_cents` stays as it is for orders in euros. For yen it must not hold a number that looks like cents, so it's null there. That breaks the promise "never null", so readers have to know before the first Japanese order.
2. **Find readers.** dbt for the twelve models, the query log of the last 100 days for the rest.
3. **Decide about sums.** A sum over two currencies has no meaning. Finance has to say which exchange rate counts: that of the order day or of the month's end. This takes longer than all the code.
4. **Move the models** to the new columns, with a test: for euro orders, old and new sums are the same per day.
5. **Remove** the old column when the log shows no reads over a month's end.

The first Japanese order may only come after step 4.

### Problem 2: Is it safe to delete?

The lineage tool shows no reader for `customer_segments_2024`. It costs little, but it has addresses in it. The catalog names an owner who left. What do you do?

#### Solution

"No reader" means "no reader that this tool can see". Look at the query log for the last three months or more: who ran a query on it, and which service account? A yearly report may still be missing in that window.

Then ask by action. Take the read rights away for two to four weeks, and leave the table where it is. The error message or the table's comment names a contact. If somebody needs it, you give it back in a minute, and you've found the owner.

If nobody asks, delete it. Here there's a reason not to wait half a year "to be safe": it holds personal data without a purpose, so keeping it is the riskier choice. Write down what it was and when it went, and remember that snapshots and backups keep a copy until they expire.

And a leaver's tables need a new owner in the same week.

## Recap

- The change is right for its author and wrong for a reader they don't know.
- Renames usually fail loudly. New values, nulls, units and meaning fail silently.
- A contract is a file with shape, meaning, values, freshness and an owner, and a build that turns red.
- Compare the new database with the contract from the main branch, or a change approves itself.
- Promise few columns. The rest stays private.
- Change in steps: add, fill both, announce, watch the log, remove.
- Lineage comes from code, query logs and running jobs. It shows readers, it never proves that there are none.
- Check at your own door first, then in the producer's pull request.
