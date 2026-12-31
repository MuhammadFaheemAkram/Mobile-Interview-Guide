---
title: Capacity and Load Testing
summary: "How much is enough, how to test it without fooling yourself, how to read the result, and how to break things on purpose before they break alone."
level: senior
tags: [capacity, load-testing, k6, performance, autoscaling, chaos-engineering]
checked: 2026-12-27
---

## Overview

The same service, the same accident, two load tests. In the middle of each minute, the service stops for ten seconds.

```text
test A   20 users, each waits for the answer, then asks again
         p95 52 ms     p99 53 ms     failed 0%

test B   200 new requests every second, whatever happens
         p95 6.2 s     p99 9.5 s     failed 0%
```

Test A is the one that most teams run, and it says: excellent. About one in six real users would have waited for seconds, up to ten.

Test A didn't lie about its own requests. During the ten seconds, its 20 users stood still and waited, so only 20 slow requests exist in 19,582. Real people don't stop arriving because your server is slow. That's what test B does.

**Capacity** is how much work a system can do while its answers are still good. **Load testing** is how you find that number before your users do. The tool is easy. Asking the right question, and doubting an early green result, is the hard part.

Interviewers bring this up with an event: "Tickets go on sale at ten, what do you do?" They want to hear a number, how you'd check it, what stops first, and what happens to the people for whom there's no room.

## How it works under the hood

### From work to servers

**Little's law** connects three things: requests in progress = requests per second x seconds for each one. At 500 a second and 200 ms, 100 are in progress. When the database gets slow and each one needs 2 seconds, it's 1,000, with the same traffic. The Python track uses it to size a connection pool. Here we use it for whole systems.

It also gives the limit of a server. If it can work on 20 requests at once, and each takes 50 ms, then 20 / 0.05 = 400 a second is the end. No setting changes that, only shorter work or more places.

### Why you can't use all of it

Requests don't come in a steady rhythm. Several arrive together, and then some wait although the average looks fine. This is the average waiting time before a request with 50 ms of work even starts:

| Busy | 2 workers | 8 workers | 20 workers |
| --- | --- | --- | --- |
| 70% | 48 ms | 6 ms | 1 ms |
| 80% | 89 ms | 14 ms | 3 ms |
| 90% | 213 ms | 44 ms | 14 ms |
| 95% | 463 ms | 106 ms | 38 ms |

The numbers come from queueing theory, for random arrivals and one shared line. Two things to remember:

- **Waiting explodes near the end**, not in the middle.
- **Big pools stay calm longer.** Two workers at 80% are already in trouble, and twenty aren't. That's good for efficiency, and dangerous for you: the graph looks perfect until shortly before the edge.

### How much room to keep

The free part is called **headroom**. "We plan for 60%" is a habit, not a reason. Three questions give you a reason:

1. **What do we lose?** With three zones, one can disappear, and the other two must carry everything. A normal load of 60% becomes 90%.
2. **How fast does load grow, and how fast do we?** If traffic rises by 10 requests a second each second, and new servers need two minutes, then 1,200 requests a second arrive before help does. That much must be running already.
3. **How good is our number?** A limit that was measured last year, with test data, deserves more room than one from last week.

Take the largest of the first two, then add something for the third.

### Autoscaling saves money, not the peak

Autoscaling follows load that is already there. It's excellent for the slow curve of a day. It fails in three situations:

- **The load comes faster than the servers.** A push message, a TV advert, a sale at ten sharp.
- **Something behind it can't scale.** More servers open more connections, and the database gets slower.
- **You meet a limit**: the maximum in your own setting, a quota of the account, or no free machines in that zone.

So for a known event, you raise the minimum before it starts. The Autoscaling topic in this track has the details for Kubernetes.

### Open and closed: who sets the speed?

In a **closed** test, a fixed number of virtual users each send a request, wait for the answer, and send the next. If the server gets slow, the test gets slow too. It becomes polite at exactly the wrong moment.

In an **open** test, requests start at a fixed rate, whether the old ones are finished or not. That's how a public website or an app behaves.

```mermaid
flowchart TD
  A{"What starts the next request?"} -->|a person or the clock| B["Open test, fixed rate"]
  A -->|the previous answer| C["Closed test, fixed users"]
  B --> D["Websites, apps, public APIs"]
  C --> E["Job workers, 50 clerks, scanners"]
```

Use the closed kind when reality is closed: a warehouse with 40 scanners can't send more than 40 requests at once.

### One question for each test

| Test | Shape | Answers |
| --- | --- | --- |
| Step | Raise the rate in steps until it breaks | Where's the limit, and what stops first? |
| Peak | The expected maximum for 30 minutes | Do we keep our promise? |
| Spike | From low to maximum in seconds | Do queues and pools survive? |
| Soak | Normal load for many hours | Does something fill up or leak? |

Do the step test first, because without it you don't know what the others mean. And write the question down before, with a number: "1,000 requests a second, 95% under 300 ms, under 0.1% errors, for 30 minutes".

### Make it real enough

Every load test is simpler than reality. These differences hurt most:

- **The same product every time.** Everything comes from the cache. Use many different ids, in a realistic distribution.
- **A nearly empty database.** Queries are fast on 1,000 rows.
- **Only the home page.** Take the mix of routes from real logs, with writes.
- **Partners.** Never send test traffic to a payment provider. Replace it with a fake that answers as slowly as the real one.
- **The generator is the limit.** A laptop on office Wi-Fi measures the Wi-Fi. Watch its CPU too, and use several machines for a big test.

> [!SENIOR]
> Say what the test doesn't cover. "This shows that the API and the database carry 1,000 requests a second. It doesn't show the login peak at the start, the CDN or the payment partner." A result with its limits is worth more to a team than a green tick.

## In practice

### The honest test in k6

**k6** is a load testing tool. You write the test in JavaScript, and it runs it with a small Go program. This is test B from the Overview:

```javascript
import http from 'k6/http';

export const options = {
  scenarios: {
    peak: {
      executor: 'constant-arrival-rate',
      rate: 200,
      timeUnit: '1s',
      duration: '60s',
      preAllocatedVUs: 50,
      maxVUs: 3000,
    },
  },
  thresholds: {
    http_req_duration: ['p(99)<500'],
    http_req_failed: ['rate<0.01'],
    dropped_iterations: ['count==0'],
  },
};

export default function () {
  http.get(`${__ENV.TARGET}/`);
}
```

`executor` chooses the kind of test. `vus: 20, duration: '60s'` would be the closed one.

`thresholds` turn the promise into pass or fail. k6 ends with an error code, so a pipeline can stop:

```text
dropped_iterations
✗ 'count==0' count=988
http_req_duration
✗ 'p(99)<500' p(99)=9.52s
http_req_failed
✓ 'rate<0.01' rate=0.00%
```

The first line is easy to miss. A virtual user (VU) that waits can't send, so an open test needs many of them. Little's law again: 200 requests a second times 10 seconds are 2,000 users. k6 couldn't create them quickly enough, and left out 988 requests. So the truth is worse than the report: with `preAllocatedVUs: 2500`, nothing is dropped, and the p95 is 8.6 s instead of 6.2 s.

### Read a step test

A service with 20 places and 50 ms of work on average, so the limit should be 400. Each line is a test of ten seconds at a fixed rate:

```text
sent/s   answered/s    p50       p95       p99
 200        199        36 ms    150 ms    235 ms
 300        298        35 ms    152 ms    226 ms
 340        338        38 ms    146 ms    230 ms
 380        378        53 ms    166 ms    250 ms
 440        395       811 ms    1.24 s    1.32 s
 600        395       2.65 s    5.03 s    5.2 s
```

How I read it:

- **Up to 340**, latency doesn't move. There's room.
- **At 380**, 95% of the limit, the median begins to rise. This is the bend, often called the **knee**.
- **At 440**, answered is lower than sent. From here on, the queue grows as long as the test runs. The 1.32 s isn't "the latency at 440". Run it for a minute longer and it's far more.
- **At 600**, not one more answer comes out than at 440. More load only means more waiting.

So the honest result is: "good up to about 350 a second for each copy". And the test isn't finished yet. Which resource was full? Here it's the 20 places. If the CPU was at 30%, more places might help. If the database was at 100%, they would make it worse.

### From the knee to a plan

A shop expects 2,400 requests a second at the peak. One server has its knee at 400. There are three zones.

```python
from math import ceil

peak, knee, zones = 2400, 400, 3
normal_use, emergency_use = 0.60, 0.85

for_normal = ceil(peak / (knee * normal_use))
after_loss = ceil(peak / (knee * emergency_use))      # in the zones that are left
per_zone = ceil(after_loss / (zones - 1))
total = max(for_normal, per_zone * zones)

print(for_normal, after_loss, per_zone, total)        # -> 10 8 4 12
print(f"normal {peak / (total * knee):.0%}")          # -> normal 50%
print(f"one zone lost {peak / (8 * knee):.0%}")       # -> one zone lost 75%
```

Twelve servers, because the lost zone decides, not the 60%. Say that sentence in an interview. It shows that the number has a reason.

### Break it on purpose

A **chaos experiment** is a test with a hypothesis. You break one thing and check if the system behaves as you believe. Here's a small one that you can repeat on a laptop.

**System.** A shop has 20 worker places. The product page asks a review service. The login doesn't.

**Hypothesis.** If the review service hangs, products appear without reviews, and login doesn't notice it.

**Experiment.** 40 product pages and 20 logins a second, for 30 seconds. After 8 seconds, `docker pause reviews` freezes the service for 10 seconds. The connection still opens, but nobody answers.

| Timeout for reviews | Product p95 | Login p95 |
| --- | --- | --- |
| 30 s, nothing broken | 11 ms | 6 ms |
| 30 s, reviews frozen | 8.76 s | **8.2 s** |
| 300 ms, reviews frozen | 301 ms | 6 ms |

The hypothesis was wrong. Product pages took all 20 places and waited, and the login stood in line behind them. With a timeout of 300 ms, the calculation works: 40 a second x 0.3 s = 12 places, and 8 stay free.

The order is always the same: define normal, say what you expect, limit the damage, decide when to stop, then break one thing. Begin in a test system. Later, in production, take one server, a small share of users, a quiet hour and a hand on the off switch. Chaos Mesh and LitmusChaos do this in Kubernetes, and AWS has its Fault Injection Service.

## Pitfalls and interview traps

> [!TRAP]
> **"2,000 virtual users" as a load.** It says nothing without the time between two requests. If each answer takes 5 seconds, 2,000 users make at most 400 requests a second. Always name the rate.

> [!TRAP]
> **Only looking at the summary.** A test of 30 minutes with 20 terrible seconds has a beautiful average. Look at latency over time, and at the errors in each minute.

> [!TRAP]
> **Stopping when it's green.** A test that never found the limit tells you only that the limit is somewhere above. Push until something breaks, in a safe place, and write down what it was.

> [!TRAP]
> **Failing requests are fast.** When half of the answers are immediate 503s, the median improves. Look at the latency of the good answers separately, and at the share of errors next to it.

## Interview questions

### Q1. A service gets 500 requests a second, and each takes 200 ms. How many are in progress? What happens if the database slows down and they take 2 seconds?

100 in progress: rate times duration, that's Little's law. With 2 seconds it's 1,000, and the traffic hasn't changed at all.

That's why a slow dependency is so dangerous. If the service has 200 worker places, it can now finish only 200 / 2 = 100 requests a second, but 500 arrive. So 400 a second join a queue, and after ten seconds 4,000 are waiting. Clients give up and try again, which adds even more.

The practical lessons: a timeout that is close to the normal duration, so that the number in progress has an upper limit. A limit for the queue, so that we refuse early instead of answering everybody too late. And an alert on requests in progress, because this number rises before errors appear.

### Q2. What is the difference between an open and a closed load test?

It's about who decides when the next request starts. In a closed test, I have, say, 50 virtual users, and each one waits for its answer before it sends again. In an open test, a fixed number starts every second, no matter how slow the server is.

The difference shows when the server has a problem. In the closed test, the users wait, so fewer requests are sent, and only a few slow ones are recorded. If the server stops for ten seconds, 20 users record 20 slow requests among thousands of fast ones. The p99 looks fine. In the open test, 2,000 requests arrive in these ten seconds, and all of them count.

Public websites and apps are open: people come when they want. So I use a fixed arrival rate for peaks, for example `constant-arrival-rate` in k6. Closed fits when the number of clients is really fixed, like workers that read from a queue.

### Q3. Which kinds of load tests do you know, and which one do you run first?

I begin with a step test: raise the rate slowly until latency bends or errors begin. It tells me the limit and which resource is full first. Without it, I can't judge the others.

Then a peak test: the expected maximum plus some margin, for half an hour, against a clear target like "95% under 300 ms".

A spike test goes from low to maximum in seconds. It finds things that need time to warm up: connection pools, caches, autoscaling.

And a soak test runs at normal load for many hours. It finds memory leaks, full disks, log files without a limit, and connections that are never closed.

Before all of them, one minute at tiny load to see that the test itself works. Many "failures" are a wrong password in the script.

### Q4. How much headroom do you keep, and why?

As much as I need for the loss that we plan for, and for growth until help arrives.

With three zones, one may fail. So the other two must carry the peak and still be below the knee, maybe at 85% of it. That means normal use at the peak is around 55%. With two zones it would be about 42%, which is one reason to use three.

Then speed. If a push message can add 1,000 requests a second in a minute and a new server needs two minutes, those 1,000 must fit into what already runs.

I take the larger of the two. "60%" is often about right, but I want to say where it comes from.

Too much headroom costs money every hour, so outside the peak, autoscaling takes it away. And for a system where ten seconds of waiting hurt nobody, such as a nightly report, I'd run close to 100% and let the queue do its job.

### Q5. What is wrong with this load test?

```javascript
export const options = { vus: 500, duration: '2m' };

export default function () {
  http.get('https://staging.example.com/products/1');
}
```

It's closed: 500 users without a pause. If the server gets slow, the test slows down with it and hides the problem. I also can't say which rate it produces.

It asks for one product. After the first request, everything comes from a cache, so we measure the cache.

There's no threshold and no check. A server that answers 500 errors in two milliseconds gives a very nice latency.

Two minutes are too short for memory, connections or autoscaling to show anything. And only reading isn't what users do.

I'd write: a fixed rate that rises in steps, product ids from a file with a realistic distribution, a mix with search, cart and orders, thresholds for errors and p95, and a check that the answer contains the product. Then I'd ask if staging has the same data size and the same limits as production. If not, the number is only good for comparing two versions.

### Q6. Throughput stops at 900 requests a second, latency rises, and CPU is only at 40%. What do you look at?

Something other than CPU is full, and requests wait for it. So I look for the queue.

First the pools: database connections, HTTP connections to other services, worker threads. A quick calculation helps. If the service has 45 connections in total and each request holds one for 50 ms, then 45 / 0.05 = 900. That would match exactly.

Then the database: is it busy, or are queries waiting for locks? A single hot row, like a counter, lets only one request through at a time.

Then limits that don't look like limits: a container that is throttled because of its CPU limit, one thread that is at 100% while seven are idle, open files, a rate limit at a partner, or the load generator itself.

I prove it by changing one thing. If I double the pool and get 1,800, it was the pool. If I get 950 and the database goes to 100%, I've found the next limit, and maybe that one is real.

### Q7. Would you run load tests in production?

Yes, with care, because no other system is really the same: same data, same network, same limits, same neighbours.

I start on a test system to find the simple problems and a safe range. In production, I choose a quiet hour, raise the load slowly, and define before when to stop, for example error rate above 0.5% or p95 above 400 ms. Someone from the team watches, and one command ends it.

The traffic must be recognisable, with a header. Then it can use test accounts, doesn't send real emails or payments, and we can remove it from business numbers.

A gentler way needs no extra traffic: take one of ten servers out of the load balancer, and the others get 11% more. Or send more traffic to one server until it reaches its knee. That measures real requests.

Before a very large test, I'd check the rules of the cloud provider.

### Q8. What is a chaos experiment, and how would you start with it?

It's a controlled test of a belief. "If one zone is lost, users don't notice" is a belief until somebody has tried it.

I'd begin with a table, not a tool. For each important dependency, we write down what we expect when it's slow or gone. People already disagree there, and that's useful.

Then I take one, in the test system: for example, freeze the recommendation service for ten seconds under normal load. Before that, we say what normal is, what we expect, and when we stop. If the result is different, we fix it and repeat.

I'd choose slow or hanging failures as well as dead ones, because they test the timeouts.

After some rounds, we do a small one in production, with one server or 1% of users, at eleven in the morning when everybody is there. Not at night. The aim is to learn, not to prove courage.

### Q9. Autoscaling is configured. Why do you still plan capacity for a peak?

Because autoscaling is late, and because it can't scale everything.

It reacts to load that exists. Measuring, deciding, starting a machine and warming up takes one to several minutes. If a campaign brings the peak in 30 seconds, the peak meets the old number of servers.

It scales the servers that I told it to. Behind them is usually a database with a fixed size. More servers mean more connections, and that can make it slower. So the plan needs the limit of the whole chain.

And there are ceilings: the maximum in the config, account quotas, free machines in the zone. I'd rather find them on Tuesday than during the sale.

So for known events I raise the minimum one or two hours before, check with real traffic that all servers are healthy, and let autoscaling take them away afterwards. For unknown peaks, headroom covers the first minutes, and load shedding covers the rest.

### Q10. Tickets go on sale at 10:00. 200,000 people for 5,000 tickets. How do you prepare?

The demand is forty times what we can sell, so I don't want to build a system for all of them. I want a fair line in front of it.

A waiting page comes from the CDN, static, so it can carry any number. At 10:00, people get a random place in the line and are let in at a rate that the shop can carry. If the checkout can do 50 orders a second and people need three minutes to buy, then about 9,000 can be inside at the same time. That number comes from a load test.

Behind it, I protect the point where everyone meets: the stock. Tickets are reserved for ten minutes with an atomic update, so we never sell one twice. Payment happens after the reservation, through a queue if the provider has a rate limit.

Before the day: test the whole path at that rate with a spike, raise minimums, check quotas, warm caches, tell the payment provider, freeze releases. Turn off everything on that page that isn't needed.

At 10:00, the team watches three numbers: people let in each second, orders completed, errors. The rate is a switch, so if something gets slow, we let in fewer. When it's sold out, the line must know it at once.

> [!SENIOR]
> Mention fairness and bots. They come in the first second and don't wait politely. Random places instead of first come, first served take away most of the advantage of being fast.

### Q11. A team says that they need twice as many servers for next year. How do you check that?

I ask for three numbers: today's load at the peak, today's limit for one server, and the expected growth with its source.

Often the limit is missing. "CPU is at 70%" isn't a limit. So we run a step test, which takes a day, and find the knee and what is full there.

Then I look at what we get for each server. If one handles 50 requests a second and each needs 200 ms of CPU, one slow function or a missing cache may be worth more than doubling. A week of profiling is often cheaper than a year of machines.

I check that the servers are the limit at all. If the database is at 80% at the peak, twice as many servers change nothing.

If the need is real, I'd not buy it all in January. I'd plan by quarter: a commitment for the part that always runs, on-demand for the rest, and a review with new numbers every three months.

### Q12. The load test passed at 2,000 requests a second. In production, the service fell over at 900. What could be the reasons?

The test and reality differ in something important, so I compare them in a list.

The mix: the test asked for cheap pages, real users search and order. The data: the test database had 10,000 rows, real customers have years of history, and one large customer has a thousand times more than the average. The cache: the test used 50 products, so everything was warm. Real traffic at that moment came after a deploy, with empty caches.

The model: a closed test slowed down together with the server. "2,000" may have been a short maximum and not a steady rate.

The neighbours: in production, a nightly job, a report or another team uses the same database. And the clients: real apps repeat failed requests, the test didn't.

I'd take the real traffic from the ten minutes before the failure, look at which resource was full, and rebuild exactly that in the test until it breaks at 900 too. When the test can reproduce the failure, I trust it again.

### Q13. Your manager says: "Breaking production on purpose? Never." What do you answer?

I'd agree with the feeling and change the question. Production breaks anyway: a machine dies, a certificate ends, a partner gets slow. We can only choose if it happens at eleven on a Tuesday with everyone at their desk, or on Saturday night.

Then I'd suggest something small that needs no courage. First on the test system. We show what we learned, for example that a hanging review service blocks the login, and how one changed timeout solved it. That was a real outage that we never had.

Next, something in production that already happens: replacing one server. Every deployment does that. We'd only watch more carefully.

I'd offer clear limits: a small group of users, a time, a stop rule, one person who can end it, and no experiment while something else is broken.

And I'd accept a no for some systems. If a mistake could hurt people or lose money that can't be brought back, test systems and exercises on paper may be the right place. The aim is confidence, not chaos.

## Problem solving

### Problem 1: Find what stops first

A step test on an API with 4 copies. Each copy has 10 database connections and 2 CPUs.

```text
sent/s   answered/s   p95       API CPU   DB CPU   waiting for a connection
  400       400        60 ms      20%       15%        0 ms
  800       800        62 ms      39%       29%        1 ms
 1200      1200        85 ms      58%       44%       18 ms
 1600      1330       2.9 s       65%       49%      2.7 s
```

What is the limit? How long does one request hold a connection? What do you change, and what do you expect next?

#### Solution

The last column gives it away: requests wait for a connection, while both CPUs have room. All 40 connections are in use at 1,330 requests a second. Turn Little's law around: 40 / 1,330 = 30 ms for each request.

First, I'd ask why it's 30 ms. If the queries take only 8 ms, the connection is held while the code does something else, for example a call to another service. Giving it back earlier could make it more than three times faster, for free.

If the 30 ms are real queries, I'd go to 16 connections for each copy, 64 in total. The pool then allows 64 / 0.03 = 2,130 a second. But the database CPU grows with it: 49% at 1,330 means about 78% at 2,130. So the database is the next limit, and I wouldn't go higher.

API CPU reaches about 104% at 2,130 by the same calculation. So in truth the API would stop first, at a bit over 2,000. I'd add a fifth copy, and divide the 64 connections among five.

The answer that interviewers like: one change, a prediction in numbers, then the test again.

### Problem 2: Write the test plan for an exam portal

40,000 students open their exam results on Friday at 12:00. Last year the site was down for 50 minutes. You have five days. What do you test, and which numbers do you use?

#### Solution

**The load.** Say 70% come in the first two minutes: 28,000 people. Each makes a login and three requests, and half of them reload. That's about 28,000 x 6 = 168,000 requests in 120 seconds, or 1,400 a second on average. The first seconds are worse, so I plan for three times that, about 4,000.

**The question.** "4,000 a second for two minutes from a cold start, 95% under one second, fewer than 0.5% errors."

**The tests.** A step test to find the first limit. It will be the login: password hashing uses a lot of CPU on purpose. Then the spike itself, with 40,000 different accounts, not one.

**What to change.** Results don't change after 12:00. So they can be calculated before and stored as one small answer for each student. Keep sessions alive that students opened in the morning, and ask them to sign in before noon. That moves the most expensive part away from the peak. Put a waiting page in front, with a rate that we've tested.

**On the day.** Double the servers from 11:00, no releases since Wednesday, a static page with the hotline number ready, and two people who watch.

## Recap

- In progress = rate x duration. It gives the limit of every pool and shows why slowness spreads.
- Waiting explodes near full use. Large pools hide it longer and then fall more suddenly.
- Headroom has reasons: the part that you may lose, and the growth until new servers work.
- Autoscaling is for the daily curve. For a known peak, raise the minimum before.
- Use a fixed arrival rate for public traffic. A closed test slows down together with the server.
- Write the question first, with a number. Then step test, peak, spike and soak.
- When throughput stops and CPU doesn't, look for the pool, the lock or the limit where requests wait.
- Real data, real mix, real cache behaviour, or the number means little.
- A chaos experiment has a hypothesis, a small area and a stop rule. Freeze things, don't only kill them.
