---
title: "Alerts, Dashboards and On-Call"
summary: "Which problems may wake a person, how Alertmanager turns 41 alerts into one, what a runbook and a dashboard must answer, and how a rota stays healthy."
level: senior
tags: [alerting, alertmanager, on-call, runbooks, dashboards]
checked: 2026-12-27
---

## Overview

One database stops. Within seconds, the phone of the person on call shows this:

```text
HighErrorRate  svc-07   firing
HighErrorRate  svc-31   firing
HighErrorRate  svc-12   firing
...                     (37 more, one per service)
PostgresDown   orders-db   firing
```

41 notifications, and 40 of them name a service that is healthy apart from its database. The one that matters is somewhere in the list. The next minutes go into scrolling and pressing "acknowledge", not into the database.

Every rule here was correct. What was missing is the thinking after the rule: who should hear about this, once, and what should they do first?

- An **alert** is a rule that became true.
- A **page** is an alert that interrupts a person now, at any hour.
- **On-call** means being the person who answers pages for a set time.
- A **runbook** is a short page that says what an alert means and what to do first.

Interviewers ask about this to find people who have really carried the phone. They want to hear what you deleted, not what you added. Typical questions: page or ticket, how you cut noise, what belongs on a dashboard, and how you'd build a rota that people don't leave.

## How it works under the hood

### Three places for a signal

| Goes to | When | Example |
| --- | --- | --- |
| Page | Users suffer, or will within hours, and a person must act now | Orders fail at 15 times the allowed rate |
| Ticket | Someone must act, but tomorrow is fine | Certificate ends in 14 days |
| Dashboard | Useful while you look for a cause | CPU at 85% |

Ask three questions about each page. Is it urgent? Does it need a person? Is there something this person can do? If one answer is no, it's not a page. "For information" at three in the morning is only lost sleep.

A chat channel is not a fourth place. An alert that goes to a channel where nobody must react is a slower way to ignore it. If it needs action, make a ticket.

### Symptoms first, a few causes

A **symptom** is what users feel: errors, slowness, missing results. A **cause** is one possible reason: a full CPU, a dead pod, a slow disk.

Page on symptoms. There are a few of them, they always matter, and they also catch the causes that you've never thought of. A cause alert is often wrong in both directions: CPU at 90% may hurt nobody, and users may suffer while every CPU is idle.

Some causes deserve an alert before the symptom, because they are certain and give you time:

- A disk that will be full in four hours at its present speed.
- A certificate that ends soon and wasn't renewed.
- The oldest message in a queue is 10 minutes old.
- The nightly backup did **not** run.

The last one is the easiest to forget. Work that stops makes no errors.

### From a rule to a phone

Prometheus evaluates the rules and sends firing alerts to **Alertmanager**, a separate program. It decides who hears about them, how often and in what form.

```mermaid
flowchart TD
  A["Rule is true"] --> B["Pending, during for"]
  B --> C["Firing, sent to Alertmanager"]
  C --> D{"Silenced or inhibited?"}
  D -->|yes| E["Not sent"]
  D -->|no| F["Grouped with others"]
  F --> G["Route picks phone, chat or ticket"]
```

- **Grouping** puts alerts with the same chosen labels into one message.
- **Inhibition** hides an alert while another one, which explains it, is firing.
- A **silence** hides alerts for a set time, for example during planned work.
- **Routing** is a tree of label rules that picks the receiver.

### The delays add up

| Setting | Where | Meaning |
| --- | --- | --- |
| `for` | Rule | Must be true this long before it fires |
| `keep_firing_for` | Rule | Stays on this long after it was last true |
| `group_wait` | Alertmanager | Waits for more alerts before the first message |
| `group_interval` | Alertmanager | Pause before news about the same group |
| `repeat_interval` | Alertmanager | Reminder if nothing changed |

Count them from the user's side. A scrape every 30 seconds, a rule evaluated every 30, `for: 5m` and `group_wait: 30s` make six to seven minutes until the phone rings. With a target of 99.99%, the budget of the month is gone by then.

`keep_firing_for` helps against **flapping**: an alert that starts and stops every few minutes and sends a message each time.

### What a dashboard must answer

A dashboard is good if a tired person can read it from top to bottom and come out with a next step.

1. **Are users affected?** Error share, latency and traffic of the main journey, with the target as a line.
2. **Since when, and what changed?** Mark each deployment and flag change on the graphs. This one feature finds more causes than any other.
3. **Which part?** The same three numbers for each service or dependency.
4. **What is full?** Pools, queues, memory, disk.

Leave the rest to other pages. Twelve graphs that everybody understands are better than 80 from a template. Show last week as a thin line behind today, because "is 300 a second normal?" is the first question of anyone new.

### What healthy on-call looks like

Google's SRE book gives numbers that are good to quote, as one company's experience: at most two incidents in a 12-hour shift, no more than 25% of a person's time on call, and at least eight people for a rota at one site.

The reason behind "two incidents" is work, not politeness. The book counts six hours for one incident in total: repair, notes, follow-up. With five a night, nobody ever fixes a cause, so there are five again tomorrow.

Most teams have fewer than eight people. Then be honest about it: page only for the most important journeys at night, share the rota with a neighbouring team, and pay for it or give time off.

> [!NOTE]
> **Coming from mobile or backend:** a crash report waits until you open the tool, and a fix takes days to reach users. On call, you have minutes, but you also have better tools: a rollback or a flag works for everybody at once.

## In practice

### 41 alerts, one message

This Alertmanager configuration groups by cluster and uses one inhibition rule:

```yaml
route:
  receiver: team-chat            # nothing matched below: never lost
  group_by: [alertname, cluster]
  group_wait: 30s
  group_interval: 5m
  repeat_interval: 4h
  routes:
    - matchers: [severity="page"]
      receiver: phone
      group_by: [cluster]
      repeat_interval: 1h
    - matchers: [severity="ticket"]
      receiver: tickets
      repeat_interval: 3d

inhibit_rules:
  - source_matchers: [alertname="PostgresDown"]
    target_matchers: [severity="page", needs="postgres"]
    equal: [cluster]
```

The same 41 alerts, sent to two Alertmanagers, one without grouping and one with this file. Messages at the receiver:

```text
41  without grouping   one alert in each
 1  with this file     PostgresDown
```

The label `needs="postgres"` comes from the alert rules of services that can't work without it. `equal: [cluster]` is important: without it, a broken test database would hide the pages of production.

Without the inhibition rule, there would still be only one message, with all 41 alerts inside. Grouping is the safe tool. Inhibition is sharper: a wrong rule hides something real, so keep to a few obvious cases.

### Test the way to the phone

A typing mistake in a label is enough to send a page to nobody. `amtool`, which comes with Alertmanager, shows where an alert would go. It needs only the file, so it runs in a pipeline:

```bash
amtool config routes test --config.file=alertmanager.yml \
  severity=page service=orders cluster=prod
amtool config routes test --config.file=alertmanager.yml \
  severity=paging service=orders
```

```text
phone
team-chat
```

The second one has the wrong value `paging` and lands in the chat, where it waits until morning. So check the routes in the pipeline (`--verify.receivers=phone` makes the command fail if the answer differs), and keep a default receiver that somebody reads.

### Rules that give you time

```yaml
      - alert: DiskFullInFourHours
        expr: |
          predict_linear(
            node_filesystem_avail_bytes{fstype!~"tmpfs|overlay"}[1h], 4 * 3600
          ) < 0
            and
          node_filesystem_avail_bytes / node_filesystem_size_bytes < 0.25
        for: 15m
        labels: {severity: page}
      - alert: NightlyExportMissing
        expr: |
          time() - job_last_success_timestamp_seconds{job_name="nightly-export"}
            > 26 * 3600
        labels: {severity: ticket}
      - alert: Watchdog
        expr: vector(1)
        labels: {severity: none}
```

A disk that has been 82% full for a year stays quiet, and one that fills quickly calls you with hours to spare. The export writes the time of its last success; if it never ran at all, there is no series, so add an `absent` rule too.

**Watchdog** always fires, on purpose. Send it to a service outside your own system that calls you when the signal **stops**. It needs its own route with a short `group_interval` and `repeat_interval`, such as one and five minutes. With the file above it would only land in the team chat every four hours. It's called a dead man's switch, and it's the only alert that notices a dead Prometheus.

### A runbook that fits on a phone

```text
OrdersBudgetBurnFast

Means:   more than 1.4% of orders fail. Customers can't buy.
Look:    dashboard "Orders", row 1. Is it all routes or one?
Changed? #deployments. Release in the last hour: roll back first.
         deploy rollback orders        (safe, takes 2 minutes)
Then:    payment provider down? status page, then flag pay-later ON.
         database connections at 100%? see runbook "pool full".
Call:    20 minutes without progress: on-call of team Payments.
Last used 2026-11-30, by B. Changed: flag name.
```

It says what the alert means for users, gives the first safe step and tells you when to call for help. The last line shows if you can trust it. If the runbook is always "restart it", a machine should do that, and a ticket should ask why.

### Silences and handover

A silence needs an end, an author and a reason:

```bash
amtool --alertmanager.url=http://localhost:9093 silence add \
  service=svc-01 cluster=prod --duration=2h \
  --author="on-call" --comment="Planned migration"
```

Never silence with only `severity=page`, not even for ten minutes.

At the end of a shift, talk for ten minutes and leave a short note: what happened, what is still strange, which silences are active, what is planned next, and which alerts were useless.

## Pitfalls and interview traps

> [!TRAP]
> **An alert for everything that can be measured.** After two weeks people swipe pages away without reading. Then the real one is missed too. This is called **alert fatigue**.

> [!TRAP]
> **Paging one service for another service's failure.** If the database is down, forty teams shouldn't wake up. Group, inhibit, and page the owner.

> [!TRAP]
> **No alert for things that stop.** A queue worker, a backup, a sync job: silence is their failure. Alert on the age of the last success.

> [!TRAP]
> **A silence without an end.** "Just until the fix" is still there in the next outage. Always set a duration.

> [!TRAP]
> **Monitoring that dies with the system.** If Prometheus and Alertmanager run in the broken cluster, quiet means nothing. Have one signal from outside.

> [!TRAP]
> **A runbook with "investigate the issue".** That's what the person is doing already. Write the first command and how to undo it.

## Interview questions

### Q1. When should an alert page someone, and when should it be a ticket?

A page needs three things: users are hurt or will be within hours, a person has to do something, and it can't wait until morning. If one is missing, it's a ticket or a graph.

Orders failing is a page. A disk that will be full tonight is a page. A certificate that ends in two weeks is a ticket. CPU at 85% is neither. I look at it when I search for a cause.

I also ask what the person would do. If the answer is "watch it and see if it goes away", the rule needs a longer time or shouldn't exist. If the answer is always the same command, a machine should run it.

And I avoid the middle way of posting it to a chat channel. In a month nobody reads that channel any more.

### Q2. What does "alert on symptoms, not causes" mean, and are there exceptions?

A symptom is what users feel: failing or slow requests. A cause is a possible reason: high CPU, a restarted pod, a full pool.

Symptom alerts are few and always relevant. They also catch failures that I didn't predict. Cause alerts are many, and most of them fire when nobody is affected.

There are exceptions: causes that will certainly become a symptom and give me time. A disk that fills, a certificate that runs out, a queue that gets older, replication that has stopped. There I want to know before users do.

There's another kind of exception: lost protection. If one of two database copies is dead, users notice nothing, but the next failure is an outage. That's at least an urgent ticket for the same day.

### Q3. A single failure sends 200 notifications. How do you fix that?

In the alert system first. I group by the thing that fails together, such as the cluster, so one message holds all alerts. Waiting 30 seconds before the first message lets the others arrive.

Then inhibition for the clear cases: when the database is reported down, hide the error alerts of services that need it, in the same cluster only. I use few of these rules, since a wrong one hides a real problem.

Then I question the rules. 200 alerts exist because each service or each pod has its own copy of the same rule. One alert on the user's journey plus one on the shared database would be enough. The others can become graphs.

I test it afterwards by sending the same alerts to a test instance and counting the messages. Otherwise I'd find out in the next outage.

### Q4. An alert fires and resolves every few minutes all night. What do you do?

For tonight, a silence with an end in the morning, if I've checked that users aren't affected. I don't switch the rule off.

The next day I look at the graph with the limit drawn into it. Usually the value simply lives near the limit, so every small movement crosses it. Then the limit is wrong, or the metric isn't what matters.

If it's a real problem that comes and goes, I make the rule calmer: a longer window for the average, a longer `for`, or `keep_firing_for`, so that it's one long alert and not twenty short ones. With an SLO, I replace it with a burn-rate rule that asks how much was lost.

The worst solution is only raising the limit until it's quiet. Then I've lost the alert and still have the noise in the statistics.

### Q5. What is wrong with this alert rule?

```yaml
- alert: HighCPU
  expr: avg(rate(node_cpu_seconds_total{mode!="idle"}[1m])) > 0.8
  labels: {severity: page}
  annotations:
    summary: "CPU high"
```

It pages for a cause. High CPU may be a nightly job, and nobody is hurt.

There's no `for`, so a peak of one minute wakes someone. And the window of one minute is short: with a scrape each 30 or 60 seconds, it has very few samples or none.

The expression is wrong too. It averages over every mode except idle, over all cores and all machines. With seven non-idle modes, a fully busy machine shows about 0.14, so it can never reach 0.8. The usual form is one minus the idle share, for each instance.

And the message doesn't help: which machine, how high, what does it mean, what do I do? There's no runbook.

I'd delete it, keep CPU on the dashboard, and page on latency and errors of the service.

### Q6. How do you design a dashboard for the person on call?

I start with the questions in the order they come up. Are users affected? Since when? What changed? Which part? What is full?

So the top row has errors, latency and traffic of the most important journey, with the target as a line and last week behind it. Deployments and flag changes are marks on every graph. Below that is one row for each service or dependency with the same three numbers, then the resources.

I leave out anything that nobody could act on. Each graph has a title that is a question or a fact, a unit, and a scale that starts at zero where that makes sense.

I test it with a new colleague: here is a time from last month, what happened? If they can say it within two minutes, it works. And after each incident I ask which graph was missing, and which were never opened.

### Q7. What belongs in a good runbook?

First, what the alert means for users, in one sentence. Then where to look to confirm it, with a link. Then the first safe action, as a command that can be copied, with how long it takes and how to undo it. Then the two or three known causes and how to tell them apart. And when to stop and call someone, with the name of the team.

It fits on a phone screen, because that's where it's read at three o'clock.

What it doesn't have: the history of the system, or "investigate".

A runbook goes out of date quickly, so I link it in the alert itself, correct it after each use, and note the date of the last use. We also try it in a practice session with someone who didn't write it.

If the steps never need a decision, I automate them and delete the runbook.

### Q8. How do you know that your alerting itself works?

By testing it from end to end, because each part can fail quietly: the rule, Prometheus, Alertmanager, the network, the phone app.

I have one alert that always fires. An outside service expects it every few minutes and calls us if it stops. That covers a dead Prometheus, a broken Alertmanager and a cut network.

The rules have unit tests in the pipeline with invented data, including a series that disappears. The routes are tested with `amtool`, so that a misspelt severity doesn't end in the wrong channel.

I also have a check from outside that does what a user does, from another provider's network.

And once a quarter we break something on purpose in a safe environment and watch if the right phone rings, and how long it takes. The first time, something is always wrong.

### Q9. The page came nine minutes after the outage began. Where did the time go?

I add up the delays. Up to 30 seconds until the next scrape. The rate over five minutes needs time to climb over the limit. Up to 30 seconds until the next evaluation. Then `for: 5m`, then `group_wait` of 30 seconds, then the delivery to the phone. That's seven to nine minutes, and nothing was broken.

Which part to cut depends on the goal. `for` is the largest. With a burn-rate rule I don't need it, and a full outage reaches the phone in two or three minutes.

I don't want to make everything fast, because short windows bring noise. So: fast for "nearly everything fails", slow for small losses.

I'd also compare with how long the repair takes. If a rollback needs 25 minutes, saving two minutes on the alert isn't the first thing to improve. And if minutes really matter, the reaction has to be automatic.

### Q10. You take over a team with 70 pages a week. What are your first steps?

I count before I change anything. For two weeks, each page gets a note: was it real, did somebody act, what did they do? A few rules normally make most of the pages.

Then I go down the list. No action was taken: delete it or make it a graph. It could wait: a ticket. Always the same action: automate it, and plan the real fix. Several pages for one failure: group them. What remains gets an owner and a runbook.

At the same time I add one or two symptom alerts on the main journeys, so that deleting feels safe. That's the usual fear: "what if we miss something?"

I reserve time for the causes, for example the person who was on call does only this kind of work in the week after. And I show the number each week. My goal would be about two per shift.

> [!SENIOR]
> Say that it's a management problem as well. 70 pages a week means that reliability work was never planned. Ask for a fixed share of the team's time before you promise a date.

### Q11. How would you set up a fair on-call rota for a team of six?

Six people means each is on call every sixth week. That's possible, but only if the nights are quiet. So I first look at how many pages come at night.

I'd have a primary and a secondary. The secondary takes over if the first doesn't answer in ten minutes, and it's also how new people learn. Shifts of a week, with the change on a weekday morning and a ten-minute talk. Swapping must be easy.

After a night with work, the person starts late, without having to ask. On-call is paid or gives time off, and local labour law may set the rules.

At night only the most important journeys page. The rest waits until eight.

If it's still too much, I'd join with a neighbouring team, which needs shared runbooks and similar tools, or use people in another time zone. I wouldn't make two experts carry everything. They leave, and then we have nothing.

### Q12. Should developers be on call for the services they write?

In general, yes. The people who can fix the cause are the ones who feel it, so noisy alerts and weak retries get fixed instead of being passed on. It also shortens the way: nobody has to explain the code at night.

It needs conditions. The team decides what is released and has time to repair things. There's training, a runbook and a second person. And a platform team is on call for the shared parts, such as the cluster and the network, so that a product team isn't woken for those.

There are cases against it. A team of three can't carry a rota. Some products need a first line that works around the clock. Then a central team takes the first call, with the right to hand a service back if it's too noisy.

What doesn't work is one group that writes and another that is woken, with no way to push back.

### Q13. An alert fired, someone silenced it, and hours later there was a big outage. What do you change?

I'd avoid the short answer "that person should have looked". I ask why silencing was the sensible thing to do at that moment.

Often this alert had been wrong many times before. Then the rule trained people to ignore it, and the fix is the rule. Or the message didn't say what it meant for users. Or the person was alone with five alerts at once.

Then I look at the silence itself. Did it have an end and a reason? Did it cover more than intended, for example a whole cluster instead of one service? I'd limit the duration, show active silences on the team's screen, and go through them at each handover.

I'd also check for a second barrier. A symptom alert on the user's journey should have fired later, even with the first one silenced.

Finally, I'd look for other alerts with the same history, since the next one is already waiting.

## Problem solving

### Problem 1: Sort these alerts

A team shows you its list. For each one decide: page, ticket, dashboard, or delete. Then name what is missing.

1. CPU of any server over 80% for 5 minutes
2. A pod was restarted
3. Error share of checkout over 1.4% in the last hour and in the last 5 minutes
4. A certificate ends in 10 days
5. One of three replicas of the database is down
6. Disk 85% full
7. The nightly backup reported an error
8. A user entered a wrong password

#### Solution

| Alert | Decision | Why |
| --- | --- | --- |
| 1 CPU | Dashboard | A cause, often harmless |
| 2 Restart | Dashboard, ticket if it repeats | Kubernetes repaired it already |
| 3 Checkout | Page | Users can't buy |
| 4 Certificate | Ticket. Page at 2 days | Automatic renewal has failed |
| 5 Replica | Urgent ticket, same day | Protection is lost, users are fine |
| 6 Disk | Replace it | Use "full in 4 hours" instead |
| 7 Backup | Ticket | But see below |
| 8 Password | Delete | Watch the rate of failures instead |

What is missing:

- **A backup that never ran** reports no error. Alert on the age of the last good backup.
- **Checkout with no traffic at all.** An error share is empty when nothing arrives. Add an alert for missing data and a test from outside.
- **Latency.** A checkout that takes 20 seconds has no errors.
- **A dead man's switch** for the monitoring itself.

Before you delete anything, look at the last three months: did one of these ever announce a real incident first? If yes, find out which symptom alert would have caught it, and add that one before you delete.

## Recap

- A page is urgent, needs a person, and has an action. Everything else is a ticket or a graph.
- Page on symptoms, plus the few causes that give you time: disk, certificate, queue age, missed jobs.
- Group what fails together, inhibit carefully, and give every silence an end.
- Add up the delays: scrape, window, evaluation, `for`, `group_wait`.
- One alert always fires, and somebody outside notices when it stops.
- Dashboards answer: are users affected, since when, what changed, which part, what is full.
- A runbook gives the meaning, the first safe step and when to call for help.
- About two incidents per shift is a healthy limit. More means there's no time to fix causes.
- Delete alerts that nobody acts on, after adding the symptom that covers them.
