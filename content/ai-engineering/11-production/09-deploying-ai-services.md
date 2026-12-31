---
title: Deploying AI Services
summary: "What changes when each request waits ten seconds for a model: concurrency maths, timeouts in the right order, long streams behind Nginx, clean shutdowns, health checks, scaling signals and a pipeline with an eval gate."
level: senior
tags: [ai, deployment, docker, nginx, ci-cd, scaling]
checked: 2026-12-23
---

## Overview

A normal API request takes perhaps 50 milliseconds. A request to an AI service takes 5 to 60 seconds, and for nearly all of that time your server does nothing. It waits for a model on someone else's computers.

Think of a repair shop with one person at the counter. If every customer takes one minute, one person is enough. If each customer must wait 20 minutes for a part, the counter isn't the problem. The problem is how many people fit into the waiting room, and what you tell the next one at the door.

The tools stay the same: Docker, Uvicorn, Nginx, systemd, GitHub Actions. The Python track explains them in its delivery topics. This topic is about what is **different** for AI services:

- many requests are open at the same time, but the processor is idle
- default timeouts are wrong, some far too short and some far too long
- a deployment can cut hundreds of answers in the middle
- a new instance doesn't help if the provider's limit is the bottleneck

Interviewers ask these questions to see whether you have run such a service, or only started one on a laptop.

## How it works under the hood

### Count open requests, not requests per second

One small formula explains most of the sizing. **Little's law**: open requests = arrivals per second x seconds per request.

| Service | Arrivals | Duration | Open at once |
| --- | --- | --- | --- |
| Normal API | 20 per second | 0.05 s | 1 |
| Chat with a model | 20 per second | 12 s | 240 |

With async code, 240 waiting requests are easy for one process, because a waiting request needs a little memory and no processor. With blocking code, each one occupies a thread, and the thread pool is full after a few dozen.

### How many workers?

The old rule "two workers per core plus one" was made for work that keeps the processor or a thread busy. An async service that waits for a model needs far fewer: **one worker per core is a good start**, and on a small server one or two in total.

Each worker is a full copy of the program. A FastAPI process with one provider SDK took about 90 to 125 MB in a quick measurement for this topic, before any traffic. Eight workers would eat a small server without making a single answer faster.

Two things change the picture. Heavy local work, such as reading large PDFs or running an embedding model yourself, blocks the event loop and belongs in a separate worker process. And limits kept in memory count **per process**, so with several workers a shared limit needs Redis.

### Timeouts: the inner one must give up first

A request passes several layers, and each has its own patience. If an outer layer gives up first, the inner work continues, costs money, and nobody reads the answer.

```mermaid
flowchart LR
  A["App: 100 s"] --> B["Nginx: 90 s silent"]
  B --> C["FastAPI: 75 s total"]
  C --> D["SDK: 30 s silent, 1 retry"]
  D --> E["Model provider"]
```

Compare this with the defaults. Nginx closes after **60 seconds** without a byte from your app. The OpenAI and Claude SDKs wait up to **10 minutes** and retry twice, so one call can hang for about half an hour. Both defaults are wrong for a chat.

Two kinds of timeout are mixed here, so name them clearly:

- **Silence** (read timeout): longest pause between two pieces of data. It restarts with each piece. Good for streams.
- **Total** (deadline): the whole request. You must build it in your own code, for example with `asyncio.timeout`.

While a model thinks, a stream can be silent for a long time. Send a small comment line every 15 seconds, and no layer in between gets nervous.

### Shutting down with open streams

At each deployment, the old process gets a signal (SIGTERM) and should finish its open requests. A normal API needs a second. Here, somebody is in the middle of a 40-second answer.

So the grace period must be longer than your longest normal request, and all layers must agree. A common trap: `docker stop` waits only **10 seconds** by default and then kills the process, whatever Uvicorn was promised.

If work takes minutes, don't hold it in a request at all. Put it into a queue, as in the Background Jobs and Batch Processing topic. Then a deployment interrupts nobody.

### Health checks that don't lie

- **Live:** "Is the process stuck?" It answers without touching anything else. If it fails, restart.
- **Ready:** "Can this instance take requests?" Database reachable, not shutting down.

Don't call the model provider in either check. It costs money, it is slow, and when the provider has a problem, **all** instances report "not ready" at the same time. Then your whole service disappears, including the parts that would still work: login, history, the message "the assistant is busy". Watch the provider with a metric and an alert.

### What tells you to scale?

The processor sits at 5% while users wait, so scaling by CPU does nothing. Better signals are **open requests per instance**, queue length, and time to the first token.

Before you add instances, find the real limit. If the provider allows 1 million tokens per minute and you use all of them, more instances only produce more 429 errors. Then you need a higher limit, shorter prompts, a queue or a second provider.

> [!NOTE]
> **Coming from mobile or backend:** a phone app has one user and many background tasks. An AI service is the same picture on a server: one event loop, hundreds of waiting tasks. As on the main thread of an app, one blocking call freezes everybody.

## Code examples

### Waiting is cheap, blocking isn't

100 fake model calls of 0.2 seconds, once with async waiting and once with a blocking sleep in the event loop:

```python
import asyncio, time

async def good_call(): await asyncio.sleep(0.2)
async def bad_call(): time.sleep(0.2)          # blocks the whole loop

async def measure(call, n: int) -> float:
    start = time.perf_counter()
    await asyncio.gather(*(call() for _ in range(n)))
    return time.perf_counter() - start

print(asyncio.run(measure(good_call, 100)) < 0.5)  # -> True
print(asyncio.run(measure(bad_call, 10)) > 1.9)    # -> True
```

A hundred good calls finish together. Ten bad ones need two seconds, and during this time even the health check gets no answer. The usual mistake is `OpenAI()` inside an `async def` endpoint, where `AsyncOpenAI()` is needed.

### Don't hold a database connection while the model thinks

This is the fault that brings many AI services down. A pool has perhaps five or ten connections. If each request keeps one for 12 seconds, the eleventh user waits for nothing.

```python
import asyncio, os, time
from sqlalchemy import text
from sqlalchemy.ext.asyncio import create_async_engine

async def model(): await asyncio.sleep(0.3)

async def holds(engine):
    async with engine.connect() as db:
        await db.execute(text("select 'history'"))
        await model()                          # connection does nothing
        await db.execute(text("select 'save'"))

async def releases(engine):
    async with engine.connect() as db:
        await db.execute(text("select 'history'"))
    await model()                              # connection is back in the pool
    async with engine.connect() as db:
        await db.execute(text("select 'save'"))

async def main():
    engine = create_async_engine(
        os.environ["DATABASE_URL"], pool_size=2, max_overflow=0)
    seconds = []
    for handler in (releases, holds):
        start = time.perf_counter()
        await asyncio.gather(*(handler(engine) for _ in range(8)))
        seconds.append(time.perf_counter() - start)
    print("holding is at least twice as slow:", seconds[1] > 2 * seconds[0])
    await engine.dispose()

asyncio.run(main())
```

```text
holding is at least twice as slow: True
```

Eight requests share two connections. Holding them makes four rounds of 0.3 seconds, and releasing them makes one. In FastAPI, a session from `Depends` usually lives until the response is finished. For a streamed answer that means the whole stream. So open short sessions yourself around the model call.

### A door with a limit

An open door is dangerous: when the provider gets slow, requests pile up until memory is gone. Set a maximum, and answer the rest at once with a clear message.

```python
import asyncio
from contextlib import asynccontextmanager
from fastapi import Depends, FastAPI, HTTPException

MAX_OPEN = 3

@asynccontextmanager
async def lifespan(app: FastAPI):
    app.state.ready = True       # create ONE SDK client here, reuse it everywhere
    yield
    app.state.ready = False      # and close it here, after the last request

app = FastAPI(lifespan=lifespan)
app.state.open = 0

async def seat():
    if app.state.open >= MAX_OPEN:
        raise HTTPException(503, "assistant busy", headers={"Retry-After": "5"})
    app.state.open += 1
    try:
        yield
    finally:
        app.state.open -= 1

@app.post("/ask", dependencies=[Depends(seat)])
async def ask(question: str):
    try:
        async with asyncio.timeout(75):        # the total time
            await asyncio.sleep(0.1)           # the model call would be here
    except TimeoutError:
        raise HTTPException(504, "the answer took too long")
    return {"answer": f"You asked: {question}"}

@app.get("/live")
async def live(): return {"ok": True}

@app.get("/ready")
async def ready():               # a real one also tries the database
    if not app.state.ready:
        raise HTTPException(503, "not started")
    return {"open": app.state.open}
```

Five questions arrive at once, and the health check still answers:

```python
import httpx

async def main():
    transport = httpx.ASGITransport(app=app)
    async with lifespan(app), httpx.AsyncClient(
            transport=transport, base_url="http://test") as http:
        asks = [http.post("/ask", params={"question": str(i)}) for i in range(5)]
        *answers, health = await asyncio.gather(*asks, http.get("/live"))
        print(sorted(r.status_code for r in answers), health.status_code)
        print((await http.get("/ready")).json())

asyncio.run(main())
```

```text
[200, 200, 200, 503, 503] 200
{'open': 0}
```

`app.state.open` is also the number you export as a metric. It is the best scaling signal you have. During shutdown, Uvicorn accepts no new connections, so `/ready` fails without extra code.

### Nginx for long answers

```nginx
location /assistant/ {
    proxy_pass http://127.0.0.1:8000/;
    proxy_http_version 1.1;
    proxy_set_header Connection "";
    proxy_set_header Host $host;
    proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;

    proxy_buffering off;        # send each piece on at once
    proxy_read_timeout 90s;     # longest silence, not total time
    client_max_body_size 10m;   # photos and PDFs, with a limit
}
```

Set this only for the AI routes. Your normal API should keep its short timeouts and its buffering, which protects it from slow clients.

### The process and the container

The Dockerfile is the same as for any Python service. The interesting part is the last line and the time to stop:

```dockerfile
CMD ["uvicorn", "assistant.main:app", "--host", "0.0.0.0", "--port", "8000", \
     "--workers", "1", "--timeout-graceful-shutdown", "80"]
```

```yaml
services:
  api:
    image: ghcr.io/example/assistant:${GIT_SHA}
    env_file: /etc/assistant/api.env     # keys live here, never in the image
    stop_grace_period: 90s               # longer than Uvicorn's 80 s
    mem_limit: 500m
    ports: ["127.0.0.1:8000:8000"]
    restart: unless-stopped
  worker:
    image: ghcr.io/example/assistant:${GIT_SHA}
    command: ["python", "-m", "assistant.worker"]
    env_file: /etc/assistant/worker.env
    stop_grace_period: 90s
    restart: unless-stopped
```

The order is again from the inside out: longest request 75, Uvicorn 80, Docker 90. In Kubernetes the last value is called `terminationGracePeriodSeconds`, and under systemd it is `TimeoutStopSec`.

### The SDK client

```python
import openai

client = openai.AsyncOpenAI(
    timeout=openai.Timeout(30, connect=5),   # 30 s of silence, not in total
    max_retries=1,
)
```

The 30 seconds fit streamed calls. Without streaming, the whole answer is one silence, so allow more there.

Create the client once per process. A new client per request opens a new encrypted connection each time and slowly leaks memory if nobody closes it. Claude's SDK takes the same two arguments.

### A pipeline with an eval gate

This runs on the main branch, after the checks from the pull request. The jobs form a chain, so a red eval stops the deployment.

```yaml
name: deploy
on:
  push:
    branches: [main]
permissions: { contents: read, packages: write }
concurrency: { group: deploy, cancel-in-progress: false }
jobs:
  test:
    runs-on: ubuntu-26.04
    timeout-minutes: 10
    steps:
      - uses: actions/checkout@v7
      - uses: astral-sh/setup-uv@v10.4.2
      - run: uv sync --locked
      - run: uv run pytest            # fake model, no key
  evals:
    needs: test
    runs-on: ubuntu-26.04
    timeout-minutes: 15
    environment: evals                # holds its own key with a low limit
    steps:
      - uses: actions/checkout@v7
      - uses: astral-sh/setup-uv@v10.4.2
      - run: uv sync --locked
      - run: uv run python -m evals.run --set fast --max-usd 0.50 --out new.json
        env: { OPENAI_API_KEY: "${{ secrets.EVALS_OPENAI_API_KEY }}" }
      - run: uv run python -m evals.gate evals/baseline.json new.json
```

```yaml
  release:
    needs: evals
    runs-on: ubuntu-26.04
    timeout-minutes: 20
    environment: production
    steps:
      - uses: actions/checkout@v7
      - run: ./scripts/build_and_push.sh "$GITHUB_SHA"
        env: { GITHUB_TOKEN: "${{ github.token }}" }
      - run: ./scripts/deploy.sh "$GITHUB_SHA"
        env: { DEPLOY_KEY: "${{ secrets.DEPLOY_KEY }}" }
      - run: ./scripts/smoke.sh https://api.example.com "$GITHUB_SHA"
```

The smoke test asks one real question through the public address and checks three things: the version is right, the first piece arrives within some seconds, and the pieces come one by one and not as one block.

What if the provider is down, and you need to release an urgent fix? The eval run is then "incomplete" and not "failed". Allow a manual release for this case, with a name and a reason in the log.

## A small server for a solo developer

For a first client, one small server is usually enough. A sensible setup:

| Part | Choice | Reason |
| --- | --- | --- |
| Server | 2 GB of memory, one or two cores | The model runs elsewhere |
| API | One Uvicorn process | Hundreds of waiting requests are fine |
| Worker | One process with a queue in Postgres or Redis | Long jobs survive a deployment |
| Database | Managed Postgres | Backups are not your night job |
| Front | Nginx with a certificate | Limits, buffering off for streams |
| Secrets | A file readable only by the service user | Simple, and not in the image |
| Watching | Error tracking, an uptime check, a spending alert | A bill can be the incident |

The spending alert is the unusual line. A normal bug makes a service slow. A bug in an AI service, such as a retry loop, can cost real money in one night. Set a hard limit at the provider too.

**Serverless** functions are an option when traffic is rare. Check three things first: the longest allowed duration, support for streaming, and the price, because many platforms charge for the seconds in which you only wait.

## Pitfalls and interview traps

> [!TRAP]
> **Adding workers because users wait.** The processor is idle. More processes use more memory and hit the provider's limit sooner.

> [!TRAP]
> **Keeping the default timeouts.** 60 seconds in Nginx cuts a thinking model. 10 minutes and two retries in the SDK keep a dead request alive for half an hour.

> [!TRAP]
> **A readiness check that calls the model.** One provider problem then switches off your whole service, and each check costs money.

> [!TRAP]
> **Testing the stream on the laptop only.** Without Nginx and the load balancer, everything streams. Test with `curl -N` through the public address.

> [!TRAP]
> **A grace period of 10 seconds.** Each deployment then cuts running answers, and the logs show it as "client disconnected".

## Interview questions

### Q1. How is deploying an AI service different from deploying a normal API?

The requests are long and mostly waiting. That changes the numbers. I plan with open requests and not with requests per second. I set timeouts at each layer, because the defaults are wrong for answers that take 30 seconds. I give deployments more time to finish, and I turn off buffering where I stream.

The bottleneck is usually outside: the provider's rate limits and my database connections, not the processor.

And the pipeline is different, because a change in a prompt can break the product without breaking a test. So there is an eval gate before the release, and the model configuration can be rolled back without a deployment.

### Q2. How many Uvicorn workers would you run?

I start with the kind of work. If the service is fully async and mostly waits for a model, one worker per core is a good start, and on a small server one worker is fine. One event loop can hold hundreds of waiting requests.

More workers cost memory, about 100 MB each before any data, and each one has its own database pool. Four workers with ten connections are 40 connections at the database.

If there is heavy work in Python, like reading PDFs, I move it to a separate worker process, so it can't block the chat. Then I measure: open requests, delay of the event loop, memory. I only add processes when the processor is really busy.

### Q3. Explain your timeouts for a chat request.

From the inside out, each layer a little more patient. The SDK stops after 30 seconds of silence and retries once. My endpoint has a total limit of 75 seconds. Nginx allows 90 seconds of silence, and the app waits 100.

This way, the layer that knows the most gives up first and can send a useful error. If the phone gave up first, the server would continue and I would pay for an answer that nobody sees.

I also cancel the model call when the client disconnects, and I send a comment line every 15 seconds, so that a thinking model isn't mistaken for a dead connection.

### Q4. Your streaming works locally, but in production the whole text appears at once. Why?

Something between the server and the client collects the response. The first suspect is Nginx, which buffers by default. I set `proxy_buffering off` for this route, or send the header `X-Accel-Buffering: no`. Then I check compression, a CDN, and the load balancer.

To find the place, I run `curl -N` step by step: directly against the app on the server, then through Nginx, then through the public address. The first step where the text arrives as one block shows the guilty layer.

Then I add this to the smoke test, because someone will change the Nginx file one day. The client can also be the cause, if it reads the whole body before showing it.

### Q5. What is wrong with this endpoint?

```python
@app.post("/ask")
async def ask(question: str, db: AsyncSession = Depends(get_db)):
    history = await load_history(db)
    client = OpenAI()
    response = client.responses.create(
        model="gpt-6-luna", input=history + [{"role": "user", "content": question}])
    await save(db, question, response.output_text)
    return {"answer": response.output_text}
```

The worst fault is the blocking client in an async function. While the model answers, the event loop stands still, and all other users wait, including the health check. It must be `AsyncOpenAI` with `await`.

The database session stays open during the whole model call. With ten connections in the pool, the eleventh user waits. I would load the history, close the session, call the model, and open a new session to save.

A new client per request wastes a connection setup. There is no timeout, no output limit, no check of the response status, and no limit on open requests. And if `save` fails, the user gets an error for an answer that I have already paid for.

### Q6. How do you deploy without cutting running answers?

The old process must finish what it started. It gets SIGTERM, accepts nothing new, and has time to complete. Uvicorn's graceful timeout is a bit longer than my longest request, and Docker or systemd wait a bit longer than that. The 10 seconds of `docker stop` are too short.

New requests go to the new process. On one server I start the new version on a second port, wait until it is ready, switch Nginx and then stop the old one.

Work that takes minutes runs in a queue worker that saves its progress. And the client should cope with a broken stream anyway: it shows the partial text and loads the finished message from the server.

### Q7. What do you check in health endpoints of an AI service?

Two endpoints. "Live" returns OK without any dependency and only proves that the event loop runs. If it fails, the platform restarts the process. "Ready" checks what this instance needs, usually the database, and turns negative during shutdown.

The model provider is in neither of them. If it has an outage, restarting my service doesn't help, and taking all instances out makes it worse. Instead I have metrics for provider errors and time to the first token, an alert, and a fallback or a friendly message in the product.

Once every few minutes, a separate small check can ask a real question. That is monitoring, and it wakes a person, not the restart mechanism.

### Q8. On which signal do you scale automatically?

On open requests per instance, or on queue length for workers. CPU stays low while users wait, so it is useless here. If an instance is comfortable with 200 open requests, I scale at about 120, because starting takes time.

Before that I calculate the real limit. Tokens per minute at the provider, connections at the database and my budget are shared by all instances. If one of them is the limit, more instances make it worse.

So I set a maximum number of instances that fits these limits. Above it, users get a place in a queue or an honest "busy", with a time to retry.

> [!SENIOR]
> Give the numbers: 20 requests per second with 4,000 tokens each are 4.8 million tokens per minute. Many accounts don't have that limit. The conversation with the provider must start weeks before the launch, not on the day.

### Q9. How do you handle API keys and other secrets?

They exist only on the server, never in the app, the image or the repository. The process reads them from the environment or a secret store. Each environment has its own key: development, evals and production, each with its own spending limit.

This helps in three ways. A leaked test key can't spend the production budget. I can see costs per environment. And I can replace one key without touching the others. During a change I accept both the old and the new one for a short time.

I also keep keys out of logs and error reports. In CI, only the job that needs a key gets it, and jobs that run third-party tools get none. If a key leaks, I revoke it first and investigate afterwards.

### Q10. The provider becomes three times slower. What happens to your service, and what should happen?

By Little's law, three times the duration means three times the open requests at the same traffic. Without limits, memory grows, the database pool runs empty if sessions stay open, users press the button again, and the service dies, although only the provider was slow.

What should happen: the number of open requests hits my maximum, and new ones quickly get "busy, please try again". Total timeouts end the hopeless ones. Retries are limited to one, so I don't add load to a sick system. If the error or delay stays high, a circuit breaker switches to a second model or a simpler answer.

The rest of the app must keep working. I test this with a fake provider that sleeps for 40 seconds, before reality does it.

### Q11. Should an eval gate be able to block an urgent fix?

By default yes, for changes to prompts, models, tools or retrieval, because these are the changes it can judge. For a fix in the login code, the evals say nothing, so the pipeline can skip them by path.

For real emergencies there must be a manual way with a name and a reason in the log, and the evals run afterwards. If the provider itself is down, evals can't run at all, and my fix may be exactly the switch to another provider.

I watch how often the manual way is used. Once a quarter is normal. Every week means the gate is slow or unreliable, and I repair the gate.

> [!SENIOR]
> A gate without an emergency exit gets removed after the first bad night. Design the exit yourself, make it visible, and count how often it is used.

### Q12. A client with 200 users asks whether they need Kubernetes for their assistant. What do you say?

No. 200 users produce perhaps ten open requests at the busiest moment, and one async process handles that easily. I'd offer one small server or a simple container platform, a managed Postgres, a queue worker, backups and alerts. They can understand it, and another developer can take it over.

I name the points where this changes: a need for no downtime when one machine fails, several teams, or models that run on their own hardware.

I also explain where the money goes. The server costs little compared with my time and maybe with the tokens. A complicated platform would cost more each month in attention than it saves. If they grow, the container moves to a larger platform without changes in the code.

> [!SENIOR]
> Clients often ask about Kubernetes to ask something else: "Will it break when we grow?" Answer that question, with the first limit you expect and what you would do then.

## Problem solving

### Problem 1: Size the service

A school app expects 3,000 students between 18:00 and 20:00. Each asks 6 questions. The peak is three times the average. An answer takes 10 seconds, and a request uses 2,500 tokens in total. Calculate the open requests and the tokens per minute at the peak. Is one server enough?

#### Solution

```python
questions = 3000 * 6
average = questions / (2 * 3600)      # per second
peak = average * 3
print(f"peak: {peak:.1f} per second")
print(f"open requests: {peak * 10:.0f}")
print(f"tokens per minute: {peak * 60 * 2500:,.0f}")
```

```text
peak: 7.5 per second
open requests: 75
tokens per minute: 1,125,000
```

75 open requests are no problem for one async process. The database isn't either, if sessions are short. Two instances are still useful, but for safety during a deployment or a crash, not for power.

The interesting number is the last one. More than a million tokens per minute is above the limit of many small accounts. So:

1. Check the limit of the account today, and ask for more or split between models.
2. Set the maximum of open requests to about 150 per instance, and test with a fake provider.
3. Shorten the prompt. If 1,000 of the 2,500 tokens are old history, a summary saves a large part.
4. Plan the message for the moment when the limit is reached: "Many students are asking right now. Your question is number 12."

### Problem 2: Review this configuration

Find at least five problems.

```yaml
services:
  api:
    image: example/assistant:latest
    command: gunicorn main:app -w 9 -k uvicorn.workers.UvicornWorker -t 30
    environment:
      OPENAI_API_KEY: "sk-live-example"
    ports: ["8000:8000"]
    healthcheck:
      test: ["CMD", "python", "-c", "import main; main.ask_model('ping')"]
      interval: 10s
```

#### Solution

1. **`latest`**: you don't know what is running, and you can't roll back. Use the commit hash.
2. **Nine workers**: about 1 GB of memory before the first user, and nine database pools, for work that is mostly waiting. Start with one or two.
3. **The key is in the file**, and so in the repository. Move it to an env file or a secret store, and replace the key, because it counts as leaked.
4. **The health check calls the model** 8,640 times a day. It costs money, and a provider problem marks the container as unhealthy. Use a simple HTTP call to `/live`.
5. **No `stop_grace_period`**: after 10 seconds all running answers are cut.
6. **Port 8000 is open to the world**, past Nginx with its certificate and limits. Bind it to `127.0.0.1`.
7. **No memory limit and no restart rule**, so one leak can take the whole server down, and a crash stays a crash.

Order of repair: the key first, then the health check, because both cost money right now. Then the port, the grace period and the rest.

## Recap

- Requests wait, they don't compute. Plan with open requests: arrivals per second x duration.
- Few async workers are enough. Heavy local work goes into a separate process.
- Inner timeouts end before outer ones. Know the difference between silence and total time.
- Never hold a database connection while the model answers.
- Limit open requests and answer "busy" quickly, so a slow provider can't take you down.
- Graceful shutdown must be longer than the longest request, at every layer.
- Health checks never call the model. Alerts and fallbacks handle provider problems.
- Scale on open requests or queue length, and check the provider's limit first.
- The pipeline is tests, evals, build, deploy, smoke test, with a logged emergency exit.
- For most first clients, one small server, a managed database and a spending alert are enough.
