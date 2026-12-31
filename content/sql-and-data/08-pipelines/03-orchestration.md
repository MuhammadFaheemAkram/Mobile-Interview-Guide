---
title: Orchestration
summary: "What a scheduler for data must know that cron doesn't: which period a run is for, what waits for what, and how to repeat it. With Airflow 3, its empty data interval, and when cron is enough."
level: core
tags: [orchestration, airflow, dagster, prefect, scheduling, retries]
checked: 2026-12-30
---

## Overview

The sales job runs in Airflow every night at midnight. It has been green for eleven nights, and the table has had no new row for eleven nights. The log of one run explains it, if you read it slowly:

```text
2026-04-10 00:00:00+00:00 to 2026-04-10 00:00:00+00:00: 0 rows
```

The task asks for payments from the start of its period to the end of its period, and both are the same moment. The query is correct. The schedule says `@daily`, as it did in Airflow 2, where the same code loaded the day before. Since Airflow 3, a plain `@daily` is only a time to start. It has no period of one day behind it any more.

That is the subject of this page in one line. An **orchestrator** starts jobs, and starting is the easy half. For data, it must also know **which period** a run is for, **what has to be finished** before it, and **how to repeat** one step of one day next week.

The best known is **Airflow**. **Dagster** and **Prefect** are the usual alternatives, and cloud providers sell managed versions.

Interviewers ask what a Dag is, and then they move on to failures: a task that hangs, an upstream table that is late, a run that has to be done again for March. They also like to hear when you'd say "cron is enough".

## How it works under the hood

### What cron can't tell you

Cron starts a command at a time. Suppose the export starts at 01:00 and the report at 02:00, because the export takes 40 minutes. One night the export takes 70 minutes. The report runs on half of the data, and both jobs are green.

The gap of 20 minutes was a dependency that existed only in somebody's head. An orchestrator writes it down:

- **Dependencies:** the report starts when the export has succeeded.
- **State:** which task of which day ran, failed, or never started, with its log.
- **Retries** with waiting times, and limits for how much runs at once.
- **Repeating:** one task, one day, or two hundred days.

### Dags and tasks

A pipeline is described as a **Dag**, a directed acyclic graph: tasks with arrows between them and no circles. One execution of the graph is a **run**.

```mermaid
flowchart TD
  A["Load payments of the day"] --> C["Build daily sales"]
  B["Load refunds of the day"] --> C
  C --> D["Check"]
  D --> E["Publish"]
```

How large should a task be? Make it the unit that you want to repeat. If loading takes an hour and checking a minute, they are two tasks, so that a failed check doesn't load again. If two steps must happen together or not at all, they are **one** task: there is no transaction across tasks.

Tasks run in different processes, often on different machines. A file in `/tmp` from the first task may not exist for the second. Data goes through storage or the warehouse, and the orchestrator passes only small values such as a count or a path. Airflow calls these small values **XComs**.

### The time it starts, and the period it is for

A daily job for 10 April can run only after 10 April is over. So there are two times: the **period** (10 April, midnight to midnight) and the **start** (11 April, soon after midnight). Mixing them up is the most common mistake in this field.

Airflow 3 has two kinds of schedule for the same cron expression. Take a Dag that is switched on at 31 January, 15:00:

| Schedule | First run | Its period |
| --- | --- | --- |
| `"@daily"` or a cron text | For 31 Jan 00:00, at once | Empty: start equals end |
| `CronDataIntervalTimetable` | For 30 Jan, at once | 30 Jan 00:00 to 31 Jan 00:00 |

The first is right for "send a reminder at nine". The second is right for "load a day". Each run has a **logical date**. In the second kind it is the **start** of the period: the run with the logical date 30 January does its work on 31 January. The run's id shows the other time, `scheduled__2026-01-31...`, so don't read the day from there.

The period follows the cron text. `0 2 * * *` gives a period from 02:00 to 02:00, not a calendar day. If a load should start at 02:00, the task has to cut both ends back to midnight.

Since version 3 it also doesn't catch up on missed periods by default. If the scheduler was down for three days, you get the latest run, and the two others are yours to backfill. With `catchup=True` it creates them all, from the start date on. On a Dag with a start date in 2023, that is a surprise on the first day.

### Retries, timeouts and pools

In Airflow a task has **0 retries** until you set some, with 5 minutes between them. Three retries cover most lost connections. They don't cover a bug, and a task that isn't idempotent makes them dangerous.

Set a **timeout** for each task too. Without one, a query that waits for a lock keeps its task "running" for days. Nothing is red, so nobody looks.

A **pool** limits how many tasks use the same thing at once. If a backfill has ten runs open, the default, each with four queries on the shop's database, a pool with three places keeps the shop alive.

### Waiting for something outside

A partner's file comes between 03:00 and 06:00. A **sensor** is a task that asks "is it there?" again and again. In its simple mode it occupies a worker's place while it waits. Twenty waiting sensors can fill the workers, and then the task that would produce the file can't start. Use the mode that gives the place back between two looks (`reschedule`) or a deferrable sensor, which waits in a small shared process. And set its timeout: the default is seven days.

The other way round is an event: the producer says "the table is new", and the consumer starts. Airflow calls such a thing an **asset**. Dag B has `schedule=[sales]` in place of a time, and it runs when a task of Dag A has updated `sales`. No clock is guessed, and no team has to know the other one's Dag. But such a run has no period: `data_interval_start` is `None`. The producer has to pass the day on, or the consumer rebuilds the last few days.

### What is running when Airflow runs

```mermaid
flowchart TD
  W["Workers"] -->|task state| API["API server"]
  API --> DB["Metadata database"]
  S["Scheduler"] --> DB
  P["Dag processor"] --> DB
```

The Dag processor reads your files, the scheduler decides what is due, the workers run the tasks, and the API server also serves the web page.

Two facts from this picture are worth an answer in an interview.

Your Dag file is **read again and again**, every 30 seconds at the earliest by default. Code at the top level of the file runs each time. A database query there runs all day, from a process that only wanted to know the names of your tasks.

And since version 3, tasks talk to the API server and no longer to the metadata database. Old code that opened that database inside a task has to change. Airflow 2 reached its end of life on 22 April 2026, so this move isn't optional.

### Airflow, Dagster, Prefect

| | Main idea | Fits when |
| --- | --- | --- |
| Airflow | Tasks and their order | Many systems, many teams, many people who know it |
| Dagster | The tables and files you produce | You think in datasets, days and checks |
| Prefect | Python functions as flows | Dynamic flows, little setup |

Airflow has moved towards datasets with its assets, so the borders are softer than they were. Kestra is a fourth one, with flows in YAML.

**Temporal** often comes up in the same talk. It keeps long business processes alive, such as a payment that waits three days for an answer. It has no datasets, partitions or lineage, so it stands beside these tools and doesn't replace them.

dbt isn't one either. It knows the order of the SQL models inside the warehouse, and something still has to start it after the loads.

### When cron is enough

One server, a handful of jobs, one step each, and somebody who looks at the logs: then cron, a systemd timer, or the scheduler that your cloud already has is a good answer. An orchestrator is a database, a scheduler, a web page and upgrades.

Three small things make cron much safer. The cron line starts this script:

```bash
#!/usr/bin/env bash
set -euo pipefail
exec 9>/var/lib/tarn/sales.lock
flock -n 9 || { echo "still running" >&2; exit 1; }
timeout 30m /opt/tarn/load_sales.sh
curl -fsS -m 10 https://status.example.com/ping/sales
```

`flock -n` gives up at once if the last run still holds the lock. `timeout` stops a hanging job. Only a successful job reaches the call at the end, and a monitor raises the alarm when that call is **missing**. That is how you hear of a job that never started.

Move to an orchestrator when jobs depend on each other, when you need to repeat past days, or when a second team asks "did it run?".

## Code examples

I ran this Dag with Airflow 3.4.1. SQLite stands in for the warehouse, so that nothing else is needed.

### A daily load with a real period

```python
import sqlite3
from datetime import timedelta

from airflow.sdk import CronDataIntervalTimetable, dag, task
from pendulum import datetime

DB = "/tmp/tarn.db"
daily = CronDataIntervalTimetable("0 0 * * *", timezone="UTC")
start = datetime(2026, 4, 1, tz="UTC")


@dag(schedule=daily, start_date=start, catchup=False)
def tarn_daily_sales():
    @task(retries=3, retry_delay=timedelta(minutes=5),
          execution_timeout=timedelta(minutes=30))
    def load_day(data_interval_start=None, data_interval_end=None):
        period = (str(data_interval_start), str(data_interval_end))
        with sqlite3.connect(DB) as db:  # one transaction
            db.execute("""
                delete from sales
                where paid_at >= ? and paid_at < ?""", period)
            rows = db.execute("""
                insert into sales
                select id, amount_cents, paid_at
                from payments
                where paid_at >= ? and paid_at < ?""", period).rowcount
        print(f"{period[0]} to {period[1]}: {rows} rows")
        return rows
```

Airflow fills in the two parameters because of their names. The task deletes its period and writes it again, so a retry can't double it. SQLite compares these times as text, so `paid_at` is stored in the same format.

```python
    @task
    def check(rows):
        if rows == 0:
            raise ValueError("no sales in this window")

    check(load_day())


tarn_daily_sales()
```

`check(load_day())` calls nothing yet. It tells Airflow that `check` needs the result of `load_day`, and that makes the arrow.

### Try it without a scheduler

`airflow dags test` runs the whole Dag once in your terminal. The table `payments` has one payment on 10 April, two on 9 April and one on 8 April.

```bash
airflow dags test tarn_daily_sales 2026-04-11
```

```text
2026-04-10 00:00:00+00:00 to 2026-04-11 00:00:00+00:00: 1 rows
DagRun Finished: ... state=success
```

I asked for 11 April and got the payment of the 10th. A run that you start by hand gets the last **complete** period before the date you give. The scheduled run for the same period has the logical date 10 April, one day earlier. So don't calculate with the logical date: read `data_interval_start`.

Now the same file with `schedule="@daily"` and the date 2026-04-10:

```text
2026-04-10 00:00:00+00:00 to 2026-04-10 00:00:00+00:00: 0 rows
ValueError: no sales in this window
DagRun Finished: ... state=failed
```

This is the log line from the top of the page, with one difference: the check makes it red. Eleven silent nights become one failed run on the first morning.

### Backfill three days

Airflow can create the runs for old periods. Look first with `--dry-run` (output cut to one column):

```bash
airflow backfill create --dag-id tarn_daily_sales \
  --from-date 2026-04-08 --to-date 2026-04-10 \
  --max-active-runs 1 --dry-run
```

```text
Runs to be attempted:
| logical_date              |
| 2026-04-08 00:00:00+00:00 |
| 2026-04-09 00:00:00+00:00 |
| 2026-04-10 00:00:00+00:00 |
```

Without `--dry-run`, and with a scheduler running, three runs went through one after another. Then I ran the backfill a second time, with `--reprocess-behavior completed` to repeat the finished ones too. The log lines, shortened and counted:

```text
2026-04-08 to 2026-04-09: 1 rows     (twice)
2026-04-09 to 2026-04-10: 2 rows     (twice)
2026-04-10 to 2026-04-11: 1 rows     (twice)

table sales: 4 rows, one per payment
```

> [!WARNING]
> The default behaviour of a backfill is `none`: only periods without a run. A failed run counts as a run, and so does one that you made with `dags test` against the same metadata database. `dags test ... 2026-04-10` loads 9 April, as above, but it takes the logical date 10 April. The backfill then skips that date, and the payments of 10 April stay missing without an error. The dry run shows the gap.

### The same day in Dagster

Dagster turns the picture around. You declare the dataset and its days, and the arrow comes from the name of the parameter:

```python
import dagster as dg

days = dg.DailyPartitionsDefinition(start_date="2026-04-01")


@dg.asset(partitions_def=days)
def raw_payments(context: dg.AssetExecutionContext) -> int:
    start, end = context.partition_time_window
    context.log.info(f"load {start} to {end}")
    return 1


@dg.asset(partitions_def=days)
def daily_sales(raw_payments: int) -> int:
    return raw_payments * 14100
```

Materialising the day `2026-04-10` with Dagster 1.13 logs a period from 10 April to 11 April. The day has the name of its data, so the question "which date do I pass?" doesn't come up.

## Pitfalls and interview traps

> [!TRAP]
> **"A daily Airflow run covers yesterday."** In Airflow 3 it depends on the timetable. A plain cron text has an empty period. Ask for `CronDataIntervalTimetable`, and add a check that fails on zero rows.

> [!TRAP]
> **Work at the top level of the Dag file.** A query, an API call or a large import there runs at every parse, all day. Put it inside a task.

> [!TRAP]
> **Two schedules with a safety gap between them.** "The export is always done by two" is true until it isn't. Use a dependency, a sensor or an asset.

> [!TRAP]
> **Passing the data itself between tasks.** An XCom is a small value, stored in the metadata database by default. A table of a gigabyte belongs in storage, and the task passes its path.

> [!TRAP]
> **Alerts only on failure.** A paused Dag, a stopped scheduler and a sensor that waits for days don't fail. Alert on the age of the table: "daily sales must be fresh by 06:00".

> [!SENIOR]
> The orchestrator should know when and in what order, and little else. Keep the logic in functions, SQL files or containers that also run without it. Then you can test them on a laptop, and a move to another orchestrator changes the wiring and not the logic.

## Interview questions

### Q1. What does an orchestrator do that cron doesn't?

Cron knows a time and a command. An orchestrator knows the relations: this task starts when those two have succeeded. It keeps the state of every task for every period, so I can see that Tuesday's load failed and repeat only that.

It also gives me retries with waiting times, limits on parallel work, timeouts, logs in one place, and backfills.

The price is one more system to run and upgrade, with its own database. For three independent jobs on one server, cron with a lock, a timeout and a missing-run alarm is fine. I change when jobs depend on each other or when we need to rebuild old days.

### Q2. What is a Dag, and how do you decide what becomes a task?

A Dag is a graph of tasks with directions and without circles. The arrows say what has to be finished first. Without circles there is always an order in which everything can run.

A task should be the smallest part that I want to repeat alone. I separate a slow load from a quick check, so that a failed check doesn't load again. I keep steps together when half of them would leave a bad state, because no transaction spans two tasks.

Too many small tasks have a cost as well: each needs a start and a place on a worker, and the picture becomes unreadable. If a graph has 300 boxes, I ask which of them anybody would ever restart alone.

### Q3. A daily job must load the data of 10 April. When does it run, and which date does it get?

It runs after the day is over, so early on 11 April. The date it needs is the period: from 10 April midnight to 11 April midnight.

These are two different times, and the job should read the period that the scheduler gives it, never the clock. Then a retry an hour later, or a rerun next month, loads the same day.

In Airflow, I use the start and the end of the data interval. In version 3 I have to ask for a timetable that has intervals, because a plain cron schedule gives an empty one. I also agree on the time zone. "10 April" for a shop in Berlin begins at 22:00 UTC on the 9th, and that must be the same in the job and in the report.

### Q4. How do you make retries safe, and how many do you set?

Safe means idempotent. The task replaces its period or merges by key, so a second run gives the same table. A task that appends or sends mails isn't ready for retries.

Then I set around three, with a growing wait. That covers a lost connection or a restart of the database. A wrong column name fails every time, so I don't choose ten: it would only delay the alarm. In Airflow the default is zero, so I set the value for all tasks of a Dag.

I add a timeout, since a hanging task never reaches the retry. And I look at tasks that often succeed on the second try. The retry hides something there, usually a system that is too small for the hour.

### Q5. What is wrong with this Dag file?

```python
rows = warehouse.execute("select code from countries").fetchall()

@dag(schedule="@daily", start_date=start)
def reports():
    for (code,) in rows:
        @task(task_id=f"report_{code}")
        def build(code=code):
            build_report(code, day=date.today())
        build()

reports()
```

The query is at the top level. Airflow reads the file again and again to find Dags, so the query runs all day. If the warehouse is down, the file can't be read, and the Dag disappears or shows an import error.

The list of tasks also depends on a table. A new country changes the graph between two runs. I'd keep the list in a file, or let a first task read it and create the tasks while running, which Airflow calls dynamic task mapping.

`date.today()` makes the job impossible to repeat for another day. It should get its period from Airflow, with a timetable that has one. Retries and timeouts are missing too.

### Q6. The upstream table is late today. How should your pipeline behave?

It shouldn't run on old data and be green. I want it to wait, up to a limit, and then to say clearly what is missing.

If the upstream job is in the same orchestrator, I make it a dependency or start on an asset event, so there is no guessing with the clock. If it is outside, I use a sensor that checks for the real condition: the row count or the newest timestamp for this period, not only that the table exists.

The sensor has a timeout that follows from the promise to our readers. If the report is due at 07:00 and needs an hour, the alarm comes before 06:00. Then a person decides: publish yesterday's numbers with a note, or wait. I'd build that note into the dashboard, with the time of the data on it.

### Q7. Why can sensors block a whole system, and how do you avoid it?

A simple sensor is a task that sits on a worker and asks every minute. It does nothing, but it occupies a place. If all places are taken by sensors, the job that would produce the awaited file can't start, and everything waits for everything.

Two ways help. In reschedule mode the sensor gives its place back between two checks, which fits waits of many minutes. A deferrable sensor hands the waiting to a small process that can watch thousands of things at once.

Better still is no sensor: the producer sends an event. And each wait needs a timeout that fits the promise. Airflow's default is seven days, which hides a file that will never come.

### Q8. Your team asks for Airflow, but there are only six jobs. What do you say?

I ask what hurts now. If a job was forgotten or ran twice, cron with a lock, a timeout and a missing-run alarm repairs that this week.

I look at the relations next. Six independent jobs don't need a graph. If three of them wait for each other, or if we rebuild old days every month, the need is real, and I'd rather take a managed service than run the parts ourselves.

I'd also check what we have. If most of it is SQL in dbt, its hosted scheduler or our CI system may be enough. The cost of Airflow is mostly in people: upgrades, access, a second environment for tests. With two engineers, that is a real part of their time. I'd write down the point at which we decide again, such as fifteen jobs or a second team.

### Q9. How do you compare Airflow, Dagster and Prefect?

They start from different things. Airflow describes tasks and their order. It has connections to nearly everything, managed versions from the clouds, and many engineers know it.

Dagster describes the datasets that come out, with their partitions and checks. The question "which days of this table are missing" is natural there. Prefect lets ordinary Python functions be flows with little setup, which is pleasant for irregular work.

For a company with many teams and systems, I'd take Airflow, mostly because of people and integrations. For a small data team that thinks in tables, I'd try Dagster. The choice matters less than keeping our logic outside of the tool, so that a change stays possible. I'd test the two candidates with one real pipeline, a backfill included.

### Q10. A Dag with 40 tasks fails at 04:00 in task 23. What do you do?

I read the log of task 23 and ask three questions. Is it still failing or was it a moment? Did it write anything before it died? Who is waiting for the result, and by when?

If the cause has gone, I clear this task and everything behind it. The 22 finished tasks stay, and that is the advantage of having tasks. It is safe only because they replace their period.

If the cause is bad data, I don't force the check to green. I stop the publishing step, so that readers keep yesterday's table, and tell them so before they open it.

Then I fix the data or the code, run the rest, and compare the day's numbers with the source. In the morning I ask why it woke a person: a retry might have been enough, or the alert should wait for the hour when somebody needs the table.

### Q11. How do you move 150 Dags from Airflow 2 to Airflow 3?

I start with the reason and the date: version 2 has had no security fixes since April 2026, so waiting is a decision too.

First I bring everything to a late 2.x version, because the direct way starts at 2.7. A linter with the Airflow rules lists what breaks: removed names such as `execution_date`, SubDAGs, SLAs, old imports, and tasks that open the metadata database.

The dangerous changes give no error. A cron schedule has an empty data interval, and catch-up is off. Two settings, `create_cron_data_intervals` and `catchup_by_default`, bring the old behaviour back for the whole installation. I'd switch them on for the move, then give every Dag that uses the interval an explicit timetable and switch them off.

Then I run version 3 beside the old one and move Dags in groups, starting with those that nobody would miss. For important ones both write for a week, the new one into a test schema, and I compare the row counts per day. Only one of the two ever writes to the real table.

### Q12. How would you organise orchestration for ten teams on one platform?

I'd separate what is shared and what belongs to a team. The platform team runs the orchestrator, its upgrades, the standard way to deploy, and default settings for retries, timeouts and alerts. Each team owns its Dags and gets its own alerts.

Teams depend on each other through datasets, never through the inside of another team's Dag. Team A promises a table by 05:00 with certain columns, and team B starts when it is updated.

I'd protect them from each other with pools or separate worker queues, limits on parallel runs, and separate credentials, so that one backfill can't take all places.

And I'd measure the platform by what readers feel: how often tables were fresh on time. If one shared installation becomes too crowded, several smaller ones are possible. That brings more upgrades, so I'd do it for a reason such as security, and not for tidiness.

## Problem solving

### Problem 1: The report that is wrong on some Mondays

A library runs three cron jobs: 01:00 export the loans, 01:45 load them into the warehouse, 02:30 build the weekly report on Mondays. On some Mondays the report misses many loans of Sunday. All logs end with "done". What happens, and what is the smallest repair? What would you do with more time?

#### Solution

On weekends more books are borrowed through the app, the export takes longer than 45 minutes, and the load reads a file that isn't complete. Or it reads the file of the day before, if the export writes to a new name at the end. Nothing in these jobs knows about the others. The start and end times in the logs prove it: compare the end of the export with the start of the load.

The smallest repair is one script that runs the steps in order and stops at the first error, started by one cron line at 01:00:

```bash
set -euo pipefail
day=$(date -u -d yesterday +%F)
export_loans "$day"
load_loans "$day"
if [ "$(date -u +%u)" = 1 ]; then build_report "$day"; fi
```

It gets a lock, a timeout and a message to a monitor. The day is calculated once and passed on, and a small addition lets a person give the day as an argument.

With more time, the load checks the number of loans against the source, so that half a file is an error. An orchestrator comes when there are more reports, more sources, or a wish to repeat single weeks. Three jobs in a line don't need it yet.

### Problem 2: Choose the settings

A task loads one hour of courier positions. It takes 4 minutes, sometimes 9. It fails about once a week because the source refuses connections for a minute or two. The dashboard should be at most 90 minutes behind. The source allows four parallel queries. Choose schedule, retries, timeout and limits, and say what the alert looks at.

#### Solution

- **Schedule:** hourly at minute 5, because positions arrive a little late. An interval timetable with `5 * * * *` gives periods from 09:05 to 10:05, so the task cuts both ends back to the full hour.
- **Retries:** three, with 2 minutes between them, growing. A source that is away for two minutes is survived by the second or third try.
- **Timeout:** 20 minutes for a try. That is more than twice the slowest normal run.
- **Limits:** one active run by default, so that two hours can't fight for the source after an outage. For a backfill, up to three runs and a pool of three, which leaves one query for others.
- **Late rows:** a run at night builds the day's 24 hours again, so the hourly run stays short.

Is that fast enough? An hour that ends at 10:00 is loaded from 10:05 and visible at 10:14 in the slow case. Just before the next run ends, at 11:14, the newest complete data is from 10:00, so 74 minutes behind. That is inside 90, but one timeout of 20 minutes breaks the promise. If that isn't acceptable, load every 30 minutes.

The alert looks at the age of the newest position in the table, at 80 minutes: above the normal 74, and before the promise breaks. It covers a failed task, a paused Dag and a stopped scheduler with one rule.

## Recap

- An orchestrator knows order, state, periods and how to repeat. Starting on time is the easy part.
- A run has a start time and a period. A task reads the period and never the clock.
- In Airflow 3 a plain `@daily` has an empty period. Use `CronDataIntervalTimetable` to load a day.
- Catch-up is off and retries are 0 by default. Set retries, waits and a timeout yourself.
- A task is the unit that you want to repeat. No transaction spans two tasks.
- Let consumers start on an event or a dependency, not after a guessed gap.
- Sensors need a timeout and must not hold a worker while they wait.
- Use the dry run of a backfill: days that already have a run are skipped.
- For a few independent jobs, cron with a lock, a timeout and a missing-run alarm is enough.
- Alert on the age of the table, since a job that never started doesn't fail.
