---
title: Live Coding Exercises
summary: "Nine build-it-now tasks from AI engineering rounds, from the tool loop and stream accumulator to a fallback chain and an eval runner, each with tests and what interviewers check."
level: senior
tags: [ai, live-coding, exercises, agents, evals, interview-practice]
checked: 2026-12-23
---

## Overview

In this round you build a small part of an AI product in 30 to 45 minutes. "Write the loop that lets a model call our functions." "Put these stream events together into one message." There is usually no clever algorithm. There is an unreliable partner, the model, and your code must stay calm around it.

A good picture is a receptionist who works with a new assistant. The assistant is fast and often right, but sometimes sends half a form, asks for a room that doesn't exist, or doesn't answer. The receptionist checks, asks again once, and knows when to stop.

You don't need a real model. A **fake** that returns prepared answers is faster, free and gives the same result every time. Interviewers like it, because it shows that you can test this kind of code.

| Exercise | Main skill | Time |
| --- | --- | --- |
| 1. Tool loop | Control, errors as data | 30 min |
| 2. Stream accumulator | State, incomplete input | 25 min |
| 3. Retry with feedback | Validation | 20 min |
| 4. Token rate limiter | Time, two limits | 25 min |
| 5. Concurrent map | asyncio, failures | 25 min |
| 6. Response cache | Keys, one call at a time | 25 min |
| 7. Conversation store | SQL, ownership, conflicts | 35 min |
| 8. Model fallback | Which errors count | 25 min |
| 9. Eval runner | Measuring, a gate | 35 min |

## How to run the round

```mermaid
flowchart TD
  A["Ask about limits and failures"] --> B["Write the fake model"]
  B --> C["Smallest version that works"]
  C --> D["Test the normal case"]
  D --> E["Test one failure"]
  E --> F["Add the next requirement"]
  F --> D
  F --> G["Name what is missing"]
```

1. **Ask three things.** What may go wrong with the model or the tools? What should the user see then? Is there a limit for time or money?
2. **Write the fake first.** It fixes the interface: what goes in, what comes out.
3. **Working version within ten minutes,** then one failure at a time.
4. **Return a status, not only a text.** "Stopped after five steps" is a result that the app must show.
5. **End with the list:** logging, cost, several servers, evals.

> [!TIP]
> Pass time in as `clock` and `sleep`, and the model as a plain function. Then every test below runs in milliseconds, without a key and without a network.

> [!NOTE]
> **Coming from mobile or backend:** a scripted fake is the mock API client you use in a view model test. The new part is what you put into the script: broken JSON, unknown tools and half a stream, because real models send these.

## Exercises

### Exercise 1: The tool loop

A model gets a question and a set of Python functions. It can answer, or ask for one or more functions. Write the loop. An unknown tool or an error must not end the run. After `max_steps` model calls, stop. New rule from the interviewer: some tools change data, and a person must approve those.

#### Hint

What is the return value of a tool that fails? Treat it as a normal result that the model can read.

#### Solution

```python
from collections.abc import Callable
from dataclasses import dataclass


@dataclass
class Call:
    id: str
    name: str
    args: dict


@dataclass
class Reply:
    text: str = ""
    calls: tuple[Call, ...] = ()


@dataclass
class Tool:
    run: Callable
    changes_data: bool = False


def execute(call: Call, tools: dict[str, Tool], approve) -> str:
    tool = tools.get(call.name)
    if tool is None:
        return f"error: no tool {call.name!r}. Available: {', '.join(tools)}"
    if tool.changes_data and not approve(call):
        return "error: the user said no. Don't try it again."
    try:
        return str(tool.run(**call.args))
    except (TypeError, ValueError, LookupError) as error:
        return f"error: {error}"
```

The loop itself stays short, because `execute` always returns text:

```python
def run(model, question: str, tools, approve, max_steps: int = 5):
    messages = [{"role": "user", "content": question}]
    for _ in range(max_steps):
        reply = model(messages)
        messages.append({"role": "assistant", "content": reply})
        if not reply.calls:
            return "done", reply.text, messages
        for call in reply.calls:                 # one result for every call
            messages.append({"role": "tool", "id": call.id,
                             "content": execute(call, tools, approve)})
    return "step_limit", "", messages
```

```python
stock = {"brake pads": 4}


def reserve(part: str, count: int) -> str:
    if stock[part] < count:
        raise ValueError(f"only {stock[part]} left")
    stock[part] -= count
    return "reserved"


tools = {"stock": Tool(lambda part: stock[part]), "reserve": Tool(reserve, True)}
script = iter([
    Reply(calls=(Call("a", "stock", {"part": "brake pads"}),
                 Call("b", "prices", {}))),
    Reply(calls=(Call("c", "reserve", {"part": "brake pads", "count": 9}),)),
    Reply("Only 4 brake pads are left. Shall I reserve those?"),
])
status, text, messages = run(lambda m: next(script), "Reserve 9 brake pads",
                             tools, approve=lambda call: True)
for m in messages:
    if m["role"] == "tool":
        print(m["id"], m["content"])
print(status, stock)
```

```text
a 4
b error: no tool 'prices'. Available: stock, reserve
c error: only 4 left
done {'brake pads': 4}
```

Two more cases: a model that never stops, and a person who says no.

```python
call = Call("d", "reserve", {"part": "brake pads", "count": 1})
stubborn = lambda messages: Reply(calls=(call,))
status, _, messages = run(stubborn, "?", tools, approve=lambda call: False)
print(status, len(messages), stock)      # -> step_limit 11 {'brake pads': 4}
```

**What interviewers look for**

- A limit from the first version on, not after a hint.
- Every call gets exactly one result with its id, also when it failed.
- Errors help the model: "only 4 left" is better than "invalid input".
- Approval is checked in code, not requested in the prompt.

**Follow-ups.** Check arguments with a Pydantic model before the call. Add limits for time and money. An unexpected exception such as a lost database connection should reach your logs, and the model gets a neutral text. The Building an Agent Loop from Scratch topic has the full version.

### Exercise 2: Put a stream together

A model streams small events: pieces of text, and pieces of tool calls. The arguments of a call arrive as fragments of JSON, and two calls can be mixed. Build the final message. If the stream ends early, nobody may use the calls.

#### Hint

Each fragment has an index that says to which call it belongs. When is the JSON complete enough to parse?

#### Solution

```python
import json
from collections.abc import Iterable
from dataclasses import dataclass, field


class IncompleteStream(Exception):
    def __init__(self, reason: str, text: str):
        super().__init__(reason)
        self.text = text                         # what the user already saw


@dataclass
class Message:
    text: str
    calls: list[dict] = field(default_factory=list)


def collect(events: Iterable[dict], on_text=lambda piece: None) -> Message:
    text: list[str] = []
    calls: dict[int, dict] = {}
    for event in events:
        match event:
            case {"type": "text", "text": piece}:
                text.append(piece)
                on_text(piece)
            case {"type": "call", "index": i, "id": id_, "name": name}:
                calls[i] = {"id": id_, "name": name, "parts": []}
            case {"type": "args", "index": i, "part": part}:
                calls[i]["parts"].append(part)
            case {"type": "end", "reason": "complete"}:
                return Message("".join(text), [
                    {"id": c["id"], "name": c["name"],
                     "args": json.loads("".join(c["parts"]) or "{}")}
                    for _, c in sorted(calls.items())])
            case {"type": "end", "reason": reason}:
                raise IncompleteStream(reason, "".join(text))
            case _:
                pass                             # new event types may appear
    raise IncompleteStream("connection closed", "".join(text))


events = [
    {"type": "text", "text": "Let me "}, {"type": "text", "text": "check."},
    {"type": "call", "index": 0, "id": "a", "name": "find_room"},
    {"type": "args", "index": 0, "part": '{"seats": 2'},
    {"type": "call", "index": 1, "id": "b", "name": "opening_hours"},
    {"type": "args", "index": 0, "part": '0, "day": "Mon"}'},
    {"type": "ping"},
    {"type": "end", "reason": "complete"},
]
shown = []
message = collect(events, shown.append)
print(shown)               # -> ['Let me ', 'check.']
print(message.calls[0])
# -> {'id': 'a', 'name': 'find_room', 'args': {'seats': 20, 'day': 'Mon'}}
print(message.calls[1]["args"])                  # -> {}

for broken in (events[:4], events[:4] + [{"type": "end", "reason": "max_tokens"}]):
    try:
        collect(broken)
    except IncompleteStream as error:
        print(error, "|", error.text)
# -> connection closed | Let me check.
# -> max_tokens | Let me check.
```

Look at the first call: after the first fragment, a parser that "repairs" JSON would read `seats: 2`. The real value is 20.

**What interviewers look for**

- The end of the loop is **not** success. Only the end event is.
- Parts go into a list, joined once at the end.
- Arguments are parsed when the message is complete, and not before.
- Unknown events are skipped, so a new event type doesn't break old clients.

**Follow-ups.** Real SDKs offer this as a helper, and in a project you would use it. The Streaming Responses topic shows the events of the three providers. If the arguments are broken JSON even at the end, treat it like a failed tool call. A half-finished JSON may be shown as a preview, but never act on it.

### Exercise 3: Retry with the validation error

A function `ask(messages)` returns text that should be JSON. Return a checked Pydantic object. If the check fails, tell the model what was wrong and try again, at most `attempts` times. If it never works, the caller needs to know why.

#### Hint

The model has no memory. What must the second request contain, apart from the error?

#### Solution

```python
from datetime import time
from pydantic import BaseModel, Field, ValidationError, model_validator


class Lesson(BaseModel):
    student: str = Field(min_length=1)
    start: time
    end: time

    @model_validator(mode="after")
    def end_after_start(self):
        if self.end <= self.start:
            raise ValueError("end must be after start")
        return self


class NoValidAnswer(Exception):
    def __init__(self, replies: list[str], problem: str):
        super().__init__(f"{len(replies)} attempts, last problem: {problem}")
        self.replies = replies                   # for your logs


def describe(error: ValidationError) -> str:
    lines = error.errors(include_url=False, include_input=False)
    return "; ".join(f"{'.'.join(map(str, e['loc'])) or 'all'}: {e['msg']}"
                     for e in lines)


def ask_typed[T: BaseModel](ask, prompt: str, schema: type[T],
                            attempts: int = 3) -> T:
    messages = [{"role": "user", "content": prompt}]
    replies: list[str] = []
    problem = "no attempt made"
    for _ in range(attempts):
        replies.append(ask(messages))
        try:
            return schema.model_validate_json(replies[-1])
        except ValidationError as error:
            problem = describe(error)
        messages += [
            {"role": "assistant", "content": replies[-1]},
            {"role": "user", "content": f"Not valid: {problem}. "
             "Send the corrected JSON only."}]
    raise NoValidAnswer(replies, problem)


script = iter(['{"student": "Mia", "start": "15:00", "end": "14:00"}',
               '{"student": "Mia", "start": "15:00", "end": "15:45"}'])
seen = []


def fake(messages):
    seen.append(messages[-1]["content"])
    return next(script)


print(ask_typed(fake, "Mia, 45 minutes from 3 pm", Lesson).end)
print(seen[1])
try:
    ask_typed(lambda m: "Sorry, no.", "Mia?", Lesson, attempts=2)
except NoValidAnswer as error:
    print(len(error.replies), "replies kept")
```

```text
15:45:00
Not valid: all: Value error, end must be after start. Send the corrected JSON only.
2 replies kept
```

**What interviewers look for**

- The rejected answer **and** the reason go back. An identical request often gives the same mistake.
- A small, fixed number of attempts. Each one costs money and seconds.
- You don't "repair" values silently, such as swapping the two times.
- The failure keeps the raw replies, so that someone can read them.

**Follow-ups.** With the provider's schema mode, broken JSON is rare, but a wrong value still gets through. Count how often the second attempt is needed: if it's 20%, improve the prompt or the schema. And don't combine this with a retry for network errors in one loop, because they need different waiting times.

### Exercise 4: A limiter for requests and tokens

A provider allows a number of requests **and** a number of tokens per minute. Write `take(tokens)`: it returns 0 when the call may start now, otherwise the seconds to wait. Nothing may be booked when the answer is "wait".

#### Hint

Keep the calls of the last 60 seconds, oldest first. To find the waiting time, let them expire one after the other until the new call fits.

#### Solution

```python
import time
from collections import deque


class TwoLimits:
    def __init__(self, requests: int, tokens: int, window: float = 60,
                 clock=time.monotonic):
        self.requests, self.tokens = requests, tokens
        self.window, self.clock = window, clock
        self.calls: deque[tuple[float, int]] = deque()
        self.used = 0

    def take(self, tokens: int) -> float:
        if tokens > self.tokens:
            raise ValueError(f"{tokens} tokens can never fit into {self.tokens}")
        now = self.clock()
        while self.calls and self.calls[0][0] <= now - self.window:
            self.used -= self.calls.popleft()[1]
        wait, count, used = 0.0, len(self.calls), self.used
        for started, spent in self.calls:        # let the oldest expire first
            if count < self.requests and used + tokens <= self.tokens:
                break
            wait = started + self.window - now
            count, used = count - 1, used - spent
        if wait == 0:
            self.calls.append((now, tokens))
            self.used += tokens
        return wait


now = 0.0
limiter = TwoLimits(requests=3, tokens=1_000, clock=lambda: now)
print(limiter.take(600))    # -> 0.0
now = 10
print(limiter.take(300))    # -> 0.0
now = 20
print(limiter.take(200))    # -> 40.0
print(limiter.take(800))    # -> 50
print(limiter.take(100))    # -> 0.0
print(limiter.take(1))      # -> 40.0
now = 60
print(limiter.take(200))    # -> 0.0
```

The fourth call needs 800 tokens, so two older calls must expire: 50 seconds. The sixth needs almost nothing, but by then both limits are used up: three requests and 1,000 tokens.

**What interviewers look for**

- Both limits are checked together, before anything is booked.
- A call that can never fit raises an error. Otherwise it waits forever.
- `monotonic` time and a clock that the test controls.
- You say that the number of output tokens isn't known yet. Reserve the maximum and correct it afterwards.

**Follow-ups.** With `asyncio`, wait in a loop: call `take` again after the pause, because someone else may have been faster. With several servers, the state moves to Redis and one atomic script. The version that refills steadily (a token bucket) is in the Errors, Retries, Timeouts and Rate Limits topic.

### Exercise 5: Many calls, a few at a time

Run an async function over many items, for example 5,000 texts to classify. At most `limit` run at once, each has a timeout, one failure doesn't stop the rest, and the results keep the order of the input. New rule: the input can be a huge file, so don't create a task for each line at once.

#### Hint

Start `limit` workers. All of them take the next item from the **same** iterator.

#### Solution

```python
import asyncio
from collections.abc import Awaitable, Callable, Iterable
from dataclasses import dataclass


@dataclass
class Result[R]:
    value: R | None = None
    error: Exception | None = None


async def run_many[T, R](work: Callable[[T], Awaitable[R]], items: Iterable[T],
                         limit: int, timeout: float) -> list[Result[R]]:
    results: dict[int, Result[R]] = {}
    source = enumerate(items)                    # shared by all workers

    async def worker() -> None:
        for i, item in source:
            try:
                async with asyncio.timeout(timeout):
                    results[i] = Result(value=await work(item))
            except Exception as error:           # a cancel still passes through
                results[i] = Result(error=error)

    async with asyncio.TaskGroup() as group:
        for _ in range(limit):
            group.create_task(worker())
    return [results[i] for i in range(len(results))]
```

```python
running = most = 0


async def classify(text: str) -> str:            # stands for a model call
    global running, most
    running += 1
    most = max(most, running)
    try:
        await asyncio.sleep(5 if text == "slow" else 0.001)
        if text == "bad":
            raise ValueError("model refused")
        return text.upper()
    finally:
        running -= 1


texts = ["a", "bad", "b", "slow", "c", "d"]
results = asyncio.run(run_many(classify, texts, limit=3, timeout=0.05))
print([r.value or type(r.error).__name__ for r in results])
# -> ['A', 'ValueError', 'B', 'TimeoutError', 'C', 'D']
assert most == 3 and running == 0
assert asyncio.run(run_many(classify, [], limit=3, timeout=1)) == []
```

The shared iterator is safe here. All workers live in one thread, and `next()` contains no `await`, so two workers can't get the same item.

**What interviewers look for**

- Failures are visible per item. `gather` without a plan loses the other results.
- The number of tasks depends on `limit`, not on the size of the input.
- `except Exception` and not a bare `except`, so that cancelling still works.
- You ask what happens to the failed ones. A list for a second run is a good answer.

**Follow-ups.** For very large jobs, write each result to disk or a table when it is ready, and skip finished ids after a restart. If nobody waits for the result, a provider's batch API costs about half (December 2026).

### Exercise 6: A cache that asks only once

Cache model answers for some minutes. Requests are dictionaries. New rule: when ten people ask the same new question at the same moment, the model must be called **once**. Errors must not be cached.

#### Hint

Store the running task as well, not only the finished answer. The others wait for the same task.

#### Solution

```python
import asyncio
import hashlib
import json
import time


class AnswerCache:
    def __init__(self, ttl: float, clock=time.monotonic):
        self.ttl, self.clock = ttl, clock
        self.ready: dict[str, tuple[str, float]] = {}
        self.running: dict[str, asyncio.Task] = {}

    @staticmethod
    def key(request: dict) -> str:
        text = json.dumps(request, sort_keys=True, ensure_ascii=False)
        return hashlib.sha256(text.encode()).hexdigest()

    async def get(self, request: dict, make) -> str:
        key = self.key(request)
        if (hit := self.ready.get(key)) and hit[1] > self.clock():
            return hit[0]
        if (task := self.running.get(key)) is None:
            task = asyncio.create_task(self._fill(key, request, make))
            self.running[key] = task
        return await asyncio.shield(task)        # one leaver doesn't stop it

    async def _fill(self, key: str, request: dict, make) -> str:
        try:
            answer = await make(request)
            self.ready[key] = (answer, self.clock() + self.ttl)
            return answer
        finally:
            del self.running[key]


async def main():
    now, calls = 0.0, 0
    cache = AnswerCache(ttl=300, clock=lambda: now)

    async def model(request):
        nonlocal calls
        calls += 1
        await asyncio.sleep(0.001)
        if calls == 3:
            raise RuntimeError("overloaded")
        return f"answer {calls}"

    ask = {"model": "small-1", "prompt": "Opening hours?", "user": None}
    same = dict(reversed(ask.items()))
    print(set(await asyncio.gather(*(cache.get(r, model) for r in [ask, same] * 5))))
    now = 301
    print(await cache.get(ask, model), calls)
    now = 700
    try:
        await cache.get(ask, model)
    except RuntimeError as error:
        print(error)
    print(await cache.get(ask, model))


asyncio.run(main())
```

```text
{'answer 1'}
answer 2 2
overloaded
answer 4
```

**What interviewers look for**

- The key contains everything that changes the answer: model, prompt, settings, and the user when the answer is personal. A missing user id shows one customer's data to another.
- `sort_keys`, so that the same request always gives the same key.
- An error reaches all waiting callers, and the next one tries again.
- You notice that `ready` grows forever. Add a maximum size, or use Redis.

**Follow-ups.** With four server processes, the model is called up to four times. That is often fine. If not, use a short lock in Redis. The Caching topic also explains why "similar question, same answer" is risky.

### Exercise 7: A conversation store

Store chats in SQL. A user may only see their own chats. New rule: the same chat is open on a phone and a laptop, and both send at the same time. No message may be lost or mixed in silently.

#### Hint

Let the client say how many messages it has seen. Which constraint makes two writers at the same position impossible?

#### Solution

The position is part of the primary key, so the database itself refuses the second writer. SQLite is enough for the interview, and the idea is the same in Postgres.

```python
import sqlite3

SCHEMA = """
CREATE TABLE chats (id INTEGER PRIMARY KEY, owner TEXT NOT NULL);
CREATE TABLE messages (
    chat_id INTEGER NOT NULL REFERENCES chats(id),
    position INTEGER NOT NULL,
    role TEXT NOT NULL CHECK (role IN ('user', 'assistant')),
    content TEXT NOT NULL,
    PRIMARY KEY (chat_id, position));
"""


class NotFound(Exception): ...
class Conflict(Exception): ...


class ChatStore:
    def __init__(self, db: sqlite3.Connection):
        self.db = db
        db.executescript(SCHEMA)

    def create(self, owner: str) -> int:
        with self.db:
            return self.db.execute("INSERT INTO chats (owner) VALUES (?)",
                                   (owner,)).lastrowid

    def _check(self, owner: str, chat: int) -> None:
        row = self.db.execute("SELECT 1 FROM chats WHERE id = ? AND owner = ?",
                              (chat, owner)).fetchone()
        if row is None:
            raise NotFound(chat)               # same answer for "not yours"

    def append(self, owner: str, chat: int, seen: int,
               new: list[tuple[str, str]]) -> int:
        """Add messages after position `seen`. Return the new length."""
        self._check(owner, chat)
        rows = [(chat, seen + i, *m) for i, m in enumerate(new, start=1)]
        length = self.db.execute("SELECT COUNT(*) FROM messages WHERE chat_id = ?",
                                 (chat,)).fetchone()[0]
        if length != seen:
            raise Conflict(f"{length} messages stored, you have seen {seen}")
        try:
            with self.db:                      # all rows or none
                self.db.executemany("INSERT INTO messages VALUES (?, ?, ?, ?)", rows)
        except sqlite3.IntegrityError as error:
            if error.sqlite_errorname != "SQLITE_CONSTRAINT_PRIMARYKEY":
                raise                          # a wrong role is no conflict
            raise Conflict("someone else was faster") from error
        return seen + len(rows)

    def last(self, owner: str, chat: int, count: int) -> list[tuple[str, str]]:
        self._check(owner, chat)
        rows = self.db.execute(
            "SELECT role, content FROM messages WHERE chat_id = ? "
            "ORDER BY position DESC LIMIT ?", (chat, count)).fetchall()
        return rows[::-1]


store = ChatStore(sqlite3.connect(":memory:"))
chat = store.create("ana")
print(store.append("ana", chat, 0, [("user", "Is room 4 free?"),
                                    ("assistant", "Yes, until noon.")]))   # -> 2
for owner, seen in [("ana", 0), ("ben", 2)]:
    try:
        store.append(owner, chat, seen, [("user", "Book it")])
    except (Conflict, NotFound) as error:
        print(type(error).__name__, error)
# -> Conflict 2 messages stored, you have seen 0
# -> NotFound 1
print(store.last("ana", chat, 1))            # -> [('assistant', 'Yes, until noon.')]
```

**What interviewers look for**

- Ownership is part of the query, and a foreign chat looks the same as a missing one.
- The check before the insert gives a friendly message. The primary key gives the guarantee, because another process can write between the two.
- "Newest N, then turn around", not the whole chat for each request.
- You don't keep a transaction open while the model is thinking.

**Follow-ups.** On a conflict, the client reloads and decides. Store tokens, model and status per message, because support and cost reports need them. For Postgres with SQLAlchemy, see the Messages, Roles and Conversation State topic.

### Exercise 8: Fall back to another model

You have a list of models, best first. If one fails, use the next. New rules: after three failures in a row, skip that model for 30 seconds. And not every error may lead to the next model.

#### Hint

Sort the errors into two groups. Would another model help against an overloaded server? Against a request that is too long, or a wrong API key?

#### Solution

```python
import time
from dataclasses import dataclass


class Temporary(Exception): ...                # overloaded, timeout, 5xx
class BadRequest(Exception): ...               # our own mistake


@dataclass
class Health:
    failures: int = 0
    closed_until: float = 0.0


class Fallback:
    def __init__(self, models, max_failures=3, pause=30, clock=time.monotonic):
        self.models = models                   # list of (name, function)
        self.health = {name: Health() for name, _ in models}
        self.max_failures, self.pause, self.clock = max_failures, pause, clock

    def ask(self, prompt: str) -> tuple[str, str]:
        reasons = []
        for name, call in self.models:
            health = self.health[name]
            if health.closed_until > self.clock():
                reasons.append(f"{name}: paused")
                continue
            try:
                answer = call(prompt)
            except Temporary as error:
                health.failures += 1
                if health.failures >= self.max_failures:
                    health.closed_until = self.clock() + self.pause
                reasons.append(f"{name}: {error}")
            else:
                health.failures = 0
                return name, answer
        raise Temporary("; ".join(reasons))


now, tried = 0.0, []


def main_model(prompt):
    tried.append("main")
    if prompt == "too long":
        raise BadRequest("prompt has too many tokens")
    if now < 60:
        raise Temporary("overloaded")
    return "from main"


chain = Fallback([("main", main_model), ("backup", lambda p: "from backup")],
                 clock=lambda: now)
print([chain.ask("hi")[0] for _ in range(5)], len(tried))
now = 65
print(chain.ask("hi"))
try:
    chain.ask("too long")
except BadRequest as error:
    print("not hidden:", error)
```

```text
['backup', 'backup', 'backup', 'backup', 'backup'] 3
('main', 'from main')
not hidden: prompt has too many tokens
```

Five questions, but the broken model was only tried three times. After the pause, one normal request tests it again. If it fails, the pause starts again at once, because the counter still stands at three or more.

**What interviewers look for**

- A mistake of your own isn't sent to every provider in turn.
- The result says **which** model answered. Without that, you can run on the backup for a week and nobody notices.
- The last error contains all reasons.
- You mention quality: the backup needs its own prompt test, because prompts don't move for free.

**Follow-ups.** Add one total deadline. Three models with 60 seconds each are three minutes for the user. A fallback after the stream has started needs a decision, because the user has already read half an answer.

### Exercise 9: A small eval runner

You changed a prompt. Compare the old and the new version on a list of cases. Report the rate per group, show which cases were **fixed** and which **broke**, and return whether the change may be released. The rules: no critical case may fail, and not more cases may break than are fixed.

#### Hint

A crash of the system under test isn't a wrong answer. How do you keep both apart in the report?

#### Solution

This block reuses `run_many` from Exercise 5.

```python
from collections import defaultdict


@dataclass(frozen=True)
class Case:
    id: str
    group: str
    text: str
    want: str
    critical: bool = False


async def grade_all(system, cases: list[Case]) -> dict[str, bool | None]:
    results = await run_many(lambda c: system(c.text), cases, limit=8, timeout=5)
    return {c.id: None if r.error else r.value == c.want     # None: no verdict
            for c, r in zip(cases, results, strict=True)}


async def compare(old, new, cases: list[Case]) -> tuple[bool, dict]:
    before, after = await grade_all(old, cases), await grade_all(new, cases)
    rates = defaultdict(list)
    for case in cases:
        if after[case.id] is not None:           # a crash isn't a wrong answer
            rates[case.group].append(after[case.id])
    report = {
        "rates": {g: f"{sum(v)}/{len(v)}" for g, v in rates.items()},
        "fixed": [i for i in after if after[i] is True and before[i] is False],
        "broke": [i for i in after if after[i] is False and before[i] is True],
        "no verdict": [i for i in after if None in (before[i], after[i])],
    }
    critical_ok = all(after[c.id] is True for c in cases if c.critical)
    ok = (bool(cases) and critical_ok and not report["no verdict"]
          and len(report["broke"]) <= len(report["fixed"]))
    return ok, report
```

```python
cases = [
    Case("gas", "urgent", "It smells of gas here", "emergency", critical=True),
    Case("leak", "urgent", "Water runs from the ceiling", "emergency"),
    Case("bill", "office", "My invoice is wrong", "billing"),
    Case("key", "office", "I need a second key", "service"),
]


def fake(answers: dict[str, str]):
    async def system(text: str) -> str:
        return answers[text]
    return system


right = {c.text: c.want for c in cases}
old = fake(right | {"Water runs from the ceiling": "service"})
new = fake(right | {"It smells of gas here": "service"})
ok, report = asyncio.run(compare(old, new, cases))
print(ok)
for name, value in report.items():
    print(f"{name}: {value}")
print(asyncio.run(compare(old, fake(right), cases))[0])
```

```text
False
rates: {'urgent': '1/2', 'office': '2/2'}
fixed: ['leak']
broke: ['gas']
no verdict: []
True
```

The new version has the same score as the old one, 3 of 4. But it misses a gas leak, so it is blocked. An average would have hidden that.

**What interviewers look for**

- Old and new run on the same cases and are compared case by case.
- "The call failed" and "the answer was wrong" are different results.
- Critical cases have their own rule.
- You say how weak a small set is: with four cases, one more or less proves nothing.

**Follow-ups.** Run each case several times, because answers vary. Save the raw outputs, since the next step is always to read them. The Evals in CI and Production topic turns this into a check for pull requests.

## Pitfalls and interview traps

> [!TRAP]
> **Only the happy path.** With a friendly fake, everything works. Put a failure into the script within the first 15 minutes: an unknown tool, broken JSON, a timeout. This is what the round is about.

> [!TRAP]
> **`except Exception: pass`.** It makes the demo look stable, and hides programming errors. Catch the errors you expect, and turn each one into a result that somebody can see.

> [!TRAP]
> **A framework in the first minute.** "I would use LangGraph" is an answer to another question. Build the small version, then say what a framework would add: saving state, pausing, tracing.

> [!TRAP]
> **Hoping that the prompt will do it.** "I tell the model to stop after three tries" is no limit. Limits, permissions and validation belong in code.

> [!SENIOR]
> Finish with the production list before they ask: "One process, no logging, no cost limit yet. First I'd add a trace of each model call with tokens and time, because without it I can't explain a bad answer." Then stop. A short ranked list is stronger than a long one.

## Interview questions

### Q1. You get "build an agent" and 40 minutes. How do you divide the time?

Five minutes for questions: which tools, what may go wrong, does anything change data, and is there a limit for time or cost. Then five minutes for the data types and a scripted fake model.

By minute 20 I want a loop that works for one tool call and one answer, with a step limit. From 20 to 32 I add failures one by one: an unknown tool, a tool that raises an error, a model that never stops. Each one gets a line in the test script.

The last minutes are for talking: what I left out and what I'd add first. I say the plan aloud at the start, so the interviewer can change it. If they want approvals more than error handling, I'd like to know that in minute five.

### Q2. Why do you write a fake model and not call a real one?

Speed and control. A real call takes seconds, costs money, needs a key and gives a different answer each time. In a 40 minute round, one network problem can destroy the exercise.

The bigger reason is that I can't order a failure from a real model. With a fake I decide: now comes broken JSON, now an unknown tool, now an endless loop. These cases need the tests most.

A fake doesn't tell me if the real model picks the right tool. That needs an eval with real calls. So I say clearly: "This tests my code, not the quality of the model." If they give me a key, I'd make one real call at the end to check the shape of the request.

### Q3. May you use an AI assistant in this round?

I ask before the interview, because the rules differ between companies and even between rounds of the same company. In December 2026 some rounds test you without one, and others expect it and look at how you work with it.

If it's allowed, I use it for the boring parts, and I read every line before I accept it. I explain what I check: does it have a limit, does it catch too much, does it invent a function? Accepting code that I can't explain is the fastest way to fail.

If it isn't allowed, I don't use it, also not on a second screen. My preparation is the same in both cases: I practise writing these small parts myself.

### Q4. What is wrong with this loop?

```python
def agent(question):
    messages = [{"role": "user", "content": question}]
    while True:
        reply = model(messages)
        if not reply.calls:
            return reply.text
        for call in reply.calls:
            result = TOOLS[call.name](**call.args)
            messages.append({"role": "tool", "content": str(result)})
```

I see four faults. There is **no limit**, so a confused model runs until the money is gone. The **reply isn't added** to the history, so the model sees results for calls it doesn't remember, and most APIs reject that. The result has **no call id**, so two parallel calls can't be matched. And an unknown tool or a wrong argument **raises an exception** and ends the whole run.

In review I'd add one more: any tool runs without a check of permissions. I'd fix the missing reply and the limit first, because the first breaks every run with a tool and the second costs real money.

### Q5. The interviewer says: "The model sometimes returns the wrong tool." What do you change?

First I ask how often, and for which questions. I'd collect the failing cases and look at what the model saw, because the reason is usually in the tool descriptions: two tools sound alike, or no description says when **not** to use it.

So my order is: improve names and descriptions, merge tools that overlap, show fewer tools for this kind of request, and then try a stronger model or more effort. After each change I run the same cases again.

In the code of this round I'd only add protection: check the arguments, return a helpful error, and ask for approval before anything is changed. Code can limit the damage of a wrong choice. It can't make the choice right.

### Q6. How would you change these parts for ten servers?

I look for state in memory.

| Part | On ten servers |
| --- | --- |
| Tool loop | Save each step, so another server can continue |
| Rate limiter | Redis with one atomic script |
| Response cache | Redis, a short lock only if needed |
| Fallback health | Each server may learn alone, it's cheap |
| Conversation store | Already in the database |

The accumulator and the validation have no shared state, so nothing changes. I'd also say what I would **not** share: a common circuit breaker is one more thing that can break, and it only saves a few failed calls.

### Q7. Your solution works. The interviewer asks: "Is it good?" What do they want?

They want my judgement about my own code. I name one strength, one weakness and one decision.

"The strength is that every failure becomes a status, so the app can show something useful. The weakness is that the whole history is sent each time, so a long run gets expensive. The decision was to give tool errors back to the model. I could have stopped the run, but then one wrong argument would end everything."

For AI code there is a second meaning: is the **output** good? My tests can't answer that. I'd collect 20 to 50 real cases, agree on what a good answer is, and measure. Saying this without being asked is often what they were waiting for.

### Q8. Which of these would you take from a library in a real project?

Stream handling, retries for network errors and schema parsing come with the SDKs, so I'd use them there. For the rate limiter I'd look for a tested Redis version. For evals there are tools with a user interface, which helps when other people grade answers.

The tool loop is the one I'd think about. It's about 40 lines, it's the centre of the product, and we'll change it often. I'd start with my own, or with a small framework if we need saved state and approvals from the start.

My rule: take the standard parts from a library, and own the part where our product decisions are.

## Recap

- Write the fake model first. It fixes the interface and makes failures easy to test.
- Tool loop: a step limit, one result per call, errors as text, approval in code.
- Streams: only the end event means success. Parse tool arguments when they are complete.
- Retry with feedback: send back the rejected answer and the reason, a fixed number of times.
- Limits: check requests and tokens together, and book nothing while waiting.
- Many calls: a few workers, one shared iterator, a result or an error for each item.
- Cache: everything that changes the answer belongs in the key. Let others wait for the same call.
- Chats: owner in the query, position in the primary key.
- Fallback: only for temporary errors, and always say which model answered.
- Evals: compare case by case, keep crashes apart, and give critical cases their own rule.
