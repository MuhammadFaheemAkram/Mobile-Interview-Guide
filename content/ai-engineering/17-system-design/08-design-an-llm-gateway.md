---
title: Design an LLM Gateway for a Company
summary: "One service between 120 internal apps and several model providers: keys, budgets, limits, streaming, fallback and logs, without becoming the outage itself."
level: senior
tags: [ai, system-design, gateway, budgets, reliability, security]
checked: 2026-12-23
---

## Overview

> "We have 40 teams that call AI models. Each team has its own keys. The bill tripled, nobody knows why, and last month a key was found in a public repository. Design one gateway for all of them."

An **LLM gateway** is a service between your own apps and the model providers. Apps send their model calls to it. It checks who is calling, forwards the call with the real key, counts the tokens and passes the answer back.

It looks like a simple proxy, and the first version is one. The interview is about what happens when 120 apps depend on it:

- It's in the path of **every** AI feature. If it's down, all of them are down.
- Answers are **streams** that last seconds or minutes, not quick JSON replies.
- The cost of a call is known only **after** the call.
- It sees every prompt and holds every key. It's the most interesting target in the company.

We use the nine steps of the AI System Design Framework topic.

> [!NOTE]
> **Coming from mobile or backend:** it's an API gateway, plus a prepaid card. Authentication, rate limits and routing are the same as always. New are the long streams, a price per word, and the fact that switching to another supplier changes the *content* of the answer.

The One Interface, Several Providers topic covers adapters inside one app. Here the question is a shared service for a company.

## Step 1: Clarify and scope

| Question | Assumption here |
| --- | --- |
| Who calls it? | 120 internal apps, 40 teams |
| Which providers? | Three hosted ones, one self-hosted model |
| What hurts most today? | Unknown cost, scattered keys |
| Are there data rules? | Yes: some data may go only to certain providers |
| Must apps change their code? | As little as possible |
| Who runs it? | A platform team of four |

**Functional:** internal keys, budgets per team, limits, model names controlled by us, streaming, fallback, a cost report, an audit trail.

**Out of scope:** prompt editing, an agent framework, a chat app for employees. A gateway that also becomes a framework is hard to leave and hard to change.

## Step 2: Quality target

| Kind | Target |
| --- | --- |
| Extra delay | Under 20 ms (p95) before the first byte |
| Uptime | 99.95%, better than a single provider |
| Truthful cost | Within 1% of the provider's invoice |
| Budget | A team can't pass its limit by more than 2% |
| Transparency | The same request gives an equal result with and without the gateway |

The last line is the **quality target** of this design. The gateway doesn't write answers. Its quality means that it changes nothing by accident: no lost field, no cut stream, no missing stop reason.

## Step 3: Estimates

The prices are round examples: $0.50 per million input tokens and $2.50 per million output tokens, as an average over all models.

```python
calls, tokens_in, tokens_out = 3_000_000, 2_500, 300        # per day, per call
peak = calls / 86_400 * 4                                    # 4 x the average
print(f"average {calls / 86_400:.0f}/s, peak {peak:.0f}/s")
print(f"open streams at peak: {peak * 6:.0f}")                # 6 s per call
print(f"tokens per minute at peak: {peak * 60 * (tokens_in + tokens_out) / 1e6:.0f}M")

per_call = tokens_in / 1e6 * 0.50 + tokens_out / 1e6 * 2.50
print(f"spend: ${calls * per_call:,.0f} a day, ${calls * per_call * 30:,.0f} a month")
print(f"usage rows: {calls * 300 / 1e9:.1f} GB a day")
print(f"full texts: {calls * (tokens_in + tokens_out) * 4 / 1e9:.0f} GB a day")

one, ours = 0.995, 0.9995                                     # uptimes
print(f"one provider behind us: {one * ours:.2%}")
print(f"two independent providers behind us: {(1 - (1 - one) ** 2) * ours:.2%}")
```

```text
average 35/s, peak 139/s
open streams at peak: 833
tokens per minute at peak: 23M
spend: $6,000 a day, $180,000 a month
usage rows: 0.9 GB a day
full texts: 34 GB a day
one provider behind us: 99.45%
two independent providers behind us: 99.95%
```

What follows from these numbers:

1. **Requests per second are low, open streams are high.** The service mostly waits. Async Python handles this with a few processes on each of three machines.
2. **The provider's token limit is the scarce resource,** not our CPU. Sharing it fairly is part of the design.
3. **Storing all texts is almost 40 times more data than the usage rows,** and it's the dangerous part. So texts aren't stored by default.
4. **A gateway makes uptime worse,** unless it brings a second provider with it. That is the strongest argument for fallback.

## Step 4: Shape and architecture

```mermaid
flowchart TD
  A["120 apps"] --> G["Gateway: 3 or more copies"]
  G --> P["Model providers"]
  G <--> R["Redis: budgets, limits"]
  G --> Q["Usage events"]
  Q --> D["Postgres: usage, teams, aliases"]
  D -->|config, refreshed| G
```

One call, step by step:

1. Check the key, the data rules and the **alias**, which is our own name for a model.
2. Reserve money and tokens.
3. Choose a healthy target from the alias.
4. Send the call with the real key, and pass every piece on as it arrives.
5. Read the token counts at the end, correct the reservation, and send a usage event.

**The hot path needs only memory and one or two Redis calls.** Postgres is behind a queue. If it's down for ten minutes, calls continue and the events wait.

## Step 5: API and data model

### API

#### Two doors

**Door 1: pass-through.** The gateway offers each provider's own API under its own address. The app keeps the official SDK and changes only the address and the key:

```python
from anthropic import Anthropic
from openai import OpenAI

GATEWAY = "https://llm.example.internal"
chat = OpenAI(base_url=f"{GATEWAY}/openai/v1", api_key="gw_team7_...")
docs = Anthropic(base_url=f"{GATEWAY}/anthropic", api_key="gw_team7_...")

reply = chat.responses.create(model="support-small", input="Hello")
```

**Door 2: neutral.** `POST /v1/chat` with a small common format for text and structured output. Only here can the gateway switch between providers, because it knows how to translate.

| | Pass-through | Neutral |
| --- | --- | --- |
| New provider features | Work on day one | Must be added |
| Caching, thinking, tools | Complete | Common parts only |
| Fallback | Same provider, other model | Any provider |
| Work for the platform team | Small | Grows all the time |

Most calls take door 1. A gateway that forces everything through one common format is always some months behind the providers. Teams then go around it.

#### Names that we own

`support-small` isn't a real model. It's an **alias**: a name that points to a model, its settings and its backup. When a provider retires a model, one entry changes and not 120 apps.

But an alias must not change silently, since a new model answers differently. The alias has an owner and versions. More on that in the evals part.

### Data model

```python
import hashlib, os, secrets
from datetime import datetime
from decimal import Decimal
from sqlalchemy import ForeignKey, Numeric, create_engine, func, select
from sqlalchemy.dialects.postgresql import ARRAY, JSONB, TEXT, insert
from sqlalchemy.orm import DeclarativeBase, Mapped, mapped_column, sessionmaker

class Base(DeclarativeBase):
    type_annotation_map = {dict: JSONB, list[str]: ARRAY(TEXT),
                           Decimal: Numeric(14, 6)}

class Team(Base):
    __tablename__ = "teams"
    id: Mapped[int] = mapped_column(primary_key=True)
    name: Mapped[str] = mapped_column(unique=True)
    monthly_budget: Mapped[Decimal]
    contact: Mapped[str]                      # who gets the alert

class VirtualKey(Base):
    __tablename__ = "virtual_keys"
    id: Mapped[int] = mapped_column(primary_key=True)
    team_id: Mapped[int] = mapped_column(ForeignKey("teams.id"))
    app: Mapped[str]
    key_hash: Mapped[str] = mapped_column(unique=True)
    aliases: Mapped[list[str]]                # what this app may call
    data_class: Mapped[str]                   # public, internal, personal
    revoked_at: Mapped[datetime | None]
```

```python
class AliasVersion(Base):
    __tablename__ = "alias_versions"
    alias: Mapped[str] = mapped_column(primary_key=True)
    version: Mapped[int] = mapped_column(primary_key=True)
    targets: Mapped[list] = mapped_column(JSONB)   # models and settings, in order
    live: Mapped[bool] = mapped_column(default=False)
    approved_by: Mapped[str | None]

class Usage(Base):
    __tablename__ = "usage"
    request_id: Mapped[str] = mapped_column(primary_key=True)
    team_id: Mapped[int] = mapped_column(index=True)
    app: Mapped[str]
    alias: Mapped[str]
    model: Mapped[str]                        # what really answered
    input_tokens: Mapped[int]
    cached_tokens: Mapped[int]
    output_tokens: Mapped[int]
    cost: Mapped[Decimal]
    stop_reason: Mapped[str]
    created_at: Mapped[datetime] = mapped_column(server_default=func.now())

engine = create_engine(os.environ["DATABASE_URL_SYNC"])
Session = sessionmaker(engine)
Base.metadata.drop_all(engine)
Base.metadata.create_all(engine)
```

- A **virtual key** is our own key for one app. The real provider keys live in a secret store, and no app ever sees them.
- Only a hash of the key is saved. The key is long and random, so a plain fast hash is fine here. For passwords it wouldn't be.
- `Usage` has no prompt and no answer, on purpose.
- `request_id` as the primary key makes writing twice harmless.

```python
def create_key(s, team_id: int, app: str, aliases: list[str], data_class: str) -> str:
    key = "gw_" + secrets.token_urlsafe(32)
    s.add(VirtualKey(team_id=team_id, app=app, aliases=aliases, data_class=data_class,
                     key_hash=hashlib.sha256(key.encode()).hexdigest()))
    return key                                # shown once, never again

def authenticate(s, key: str, alias: str) -> VirtualKey:
    digest = hashlib.sha256(key.encode()).hexdigest()
    found = s.scalar(select(VirtualKey).where(
        VirtualKey.key_hash == digest, VirtualKey.revoked_at.is_(None)))
    if found is None:
        raise PermissionError("401 unknown key")
    if alias not in found.aliases:
        raise PermissionError(f"403 {found.app} may not use {alias}")
    return found

with Session.begin() as s:
    s.add(Team(id=7, name="Travel desk", monthly_budget=Decimal(500),
               contact="#travel-desk"))
    s.flush()
    key = create_key(s, 7, "itinerary-bot", ["support-small"], "personal")
with Session() as s:
    print(authenticate(s, key, "support-small").app)
    for args in ((key, "big-writer"), ("gw_guess", "support-small")):
        try:
            authenticate(s, *args)
        except PermissionError as e:
            print(e)
```

```text
itinerary-bot
403 itinerary-bot may not use big-writer
401 unknown key
```

In production each gateway process keeps these rows in memory and refreshes them every 30 seconds. So a revoked key stops working within half a minute. If Postgres doesn't answer, the process goes on with the rows it has.

## Step 6: Deep dives

### Deep dive 1: a budget that holds

#### Why counting afterwards fails

Suppose a team has $1 left, and 200 large calls of 15 cents each arrive at once. Each checks "is there money left?", sees yes, and starts. Together they cost $30. You need the same pattern as a hotel deposit: **reserve the highest possible cost first, correct it at the end.**

The highest cost is known before the call: input tokens (estimated) times their price, plus the output limit times its price. This is one more reason to ask every app for an output limit.

A Redis script runs as one unit, so two calls can't both take the last dollar. Amounts are whole **micro-dollars** (millionths), to avoid rounding errors:

```python
import os
import redis

r = redis.Redis.from_url(os.environ["REDIS_URL"], decode_responses=True)

RESERVE = r.register_script("""
redis.call('ZREMRANGEBYSCORE', KEYS[2], 0, ARGV[4])
local held = 0
for _, m in ipairs(redis.call('ZRANGE', KEYS[2], 0, -1)) do
  held = held + tonumber(string.match(m, ':(%d+)$'))
end
local spent = tonumber(redis.call('GET', KEYS[1]) or '0')
if spent + held + tonumber(ARGV[2]) > tonumber(ARGV[3]) then return 0 end
redis.call('ZADD', KEYS[2], ARGV[5], ARGV[1] .. ':' .. ARGV[2])
return 1
""")

SETTLE = r.register_script("""
if not redis.call('SET', KEYS[3], 1, 'NX', 'EX', 86400) then return 0 end
redis.call('ZREM', KEYS[2], ARGV[1] .. ':' .. ARGV[2])
redis.call('INCRBY', KEYS[1], ARGV[3])
return 1
""")
```

The open reservations sit in a sorted set with an end time. If a gateway process dies in the middle of a call, its reservation simply runs out, and no money stays blocked forever.

```python
class Budget:
    def __init__(self, team: int, month: str, limit: int):
        self.limit, base = limit, f"budget:{{{team}}}:{month}"
        self.base, self.keys = base, [f"{base}:spent", f"{base}:held"]

    def reserve(self, request_id: str, worst: int, now: int, ttl: int = 900) -> bool:
        return bool(RESERVE(self.keys, [request_id, worst, self.limit, now, now + ttl]))

    def settle(self, request_id: str, worst: int, actual: int) -> bool:
        keys = [*self.keys, f"{self.base}:done:{request_id}"]
        return bool(SETTLE(keys, [request_id, worst, actual]))

for old in r.scan_iter("budget:{7}:*"):
    r.delete(old)
b = Budget(7, "2026-12", limit=10_000)               # one cent left
print([b.reserve(f"r{i}", 4_000, now=100) for i in range(3)])
print(b.settle("r0", 4_000, actual=1_200), b.settle("r0", 4_000, actual=1_200))
print(b.reserve("r3", 4_000, now=101))
print("r1 died, one hour later:", b.reserve("r4", 8_000, now=3_700))
```

```text
[True, True, False]
True False
True
r1 died, one hour later: True
```

Read it line by line. Two calls fit, the third doesn't. The first call ends cheaper than feared, and settling it twice counts once. That frees enough room for the next call. After an hour, the lost reservations are gone.

**Redis is the fast copy, the usage table is the truth.** A job compares both every few minutes and once a day against the provider's cost report.

#### What a team sees at the limit

A hard stop at 100% on a Friday evening makes enemies. So: a message to the team at 50% and 80%, a choice per app at 100% (stop, or continue with a cheaper alias), and a button for the platform team that raises the limit for 24 hours.

The error must be clear, so nobody retries it:

```json
{
  "error": {
    "code": "team_budget_exhausted",
    "message": "Travel desk used its $500 for December.",
    "retryable": false
  }
}
```

The popular SDKs retry a 429 by themselves. Use another status for this case (402 fits), or send the header `x-should-retry: false`, which the OpenAI and Claude SDKs respect.

### Deep dive 2: streams and fallback

#### Switch only before the first word

When a provider fails before it has sent anything, the gateway can try the next one, and the app notices only a small delay. After the first word has reached the user, it's too late. A second model would start a different sentence.

```python
import asyncio
from collections.abc import AsyncIterator, Callable

class ProviderDown(Exception): ...

Send = Callable[[str], AsyncIterator[str]]

async def relay(targets: list[str], send: Send, log: list[str],
                first_byte_s: float = 0.05) -> AsyncIterator[str]:
    for target in targets:
        stream = send(target)
        try:
            async with asyncio.timeout(first_byte_s):
                first = await anext(stream)
        except (ProviderDown, TimeoutError, StopAsyncIteration) as e:
            log.append(f"{target}: {type(e).__name__}, next")
            continue
        log.append(f"{target}: streaming")
        yield first
        try:
            async for piece in stream:
                yield piece
        except ProviderDown:
            log.append(f"{target}: broke in the middle")
            yield "[error: answer incomplete]"
        return
    yield "[error: no model available]"
```

A scripted fake plays the providers:

```python
async def fake(target: str) -> AsyncIterator[str]:
    if target == "down":
        raise ProviderDown
    if target == "slow":
        await asyncio.sleep(1)
    yield "The train "
    if target == "breaks":
        raise ProviderDown
    yield "leaves at nine."

async def show(targets: list[str]) -> None:
    log: list[str] = []
    print([piece async for piece in relay(targets, fake, log)])
    print("  " + "\n  ".join(log))

for targets in (["down", "slow", "good"], ["breaks", "good"]):
    asyncio.run(show(targets))
```

```text
['The train ', 'leaves at nine.']
  down: ProviderDown, next
  slow: TimeoutError, next
  good: streaming
['The train ', '[error: answer incomplete]']
  breaks: streaming
  breaks: broke in the middle
```

The error in the middle is a visible event, not a silent end. Otherwise the app saves half an answer as a complete one.

Three details for the real version:

- **Large reasoning models may think for minutes** before the first text. The first-byte limit belongs to the alias, not to the gateway.
- **If the app disconnects, cancel the provider call.** Otherwise you pay for text that nobody reads. Then settle with the tokens produced so far. The short code above needs `contextlib.aclosing` around each stream for this.
- **Turn off response buffering** in every proxy on the way, and allow long idle times. The Deploying AI Services topic has the settings.

#### Skip what is broken

When a provider has been failing for a minute, new calls shouldn't wait for its timeout. A **circuit breaker** remembers recent failures and skips the target for a while:

```python
from collections import deque

class Breaker:
    def __init__(self, window: int = 10, max_bad: int = 5, pause_s: float = 30):
        self.results: deque[bool] = deque(maxlen=window)
        self.max_bad, self.pause_s, self.open_until = max_bad, pause_s, 0.0

    def allows(self, now: float) -> bool:
        return now >= self.open_until

    def record(self, ok: bool, now: float) -> None:
        self.results.append(ok)
        if self.results.count(False) >= self.max_bad:
            self.open_until = now + self.pause_s
            self.results.clear()

breaker = Breaker()
for second in range(5):
    breaker.record(ok=False, now=second)
print(breaker.allows(now=5), breaker.allows(now=40))
```

```text
False True
```

Only provider problems count as failures: timeouts, overload, 5xx. A 400 comes from the app. If you count it, one app with a bug switches off a provider for everybody.

After the pause, let only a few test calls through, not the whole crowd at once.

#### Who retries?

The app's SDK retries twice, the gateway tries again, and the gateway's own SDK too. Three layers with three attempts each make 27 calls during an outage. Decide on **one** layer. Here it's the gateway: it knows the health of all targets. It sends `x-should-retry: false` after its own attempts.

#### Sharing the provider's limit

All apps share one token limit per minute at the provider. A nightly job can eat it and slow down the customer chat.

| Class | Example | When the limit gets tight |
| --- | --- | --- |
| Interactive | Customer chat | Always goes first |
| Normal | Internal tools | Slowed down at 80% use |
| Bulk | Nightly summaries | Paused at 60%, continues later |

Each key has a class and a guaranteed share. Bulk work also gets a push towards the providers' batch APIs, which cost half.

### Deep dive 3: data rules and logs

#### Where may this text go?

Each alias target has a list of data classes that it's approved for. The key says what kind of data the app handles. A small function compares them, and it's applied to **fallback targets too**:

```python
LEVEL = {"public": 0, "internal": 1, "personal": 2}
TARGETS = {
    "hosted-a": {"max": "personal", "region": "eu"},
    "hosted-b": {"max": "internal", "region": "us"},
    "own-gpu": {"max": "personal", "region": "eu"},
}

def allowed(targets: list[str], data_class: str, region: str | None) -> list[str]:
    return [t for t in targets
            if LEVEL[TARGETS[t]["max"]] >= LEVEL[data_class]
            and region in (None, TARGETS[t]["region"])]

print(allowed(["hosted-a", "hosted-b", "own-gpu"], "personal", "eu"))
print(allowed(["hosted-b"], "personal", None))
```

```text
['hosted-a', 'own-gpu']
[]
```

The second result is empty, so the call fails with a clear message. That is correct. A fallback that quietly sends patient data to a provider without a contract is worse than an outage.

#### What to log

| Data | Default | Why |
| --- | --- | --- |
| Tokens, cost, model, times, stop reason | Always | Cost and health |
| Prompt and answer text | Off | Personal data, secrets |
| Text for debugging | Per app, 7 days, own storage | Someone decided and signed |
| Who changed a budget or alias | Always, long | Audit |

"Can we just keep everything for later?" is the question to be ready for. A central copy of all prompts holds contracts, health questions and pasted passwords from the whole company. Its value for debugging is real, so let each team store its own traces under its own rules.

#### Caching

Keep it modest. Provider-side prompt caching works through door 1 without help, as long as the gateway doesn't change the start of the prompt.

A cache for complete answers is optional per alias. Its key contains the team, the alias version and the exact request. Without the team in the key, one department can read the answers of another.

## Step 7: Evals

The gateway's own quality is checked by **conformance tests**. They send the same request directly and through the gateway to a recorded provider, and compare: text, tool calls, stop reason, token counts, errors, stream order. They run for each provider and SDK version, on every change.

The quality of the *answers* belongs to the teams. The gateway offers a process:

1. Each alias owner registers a test set and a passing score.
2. A new alias version (another model, another setting) starts as "not live".
3. The gateway runs the test set and shows the difference in quality, price and speed.
4. The owner approves. Then 5% of the calls go to the new version, later all.
5. **A backup target must pass the same test.** Otherwise it isn't a backup.

Small teams have no test set at first. Then the rule is: no automatic fallback to another provider. They get a clear error, and that is honest.

## Step 8: Failures, safety and privacy

| Failure | Behaviour |
| --- | --- |
| One provider down | Breaker opens, tested backup answers |
| All targets down | Fast, clear error. Apps show their own fallback |
| Redis down | See below |
| Postgres down | Config from memory, usage events wait in the queue |
| Wrong config pushed | Schema check, then one copy first, then all |
| One app in an endless loop | Limit per key, alert to its team |

**Redis down: open or closed?** If you block, a cache outage stops all AI features. If you allow, budgets have a hole. I choose open, with a small limit in each process's memory and an alert. Ten minutes without exact budgets cost little compared with 120 broken apps. For keys with a hard contract limit, closed is right. The point is that someone decided it before the night it happens.

> [!WARNING]
> Test the total failure of the gateway itself. Important apps need a plan for that day, for example a sealed direct key that they can switch on. If nobody has practised it, it doesn't exist.

### Safety

**Security basics:** private network only, admin access with single sign-on, provider keys from a secret store, and separate provider projects per environment. Revoking one virtual key takes a minute and disturbs one app.

## Step 9: Operate, roll out, wrap up

**Watch:** added delay (total minus provider time), errors per provider and per app, open breakers, share of fallback answers, token use against the provider limit, the difference between our cost and the invoice, and calls without an output limit.

**Rollout:**

1. **Report first.** Import the provider invoices and tag them by key. Teams see their cost before any rule exists.
2. **One friendly team** moves to pass-through. It changes an address and a key.
3. **New apps** start on the gateway. Old ones move, the biggest spenders first.
4. **Budgets as warnings** for one month, then as limits.
5. **Old direct keys are deleted,** with a date that was announced early.

### Build or buy?

| Option | Good | Weak |
| --- | --- | --- |
| Open source proxy (such as LiteLLM) | Works this week, many providers | You run and patch it |
| Hosted gateway | No operations | One more company sees the prompts |
| Cloud platform with many models | Contracts and access rules exist | Its models and regions only |
| Your own | Exactly your rules, small | Yours forever |

With four people and 120 apps, I'd start with an existing proxy and build only the missing parts around it. The self-made code in this topic shows how the parts work, and what to check when you buy.

The year 2026 also showed the risk. In March, two versions of the LiteLLM package on PyPI were malicious and stole credentials. In the same year, attackers used a database injection bug in its key check within 36 hours after it became public. Neither makes the product a bad choice. Both show what a gateway needs: pinned versions with hashes, no public address, and patches in hours and not in weeks.

> [!SENIOR]
> The hard part is not technical. If the gateway is slower, stricter or older than calling the provider directly, teams will avoid it. Make it the *easier* way: a key in two minutes, a cost page that team leads really use, and new provider features on day one. Then block the direct way.

## Pitfalls and interview traps

> [!TRAP]
> **One common format for everything.** It looks elegant, and then caching, thinking data and new tools get lost in translation. Offer pass-through first, and a neutral door only for simple calls.

> [!TRAP]
> **Checking the budget only after the call.** Parallel calls and long agent runs jump over the limit together. Reserve the worst case first, then correct it.

> [!TRAP]
> **Silent fallback.** The answer comes from another model, and nobody can explain the drop in quality. Return the real model in a header, store it in the usage row, and show the share on a dashboard.

> [!TRAP]
> **Buffering the answer to count tokens.** The user waits for the whole text. Pass each piece on at once, and read the counts from the final event.

## Interview questions

### Q1. What does an LLM gateway do that a normal API gateway doesn't?

Authentication, routing and limits per second are the same. Three things are different.

It counts tokens and money, not only requests. One call can cost a thousand times more than another, and the price is known only at the end. So it needs reservations and corrections.

It handles long streams. A normal gateway expects an answer in milliseconds. Here a connection stays open for seconds or minutes, with rules for the first byte, for disconnects and for errors in the middle.

And its fallback changes the content. Sending a web request to another server gives the same answer. Another model gives a different one, so a backup must be tested for each use case.

### Q2. Is a gateway worth it for a small company with two apps?

Usually no. Two apps with one provider need a separate key per app, a spending cap at the provider, and one module in the code that logs tokens and cost. That takes a day.

A gateway starts to pay off when several teams share budgets, when keys are spread over many places, when data rules must be enforced centrally, or when several apps need the same tested fallback.

I'd prepare for it cheaply: read the base address and the model name from configuration, and keep all SDK calls in one module. Then moving behind a gateway later is a configuration change.

As a freelancer I'd say this openly. A service that needs updates and monitoring is a bad gift for a client without a technical team.

### Q3. How do you enforce a budget when the cost is known only afterwards?

I reserve the worst case. Before the call I estimate the input tokens, add the output limit, multiply by the prices, and try to reserve that amount. The check and the reservation are one atomic step in Redis, so parallel calls can't all take the last dollar.

At the end I replace the reservation with the real cost from the usage data. Reservations have an end time, so a crashed process blocks nothing forever, and settling is safe to repeat.

The weakness is that worst cases are pessimistic. An app with a huge output limit gets blocked early although it writes short answers. I use that as a teaching moment: set realistic limits. For trusted internal teams I can also reserve a typical cost, such as the p95 of that app.

### Q4. A provider starts to fail. Walk me through what happens.

The first calls hit a timeout or a 5xx before the first byte. For them, the gateway tries the next target of the alias, so the user waits a little longer.

After five failures in a short window, the breaker for that provider opens. New calls skip it at once. After 30 seconds a few test calls check whether it's back.

Streams that were already running are lost. I send an error event, and the app decides whether to ask again. I never continue a half answer with another model.

Then I watch the backup's rate limit, because it suddenly gets double traffic. Interactive apps go first and bulk jobs pause. Apps without a tested backup get a clear error. All answers from the backup are marked, so that later analysis isn't confused.

### Q5. What is wrong with this handler?

```python
@app.post("/v1/chat")
async def chat(request: Request):
    body = await request.json()
    log.info("prompt=%s", body)
    for url in PROVIDERS:
        try:
            async with httpx.AsyncClient(timeout=30) as client:
                r = await client.post(url, json=body, headers=KEYS[url])
            return r.json()
        except Exception:
            continue
    return {"text": "Sorry, please try again."}
```

There's no check of who is calling, so there's no budget and no limit. It logs every full prompt, with personal data and secrets, in the normal log.

It waits for the complete answer, so streaming is lost. The 30 seconds may be too short for a reasoning model, and then it pays for the call twice.

It sends the same body to different providers, although their formats differ. An HTTP 400 or 429 doesn't raise in `httpx`, so error bodies are returned with status 200. The last line does the same with a friendly text that the app will save as an answer.

It also opens a new connection for each call. I'd use one shared client, clear error types, streaming, and fallback only for provider failures.

### Q6. How do you keep the gateway from becoming a single point of failure?

By giving it little to depend on. The copies are stateless and run in at least two zones behind a load balancer. Keys and aliases are cached in memory, so Postgres can be away for a while. Usage events go to a queue.

For Redis I decide in advance: if it's down, calls continue with a rough local limit.

Changes are the most common cause of outages, so configuration is validated and goes to one copy first. Deploys let running streams finish.

Then I give the most critical apps an emergency path: a direct provider key in the secret store that they can switch to, tested twice a year.

And I say honestly that uptime multiplies. Without provider fallback, a gateway always lowers it a little.

### Q7. How would you let teams use new provider features quickly?

With pass-through routes. The gateway checks the key, the model alias and the budget, but it forwards the body unchanged, including fields that it doesn't know. The team uses the provider's official SDK with another base address. A new parameter works on the day it's released.

What the gateway must understand is small: the model name on the way in, and the usage numbers and stop reason on the way out. I keep that part strict and tested.

The neutral route is only for simple text calls that want fallback between providers.

There's one risk. A new feature can have a new kind of cost, for example a fee per web search. So unknown usage fields raise an alert, and the daily comparison with the invoice finds what we missed.

### Q8. Security asks: "Can we see every prompt that employees send?" What do you answer?

Technically yes. Whether we should is a legal and human question, so I'd bring in legal, data protection and, where it exists, the works council.

I'd first ask what they want to find. For leaked passwords and customer lists, an automatic check on the way out can block or mask them, without anyone reading texts. For unusual use, the metadata is enough: who, how much, when, which app.

A central archive of all prompts is a risk itself. It becomes the most valuable thing to steal, and it holds private matters, because people type private matters.

My proposal: metadata always, automatic secret detection, and text storage only for named apps, for a short time, with an access log. An investigation gets its own approved process.

### Q9. The invoice is 12% higher than your own numbers. What do you check?

I'd split the difference by provider, model and day, because one number hides the reason.

The usual suspects: calls that go around the gateway with old keys, so I compare the list of active keys at the provider. Cancelled streams, where we recorded nothing but the provider counted tokens. Retries inside an SDK that we don't see. Cache writes or thinking tokens that our price table ignores. Fees for tools such as web search. And a price that changed while our table didn't.

I'd fix the biggest one first and add a daily comparison with an alert at 1%, which is our target.

Until then, I tell the teams that the numbers are 12% too low. A cost report that people don't believe is worthless, and hiding the gap makes that worse.

### Q10. How do you roll out a new model behind an alias that 15 apps use?

Not as a silent switch. Fifteen apps means fifteen different uses, and an average improvement can still break three of them.

I create a new version of the alias next to the old one. For each app with a test set, the gateway runs it on both versions and shows the difference in quality, cost and speed. The owners approve for their app.

Then 5% of the traffic moves, per app, with the version stored in each usage row. Going back is one switch.

Apps without a test set stay on the old version until the provider's end date. I offer help to build 30 cases from real calls. If a provider forces the date, I say it early, with the list of affected apps and what will change for each.

### Q11. How do you handle a team whose agent loops and burns $4,000 in a night?

The design should stop it much earlier: a limit per key and minute, a daily limit inside the monthly budget, and an alert when an app spends ten times its normal amount in an hour.

If it still happened, I first stop that key and not the whole team, and tell the owner. Then I look at the usage rows: one conversation with growing input tokens is the classic sign of an agent loop.

The fix belongs in their app: a step limit and a cost limit per task. In the gateway I add an optional field, a task id, so that it can enforce a maximum per task for all agents.

I'd write it up without blame. The lesson "a monthly budget doesn't protect a single night" is useful for all 40 teams.

### Q12. Would you route automatically to the cheapest model that is good enough?

I'd be careful. "Good enough" depends on the task, and the gateway sees only the text. A central router that guesses the difficulty makes invisible decisions that no team can explain.

What works better is routing with information from the app. The team defines two aliases, a cheap and a strong one, and its own code decides, because it knows that this is a legal summary and not a greeting. The gateway supplies the numbers: cost and test results for both.

If a team wants automatic routing, I'd make it part of the alias, tested with their examples, and with the chosen model visible.

I'd also check the side effect: switching models inside one conversation loses the prompt cache, which can cost more than the cheaper model saves.

## Recap

- A gateway gives central keys, budgets, limits, routing and a cost report. In exchange it sits in the path of every AI feature.
- Offer pass-through with the provider's own SDK, and a neutral format only for simple calls.
- Aliases hide model names. They have an owner, versions and a test before each change.
- Reserve the worst case, then settle the real cost. Do both atomically and make them safe to repeat.
- Switch providers only before the first byte, and only to a backup that passed the same test.
- One layer retries, and it isn't the app and the gateway together.
- Data rules also apply to fallback targets. An error is better than a wrong destination.
- Log numbers always and texts almost never.
- Keep Postgres out of the hot path, and decide beforehand what happens when Redis is down.
- Patch quickly and pin versions: this service holds every key.
