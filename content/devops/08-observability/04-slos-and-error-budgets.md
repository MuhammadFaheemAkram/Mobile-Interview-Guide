---
title: "SLOs and Error Budgets"
summary: "Choose what to measure and how good is good enough, do the budget arithmetic in your head, alert on burn rate, and decide what happens when it's spent."
level: senior
tags: [slo, sli, error-budget, burn-rate, alerting]
checked: 2026-12-27
---

## Overview

"Your target is 99.9% for 30 days. How much downtime is that?" The candidate answers at once: 43 minutes. The interviewer nods and goes on.

> Since Monday at nine, 1.5% of the order requests fail. Your alert fires at 5%. It's Wednesday, nine o'clock. How much of your 43 minutes is left?

Nothing. 1.5% is fifteen times the 0.1% you allowed, so the budget for 30 days lasts two. And nobody was paged, because 1.5% looks small on a graph.

That's what an SLO is for. It turns "is this bad?" from an opinion into a calculation.

- **SLI**, service level indicator: what you measure. "The share of order requests that succeed."
- **SLO**, service level objective: your target for it. "99.9% over 30 days."
- **SLA**, service level agreement: a contract with a customer, with a penalty. It's looser than the SLO, so that you notice before you pay.
- **Error budget**: what the target leaves over. At 99.9% it's 0.1% of all requests.

Interviewers go past the definitions quickly. They want to hear where you measure, why not 100%, how you alert without noise, what your dependencies do to your number, and what happens in the week when the budget is gone.

## How it works under the hood

### A good indicator is a fraction

Write each SLI in the same form, **good events divided by valid events**:

```text
Availability:  answers that are not 5xx      / all order requests
Latency:       answers in under 500 ms       / all successful answers
Freshness:     reads with data under 60 s old / all reads
Work done:     jobs finished within 10 min   / all jobs started
```

This form gives you the same arithmetic for everything: always between 0 and 100%, and always with a budget.

Latency is a fraction too. "99% of requests under 500 ms" can be calculated exactly and added up over servers and weeks. "p99 under 500 ms" says nearly the same, but percentiles can't be added or averaged.

Now the word "valid". A wrong password (401) or a missing page (404) is usually the caller's doing, so it isn't a failure of yours. But be careful: when a release breaks the login, all users get 401. So keep 4xx out of the SLI, and watch their share separately.

### Where you measure changes the number

| Measured at | Sees | Misses |
| --- | --- | --- |
| Application | Its own errors in detail | Requests that never arrived |
| Load balancer | Crashed and overloaded servers too | DNS, the user's network |
| Test from outside | The full path, at night too | What real users do |
| The app on the phone | What people feel | Users who can't send reports |

The load balancer is the usual start: little work, and it still counts when all your servers are dead. For a mobile product, add the client's view as information, not as the target. Trains and tunnels would use up your budget, and you can't fix them.

### The arithmetic

| Target | Budget in 30 days, as full downtime | Of 10 million requests |
| --- | --- | --- |
| 99% | 7.2 hours | 100,000 |
| 99.5% | 3.6 hours | 50,000 |
| 99.9% | 43 minutes | 10,000 |
| 99.95% | 21.6 minutes | 5,000 |
| 99.99% | 4.3 minutes | 1,000 |

To do it in your head: 30 days are 43,200 minutes, and 0.1% of that is 43.

99.99% leaves four minutes. A person who is woken needs longer than that to open the laptop. So a target of 99.99% isn't "a bit more care". It means that failures must be repaired without people: automatic failover, automatic rollback, no single region.

Most budgets are counted in **requests**, not minutes. Ten minutes of outage at 4 am and at 6 pm are the same downtime and very different numbers of failed orders.

### Burn rate: how fast is it going?

**Burn rate** is the current error share divided by the allowed one. At burn rate 1, the budget lasts exactly the 30 days. At 15, two days.

```text
burn rate   = error share / (1 - SLO)       1.5% / 0.1% = 15
budget used = burn rate x window / period   15 x 48 h / 720 h = 100%
```

Alerting on a burn rate answers the question "will this matter?". Google's SRE Workbook proposes these starting values for a 99.9% target over 30 days:

| Reaction | Long window | Short window | Burn rate |
| --- | --- | --- | --- |
| Page | 1 hour | 5 minutes | 14.4 |
| Page | 6 hours | 30 minutes | 6 |
| Ticket | 3 days | 6 hours | 1 |

The odd number 14.4 comes from "2% of the budget in one hour": 0.02 x 720 hours.

Both windows must be over the limit. The long one makes sure that enough budget was really lost. The short one makes sure that it's **still** happening, so the alert ends soon after the repair.

### How long until the phone rings?

A test of the two paging rules with invented traffic, after six healthy hours:

| Error share | Page after | Which rule |
| --- | --- | --- |
| 100% | 1 minute | 1 hour |
| 5% | 18 minutes | 1 hour |
| 2% | 44 minutes | 1 hour |
| 1.5% | 58 minutes | 1 hour |
| 1% | 3 h 37 min | 6 hours |
| 0.5% | Never: ticket only | 3 days |

The worse it is, the faster it calls. So one rule replaces the argument about whether the limit should be 1% or 5% and for how many minutes.

### Your dependencies are in your number

If an order needs four things to work, and they fail independently, multiply:

```text
own code 99.95%  x  database 99.95%  x  payment provider 99.5%
                 x  login 99.9%   =   about 99.3%
```

No amount of care in your own code gives 99.9% here. You have three choices:

- **Remove the hard dependency.** Accept the order, put the payment into a queue, and confirm later. Then the provider's outage makes orders slower, not impossible.
- **Add a second one**, for example another payment provider.
- **Promise less**, and say why.

A **hard** dependency takes you down with it. A **soft** one only costs a feature: when recommendations are missing, the shop still sells. Much of reliability work is turning hard ones into soft ones.

### What the budget decides

Without a consequence, an SLO is a graph. The team, the product owner and management agree on a short **error budget policy** before it's needed:

```mermaid
flowchart TD
  A["Budget left?"] -->|plenty| B["Release"]
  A -->|little| C["Go slower"]
  A -->|none| D["Only fixes"]
  D --> E["Until it recovers"]
```

With plenty of budget, plan the risky work, such as a big migration. With little left, postpone it. A team that never uses its budget is probably too careful, or its target is too low to mean anything.

> [!SENIOR]
> Name who may make an exception, and make it visible. "The head of product can release anyway, and it's written into the weekly report" is a policy that survives. "Never" is broken in the first important week, and then the SLO is dead.

## In practice

### Choosing the first SLO

1. Write down what users come for. For a shop: search, order, pay. Take two or three such journeys, not one per endpoint.
2. For each, find a number that you already have, normally at the load balancer.
3. Look at the last three months. If you were at 99.93%, don't start with 99.99%.
4. Choose the level at which users start to complain. Ask support, not only engineers.
5. Run it for a quarter without consequences. Correct the measuring mistakes, then agree on the policy.

Write it down in words that anybody can check:

```text
Journey:  place an order
SLI:      POST /orders answered without 5xx at the load balancer
SLO:      99.9% of requests, rolling 30 days
Excluded: clients over their agreed rate limit (429)
Owner:    team Orders. Budget gone: feature releases stop, see policy
```

**Rolling** means the last 30 days at each moment. With calendar months, the budget is full again on the first, even if the worst outage was on the thirtieth.

### Recording the error share

Long windows are expensive to calculate, so save them. One rule for each window, here for two of them:

```yaml
groups:
  - name: orders-slo
    interval: 30s
    rules:
      - record: job:http_requests:error_ratio_rate5m
        expr: |
          sum by (job) (rate(http_requests_total{job="orders", code=~"5.."}[5m]))
            /
          sum by (job) (rate(http_requests_total{job="orders"}[5m]))
      - record: job:http_requests:error_ratio_rate1h
        expr: |
          sum by (job) (rate(http_requests_total{job="orders", code=~"5.."}[1h]))
            /
          sum by (job) (rate(http_requests_total{job="orders"}[1h]))
```

`http_requests_total` stands for your request counter. If the SLI is measured at the load balancer, use the counter of the load balancer here.

Add 30 minutes, 6 hours and 3 days in the same way. With many services, generate these files with a tool such as Sloth or Pyrra.

### The two paging alerts

```yaml
groups:
  - name: orders-slo-alerts
    rules:
      - alert: OrdersBudgetBurnFast
        expr: |
          job:http_requests:error_ratio_rate1h{job="orders"} > 14.4 * 0.001
            and
          job:http_requests:error_ratio_rate5m{job="orders"} > 14.4 * 0.001
        labels: {severity: page}
        annotations:
          summary: "Orders: 2% of the 30-day error budget gone in one hour"
          runbook_url: "https://runbooks.example.com/orders-errors"
      - alert: OrdersBudgetBurnSlow
        expr: |
          job:http_requests:error_ratio_rate6h{job="orders"} > 6 * 0.001
            and
          job:http_requests:error_ratio_rate30m{job="orders"} > 6 * 0.001
        labels: {severity: page}
```

There is no `for:` here. The windows already do that work, and a `for` would only add delay. These rules are silent when the service sends no data at all, so keep a separate alert for a missing target.

### How much is left?

```text
1 - (
  (sum(increase(http_requests_total{job="orders", code=~"5.."}[30d])) or vector(0))
    / sum(increase(http_requests_total{job="orders"}[30d]))
) / 0.001
```

1 is a full budget, 0 is empty, and a negative value means that you missed the target. Without `or vector(0)`, a service that never had an error gives no answer at all.

Prometheus keeps only 15 days by default. The query then covers just those 15 days and doesn't tell you, so set a longer time or ask your long-term store.

## Pitfalls and interview traps

> [!TRAP]
> **"Our target is 100%."** Then every release is forbidden, since every change can fail. It's also invisible: between the user and you is a phone network that fails more often than your 0.01%.

> [!TRAP]
> **An SLO on CPU or uptime of a server.** Users don't feel CPU. Measure what they came to do.

> [!TRAP]
> **Promising more than your hard dependencies can give.** Multiply first. Then change the design or the promise.

> [!TRAP]
> **Counting only requests that arrived.** If your servers are dead, the application's own counters show no failure. Measure one step in front of them.

> [!TRAP]
> **Burn-rate alerts on tiny traffic.** With 40 requests an hour, one failure is 2.5% and wakes someone up. Low traffic needs another method.

> [!TRAP]
> **Copying the SLO into the contract.** The SLA must be looser, or you have no time between "we noticed" and "we pay".

## Interview questions

### Q1. What is the difference between an SLI, an SLO and an SLA?

The SLI is the measurement: the share of order requests that succeed, for example 99.95% in the last 30 days.

The SLO is our internal target for it, say 99.9%. It decides when we are alerted and when we stop releasing features.

The SLA is a contract with customers, with a penalty when we miss it, for example 99.5%. It's looser than the SLO on purpose, so that we have time to react between the two.

Many systems have no SLA, and that's fine. An SLO is useful for each service that others depend on.

The order in which I set them: first measure the SLI for some weeks, then choose an SLO that users would be happy with, and only then let the lawyers write a number that is safely below it.

### Q2. How much downtime does 99.9% allow, and is that the right way to see it?

43 minutes in 30 days, or about 8.8 hours in a year. 99.99% is a bit over four minutes a month.

It's good for a feeling, but I don't count that way. Most failures are partial: 2% of requests fail for a day. In minutes of full downtime that's 29 minutes, although the service was never down.

So I count requests. With 10 million a month, the budget is 10,000 failed ones. That treats an outage at night and one at the evening peak by what they cost users.

The minutes do help for one decision: how fast we must react. If the whole budget is four minutes, no human can be part of the repair, and we need automatic failover. That changes the architecture and the price.

### Q3. Why not aim for 100%?

Because nobody would notice the difference, and we'd pay for it in everything else. The user's phone, Wi-Fi and mobile network fail far more often than one request in ten thousand.

Every release has risk. With 100%, we'd have to stop changing the system. So the target is really a decision about how much risk we may take, and the error budget is that risk as a number we can spend on releases, migrations and experiments.

Each extra nine also costs much more than the one before: a second zone, then a second region, then automatic failover that has to be tested.

I ask where users start to complain or leave, and I set the target a bit above that. A payment service and an internal report don't need the same one.

### Q4. What is a burn rate, and why alert on it rather than on a fixed error percentage?

It's the current error share divided by what the SLO allows. With 99.9%, an error share of 1.5% is a burn rate of 15, so a 30-day budget is gone in two days.

A fixed limit has to be chosen between two mistakes. At 1% for two minutes, it wakes people for short spikes. At 5%, a steady 1.5% runs for days without anybody knowing.

The burn rate combines size and duration. The usual rule pages when 2% of the monthly budget went in one hour, which is a rate of 14.4. A full outage triggers it in about a minute, a 2% error rate after three quarters of an hour. A second rule over six hours catches slower losses, and a ticket after three days catches the slowest.

So an alert always means that a known part of the budget is really gone.

### Q5. Why do burn-rate alerts use two windows?

The long window decides if it's important, the short one if it's still going on.

With only one hour, there are two problems. The alert stays on after the repair: the bad minutes are in the average for up to an hour. So people don't know if the fix worked, and they get used to ignoring it. With only five minutes, a spike of one minute wakes someone for nothing.

With both, the alert starts when the hour's average is over the limit **and** the last five minutes are as well. After the repair, the five-minute value falls quickly, and the alert ends within minutes.

The short window is usually one twelfth of the long one: five minutes for one hour, thirty minutes for six hours.

### Q6. What is wrong with this SLO?

```text
"The orders service has 99.99% uptime, measured by the health endpoint
 every minute. The database it uses has a 99.95% SLA."
```

Four things. The health endpoint isn't what users do. It can answer 200 while every order fails.

One check a minute is too coarse. 99.99% leaves about four minutes in 30 days, so four failed checks use it up, and an outage of 50 seconds can be missed completely.

The database is a hard dependency with 99.95%. My service can't be better than that unless it works without the database for a while.

And there is no period and no owner. "99.99%" of what time, and what happens if we miss it?

I'd write: 99.9% of `POST /orders` requests succeed, measured at the load balancer, over rolling 30 days, owned by the orders team. If the business needs more, we discuss what it costs, starting with the database.

### Q7. You depend on a payment provider with 99.5%. How can you offer 99.9% for orders?

Not with a direct call in the middle of each order. Then my best is 99.5% times my own number.

I separate the two. An order is accepted when it's stored in my database. The payment goes into a queue and is retried with an idempotency key, so that nobody pays twice. During an outage of the provider, customers see "we're confirming your payment", and my SLI for orders stays green.

Then I need a second SLI for the part I moved: the share of payments that are confirmed within, say, ten minutes. Otherwise I've only hidden the problem.

If the business can't accept an unpaid order, for example for a digital download, I look at a second provider. Two independent ones with 99.5% each give 99.9975% on paper. In practice less, because switching has to work and both may share a bank or a cloud region.

### Q8. The error budget is gone and the product owner wants to release a big feature on Friday. What do you do?

I hope that we've already decided this. The policy says what happens at zero, who can make an exception, and both of us agreed on a quiet day.

So first I show the facts: what used up the budget, and whether the cause is fixed. If one outage by a provider took it all and that risk is now gone, the release may be reasonable. If our own releases did it, one more is the same bet again.

Then I look for a smaller step. Release with a feature flag to 5% of users, not on Friday, with a rollback that takes a minute. That often satisfies both.

If they still want the full release, the person named in the policy decides and it's written down. I don't block it by force, and I don't pretend there's no risk.

After it I'd ask why we needed this discussion. If it comes every month, the target or the plan is wrong.

### Q9. How do you set up SLO alerts for a service with 40 requests an hour?

The normal rule doesn't work. One failed request is 2.5% of the hour, a burn rate of 25 for 99.9%, so it pages for each single error.

I have a few options. Add artificial traffic: a test from outside that places an order every minute gives a steady signal, though it isn't what real users do. Combine small services of one journey into one SLO, so that there are enough events. Or use longer windows and a minimum count: page only if at least five requests failed.

And I ask if the target is honest. 99.9% of 29,000 requests a month is 29 failures. If each of them is an expensive contract, I shouldn't look at percentages at all. I'd create a ticket for each failure and look at it by hand.

### Q10. Do 4xx responses count as errors in an availability SLI?

Normally not. A wrong password or an unknown address is the caller's mistake, and a scanner that tries random URLs would use up my budget.

But 4xx can be my fault. A release that breaks token checking gives everybody 401. A changed validation rule gives 400 to all old app versions, which on mobile live for months. The SLI stays green, and nobody can order.

So I leave them out of the availability number, and add an alert on the **change**: the share of 401 or 400 is three times that of the same hour last week.

429 is special. If our own rate limit refuses an abusive client, that's correct. If it refuses normal users because we have too little capacity, it's a failure and I count it.

Whatever I choose, it's written in the SLO, because otherwise people discuss it in the middle of an incident.

### Q11. How would you introduce SLOs in a company that has never had them?

Small, with one team that suffers from noisy alerts. They have a reason to want it.

We take one user journey, measure it at the load balancer, and look at three months of history. I set a target that we mostly meet already. In the first quarter there are no consequences, and we fix the measuring, because the first version is always wrong.

Then we replace old alerts with the burn-rate ones and show the result: for example, from 50 pages a month to 6, and none missed. That's what makes other teams ask.

Then the policy, with product and management in the room. It's a business decision, so engineers can't make it alone.

I avoid two things: an SLO for each of 200 endpoints, and using SLOs to compare teams. As soon as a missed target harms somebody's review, people choose easy targets and hide failures.

> [!SENIOR]
> Say how you'd know that it works: decisions change. If no release was ever delayed and no risky migration was ever moved forward because of a budget, the SLO is only a graph.

### Q12. Everything meets its SLO, but users complain. What now?

Then the SLI doesn't measure what users feel. I believe the users.

I look for typical gaps. We measure on the server, and the problem is before it: DNS, the CDN, one mobile network, one app version. We count each request, and a screen needs twelve of them: at 99.9% each, about one screen in 80 has a failure. We measure "no 5xx", and the answer is a 200 with an empty list or an error inside.

Or the average hides a group. One large customer or one country can fail completely within the budget.

So I take ten real complaints and look for each one in our data. If I can't find them in the metric, I've found the gap. Then I change the SLI, for example to "the search screen shows results within two seconds", measured in the app, and I add it next to the server's number.

## Problem solving

### Problem 1: Is there room for a migration?

The orders API gets 30 million requests in 30 days, with an SLO of 99.9%. In the current window, two things happened:

- An outage at the evening peak: 20 minutes, 30% failed, 25 requests a second.
- A small bug, found after 2 days: 0.4% failed at average traffic.

The team wants a database migration with 5 minutes of full downtime. Traffic is 3 requests a second at night and 25 at the peak. Is there room, and what do you recommend?

#### Solution

```text
Budget:       30,000,000 x 0.001                    = 30,000 requests
Outage:       20 x 60 s x 25/s x 0.30               =  9,000
Average rate: 30,000,000 / 2,592,000 s              =  about 11.6/s
Small bug:    172,800 s x 11.6/s x 0.004            =  about 8,000
Used:         17,000 of 30,000, 57%.  Left: 13,000

Migration at night:  300 s x 3/s                    =    900
Migration at peak:   300 s x 25/s                   =  7,500
```

At night it costs 3% of the budget, so do it at night. At the peak, it would take more than half of what is left, and a rollback that doubles the downtime would take everything.

Two more things to say. The bug that nobody noticed for two days cost nearly as much as the outage that everybody remembers. Its burn rate was 4, too low for a page and enough for a ticket, so check that the three-day rule exists.

And the plan needs a limit: "if it isn't finished after 10 minutes, we go back". With that, the worst case is about 1,800 requests, and the decision is easy.

## Recap

- SLI is the measurement, SLO the target, SLA the contract, and the budget is what the target leaves over.
- Write every SLI as good events divided by valid events. Measure one step in front of your servers.
- 99.9% in 30 days: 43 minutes, or one request in a thousand. 99.99% leaves no time for people.
- Burn rate = error share / allowed share. Budget used = burn rate x window / period.
- Page at 14.4 over one hour and 6 over six hours, each with a short window. Ticket at 1 over three days.
- Multiply hard dependencies. Make them soft, double them, or promise less.
- Agree on the policy before the budget is gone, with a named person for exceptions.
- When users complain and the SLO is green, the SLI is wrong.
