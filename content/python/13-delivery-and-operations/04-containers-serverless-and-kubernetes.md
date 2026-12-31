---
title: Containers, Serverless and Kubernetes
summary: "Where a containerised Python API can run, from a simple platform to Lambda and Kubernetes, and how to scale it, release it and pay for it sensibly."
level: senior
tags: [kubernetes, serverless, lambda, cloud-run, fargate, deployment]
checked: 2026-12-23
---

## Overview

You have a container image of your API. Something must start it on a machine, restart it when it crashes, send it traffic, add copies when it is busy and replace it when you release. This topic is about who does that work.

The options form a line. At one end you control everything and do everything. At the other end you hand over code, and the cloud does the rest, inside its limits:

- **A virtual machine**: covered in the Deploying to a Linux Server topic.
- **Kubernetes**: a system that runs containers on a group of machines.
- **Managed containers**: ECS with Fargate, Cloud Run, or a PaaS. You give an image, there is no machine to look after.
- **Functions**: AWS Lambda. Code runs when an event arrives.

Interviewers rarely want command names. They want to hear how you choose, what happens to your process at start and stop, and why autoscaling can break a database.

> [!NOTE]
> **Coming from Swift, Kotlin or Dart:** Kubernetes works like SwiftUI, Compose or Flutter. You don't say "start a container". You describe the state that you want, "three copies of version 42", and a loop compares it with reality and makes the changes.

## How it works under the hood

### The options compared

| Platform | You still manage | Good for | Watch out for |
| --- | --- | --- | --- |
| PaaS | Almost nothing | Small team, first product | Price and limits as you grow |
| Cloud Run | Image and settings | HTTP APIs with uneven traffic | CPU stops between requests |
| ECS with Fargate | Network, load balancer, IAM | Steady services on AWS | No scale to zero for a normal web service |
| Lambda | Code and permissions | Events, small jobs, rare traffic | Cold starts, connections, limits |
| Kubernetes | Cluster, add-ons, upgrades | Many services, a platform team | A lot to learn and to run |

A **PaaS** (platform as a service, such as Render or Railway) takes your repository or image and gives you a URL. It is a good first choice for a small team.

**ECS** is Amazon's container scheduler. A **task definition** says what to run, a **task** is one running copy, and a **service** keeps the wanted number of tasks alive. **Fargate** means that Amazon supplies the machines. AWS App Runner, which you may see in older articles, is closed to new customers. AWS now points people to ECS Express Mode, which creates the service, the load balancer and the scaling rules in one call.

**Cloud Run** runs any container that listens on `0.0.0.0` and the port in the `PORT` variable. One instance takes many requests at once: 80 per vCPU by default from the command line, and at most 1,000. It can scale to zero.

### What the platform does to your process

Your code must know three things: how long a request may last, how it is told to stop, and whether it runs between requests.

| Platform | Longest request | Time from `SIGTERM` to kill | CPU between requests |
| --- | --- | --- | --- |
| Lambda | 30 minutes | None without extensions | Frozen |
| Cloud Run | 60 minutes | 10 s | Only with instance-based billing |
| Fargate | Set by the load balancer | 30 s, at most 120 s | Yes |
| Kubernetes | Set by the proxy | 30 s, you choose | Yes |

So a clean-up that takes 25 seconds works on Kubernetes, and is cut in the middle on Cloud Run.

> [!NOTE]
> Lambda's limit was 15 minutes for years, and most articles still say so. It became 30 minutes in November 2026 for normal functions. Whatever calls the function also has a limit: API Gateway stops waiting after 29 seconds by default.

### Lambda: what a cold start is

Lambda runs your code in an **execution environment**, a very small virtual machine. A normal function handles **one event at a time** in each environment. 200 events at the same moment need 200 environments.

```mermaid
flowchart TD
  A["Event arrives"] --> B{"Free environment?"}
  B -->|yes, warm| E["Run the handler"]
  B -->|no, cold| C["Create environment, load code"]
  C --> D["Run module level code"]
  D --> E
  E --> F["Freeze until the next event"]
```

The two extra boxes are the **cold start**. AWS says that it usually happens in under 1% of calls and takes from under 100 ms to more than a second. In Python most of that time is your own imports: pandas or a big SDK can cost more than the platform does.

Ways to reduce it, in order:

1. Import less, and make the package smaller.
2. Give more memory. CPU grows with memory, and 1,769 MB equals one full vCPU.
3. **SnapStart** (Python 3.12 and later): Lambda takes a snapshot after your module code has run, and starts new environments from it.
4. **Provisioned concurrency**: you pay to keep environments ready.

With SnapStart, everything created at import time is copied. A random seed or unique id made there is the same in every copy, and an open connection may be dead.

FastAPI doesn't understand Lambda events. An adapter such as Mangum, or the AWS Lambda Web Adapter, translates between them.

> [!NOTE]
> In October 2026 AWS added **Lambda Web Functions**, which run a normal HTTP server and handle many requests in one environment. Python support was still a preview in December 2026, so check its state before you plan with it.

### Kubernetes: the pieces you must know

A **cluster** is a group of machines called **nodes**. You send YAML objects to its API, and controllers make them true.

| Object | What it is |
| --- | --- |
| Pod | One or a few containers that live together, with one IP address |
| Deployment | "Keep N pods of this version", and rolls out new versions |
| Service | A stable name and address in front of changing pods |
| Gateway or Ingress | Routes traffic from outside to Services |
| ConfigMap, Secret | Settings given to pods |
| Job, CronJob | A task that runs once, or on a schedule |

A pod is **temporary**. It can be moved or killed at any time, so never store user files or sessions in it.

> [!NOTE]
> The popular controller Ingress NGINX reached the end of maintenance in March 2026 and gets no security fixes. For new work the Kubernetes project recommends the Gateway API.

### Probes: three different questions

The **kubelet**, the agent on each node, asks your container questions every 10 seconds by default:

| Probe | Question | If it fails |
| --- | --- | --- |
| Startup | Has it finished starting? | Other probes wait. After too many failures, restart |
| Liveness | Is it broken beyond repair? | Restart the container |
| Readiness | Can it take traffic now? | Remove it from the Service, no restart |

The rule that interviewers wait for: **liveness must not check the database**. If the database is slow for a minute, a liveness check on it restarts every pod at once. Now you have two incidents.

### Requests, limits and Python

- A **request** is what the scheduler reserves for the pod when it chooses a node.
- A **limit** is the maximum.

The two resources behave differently at the limit. Too much **CPU** makes the container slower (throttling). Too much **memory** gets it killed, and you see `OOMKilled` and exit code 137.

For Python this has three results:

- One worker process uses about one core at most, so a CPU limit of 4 with one worker is a waste.
- `os.cpu_count()` may report the cores of the node, not your limit. Set the worker count yourself, or use the `PYTHON_CPU_COUNT` variable (3.13 and later).
- Memory grows after start, so measure under load, then set the limit with room above the peak.

### Autoscaling with the HPA

The **Horizontal Pod Autoscaler** compares a metric with a target every 15 seconds:

`wanted = ceil(current pods x current value / target value)`

CPU use here means a percentage of the **request**, not of the node. Without a CPU request there is nothing to compare, and the HPA does nothing. It ignores differences under 10%. When it scales down, it uses the highest result of the last 5 minutes, so that it doesn't jump up and down.

CPU is often the wrong metric for an async API. A service that waits for a slow external API has low CPU and long queues. Then scale on requests in progress or on queue length.

### Rolling, blue-green and canary

| Strategy | How | Going back | Cost |
| --- | --- | --- | --- |
| Rolling | Replace a few copies at a time | Roll forward or back, minutes | Little extra |
| Blue-green | Full second set, then switch all traffic | Switch back, seconds | Double for a while |
| Canary | 1 to 10% of traffic first, watch, then more | Send traffic back, seconds | Needs good metrics |

A Kubernetes Deployment does rolling updates by default. For canary you need a tool such as Argo Rollouts, or weights in the Gateway. ECS offers rolling, blue-green, linear and canary itself. Cloud Run can split traffic between two revisions.

In all three, old and new code run at the same time **on one database**. So every schema change must work with both versions (the expand and contract method in the Migrations with Alembic topic).

## Code examples

### Health endpoints done right

Liveness only proves that the event loop answers. Readiness has its own flag, and a check of the database with a short timeout:

```python
import asyncio
from fastapi import FastAPI, Response

app = FastAPI()
state = {"draining": False}


async def ping_database():  # in real code: await session.execute(text("SELECT 1"))
    await asyncio.sleep(state.get("db_delay", 0))


@app.get("/livez")
async def livez():
    return {"status": "alive"}


@app.get("/readyz")
async def readyz(response: Response):
    if state["draining"]:
        response.status_code = 503
        return {"status": "draining"}
    try:
        async with asyncio.timeout(0.1):
            await ping_database()
    except TimeoutError:
        response.status_code = 503
        return {"status": "database slow"}
    return {"status": "ready"}
```

Now make the database slow, and look at both answers:

```python
from fastapi.testclient import TestClient

client = TestClient(app)
print(client.get("/readyz").json())  # -> {'status': 'ready'}

state["db_delay"] = 1
r = client.get("/readyz")
print(r.status_code, r.json())  # -> 503 {'status': 'database slow'}
print(client.get("/livez").status_code)  # -> 200
```

The pod leaves the traffic, but isn't restarted. There is a trade-off even here: if **all** pods check the same database, all become not ready together, and users get errors from the load balancer. Many teams leave shared dependencies out of readiness, and check only what is local to the pod: the pool is created, the model file is loaded.

### A Deployment for a FastAPI service

Look first at the resources, the probes and the stop behaviour:

```yaml
apiVersion: apps/v1
kind: Deployment
metadata:
  name: orders-api
spec:
  replicas: 3
  selector:
    matchLabels: { app: orders-api }
  strategy:
    rollingUpdate: { maxSurge: 1, maxUnavailable: 0 }
  template:
    metadata:
      labels: { app: orders-api }
    spec:
      terminationGracePeriodSeconds: 40
      containers:
        - name: api
          image: registry.example.com/orders-api:3f9c2d1
          args: ["uvicorn", "app.main:app", "--host", "0.0.0.0",
                 "--timeout-graceful-shutdown", "25"]
          ports: [{ containerPort: 8000 }]
          envFrom: [{ secretRef: { name: orders-api } }]
          resources:
            requests: { cpu: 500m, memory: 256Mi }
            limits: { memory: 512Mi }
          readinessProbe: { httpGet: { path: /readyz, port: 8000 } }
          livenessProbe: { httpGet: { path: /livez, port: 8000 } }
          lifecycle: { preStop: { sleep: { seconds: 5 } } }
```

- `500m` means 500 thousandths of a core, so half a core.
- `maxUnavailable: 0` never goes below three ready pods.
- There is no CPU limit here. That is a common choice: the pod may use free CPU on the node, and the request still protects its neighbours. Some companies require a limit.

### Stopping a pod without errors

When a pod is deleted, two things happen **at the same time**: the pod starts to stop, and it is removed from the list of addresses. The removal needs a moment to reach every proxy.

```mermaid
sequenceDiagram
  participant K as Kubernetes
  participant P as Proxies
  participant A as Pod
  K->>P: Remove this address
  K->>A: Run preStop, sleep 5 s
  P->>A: Late requests, still served
  K->>A: SIGTERM
  A->>A: Finish requests, close pools
  A-->>K: Exit
```

Without the sleep, Uvicorn closes its socket at once, and the late requests fail. The sleep is part of the grace period, so check the sum: 5 + 25 is 30 seconds, and the limit is 40. Uvicorn's `--timeout-lame-duck 5` gives a similar result without `preStop`.

### The autoscaler's arithmetic

```python
from math import ceil


def wanted_pods(current, value, target, low=2, high=20):
    ratio = value / target
    if abs(ratio - 1) <= 0.1:  # close enough: do nothing
        return current
    return min(high, max(low, ceil(current * ratio)))


print(wanted_pods(4, value=90, target=60))   # -> 6
print(wanted_pods(4, value=64, target=60))   # -> 4
print(wanted_pods(6, value=10, target=60))   # -> 2
print(wanted_pods(4, value=600, target=60))  # -> 20
```

The last line is the dangerous one. Always set a maximum, and calculate it from what the **database** can accept, not from the budget alone.

### One engine per Lambda environment

Module level code runs once per environment. Code in the handler runs for every event. So create the engine outside, with a pool of one, because only one event runs at a time:

```python
import os
from sqlalchemy import create_engine, text

engine = create_engine(  # runs once, during the cold start
    os.environ["DATABASE_URL_SYNC"],
    pool_size=1, max_overflow=0, pool_pre_ping=True,
)


def handler(event, context):
    with engine.connect() as conn:
        return conn.scalar(text("SELECT pg_backend_pid()"))


first = handler({"order_id": 1}, None)
second = handler({"order_id": 2}, None)
print("same connection:", first == second)  # -> same connection: True
```

`pool_pre_ping` matters here. After a long freeze the connection may be dead, and the ping replaces it before your query fails.

500 environments still mean 500 connections. Put a pooler in between (RDS Proxy, PgBouncer, or the pooler of your provider), and cap the function with **reserved concurrency**, the maximum number of its environments.

### Choosing canary users

If each request is random, one user sees the new version, then the old one, then the new one. Use a stable hash of the user id:

```python
from hashlib import sha256


def in_canary(user_id: str, percent: int, release: str) -> bool:
    digest = sha256(f"{release}:{user_id}".encode()).digest()
    return int.from_bytes(digest[:4]) % 100 < percent


users = [f"user-{n}" for n in range(10_000)]
at_5 = {u for u in users if in_canary(u, 5, "v42")}
at_25 = {u for u in users if in_canary(u, 25, "v42")}
print(4 < len(at_5) / 100 < 6)  # -> True
print(at_5 <= at_25)            # -> True
```

When 5% becomes 25%, the first users stay in. The release name in the hash means that it isn't always the same people who get the risky version. Don't use the built-in `hash()`: for strings it is different in every process.

### Thinking about cost

Compare two shapes: paying per request, and paying for time. These are list prices for Virginia in December 2026, without the load balancer or API gateway:

```python
def lambda_month(requests, seconds=0.1, gb=0.5):
    return requests * (0.20 / 1e6 + seconds * gb * 0.0000166667)


def fargate_month(tasks, vcpu=0.5, gb=1, hours=730):
    return tasks * hours * (vcpu * 0.0405 + gb * 0.00445)


for millions in (1, 10, 100):
    print(f"{millions}M requests: ${lambda_month(millions * 1e6):.0f}")
print(f"2 small tasks: ${fargate_month(2):.0f}")
```

```text
1M requests: $1
10M requests: $10
100M requests: $103
2 small tasks: $36
```

With these numbers the lines cross near 35 million requests a month, about 13 per second on average. The lesson isn't the exact number. **Rare or uneven traffic favours paying per request, and steady traffic favours paying for time.**

## Pitfalls and interview traps

> [!TRAP]
> **"Serverless scales infinitely."** The function does, up to an account limit (1,000 at once per region by default). The database behind it doesn't. Every scaling answer needs a sentence about connections.

> [!TRAP]
> **Work after the response on Cloud Run or Lambda.** With Cloud Run's default billing, CPU is given only while a request is processed. Lambda freezes the environment. A task started with `asyncio.create_task` may stop in the middle or run minutes later. Use a queue.

> [!TRAP]
> **An async engine and `asyncio.run()` in a Lambda handler.** Each `asyncio.run()` makes a new event loop, but pooled connections belong to the old one. The first call works and a warm call fails. Use a sync driver, or no pool on the client side.

> [!TRAP]
> **The `latest` tag.** You can't tell what runs, two pods can run different code, and a rollback to `latest` changes nothing. Tag images with the commit.

> [!TRAP]
> **Migrations in the container's start command.** Three pods start and three migrations run at once. Run the migration once, as a separate step or Job, before the rollout.

## Interview questions

### Q1. What does an orchestrator such as Kubernetes or ECS give you that Docker alone doesn't?

Docker runs a container on one machine. If the machine dies, the container is gone.

An orchestrator takes a wanted state, for example three copies of this image, and keeps it true on a group of machines. It chooses where each copy runs, restarts what crashes, moves work away from a broken node, gives a stable address in front of changing copies, and replaces versions gradually. It also handles settings and scaling.

The price is complexity. For one service, a managed container platform gives most of this without a cluster to run.

### Q2. Containers on Fargate or Cloud Run, or functions on Lambda: how do you choose for an API?

For a normal API with steady traffic I choose containers. The process stays warm, one process handles many requests, the connection pool works, and I run the same image on my laptop.

I choose Lambda for event work: resize an image after an upload, process a queue message, run a small nightly job. It also suits an API with very little traffic, because it costs nothing when idle.

Cloud Run is between the two. It takes a container, but can scale to zero.

Against Lambda for an API: cold starts, and one connection per environment. Against containers: paying for idle time.

### Q3. What is a cold start and how do you reduce it for a Python function?

It is the extra time when no free environment exists: the platform creates one, loads the code and runs all module level code before the handler.

First I measure, because AWS logs the init duration. In Python the imports are usually the largest part, so I look at `python -X importtime`, remove heavy packages and move rare imports into the function that needs them. In Python 3.15 I can write `lazy import`.

Then I try more memory, because it also gives more CPU. If that isn't enough I use SnapStart, or provisioned concurrency for a strict latency target.

I would also ask if it matters. In a queue consumer one extra second is invisible.

### Q4. Your Lambda API works in tests. At peak, Postgres says "too many connections". Why?

A normal function handles one event per environment. 400 concurrent requests are 400 environments, each with at least one connection. Postgres allows 100 by default.

Making the pool smaller doesn't solve it, since the minimum is one per environment. I would:

1. Today: set reserved concurrency, so that the function can't open more than the database accepts. Some callers get throttled, but the database survives.
2. Next: put a transaction-level pooler in between, such as PgBouncer or RDS Proxy. Many clients then share few connections.
3. For slow work: put a queue in front and let a limited number of consumers read it.

With RDS Proxy I also check for pinning. Session settings and some uses of prepared statements tie one client to one connection, and the benefit disappears.

### Q5. What is wrong with this code? It runs on Cloud Run with default settings.

```python
@app.post("/orders")
async def create_order(order: OrderIn, service: Orders):
    saved = await service.create(order)
    asyncio.create_task(send_receipt_email(saved))
    return saved
```

The email is started, but nobody waits for it. With default billing, Cloud Run gives CPU only while a request is processed. After the response the task may stop. It continues if another request arrives, or is lost when the instance is removed. On a busy day it works, and at night emails disappear.

There is a second bug on any platform: nothing keeps a reference to the task, so it can be garbage collected, and its errors are easy to miss.

The right fix is a queue. I save the order and a message in one transaction, and a worker sends the email with retries. Instance-based billing would keep the CPU on, but the task would still be lost if the instance stops.

### Q6. Explain liveness, readiness and startup probes.

**Liveness** asks if the process is stuck forever. A failure restarts the container. So it must be simple: does the event loop answer?

**Readiness** asks if this copy can take traffic now. A failure removes it from the Service, but it keeps running and can come back.

**Startup** protects a slow start. Until it passes, the other two don't run.

The classic mistake is one `/health` endpoint with a database query for both. A short database problem then restarts all pods, and when they come back they all open connections at once.

For readiness I'm careful too. If every pod checks the same shared dependency, one failure removes the whole service.

### Q7. What is the difference between a request and a limit?

The request is a reservation. The scheduler places the pod only on a node with that much free, and the CPU autoscaler measures use as a percentage of it.

The limit is the maximum. Above the CPU limit the container is slowed down. Above the memory limit it gets killed.

For a Python API with one worker I start from a measurement, for example 500m CPU and 256 MiB as requests. I set a memory limit with room above the peak under load. I often leave the CPU limit out, because throttling creates latency that is hard to explain: average CPU looks fine, but the slowest requests are bad.

### Q8. An HPA has a target of 60% CPU. Four pods run at 90%. What happens, and when does it not help?

It calculates 4 x 90 / 60, which is 6 pods. New pods need time: the metric must arrive, the image is pulled, the app starts and becomes ready. That is often one or two minutes, so a sudden spike is over before help arrives. For known peaks I raise the minimum in advance.

It doesn't help in these cases:

- The database is the limit. More pods make it worse.
- The service waits for something slow, so CPU stays low while requests queue. I scale on requests in progress or queue length.
- There is no CPU request, so the HPA can't calculate.
- The cluster has no free nodes. Then a cluster autoscaler must add one, which takes longer.

### Q9. How do you release on Kubernetes without failed requests?

Four things must be right.

**Start:** a readiness probe that passes only when the app can really work, and `maxUnavailable: 0`, so an old pod stops only after a new one is ready.

**Stop:** a short `preStop` sleep, because the pod is told to stop at the same moment as the proxies learn about it. Then Uvicorn finishes its requests, with a time limit below the grace period. Uvicorn must also receive the signal, so it must not hide behind a shell.

**Database:** the schema works with the old and new code together.

**Clients:** retries for safe requests, since no system is perfect.

Then I prove it. I run a steady load test during a deploy and count errors.

> [!SENIOR]
> Add what happens when the new version is bad. Kubernetes marks a rollout as failed after 10 minutes without progress, but it doesn't go back by itself. The pipeline must watch `kubectl rollout status` and run the undo.

### Q10. Rolling, blue-green or canary?

Rolling is my default. It is simple and needs almost no extra capacity. Its weakness is that a bug which passes the health check reaches everybody in a few minutes.

Blue-green runs a complete second set and switches at once. Going back takes seconds. I use it when two versions should not serve users at the same time, or for a risky platform change. It costs double for a while.

Canary sends a small part of real traffic to the new version and compares error rate and latency. It limits the damage best, but needs enough traffic to see a difference and somebody, or something, that decides. With 2 requests per second, 1% of traffic tells me nothing.

Mobile teams know this as a phased release, but a server can go back in seconds and an installed app can't.

### Q11. A pod restarts every few hours with exit code 137. How do you investigate?

137 is 128 + 9, so the process got `SIGKILL`. `kubectl describe pod` shows the reason. `OOMKilled` means memory. If it says something else, I look for failed liveness checks or a stop that took longer than the grace period.

For memory I check the number of workers in the pod first, then the graph. A slow, steady line is a leak: an unlimited cache, or a list at module level. A sudden jump is one request, such as an export that loads a whole table or a large upload read into memory.

Today I raise the limit a little if the node has room, so that users are safe. Then I find the cause with `tracemalloc` or memray in staging. For a jump I search the access log for the request before each kill.

### Q12. You join a team of four with three services. They want to move to Kubernetes. What do you say?

I ask which problem it solves. If the answer is manual deploys and one server that can fail, managed containers solve both with much less work.

Kubernetes needs continuous care: cluster upgrades several times a year, networking, certificates, permissions, monitoring, and somebody who understands it at night. In a team of four that is a large part of one person.

I would propose Cloud Run or Fargate, with images, health checks and infrastructure as code. Those skills move to Kubernetes later, and so does the image.

I would change my mind if the company already has a platform team and a shared cluster, if we need special scheduling such as GPUs, or if customers must install our product in their own environment.

> [!SENIOR]
> State the trigger for a new decision: "we look again at about ten services, or when we have a person for the platform". It shows that you chose for the present, not against a technology.

### Q13. The cloud bill doubled in three months, but traffic grew by 20%. What do you do?

I look before I cut. The bill grouped by service and by tag shows where the growth is. It is often not the compute: logs, data transfer between zones, NAT traffic, or old snapshots and environments that nobody removed.

If it is compute, I compare what is requested with what is used. Containers that reserve 2 GB and use 300 MB are common. Then I lower requests, reduce the minimum number of copies outside peak hours, and turn test environments off at night.

Only then come discounts: a savings plan for the steady part, and spot capacity for workers that can be interrupted.

To keep it that way, I add a budget alert and an owner for each service, and report cost per order. A growing bill with a falling cost per order is good news.

### Q14. How would you move a FastAPI service from one virtual machine to containers without downtime?

First I make the app ready while it is still on the machine. Uploaded files go to object storage. Sessions, caches and rate limits go to Redis. Settings come from the environment, logs go to standard output, and scheduled jobs move out of the web process.

Then I build the image and run it in staging with a load test.

For the move, I run both. The containers use the same database, and I calculate the connections for both together. I send 5% of traffic with weights in the load balancer or DNS, compare errors and latency, and increase in steps. Scheduled jobs run in only one of the two places.

The machine stays for a week or two as the way back, and is then removed on a planned date.

The risky parts are the hidden ones: a cron entry, a local folder, a firewall rule for one IP address. I list them first.

## Problem solving

### Problem 1: How far may it scale?

A service runs on Kubernetes with one worker per pod, `pool_size=5` and `max_overflow=5`. Postgres has `max_connections=200`. Keep 20 for administration and 30 for the background workers. A rolling update may add 25% extra pods. What is the highest safe `maxReplicas`? How do you go higher?

#### Solution

150 connections remain for the API. One pod can open 10. During a rollout the extra pods count too, so the pods and the 25% together must stay within 15:

```python
from math import ceil


def max_replicas(budget, per_pod, surge=0.25):
    pods = budget // per_pod
    while pods + ceil(pods * surge) > budget // per_pod:
        pods -= 1
    return pods


print(max_replicas(200 - 20 - 30, per_pod=5 + 5))  # -> 12
print(max_replicas(200 - 20 - 30, per_pod=3 + 2))  # -> 24
```

So 12, not 15. People forget the rollout, and then the release at peak time is what breaks the database. Kubernetes doesn't count pods that are still stopping, and they hold connections for some seconds. So stay a little below this number, or close the pool early at shutdown.

To go higher, measure first if a pod really needs 10 connections. With short queries, 5 is often enough, and the maximum doubles. After that, add PgBouncer in transaction mode, so that pods share server connections. Raising `max_connections` comes last, since every Postgres connection is a process that uses memory.

### Problem 2: Place four workloads

A company has no platform team. Choose where to run each of these, and give the reason in one sentence:

1. The main REST API: 50 to 300 requests per second, all day.
2. Thumbnails: 0 to 5,000 images per hour, each takes 2 seconds.
3. A monthly report that runs for 3 hours.
4. An internal admin tool with ten users.

#### Solution

| Workload | Choice | Reason |
| --- | --- | --- |
| API | Fargate or Cloud Run, at least 2 copies | Steady traffic, warm pools |
| Thumbnails | Lambda or a small worker, fed by a queue | Uneven, short, independent |
| Report | A container job (ECS task, Cloud Run job) | Longer than a Lambda call may last |
| Admin tool | Cloud Run or a PaaS, scale to zero | Idle most of the time |

Two follow-ups are likely. For thumbnails: limit how many run at the same time, and make the job idempotent, because a queue can deliver twice. For the report: save progress after each step, so that a failure in hour three doesn't start again from zero.

## Recap

- Choose by traffic shape and team size: PaaS or managed containers first, Kubernetes when many services and a platform team justify it.
- Know the platform's contract: longest request, time after `SIGTERM`, and whether CPU exists between requests.
- A cold start is environment creation plus your imports. Measure, import less, then pay for warm capacity.
- Normal Lambda functions handle one event per environment, so connections grow with concurrency. Use a pooler and a cap.
- Liveness restarts, readiness removes from traffic, startup waits. Liveness never checks the database.
- Requests reserve, limits cap. Over the CPU limit is slow, over the memory limit is killed with 137.
- The HPA multiplies pods by value over target. Its maximum comes from the database budget, with the rollout surge included.
- Rolling is the default, blue-green goes back fastest, canary limits damage but needs traffic and metrics.
- A clean stop is a short `preStop` sleep, then graceful shutdown, all inside the grace period.
- Pay per request for uneven traffic, pay for time for steady traffic, and count the hours of the people too.
