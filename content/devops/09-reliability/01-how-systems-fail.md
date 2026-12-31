---
title: How Systems Fail
summary: "Why a ten-second problem can become an outage that never ends, how one slow part takes the healthy ones with it, and which protection stops which kind of failure."
level: senior
tags: [reliability, timeouts, retries, circuit-breaker, load-shedding, cascading-failure]
checked: 2026-12-27
---

## Overview

At the gates of a stadium, scanners ask one small service if a ticket is valid. They ask 80 times a second, and the service can answer 100. Then it hangs for ten seconds, and runs again at full speed:

```text
second        requests/s    useful answers/s
50 to 59           82              82
60 to 69        the service hangs
70 to 79          242               0
120 to 129        236               0
290 to 299        241               0
```

Nothing is broken any more. The process is healthy and works without a break. And nearly four minutes after the problem ended, not a single person gets through the gate.

The scanners wait one second, then try again, up to three times. After the pause, a long line of old requests stands in front. The service answers them in order, each one too late. Every scanner has already given up and asked again. **The retries now make the overload that makes the retries.**

That is the main lesson of this page. Big outages rarely come from the first failure. They come from how the rest of the system reacts to it: waiting too long, asking again, moving the load to the next victim.

Interviewers start with words (timeout, retry, circuit breaker). Then they ask what happens when all your clients do that at the same time. The Python track shows these tools inside one program. Here we look at the whole system.

## How it works under the hood

### Slow is worse than dead

A dead process refuses the connection in a millisecond. You get an error, you handle it, you move on. (A dead machine doesn't even refuse. It behaves like a slow one, until your connect timeout ends.)

A slow one keeps you waiting, and waiting costs something: a thread, a database connection, memory. The number of waiting requests is arrival rate times duration. At 200 requests a second and 50 ms, 10 are in progress. If the service behind you needs 5 seconds, it's 1,000, with the same traffic.

Now something reaches its limit, usually a pool. From that moment, requests that never needed the slow service wait too. That's how a broken recommendation box can stop the login.

So the first protection is a **timeout** on every call that leaves the process. Choose it from measurements, not from a feeling:

- Take the slowest normal answers of the dependency, for example the 99.9th percentile, and add some room.
- If that is 400 ms, a timeout of 600 to 800 ms makes sense. Thirty seconds "to be safe" protects nobody.
- The outer timeout must be longer than everything inside it, retries included. Otherwise the inside works for a caller that has left.

That last rule needs a **deadline**: one point in time for the whole request, handed from service to service. gRPC can carry it with the call. Over plain HTTP, you pass the remaining time in a header of your own, and each service checks it before it starts expensive work.

### The storm that feeds itself

Back to the stadium. Why doesn't it recover?

```mermaid
flowchart TD
  A["A short pause fills the queue"] --> B["Every answer comes too late"]
  B --> C["Clients give up and ask again"]
  C --> D["240 requests a second, capacity is 100"]
  D --> B
```

The pause was only the **trigger**. The loop below it keeps the system down after the trigger is gone. Research papers call this a **metastable failure**: the system has two stable states, healthy and overloaded, and a push moved it from one to the other.

Two things decide if you are at risk:

- **Load times attempts against capacity.** 80 requests with three attempts can become 240, far above 100. At 30 a second, the same service recovers by itself, because three times 30 still fits.
- **A queue without a limit.** A pause of only 2 seconds was enough for this outage. It leaves 160 requests, or 1.6 seconds of work, in front of clients that wait one second.

So a service at 80% load that "has 20% free" can be one hiccup away from a permanent outage. Nothing on the dashboard shows it before.

### Which protection really helps

The code below simulates the gates. I changed one thing at a time and measured how long after the pause the service was useful again:

| Clients and server do this | Useful again after |
| --- | --- |
| 3 attempts, at once | Never |
| 3 attempts, random wait up to 2 s | Never |
| 3 attempts, random wait up to 10 s | Never |
| 1 attempt only | 36 s |
| Retries at most 10% of requests | 101 s |
| Server skips what can't be in time | At once |
| Server keeps 50 waiting, refuses the rest | 1 s |

Look at rows two and three. **Jitter**, the random part of a wait, is what everybody names first. It stops clients from coming back in the same millisecond. But it only moves the retries, it doesn't remove one. If the overload is permanent, spreading it doesn't help.

What helps is fewer requests, or not doing useless work. The two best rows are on the **server**, and that's good news: you control your server, but not every client.

### Retries: one layer, and a budget

Three layers with three attempts each send 3 x 3 x 3 = 27 requests to the last one. The service at the bottom gets the most load exactly when it can take the least.

Three rules keep retries safe:

1. **Retry in one layer only**, the one directly above the failure. Everybody else passes the error on.
2. **Limit retries as a share.** Google's SRE book uses at most three attempts for one request, and stops when retries are more than 10% of a client's traffic. One lost packet is still repaired. A real outage isn't made worse.
3. **Let the server say no.** An answer like "overloaded, don't retry" ends the loop.

Good libraries bring this along. Since 10 November 2026, new versions of most AWS SDKs do it by default: three attempts for most services, and a token budget that empties during an outage, so that retries stop. An older version in your project keeps its old behaviour. Look up what your libraries do. Many retry without telling you.

### Four walls, four jobs

These words get mixed up in interviews. Each one protects something else.

| Tool | Who uses it | What it protects |
| --- | --- | --- |
| Circuit breaker | The caller | Itself from waiting, the other side from calls |
| Bulkhead | The caller | Its other features from one bad dependency |
| Load shedding | The server | Itself from too much work |
| Backpressure | The server | The whole chain, by slowing the source |

A **circuit breaker** stops calling after many failures and tries one call after a pause. A **bulkhead** gives each dependency its own small pool, so that a slow one can't take everything.

**Load shedding** means refusing early: a quick 503 for some, so that the rest get good answers. **Backpressure** tells the sender to go slower: a full queue that blocks the producer, or a worker that only takes a new message when it has finished one. It works when the source can wait. A queue of emails can. People at a gate can't, so there you shed.

Shed by importance if you can. Payments stay, recommendations go first. And refusing must be cheap: before the login check, before the database.

### How one failure takes the next

Four servers run at 75% each. One dies. The load balancer does its job and spreads the load, and now three servers have to carry 100%. They get slow, health checks time out, and the load balancer removes the next one. Two servers can't carry 150%. This is a **cascading failure**: each step is correct, and together they stop everything.

```mermaid
flowchart TD
  A["4 servers at 75%"] --> B["1 dies: 3 at 100%"]
  B --> C["Slow, a health check fails"]
  C --> D["2 left: 150% each"]
  D --> E["All gone"]
```

Two protections matter here. Keep enough headroom to lose one part: with four servers, stay below 75%, and in practice near 60%. And limit what automation may remove. If most targets look unhealthy, the check is probably wrong, or the problem is shared. By default, AWS load balancers send traffic to all targets when every one of them fails its check. This is called failing open.

### Dependencies you didn't draw

A **hard** dependency means that you can't answer without it. A **soft** one makes the answer poorer. Much of reliability work is turning hard ones into soft ones: show the shop without recommendations, use yesterday's exchange rate, accept the order and send the email later. That's **graceful degradation**.

The dangerous ones are the ones that nobody listed: DNS, the login service, the feature flag service, the one cache, the registry that new pods pull from. And circles: the tool that repairs the network needs the network.

> [!SENIOR]
> A public example is the AWS outage in Virginia on 19 and 20 October 2025. A race between two automatic DNS updates removed all addresses of DynamoDB's regional endpoint. DNS was repaired in under three hours. But the system that manages EC2 hosts depends on DynamoDB, and it had collected so much waiting work that each piece timed out and was queued again. AWS calls it "congestive collapse". Starting servers was fully normal only more than eleven hours after that. The repair: slow down the incoming work and restart parts of the system to empty their queues.

## Code examples

### The stadium as a simulation

The first part creates the customers. Each one comes at a random moment:

```python
import heapq
import random
from collections import deque

RATE, WORK, PATIENCE = 80, 0.01, 1.0   # scans a second, work and timeout in s
PAUSE, END = (60, 70), 300             # the server hangs for ten seconds


def customers(attempts, rng):
    now, calls = 0.0, []
    while (now := now + rng.expovariate(RATE)) < END:
        calls.append((now, rng.random(), attempts - 1))
    return calls                       # time, tie-breaker, tries left
```

The second is a server that works through one line, in order. It doesn't know that a client has left, just like a real one:

```python
def run(attempts=3, wait=2.0, budget=9, max_queue=10**9, drop_late=False):
    rng = random.Random(1)
    todo = customers(attempts, rng)
    good, line, free_at, first, again = [0] * (END + 1), deque(), 0.0, 0, 0
    while todo:
        now, _, left = heapq.heappop(todo)
        if now >= END:
            break
        first += left == attempts - 1
        while line and line[0] <= now:
            line.popleft()                         # these are finished
        start = max(now, free_at)
        if PAUSE[0] <= start < PAUSE[1]:
            start = PAUSE[1]
        in_time = start + WORK - now <= PATIENCE
        full = len(line) >= max_queue
        if not full and (in_time or not drop_late):
            free_at = start + WORK                 # done, wanted or not
            line.append(free_at)
            if in_time:
                good[int(free_at)] += 1
                continue
        if left and again < budget * first:
            again += 1
            back = now + (0 if full else PATIENCE) + rng.uniform(0, wait)
            heapq.heappush(todo, (back, rng.random(), left - 1))
    return good
```

Now compare the ideas:

```python
for name, options in {
    "3 attempts at once": {"wait": 0},
    "3 attempts, up to 2 s jitter": {},
    "3 attempts, up to 10 s jitter": {"wait": 10},
    "1 attempt": {"attempts": 1},
    "retries at most 10%": {"budget": 0.1},
    "skip what can't be in time": {"drop_late": True},
    "queue of 50, then refuse": {"max_queue": 50},
}.items():
    good = run(**options)
    back = [s for s in range(70, 290) if min(good[s:s + 5]) >= 60]
    print(f"{name:30}", f"{back[0] - 70} s" if back else "never")
```

It's a model: one server, equal work, clients that never stop coming. The exact seconds don't matter. "Never" does.

### Refusing early, in a real server

This handler has room for 20 requests at once. Up to 60 may be inside, working or waiting. The next one gets a 503 immediately:

```go
slots := make(chan struct{}, 20)
var inside atomic.Int64

http.HandleFunc("/", func(w http.ResponseWriter, r *http.Request) {
	defer inside.Add(-1)
	if inside.Add(1) > 60 {
		w.Header().Set("Retry-After", "2")
		w.WriteHeader(http.StatusServiceUnavailable)
		return
	}
	slots <- struct{}{} // wait for a free place
	defer func() { <-slots }()
	answer(w) // 50 ms on average
})
```

It can do about 400 requests a second. A load test sent 600 for twenty seconds, first without the limit, then with it:

| At 600 requests/s | No limit | Limit of 60 |
| --- | --- | --- |
| Answered | 395/s | 395/s |
| Refused | 0 | 33%, at once |
| Median of the answers | 5.1 s | 135 ms |
| Slowest 1% | over 10 s | over 335 ms |

Both do the same amount of work. Without the limit everybody gets a bad answer, and it gets worse each second. With it, two of three people don't notice anything.

## Pitfalls and interview traps

> [!TRAP]
> **"We add retries to make it more reliable."** Retries repair rare, short errors. In an overload they are the overload. Say the limit in the same sentence: which errors, how often, which share of the traffic.

> [!TRAP]
> **"Exponential backoff with jitter solves retry storms."** It removes the synchronised peak. It doesn't reduce the total. Without a budget or a server that refuses, a permanent overload stays permanent.

> [!TRAP]
> **A readiness check that asks the shared database.** The database is slow for a moment, every copy fails its check at the same time, and the load balancer has nobody left. A readiness check should say something about this one copy.

> [!TRAP]
> **A fallback that nobody ever uses.** "If the cache is down, we read from the database" sounds safe. But the cache takes 95% of the reads, so the database gets twenty times its normal load. Test a fallback under real load, or let the request fail quickly.

## Interview questions

### Q1. Why is a slow dependency more dangerous than one that is down?

Because failing fast is cheap and waiting isn't. If the process is down, I usually get "connection refused" in a millisecond, and I can show a fallback.

If it's slow, each request holds a thread or a connection while it waits. The number in progress is arrival rate times duration. At 200 requests a second, going from 50 ms to 5 seconds means 1,000 waiting instead of 10. My pool is empty after a moment, and then features that never use that service stop as well.

So I set a short timeout on every outgoing call, give each dependency its own small pool, and open a circuit breaker if it keeps failing. In effect, I turn "slow" into "down", which I can handle.

### Q2. How do you choose a timeout?

From the measured latency of the dependency and from what the caller can accept.

I look at a high percentile, say the 99.9th. If that is 400 ms, I set 600 to 800 ms. Then roughly one normal request in a thousand is close to the limit, and a hanging one is cut early. The average is useless here, because a timeout is about the slow end.

Then I check it from above. If the user waits two seconds at most, two attempts of 800 ms with a short pause between them fit. Two attempts of 1.5 seconds don't. Inner timeouts plus retries must be shorter than the outer one.

I review the values when the dependency changes, and I alert when timeouts become more than rare.

### Q3. What is a retry storm, and how do you prevent it?

A service has a short problem, clients get errors and repeat their requests. The repeats come on top of the normal traffic, so the service gets two or three times the load at its weakest moment. It may stay down after the first problem is gone, because now the retries are the problem.

I prevent it on both sides. Clients: few attempts, backoff with jitter, and a budget, for example retries of at most 10% of all requests. Only one layer retries, or the numbers multiply: three layers with three attempts are 27 calls.

Server: a short queue and quick refusal when it's full, and no work for requests whose deadline has passed. That side matters most, because I can't update every client.

### Q4. What do backoff and jitter do, and what do they not do?

Backoff makes the waits longer after each failure, so a struggling service gets some air. Jitter makes each wait random. Without it, a thousand clients that failed together come back together, again and again, in waves.

They change **when** the retries arrive. They don't change **how many**. If traffic with retries is above capacity for minutes, it's the same total, only smoother.

So I treat them as the minimum. What ends an overload is less work: a retry budget, a circuit breaker, or a server that sheds load. In a simulation with 80% load and three attempts, a ten-second pause never healed with jitter alone. With a queue limit it healed in a second.

### Q5. What is the difference between a circuit breaker, a bulkhead and load shedding?

They sit in different places. A circuit breaker is in the caller. After many failures it stops calling for a while, so my users don't wait for a timeout each time, and the other side can recover.

A bulkhead is also in the caller, but it limits how much one dependency can use: 20 connections for maps, and not one more. If maps hang, those 20 are lost and everything else works.

Load shedding is in the server that gets too much. It refuses some requests at once, so that the others are still served well.

I usually want all three on the important path. I start with timeouts, because without them the others have nothing to react to.

### Q6. What is backpressure? Give an example.

Backpressure means that a part that can't keep up makes the part before it go slower, instead of collecting work without a limit.

An example is an image service that reads jobs from a queue. A worker takes a new job only when it has finished one. If photos arrive faster than we can resize them, they wait in the queue, not in the worker's memory. In a program, a queue with a maximum size does the same: when it's full, the producer has to wait.

It needs a source that can wait. For jobs, that's fine. For people in front of a screen, waiting is a failure, so there I refuse early.

A queue also only buys time. If more comes in than goes out all day, the age of the oldest job grows for ever. So I alert on that age.

### Q7. What is wrong with these settings?

```yaml
app:      { timeout: 5s,  attempts: 3 }
gateway:  { timeout: 10s, attempts: 3 }
orders:   { timeout: 30s, attempts: 3 }   # calls stock
stock:    { max_waiting: unlimited }
```

The timeouts are upside down. The app gives up after 5 seconds, while the gateway and the order service go on for up to a minute and a half. They work for somebody who has left.

The attempts multiply. One tap can become 27 calls to the stock service, and it gets them when it's already slow.

And the stock service accepts everything. Its queue grows until every answer is too late.

I'd turn it round: stock answers within 500 ms or refuses, orders tries it twice inside a deadline of about 2 seconds, the gateway waits 3 seconds and doesn't retry, the app waits 5. The app may try again once, with an idempotency key if it places an order. And I'd pass the deadline down, so that each part can stop early.

### Q8. What does graceful degradation mean for an online shop?

That the shop loses features in an order that we chose, and not all at once.

I list each dependency of the product page and ask: can we answer without it? Price and stock are hard. Reviews, recommendations and "last seen" are soft. A soft one gets a short timeout and a default: no box, or yesterday's list from a cache.

For the checkout, some things can move to later. If the mail service is down, the order still goes through and the confirmation waits in a queue.

Then I add switches to turn heavy features off by hand, and we agree with the product team on the order before anything happens. The part that people forget is measuring: each fallback counts how often it was used. Otherwise recommendations can be dead for three weeks, and every graph is green.

### Q9. One of four servers crashes. Two minutes later all four are down. What happened?

Most likely a cascade. If each had 75% load, the other three had to carry 100%. At that point queues grow, answers get slow, and health checks run into their timeout. The load balancer removes a server that was only busy, and the last two get even more. When one restarts, it comes back cold, gets a full share at once and falls again.

I'd confirm it with CPU and requests for each server around the first crash, and the times when targets were marked unhealthy.

To recover, I'd cut the traffic first, for example by refusing half at the edge, bring all four up, and then let the load rise. Later: enough servers so that losing one leaves the others at about 70% or less, a health check that isn't affected by load, slow start for new targets, and shedding inside each server.

### Q10. The cause of an outage is fixed, but the error rate stays at 100%. It's three in the morning. What do you do?

I suspect that the system now keeps itself down: full queues, clients that retry, caches that are empty. Finding a second bug isn't my first idea.

I check two numbers. Is incoming traffic much higher than normal? And how old are the requests that we are finishing? If we finish work that nobody waits for any more, that's the answer.

Then I break the loop. I reduce what comes in: a rate limit at the edge, half the traffic refused, background jobs stopped. I empty what is old, usually with a restart. Both together matter. A restart alone gives a few good seconds, and then the retries fill it again. When answers are fast, I let the traffic back in steps.

Afterwards I want that this can't happen again without a person: a queue limit, a check of the deadline before work starts, and a retry budget in our clients. And I write the steps down, since "restart it and hold the door" isn't obvious to the next person at night.

> [!SENIOR]
> Say that you'd warn the team before restarting: it throws away warm caches and evidence. Take a thread dump or a copy of the metrics first, if that costs under a minute.

### Q11. Every service in the company calls one login service for each request. How do you reduce that risk?

First I make the calls unnecessary. With signed tokens, a service checks the signature by itself with a cached public key. The login service is then needed for new sign-ins and refreshes, and a one-hour outage hurts those people, not everybody.

The price is revocation: a stolen token works until it expires. So tokens are short, perhaps 10 to 15 minutes, and the few sensitive actions still ask the central service.

Then I make the service itself harder to kill: copies in three zones, its own database that nobody else uses, a limit for each caller so that one bad client can't take it all, and careful, slow releases.

And I decide what happens when it's down. Reading a menu may fail open, meaning that we allow it. A payment must fail closed. This is a business decision for each action, and I want it in writing before the incident.

### Q12. When is a fallback a bad idea?

When it runs only during a disaster. Then it's code that nobody has tested, and it starts at the worst moment.

The classic one: Redis fails, so every read goes to the database. If Redis answers 95%, the database gets twenty times the reads that it's used to. We lose the cache and the database.

I ask three questions. Does the fallback use a part that is under more stress at that moment? Does it carry the full load, proven in a test? Does the user get something useful, or a wrong answer that looks right, such as an old price?

Often it's better to use both ways all the time, so that the second one is always proven. Or to fail quickly and honestly for that one feature. If I keep a fallback, I switch it on for a small share of real traffic every week.

### Q13. How do you find the dependencies that could stop everything, before they do?

I start with traces and the service map, because the drawing in the wiki is old. For each user journey I list what is called, and I mark hard and soft.

Then I look for what traces don't show: DNS, certificates, the feature flag service, the identity provider, the image registry, the secrets store. These are used at start or in the background. A good question is "could we start this service from zero right now, if X is down?"

Then I test. In staging, and later carefully in production, we make one soft dependency slow and see if the page still works. I test "slow" as well as "off", because slow usually hurts more.

I'd bring the result as a short list, sorted by damage and probability, with one owner for each item. A list of 60 risks without owners changes nothing.

## Problem solving

### Problem 1: Make the timeouts fit

A phone waits at most 8 seconds for "Place order". The request goes through a gateway to the order service. That one calls stock (usual slowest answers 600 ms, safe to repeat), pricing for a discount (optional, usually 80 ms), and the payment provider (slowest answers 2.5 s). Choose timeouts and attempts, and show that they fit.

#### Solution

Work from the inside out, and give each call a reason:

| Call | Timeout | Attempts | Worst case |
| --- | --- | --- | --- |
| Pricing | 300 ms | 1, then no discount | 0.3 s |
| Stock | 1 s | 2, wait up to 200 ms | 2.2 s |
| Payment | 3 s | 1, then "unknown" | 3 s |
| Order service, own work | | | 0.3 s |

The sum is 5.8 seconds. So the order service gets a deadline of 6 s, the gateway 7 s without retries, and the phone 8 s.

Three points show seniority. Pricing fails open: a missing discount is better than no order, if the shop agrees, and the total must be shown before the customer pays. Payment isn't repeated blindly: after a timeout the result is unknown, so the order stays "pending" and a job asks the provider with the same idempotency key. And 5.8 seconds is the worst case. If the normal case comes near it, the design is wrong: then accept the order at once and do the payment in the background.

### Problem 2: Repair the stadium without touching the scanners

The 400 scanners can't be updated before Saturday. Each waits one second and tries three times. The service does 100 checks a second, and Saturday will bring 90. Another ten-second pause is possible. What do you change by Friday?

#### Solution

Everything on the server side, in this order:

1. **Limit the queue.** At 100 a second, a request with 50 others in front of it waits half a second and is still useful. With 100 in front it's too late. So keep at most about 50 waiting and refuse the rest at once.
2. **More capacity.** At 90 of 100 there's nothing left for the wave after a pause. A second copy brings the load to 45% and survives the loss of one.
3. **Remove the reason for the call.** Put the list of valid tickets into memory, or let the scanner's gateway keep a copy. Then a short pause of the database doesn't stop the gate.
4. **A plan for "it's down anyway".** Staff let people in with a visual check and note the numbers.

Then prove it: replay 90 requests a second in a test, stop the process for ten seconds with `kill -STOP`, continue it with `kill -CONT`, and measure when useful answers return. Do this before you believe the design, and with the scanners' real retry behaviour.

## Recap

- Slow is worse than dead: waiting uses up pools, and healthy features stop too.
- Every outgoing call has a timeout, taken from measured percentiles. The outer one is longer than all the inner ones together.
- An overload can keep itself alive after its cause is gone. Load times attempts against capacity tells you if you are at risk.
- Jitter spreads retries. A budget, a short queue and early refusal reduce them.
- Retry in one layer only. Three layers with three attempts are 27 calls.
- Breaker and bulkhead protect the caller, shedding protects the server, backpressure slows the source.
- Plan so that the rest can carry the load when one part is lost, and limit what automation may remove.
- Turn hard dependencies into soft ones, and measure how often each fallback is used.
- To end a self-made overload: less traffic in, old work out, then open slowly.
