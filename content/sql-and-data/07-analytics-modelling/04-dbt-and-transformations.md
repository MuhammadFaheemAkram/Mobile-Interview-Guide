---
title: dbt and Transformations
summary: "Models as tested code: how dbt orders and builds them, why a green run can publish wrong numbers, incremental models with late rows, snapshots, CI on changed models, and which dbt is which in 2026."
level: core
tags: [dbt, transformations, elt, data-tests, incremental, snapshots, ci]
checked: 2026-12-30
---

## Overview

A pull request adds one line to a small file of country names at the outdoor shop Tarn. The reviewer sees a country and approves.

```diff
 PT,Portugal
 SE,Sweden
+DE,Germany
```

The nightly job loads the file and rebuilds the tables. Everything is green. Then a second command runs the tests.

```text
$ dbt run
Done. PASS=6 WARN=0 ERROR=0 SKIP=0 ... TOTAL=6

$ dbt test
FAIL 3 unique_dim_customer_customer_id
```

Germany was in the file already, four lines higher. So each German customer matched two names and became two rows, and German sales went from 604 to 1,208 euros. The test found it. But `dbt run` had finished before that, so the dashboard was showing the doubled number.

**dbt** (data build tool) manages the SQL that turns raw tables into tables people can use. You write each table as a `select` in a file. dbt works out the order, creates the tables in your warehouse, runs tests on them, and draws the map of what depends on what. It doesn't extract or load data, and it doesn't calculate anything itself: the warehouse does the work.

Interviewers ask how dbt knows the order, what you test, how an incremental model handles late rows, and what a good pull request check looks like. The senior question is the one above: what was live while the test was still running?

## How it works under the hood

### A model is a `select` with a name

Each file in `models/` is one **model**. The file name becomes the table name. You write no `create table`, dbt adds it.

```sql
-- models/marts/dim_customer.sql
select
  c.customer_id,
  c.country_code,
  coalesce(n.country_name, '(unknown)') as country
from {{ ref('stg_customers') }} c
left join {{ ref('countries') }} n
  using (country_code)
```

The curly brackets are **Jinja**, a template language. `ref('stg_customers')` does two jobs. It puts in the real table name for the current environment, such as `dev.stg_customers` or `prod.stg_customers`. And it tells dbt that this model needs the other one first.

From all the `ref`s, dbt builds a graph and runs it in order, several models at a time. `source('shop', 'orders')` is the same idea for raw tables that something else loads.

> [!NOTE]
> **Coming from mobile or backend:** dbt is closer to a build tool like Gradle than to a migration tool like Alembic. A migration changes a table step by step. dbt describes the result and builds it again.

### Layers keep the graph readable

```mermaid
flowchart TD
  R["Raw tables, as loaded"] --> S["Staging: rename, cast, one per source table"]
  S --> I["Intermediate: shared joins, if needed"]
  I --> M["Marts: facts and dimensions"]
  M --> B["Dashboards"]
```

- **Staging** has one model per source table: good names, right types, time zones. No joins. Only this layer reads the raw tables, so when the source renames a column, you repair one file.
- **Intermediate** holds steps that several marts need. Small projects have none.
- **Marts** are what people query: facts and dimensions.

A rule from the business ("a day ends in Berlin") sits in one staging model, and everything after it inherits the rule.

### Materialisations: view, table, incremental, ephemeral

The same `select` can be stored in different ways:

| Kind | What dbt does | Use it for |
| --- | --- | --- |
| View | Saves the query, runs it on each read | Staging, light logic |
| Table | Builds the whole result each time | Most marts |
| Incremental | Adds or replaces new rows only | Large facts |
| Ephemeral | Pastes the query into its readers | Small helpers, rarely |

Start with views and tables. Go to incremental only when a full build is too slow or too expensive, because it brings state: from then on, the table depends on every run before it.

### Three kinds of check

A **data test** is a query that must return no rows. It runs on real data after the build. Four are built in: `unique`, `not_null`, `accepted_values` and `relationships` (the foreign key that a warehouse doesn't enforce). You can write your own as an SQL file in `tests/`.

A **unit test** checks logic on a few made-up rows, before any real data is touched. It answers "is my SQL right?", and a data test answers "is this data right?".

A **contract** fixes a model's columns and types. If the `select` gives something else, the build stops before the table is replaced. Turn cents into euros in the payments model, and the contract says:

```text
| column_name  | definition_type | contract_type | ...
| ------------ | --------------- | ------------- | ...
| amount_cents | DOUBLE          | INTEGER       | ...
```

### `dbt build` stops the damage, one step late

`dbt build` runs models and tests together, in graph order. A failed test skips everything behind it. Here is the pull request from the beginning again, with `build` in place of `run`:

```text
2 of 7 OK created sql table model dev.dim_customer
6 of 7 FAIL 3 unique_dim_customer_customer_id
7 of 7 SKIP relation dev.sales_by_country
```

`sales_by_country` kept its old, right numbers. But look at the first line: `dim_customer` **was** replaced before its test ran. A dashboard that reads it directly gets the doubled rows.

There are two answers. Test as early as you can: with a `unique` test on the country file itself, the same mistake skipped `dim_customer` too. And for tables that must never be wrong in public, build into a separate schema, test there, and switch only when all is green. That pattern is called **write, audit, publish**.

### dbt v2, dbt OSS and v1, in plain lines

The names changed in 2026, and many articles still use the old ones, "dbt Core" and "dbt Fusion".

- **dbt v2** came out on 14 September 2026. It is a new engine written in Rust, and it promises much faster work on large projects. `pip install dbt` gives you this one. It's free to use, under the company's own licence, and some features need an account.
- **dbt OSS** (`dbt-oss`) is the open-source build of the same engine, under Apache 2.0.
- **dbt v1** is the older line in Python, also Apache 2.0. Version 1.12 is supported until 15 July 2027.

Your SQL and most YAML stay the same. v2 is stricter: a misspelt setting is an error, where v1 warns or says nothing. Not every database is covered yet. At the end of 2026, Snowflake, BigQuery, Databricks, Redshift and DuckDB are ready. **Postgres isn't among them**, so a Postgres project stays on v1.

dbt Labs merged with Fivetran in June 2026. Alternatives with the same idea are SQLMesh, now a Linux Foundation project, and Dataform, which is part of BigQuery.

## Code examples

All output below is from dbt 1.12.8 with DuckDB. The v2 parser (dbt OSS 2.0.15) also reads this project without errors. The models themselves weren't run on v2.

### Tests live beside the model

```yaml
# models/marts/_marts.yml
models:
  - name: dim_customer
    description: "One row per customer, as of today."
    columns:
      - name: customer_id
        data_tests: [unique, not_null]
  - name: fct_order_lines
    description: "One row per product per order."
    columns:
      - name: customer_id
        data_tests:
          - not_null
          - relationships:
              arguments:
                to: ref('dim_customer')
                field: customer_id
      - name: status
        data_tests:
          - accepted_values:
              arguments:
                values: [new, paid, shipped, cancelled]
```

The description says the grain, and `unique` proves it. Behind `unique` is plain SQL, which you can read in `target/compiled`: group by the column, keep groups with more than one row.

### A unit test for the rule that bites

Orders after 22:00 UTC in summer belong to the next day in Berlin. That rule deserves a test that doesn't wait for such an order:

```yaml
unit_tests:
  - name: late_evening_counts_for_the_next_day
    model: stg_orders
    given:
      - input: source('shop', 'orders')
        rows:
          - {id: 1, placed_at: "2026-03-31 21:59:00+00"}
          - {id: 2, placed_at: "2026-03-31 22:00:00+00"}
    expect:
      rows:
        - {order_id: 1, order_date: "2026-03-31"}
        - {order_id: 2, order_date: "2026-04-01"}
```

Replace the time zone conversion with a plain cast, and it fails:

```text
actual differs from expected:

@@,order_id,order_date
  ,1       ,2026-03-31
→ ,2       ,2026-04-01→2026-03-31
```

Columns you leave out of `given` are null, so the rows stay short. Run unit tests in development and in CI. In production they'd only repeat what CI has proved.

### An incremental model, and the row it misses

```sql
-- models/marts/fct_payments.sql
{{ config(
    materialized='incremental',
    unique_key='payment_id',
    incremental_strategy='delete+insert',
    on_schema_change='fail'
) }}

select
  id as payment_id, order_id, method,
  amount_cents, paid_at
from {{ source('shop', 'payments') }}

{% if is_incremental() %}
where paid_at >= (
  select max(paid_at) - interval 3 day
  from {{ this }}
)
{% endif %}
```

On the first run `is_incremental()` is false, and dbt builds everything: 9 payments. On later runs, the `where` is added, and `{{ this }}` is the table as it stands. The `unique_key` lets dbt replace a payment it already has. Without it, the three days that are read again would be inserted twice.

Then three payments arrived in the shop. One was new, from 1 May. Two were late, dated 27 April and 20 April. The newest payment so far was from 28 April.

```text
OK created sql incremental model dev.fct_payments [OK 3]

payments in the shop       12
payments in fct_payments   11
```

The run is green, and one payment is missing for good. The three-day window caught the 27th and not the 20th. Every later run looks even less far back.

You have three tools against that:

1. **Filter on arrival, not on the event.** If the raw table has `loaded_at`, use it for the `where`, still with a small overlap. A late row is new by that clock. A row whose transaction commits late can hide from it too: the ingestion topic shows that second gap.
2. **A wider window**, chosen from data: measure how late rows really come.
3. **A reconciliation test** that compares each day with the source. This one failed at once, for 20 April:

```sql
-- tests/payments_match_the_shop.sql
select s.day, s.cents as shop, w.cents as warehouse
from (
  select paid_at::date as day,
    sum(amount_cents) as cents
  from {{ source('shop', 'payments') }}
  group by 1
) s
left join (
  select paid_at::date as day,
    sum(amount_cents) as cents
  from {{ ref('fct_payments') }}
  group by 1
) w on w.day = s.day
where s.cents is distinct from w.cents
```

`dbt build --full-refresh --select fct_payments` drops the state and builds all 12 rows. Plan for it: a full refresh of a large table costs money, and it loses rows that the source has already deleted.

For large event tables there is also the **microbatch** strategy (since dbt 1.9). You name the event time column and a batch size, such as a day. dbt then runs one query per day, reloads recent days by itself, and can backfill a range of dates or repeat only the failed days. It still goes by event time: a row older than the days it reloads needs a backfill.

### Snapshots keep what the source forgets

A **snapshot** builds a type 2 history: a new row each time a tracked column changes, with a start and an end.

```yaml
snapshots:
  - name: customers_history
    relation: source('shop', 'customers')
    config:
      unique_key: id
      strategy: check
      check_cols: [country]
      hard_deletes: invalidate
```

After one customer moved between two runs (times cut to seconds):

```text
id | country | dbt_valid_from      | dbt_valid_to
---+---------+---------------------+--------------------
 1 | PT      | 2026-12-30 17:24:15 |
 2 | DE      | 2026-12-30 17:24:15 | 2026-12-30 17:24:21
 2 | PT      | 2026-12-30 17:24:21 |
```

With `check`, the times say when dbt **noticed**, not when the customer moved. With `strategy: timestamp` and a reliable `updated_at`, the start comes from the source. In both cases a value that changed twice between two runs was seen once.

> [!WARNING]
> A snapshot can't be rebuilt from the source: the old values exist nowhere else. Treat the table like a database, with backups and no `drop schema` in a cleanup script.

### CI: build only what changed

A full build on each pull request takes too long. dbt can compare the project with the last production run, whose description is stored in `manifest.json`:

```bash
dbt build \
  --select state:modified+ \
  --defer --state prod-artifacts/
```

`state:modified+` means the changed models and everything behind them. `--defer` lets them read unchanged parents from production, so those needn't be built. For a change in `fct_order_lines`, that gave two tables and three tests in a schema of their own, `pr_212`:

```text
OK created sql table model pr_212.fct_order_lines
PASS not_null_fct_order_lines_customer_id
PASS accepted_values_fct_order_lines_status...
PASS relationships_fct_order_lines_customer_id...
OK created sql table model pr_212.sales_by_country
```

In the compiled SQL, `sales_by_country` read `pr_212.fct_order_lines` and `prod.dim_customer`. Then compare totals between the two schemas, post the difference on the pull request, and drop the schema when it's merged. Newer versions also offer a paid service, dbt State, that decides by itself what can be reused.

> [!SENIOR]
> Tests say whether a table is well-formed. They don't say whether a number moved. The check that finds most expensive mistakes is a comparison of the pull request with production: row counts, sums per month, and rows that changed. "This change lowers March sales by 2.1 percent, and that is intended" belongs in the description.

## Pitfalls and interview traps

> [!TRAP]
> **`dbt run` first and `dbt test` afterwards.** All tables are public before the first test starts. Use `dbt build`, and write, audit, publish for the tables that matter most.

> [!TRAP]
> **Hard-coded table names.** `from prod.stg_orders` works on your machine. dbt doesn't see the dependency, so the order can be wrong, and your development run reads production. Always `ref` or `source`.

> [!TRAP]
> **An incremental model without a unique key.** With a window that reads recent days again, each run adds them once more. The key is what makes a repeat harmless.

> [!TRAP]
> **Changing the logic of an incremental model.** The new formula applies to new rows only. Old rows keep the old one until a full refresh or a backfill, so the chart gets a step on the day of the deploy.

> [!TRAP]
> **Two hundred tests that warn.** If 30 are yellow every morning, nobody reads the 31st. A test either stops something or has an owner and a date. Delete the rest.

## Interview questions

### Q1. What does dbt do, and what doesn't it do?
dbt manages transformations inside a warehouse. Each table is a `select` in a file. dbt reads the references between files, builds them in the right order, creates the tables, runs tests, and produces documentation with a lineage graph. Because it's all text in Git, we get reviews, history and separate environments for development and production.

It doesn't extract or load: something else brings the raw data. It isn't a full scheduler either. The open-source command runs once and stops, so cron, Airflow, Dagster or a hosted service has to start it. And it doesn't process data itself. It sends SQL, and the warehouse does the work and sends the bill.

I'd use it when several people maintain more than a handful of derived tables. For five views in one Postgres, the migration tool is enough.

### Q2. How does dbt know in which order to build models?
From the references. Inside a model I write `ref('stg_orders')` and not a table name. dbt reads all files, collects these calls and builds a directed graph without cycles. Parents run before children, and independent models run in parallel, up to the number of threads.

`ref` also resolves the name for the environment. In my development schema it becomes my own copy, in production the production one. So the same code runs everywhere without edits.

The usual way to break it is a hard-coded name. The query works, but dbt doesn't know the dependency. On some days the child is built before the parent and shows yesterday's data, and nothing is red. I'd block that with a lint rule in CI. The graph also helps with changes: I can select a model with everything behind it and see who is affected.

### Q3. What is the difference between a data test and a unit test in dbt?
A data test runs on real data after a model is built. It's a query that must return no rows: no duplicate ids, no unknown status, no sale without a customer. It finds bad data and broken joins, and it runs in production every day.

A unit test runs on a few invented rows, before the model is built. It checks my logic: the order at 22:00 UTC on 31 March must land on 1 April. It doesn't need such an order to exist yet. I run it on my machine and in CI, not in production, because its result can't change there.

I write data tests for each key and each important total. I write unit tests only for logic that is easy to get wrong: time zones, window functions, long `case` expressions. For an incremental model, a unit test covers the selected rows, and not the merge itself.

### Q4. When do you make a model incremental, and what can go wrong?
When a full build is too slow or too expensive, and most old rows never change. Not before that, because it's a trade: less compute for more risk.

A full table is a pure result of its inputs. An incremental one depends on all earlier runs. Three things go wrong. Late rows fall outside the filter and stay missing. Without a unique key, repeated rows are doubled. And after a logic change, old rows keep the old formula.

So I filter on load time where I have it, or read some days again and replace them by key. I add a test that compares daily totals with the source. I write down how to rebuild it and what that costs. For large event tables, I'd look at microbatch, which works day by day and makes a backfill of one week simple.

### Q5. What is wrong with this model?

```sql
{{ config(materialized='incremental') }}
select id, customer_id, amount, created_at
from raw.orders
{% if is_incremental() %}
where created_at > (select max(created_at) from {{ this }})
{% endif %}
```

Three problems. It filters on `created_at`, so an order that arrives late, with an older time than the newest one we have, is never loaded. An order that changes later, for example to a corrected amount, isn't updated either, because its `created_at` stays the same.

There's no `unique_key`, so I can't widen the window without creating duplicates. And `raw.orders` is hard-coded, so dbt doesn't know the source, can't check its freshness, and reads the same table in each environment.

I'd use `source()`, set `unique_key='id'`, and filter on the load time or on `updated_at` with an overlap of a few days. Then a daily comparison of counts and sums with the source tells me if something still slips through.

### Q6. How would you structure a new dbt project?
In layers. Staging has one model per source table: renamed columns, right types, time zones, nothing else. Marts hold the facts and dimensions that people query, grouped by business area. Between them I add intermediate models only when two marts need the same step.

The rule I care about most: only staging reads raw tables. If the source changes, one file changes.

Each mart has a description that states its grain, a unique test on the key, and relationship tests to its dimensions. Staging gets fewer tests: keys, and values that would break us.

Everyone develops in their own schema. CI builds changed models in a temporary schema, and production runs only from the main branch, under its own service account. I'd keep macros rare. A model that is half Jinja is hard to read, and a little repeated SQL is often the better choice.

### Q7. A test fails at 5 a.m. in production. What should happen?
It depends on what the test protects, so I decide that when I write it. If the key of a central dimension has duplicates, everything behind it should stop. With `dbt build`, the models after a failed test are skipped, and people see yesterday's right numbers. That's better than today's wrong ones.

The failed model itself has already been replaced, though. For the few tables that must never be wrong, I build into a separate schema, test, and switch at the end.

For a test like "two percent of orders have no country", a warning is enough, with a threshold for an error.

Whoever is on duty gets one message with the test, the model, and the number of rows, and dashboards show how old the data is. After the repair, I build the model again with its parents and everything behind it: `dbt build --select +dim_customer+`. `dbt retry` isn't enough here. It repeats the failed test and the skipped models, and not the bad table, which counts as built. Then I ask why it came through: usually a check was missing nearer to the source.

### Q8. How do snapshots work, and what are their limits?
A snapshot compares a source table with what it saw last time. If a tracked column changed, it closes the old row with an end time and adds a new one. The result is a type 2 history of a table that overwrites its values.

It finds changes by a timestamp column or by comparing columns. The timestamp way is cheaper and gives the real time of the change, if the source sets it reliably. The comparing way sees changes without a timestamp, but the start is the time of the run.

The limits: it only sees the state at each run, so two changes between runs become one. It can't know what happened before the first run. And it can't be rebuilt, because the old values are gone from the source. So I snapshot raw tables early, keep the logic plain, and protect the table with backups. If every change matters, I'd use change data capture.

### Q9. How do you set up CI for a dbt project with 600 models?
A full build per pull request would be slow and expensive. So CI builds only changed models and their descendants, with `state:modified+`, and defers everything else to production. It compares with the manifest of the last production run, which that job uploads.

The steps: lint, compile, unit tests, then build into a schema named after the pull request, with all tests of those models. After that a comparison with production: row count, sums per month, changed columns. The result goes into the pull request as a short table, because a green test doesn't show that revenue moved.

I'd limit large facts to recent days, or clone them first if the warehouse can, so that incremental code is tested as an increment. The schema is dropped at the end.

I'd watch the time as well. When checks take 40 minutes, people stop waiting for them.

### Q10. Our dbt job takes three hours and the bill has doubled. Where do you start?
With the timing of each model from the last runs, sorted. Usually ten models use most of the time. For each, I ask whether anyone reads it. Unused models are the cheapest thing to optimise: delete them.

Then the critical path. The total is decided by the longest chain in the graph, not by the sum of all models. So speeding up a slow model outside that chain saves money and no time. More threads help only if there's independent work.

Next, the slow queries themselves: full scans that ignore partitions, a view stacked on five other views and calculated again by each reader, a join that multiplies rows and removes them with `distinct`. Large facts that change only at the end become incremental.

Last, the schedule. If the job runs hourly and people look twice a day, the right setting saves more than any tuning. I'd show cost per model to the teams who own them.

### Q11. Should we move from dbt v1 to v2 now?
I'd first check whether we can. v2 covers fewer databases: at the end of 2026 Snowflake, BigQuery, Databricks, Redshift and DuckDB are in, Postgres isn't. Python models, custom adapters and community packages need a look too.

Then the reason. v2 promises much faster runs on large projects, and it is stricter about mistakes in the settings. For a project with 80 models, that's pleasant and not urgent. v1.12 has support until July 2027.

The path is gentle. Go to 1.12 first, clear all deprecation warnings, and run `dbt parse --use-v2-parser` in CI, which shows problems without changing anything. Then run both in parallel into two schemas for a week and compare the tables.

I'd also read the licence. The full `dbt` package is free to use under the company's own terms, and `dbt-oss` is Apache 2.0. For some companies that decides which one they install. I'd plan it for a quiet month.

### Q12. An analyst merged a change, and last year's revenue in the reports moved by 3 percent. How do you react, and what do you change afterwards?
First I'd find out if the new number is right. I'd compare the table before and after, by month and order, and get the reason. If it's a bug, I revert the change and rebuild. If the warehouse has time travel, the old table can be back within minutes. If it's a correction, the change stays, and the owner of the number tells the readers.

Then I'd look at why nobody knew. The pull request had green tests, because no test says "history shouldn't move". So I'd add the comparison with production to CI, with a rule: if the revenue of a closed month changes by more than 0.1 percent, the metric's owner must approve.

I wouldn't blame the analyst or take away merge rights. The process let a normal mistake through. I'd also write down which ten models are critical and give only those the stricter path.

## Problem solving

### Problem 1: Pay slips that count double

A company calculates hours per employee and week in an incremental model with `unique_key='employee_id'`. The source sends time entries, several per day. After a week, the table has one row per employee, with only the last entry. A colleague removes the key. Now the hours are too high. Explain both, and repair it.

#### Solution

**With `unique_key='employee_id'`** each new entry replaces the row of that employee. The key must describe one row of the **result**. The result should have one row per employee and week.

**Without a key** each run only inserts. The filter reads some days again to catch late entries, so those are added a second time.

**Repair:** build it in two models.

1. `fct_time_entries`, incremental, one row per entry, `unique_key='entry_id'`. The filter uses `loaded_at` with an overlap of a day. Reading again is harmless, because the key replaces.
2. `hours_per_week`, a plain table: `sum(hours)` grouped by employee and week. It's built completely each time, so a late or corrected entry is right automatically.

Aggregating inside the incremental model would be the trap: if only two days of a week are read again, the week's total would be replaced by the sum of two days.

**Tests:** `unique` on `entry_id`; `unique` on the pair of employee and week; hours per week between 0 and 100 as a warning; weekly sum equal to the source. A deleted entry in the source needs its own answer: a deleted flag, or a comparison of ids.

## Recap

- dbt turns `select` files into tables, in the order given by `ref`, inside your warehouse. It doesn't load data.
- Staging cleans each source once, marts hold facts and dimensions. Only staging reads raw tables.
- `dbt run` then `dbt test` publishes first and checks later. `dbt build` stops at a failed test, after that one model was replaced.
- Data tests check data, unit tests check logic, contracts check columns and types.
- Incremental models trade compute for risk: late rows, doubles without a key, old rows with old logic. Reconcile with the source.
- Snapshots record a type 2 history from the day you start them, and can't be rebuilt.
- In CI, build changed models and what's behind them, defer the rest, and compare totals with production.
- dbt v2 is the new Rust engine, dbt OSS its Apache build, v1 the Python line that Postgres projects still need.
