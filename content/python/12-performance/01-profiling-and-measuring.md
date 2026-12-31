---
title: Profiling and Measuring
summary: "How to find where Python time and memory go: clocks, timeit, cProfile, sampling profilers, flame graphs, safe profiling in production, and benchmarks that lie."
level: advanced
tags: [python, performance, profiling, benchmarking]
checked: 2026-12-23
---

## Overview

Something is slow. The first idea about the reason is usually wrong. **Profiling** means that you measure where the time goes, before you change anything.

A **profiler** is a tool that watches a running program and tells you which functions take the time. A **benchmark** measures one piece of code to compare two versions. You use them in this order: the profiler finds the place, the benchmark proves the fix.

Interviewers ask "this endpoint is slow, what do you do?" very often. They don't want a list of tricks. They want a method:

1. Say what is slow, with a number and a goal: "p95 is 900 ms, we need 300".
2. Measure where the time goes.
3. Change the biggest thing.
4. Measure again, in the same way.

> [!NOTE]
> **Coming from Swift, Kotlin or Dart:** The Time Profiler in Instruments is a sampling profiler, and so is py-spy. Flutter DevTools shows the same kind of flame chart. The new part on a server: most of the time is often **waiting** for a database, and you profile a live process with many users.

## How it works under the hood

### Wall time and CPU time

These are two different questions:

- **Wall time**: how long did the user wait? It includes the database, the network and locks.
- **CPU time**: how long did this process really compute?

```python
import time

wall, cpu = time.perf_counter(), time.process_time()
handle_request()
print(f"wall {time.perf_counter() - wall:.2f} s")
print(f"cpu  {time.process_time() - cpu:.2f} s")
```

For a function that waits 0.3 seconds for a partner and then calculates a little, one machine showed:

```text
wall 0.34 s
cpu  0.04 s
```

This pair decides the next step. If CPU is close to wall, look at your Python code. If CPU is small, faster Python won't help: look at what you wait for.

Use `time.perf_counter()` for durations. `time.time()` is the clock on the wall. The system can move it, so a duration can even be negative.

### Two kinds of profiler

A **tracing** profiler gets a signal at every function call and return. It knows the exact number of calls. But each signal costs time, so it slows the program down.

A **sampling** profiler looks at the call stack from outside, for example 100 or 1,000 times per second, and counts what it sees. It has no exact call counts. The program hardly notices it.

| | Tracing | Sampling |
| --- | --- | --- |
| Tools | `cProfile`, `profiling.tracing` (3.15) | py-spy, `profiling.sampling` (3.15) |
| Call counts | Exact | No |
| Slows the program | Clearly, sometimes 2 times or more | Very little |
| Production | No | Yes |
| Main error | Small functions look too expensive | Rare, short functions are missed |

Python 3.15 put both into one package, `profiling`. The name `cProfile` still works.

### Why a tracing profiler can mislead you

The cost of the signal is the same for a tiny function and for a big one. So code with **many small calls** looks slower than it is. One long operation in C, such as searching a list, looks relatively cheap, because it is one call.

The example below shows a case where this gives the wrong answer.

### Reading a flame graph

A flame graph draws many samples of the call stack in one picture. This is a simplified one:

```text
+----------------------------------------------------------+
| build_report                                        100% |
+------------------------------------+---------------+-----+
| is_blocked                     60% | parse_day 30% |     |
+------------------------------------+---------------+-----+
                                     | strptime  25% |
                                     +---------------+
```

- **Width** is the share of the time. This is the only thing that matters.
- **Vertical** is the call stack: who called whom. Some tools draw it upwards.
- **Left to right is not time.** The boxes are sorted by name or by size.
- Look for a **wide box with little below it** (or above it, if the graph grows upwards). It does the work itself.

## Code examples

### The program

A nightly report adds up orders per month and skips blocked customers. It takes too long:

```python
from datetime import datetime


def load_orders(count: int) -> list[dict]:
    return [
        {"email": f"user{i}@example.com", "day": f"2026-{i % 12 + 1:02}-10", "cents": i}
        for i in range(count)
    ]


def is_blocked(email: str, blocked: list[str]) -> bool:
    return email in blocked


def parse_day(day: str) -> datetime:
    return datetime.strptime(day, "%Y-%m-%d")


def build_report(orders: list[dict], blocked: list[str]) -> dict[int, int]:
    totals: dict[int, int] = {}
    for order in orders:
        if is_blocked(order["email"], blocked):
            continue
        month = parse_day(order["day"]).month
        totals[month] = totals.get(month, 0) + order["cents"]
    return totals
```

The main part builds 60,000 orders and a list of 2,000 blocked addresses. Before you read on, guess: the date parsing or the check?

### First try: cProfile

```bash
python -m cProfile -s cumtime report.py
```

`-s` sorts the table. On one machine, without the uninteresting lines:

```text
1624831 function calls in 1.385 seconds

ncalls  tottime  cumtime  function
     1    0.054    1.349  report.py:19(build_report)
 60000    0.023    0.753  report.py:15(parse_day)
 60000    0.326    0.630  _strptime.py:516(_strptime)
 60000    0.533    0.533  report.py:11(is_blocked)
```

Two columns are important:

- `tottime`: time in the function itself, without the functions it calls.
- `cumtime`: time in the function **and** everything below it.

By `cumtime`, `parse_day` is the biggest part: 0.75 against 0.53 seconds. So we should work on the dates. Or not?

### Second try: a sampling profiler

py-spy is a separate package. It starts the program, or attaches to a running one:

```bash
py-spy record -o profile.svg -- python report.py
```

The picture is a flame graph. In numbers, the same machine gave 68 samples:

```text
is_blocked   44 samples   65%
parse_day    20 samples   29%
```

Now `is_blocked` is the biggest. Who is right? A direct measurement, **without** any profiler, decides:

```text
is_blocked for all orders    517 ms
parse_day for all orders     206 ms
```

The sampler was right. `strptime` makes many small Python calls, and cProfile charged a fee for each one.

> [!SENIOR]
> Use `cProfile` for the call **counts**. "This function ran 60,000 times for one request" is often the real finding. Take the shares of the time from a sampling profiler.

### The profiler in Python 3.15

Python 3.15 has a sampling profiler in the standard library:

```bash
python -m profiling.sampling run -l 3 report.py
```

On one machine, with some columns removed:

```text
Captured 1055 samples in 1.06 seconds

  nsamples  sample%  cumul%  function
   780/780     74.1    74.1  report.py:12(is_blocked)
   151/185     14.3    17.6  report.py:16(parse_day)
     33/36      3.1     3.4  report.py:6(load_orders)
```

`151/185` means: 151 samples were directly in this function, and 185 in it or below it. The shares differ from the py-spy result, because that program ran on Python 3.13. The conclusion is the same.

Useful options:

- `--flamegraph -o out.html` writes a flame graph.
- `--mode cpu` ignores waiting. The default, `wall`, includes it. `--mode gil` shows who holds the GIL.
- `-a` includes all threads. Without it you see only the main thread, so you miss FastAPI's plain `def` endpoints, which run in a thread pool.
- `--async-aware` rebuilds the stacks of asyncio tasks. Add `--async-mode all` to see the waiting ones too.
- `attach PID` profiles a running process. It must be the **same** Python version: 3.15 can't attach to 3.13.

### Fix it and prove it

`email in blocked` walks through the list, up to 2,000 comparisons for each order. A set finds the answer in about one step.

We need a fair comparison. This helper repeats each version and keeps the best time:

```python
import timeit
from collections.abc import Callable


def best_ms(work: Callable[[], object], repeat: int = 5) -> float:
    """The fastest of several runs: the one with the least noise."""
    return min(timeit.repeat(work, number=1, repeat=repeat)) * 1000


orders = load_orders(5_000)
blocked = [f"spam{i}@example.com" for i in range(2_000)]
blocked_set = set(blocked)

before = best_ms(lambda: build_report(orders, blocked))
after = best_ms(lambda: build_report(orders, blocked_set))

assert build_report(orders, blocked) == build_report(orders, blocked_set)
print(after < before / 2)  # -> True
```

The `assert` matters as much as the time. A fast wrong answer is easy.

With all 60,000 orders on one machine: **770 ms before, 222 ms after**. Now the date parsing is the biggest part. If 222 ms is good enough, stop here.

Why the minimum and not the average? Other programs can only make your code **slower**, never faster. So the fastest run is closest to the real cost. For the latency of a service it's different: there the slow cases are real, and you look at percentiles.

### timeit for a small piece

For one expression use the command line. It chooses the number of loops itself:

```bash
python -m timeit -s "items = list(range(2000))" "1999 in items"
python -m timeit -s "items = set(range(2000))" "1999 in items"
```

```text
50000 loops, best of 5: 8.52 usec per loop
10000000 loops, best of 5: 19.9 nsec per loop
```

`-s` is the set-up and isn't measured. These are results from one machine. Compare the relation, not the absolute numbers.

### Memory

The standard library has `tracemalloc`. It answers "how much memory did this step need at most?":

```python
import tracemalloc
from collections.abc import Callable, Iterator


def load_all(count: int) -> list[str]:
    return [f"line {i}: " + "x" * 200 for i in range(count)]


def stream(count: int) -> Iterator[str]:
    for i in range(count):
        yield f"line {i}: " + "x" * 200


def peak_mb(work: Callable[[], object]) -> float:
    tracemalloc.start()
    work()
    _, peak = tracemalloc.get_traced_memory()
    tracemalloc.stop()
    return peak / 1_000_000


print(peak_mb(lambda: sum(len(s) for s in load_all(100_000))) > 20)  # -> True
print(peak_mb(lambda: sum(len(s) for s in stream(100_000))) < 0.1)   # -> True
```

For a whole program, **memray** is better. It also sees memory from C extensions, and it draws a flame graph of the peak:

```bash
memray run -o out.bin report.py
memray flamegraph out.bin
```

Finding a leak in a service is covered in the Memory, Reference Counting and Garbage Collection topic.

### A process that hangs

A worker doesn't answer, and the CPU is at 0%. You don't need a profile. You need one look at the stacks:

```bash
py-spy dump --pid 4594
```

The interesting lines of the output:

```text
Thread 4597 (idle): "refund"
    refund (stuck.py:8)
Thread 4599 (idle): "ship"
    ship (stuck.py:14)
```

Line 8 waits for the stock lock, and line 14 waits for the orders lock. Each thread holds what the other one needs: a deadlock. No restart and no extra log line was necessary. In 3.15 the built-in command is `python -m profiling.sampling dump -a PID`. The `-a` is important: without it you see only the main thread.

### Which tool when

```mermaid
flowchart TD
  A{"What is the problem?"} -->|Slow| B{"CPU near wall time?"}
  A -->|Memory grows| M["tracemalloc or memray"]
  A -->|Hangs| D["py-spy dump"]
  B -->|yes| S["Sampling profiler"]
  B -->|no| T["Traces and query log"]
```

## Profiling in production

A test machine has other data, other traffic and other hardware. Some problems exist only in production. It can be done safely:

- **Use a sampling profiler, never cProfile.** Nothing in your code changes.
- **One process, short time.** `py-spy record --pid 4594 -d 30 -o out.svg` takes 30 seconds from one worker.
- **Know the pause.** py-spy stops the process for a moment for each sample. `--nonblocking` avoids it, with less exact stacks.
- **Permissions.** Reading another process needs root or the `SYS_PTRACE` capability. In a container it is usually off. Give it to a debug container, not to every service.
- **Protect the result.** A profile shows function names and file paths of your system. Treat it like a log file.

Bigger teams use **continuous profiling**: an agent samples every service at a low rate all the time. Then you can compare "before the release" and "after the release" without having been there.

> [!TIP]
> For a slow endpoint start with a **trace**, not with a profile. A trace shows "12 queries, 700 ms in the database" for one request. A profile of the process mixes all requests together.

## Benchmarks that lie

These are the usual reasons why a benchmark gives a wrong answer:

| Mistake | What happens |
| --- | --- |
| Data too small | A list wins against a set with 5 items |
| Unreal data | Searching always finds the first item |
| Work not done | A generator is created but never read |
| State from the last run | The second sort gets sorted data |
| Set-up inside the measurement | You measure building the data |
| One run | You measure noise |

"State from the last run" is easy to miss:

```python
import random
import timeit

data = [random.random() for _ in range(100_000)]

in_place = timeit.repeat(lambda: data.sort(), number=1, repeat=4)
print(in_place[0] > 5 * in_place[1])  # -> True
```

The first sort does the work, 15.6 ms on one machine. The next ones get a list that is already sorted and need 0.5 ms. An average of the four would describe nothing.

The biggest lie is a correct benchmark of an unimportant thing. A function that takes 2% of the request can become ten times faster, and nobody will notice. This is **Amdahl's law**: the part you don't change limits the result.

```python
def speedup(share: float, factor: float) -> float:
    """Total speed-up if `share` of the time gets `factor` times faster."""
    return 1 / ((1 - share) + share / factor)


print(f"{speedup(0.02, 10):.2f}")  # -> 1.02
print(f"{speedup(0.67, 10):.2f}")  # -> 2.52
```

## Pitfalls and interview traps

> [!TRAP]
> **Optimising before measuring.** "Strings are slow, let's use a buffer" is a guess. In an interview, say first what you would measure, even if you are quite sure.

> [!TRAP]
> **Trusting the shares in cProfile.** It adds a cost to each call, so code with many small functions looks worse than it is. Confirm with a sampler or a direct timing.

> [!TRAP]
> **A CPU profile for a waiting program.** By default py-spy leaves out idle threads. If the time is in the database, you see almost nothing. Use wall mode or `--idle`, or a trace.

> [!TRAP]
> **Profiling the wrong process.** With `gunicorn -w 4`, the first PID is the manager, which does no work. Take the PID of a worker, or use `py-spy record --subprocesses`.

> [!TRAP]
> **Measuring on your laptop with 100 rows.** A quadratic loop looks fine with 100 rows. Measure with a realistic size, and with two sizes to see how the time grows.

## Interview questions

### Q1. An endpoint is slow. What is your first step?

I ask what "slow" means: which endpoint, for whom, since when, and which number we want. The answer changes the work. "Slow since yesterday" sends me to the last release. "Slow for big customers" sends me to the data size.

Then I look at one slow request in the tracing tool. It shows how the time is divided: database, other services, own code. In most cases it's the database, for example many small queries instead of one.

Only if most of the time is in our own Python code do I use a profiler, on a realistic data set or for 30 seconds on one production worker.

I change one thing, measure in the same way, and write down both numbers. I stop when the goal is reached, because faster code is usually harder to read.

### Q2. What is the difference between wall time and CPU time?

Wall time is what a clock shows between start and end. CPU time counts only the time when the process was computing. The difference is waiting: network, disk, database, a lock.

In Python I measure them with `time.perf_counter()` and `time.process_time()`.

The relation tells me what kind of problem I have. If a request takes 800 ms and uses 780 ms of CPU, the code is the problem, and on one event loop it also blocks all other requests. If it uses 20 ms, the code is fine and I look at what it waits for.

It also decides the tool for scaling. More concurrency helps a program that waits. More processes or better algorithms help a program that computes.

### Q3. How does a sampling profiler work, and how is it different from cProfile?

`cProfile` is a tracing profiler. The interpreter calls it for every function call and return. I get exact counts and times, but the program becomes slower, and small functions look too expensive.

A sampling profiler such as py-spy is a separate process. It reads the memory of the Python process, for example 100 times a second, and writes down the current call stack. A function that appears in 40% of the samples takes about 40% of the time.

So it is statistical. It has no call counts and it can miss something short and rare. In return the program runs at nearly normal speed and needs no change, so I can use it in production.

I take cProfile on my machine when I want to know **how often** something runs, and a sampler when I want to know **where the time goes**.

### Q4. In a cProfile table, what are tottime and cumtime?

`tottime` is the time inside the function itself, without the functions it called. `cumtime` includes everything below it. `ncalls` is the number of calls.

I sort by `cumtime` to walk from the top: which part of my program is expensive? I sort by `tottime` to find the function that does the work.

A function with high `cumtime` and low `tottime` is only a manager. A high `tottime` and a very high `ncalls` often means that the function is fine, but it is called too often. Then the fix is in the caller, for example moving the call out of a loop.

The built-in functions, such as `{method 'execute' ...}`, are important too. If they are at the top, the program is waiting or working in C.

### Q5. How do you read a flame graph?

Each box is a function. The width is the share of samples where it was on the stack, so width means time. The vertical direction is the call stack.

I look for the widest boxes that have little below them. There the time is really spent. A wide box with one equally wide child is only passing the time on.

Two mistakes are common. The horizontal position isn't a time line, so left doesn't mean earlier. And the height isn't bad: a deep stack can be very cheap.

I also ask which clock was used. In a CPU flame graph a slow database query is invisible. If the picture shows a healthy program and the users wait, I need a wall-clock profile or a trace.

### Q6. What is wrong with this benchmark?

```python
import timeit

rows = list(range(3_000))

lazy = timeit.timeit(lambda: (r * 2 for r in rows), number=1_000)
eager = timeit.timeit(lambda: [r * 2 for r in rows], number=1_000)
print(lazy < eager / 10)  # -> True
```

It compares creating a generator with doing the work. The generator expression doesn't multiply anything. It only makes an object that could do it later. So it "wins" by a factor of hundreds, and the result means nothing.

For a fair comparison both must do the same job, for example `sum(r * 2 for r in rows)` against `sum([r * 2 for r in rows])`. Then the list is often slightly faster, and the generator uses less memory.

In general I check three things in a benchmark: is the result used, is the result the same, and is the input realistic?

### Q7. How do you profile async code?

First I check if the event loop is blocked, because that is the most damaging problem. asyncio's debug mode logs each step that takes longer than 100 ms. A sampling profiler shows the function that blocks. I use wall mode, because the usual blocker is a synchronous call such as `requests.get`. It waits and uses almost no CPU.

If the loop is free and requests are still slow, they are waiting. A normal profiler shows only the loop in its `select` call, because a suspended coroutine isn't on the stack. Then I use traces with a span around each `await` that matters.

Python 3.15 helps here. Its sampling profiler has `--async-aware`, which puts the chain of tasks together, and it can show waiting tasks too. Since 3.14 there is also `python -m asyncio ps PID`, which lists the tasks of a running process.

I don't use cProfile for async services. The table mixes all requests.

### Q8. Can you profile a production service without risk?

With low risk, yes. I use a sampling profiler from outside, on one worker, for 30 to 60 seconds. If I have several instances, I choose one and tell the team.

The code isn't changed and nothing is restarted. The cost is small at 100 samples per second, and I check the latency of this worker while it runs.

I prepare it before I need it. Containers normally don't allow one process to read another one, so we have a debug container with this permission, and a short guide.

What I don't do: start cProfile for all requests, or add a debug endpoint without authentication that runs a profiler. The second one is a security problem.

The best solution is continuous profiling at a low rate. Then the data from the incident already exists.

### Q9. A function takes 3% of the time and a colleague made it five times faster. What do you say?

The total gain is about 2.5%. That is Amdahl's law: the other 97% didn't change.

If the change is simple, for example a set instead of a list, I'm happy to merge it. If it makes the code harder to read or adds a C extension, I say no and explain why with the number.

There are exceptions. 3% of a service on 200 machines is real money. And this function could be called in another place where it matters more. So I ask for the reason first.

I would show the colleague the profile of the whole request. People who like performance work are valuable. They only need to work on the widest box.

### Q10. How do you stop performance from getting worse over time?

With a number that somebody looks at. In production I follow p95 and p99 per endpoint and compare each release with the one before. An alert fires on the goal that we agreed on.

In CI I test things that are stable: the number of queries per endpoint, the size of a response. "This list uses 3 queries, not 3 per row" never depends on the speed of the machine.

I am careful with time limits in CI. Shared machines vary by 20% or more, so a strict limit fails without reason. If we need it, I use a dedicated machine, many repetitions, and a generous limit.

For an important algorithm I keep a benchmark script in the repository, with the data. Whoever changes the code can run it before and after.

### Q11. After a release, CPU went from 40% to 70% with the same traffic. How do you find the reason?

First I protect the users. If we are near the limit, I roll back or add instances, and save a profile of the bad version before.

Then I compare. I take a 60-second sampling profile from one worker with the new version and one with the old version, under similar traffic. A **differential** flame graph shows which boxes became wider. Python 3.15 can draw this itself, and continuous profiling tools have it too.

If the profile shows a clear function, I look at its changes in the release. Typical reasons are a new validation step for each item, a logger that builds large texts, or a dependency update.

If all boxes grew equally, the code isn't the reason. Then I check the number of requests, the Python version, the machine type, and the number of workers.

> [!SENIOR]
> Finish the story: add the check that would have caught it. For example, CPU seconds per request as a release metric. It is independent of the traffic, so it shows such a change in minutes.

### Q12. When do you stop optimising?

When the goal is reached. That is why I need the number at the beginning.

Without a goal, performance work never ends, and every step costs more than the last one. The first fix is often one line and brings half of the time. The fifth one makes the code complicated for 2%.

I compare the cost with other solutions. If the team needs two weeks to save one server, the server is cheaper. If one request takes ten seconds, no server helps, and the algorithm must change.

And I write down why the fast version looks strange: a comment with the measurement and the date. Otherwise the next person makes it "clean" and slow again.

## Problem solving

### Problem 1: Read this profile

An export endpoint takes 4.2 seconds. This is the cProfile result, sorted by `cumtime`. It is an invented example. What is wrong, and what do you change first?

```text
ncalls  tottime  cumtime  function
     1    0.010    4.200  export.py:10(export_orders)
  2000    0.030    3.300  export.py:31(load_customer)
  2001    2.900    2.900  {method 'execute' of 'Cursor'}
  2000    0.040    0.700  export.py:45(format_row)
  6000    0.600    0.600  {built-in method strptime}
```

#### Solution

Read the call counts first. One export makes **2,001** calls of `execute`: one query for the orders and one for the customer of each order. This is the N+1 problem. It takes 2.9 of 4.2 seconds.

1. **Load the customers together.** In SQLAlchemy: `select(Order).options(selectinload(Order.customer))`. That is two queries for this size of result, or a few in batches. Most of the 3.3 seconds disappears.
2. **Then measure again.** `format_row` needs 0.7 seconds, and 0.6 of it is `strptime`, three times per row. The database driver can return real dates, so this parsing isn't necessary at all.
3. **Don't touch the rest.** `export_orders` itself needs 0.01 seconds.

Then name the limits of this table. cProfile makes Python calls look more expensive, so the 0.7 seconds are perhaps 0.4 in reality. The database part is reliable, because it is only 2,001 calls. And add a test that counts the queries, so the problem can't return.

### Problem 2: Repair a benchmark

A colleague wants to replace a list with a `deque` for a queue and shows this result: "The deque is no better, so we keep the list." Find the errors and write a better benchmark.

```python
start = time.time()
queue = [i for i in range(100)]
while queue:
    queue.pop(0)
print(time.time() - start)
```

#### Solution

There are four problems:

- 100 items are too few. `pop(0)` moves all other items one place, so the cost grows with the length.
- Building the data is measured too.
- It runs once, with a clock that isn't made for durations.
- There is only one size, so nobody sees how the time **grows**.

```python
import timeit
from collections import deque


def drain_list(size: int) -> float:
    return min(
        timeit.repeat(
            "while q: q.pop(0)", setup=f"q = list(range({size}))", number=1, repeat=5
        )
    )


def drain_deque(size: int) -> float:
    return min(
        timeit.repeat(
            "while q: q.popleft()",
            setup=f"q = deque(range({size}))",
            globals={"deque": deque},
            number=1,
            repeat=5,
        )
    )


small, big = 10_000, 80_000  # 8 times more items
print("list grows faster:", drain_list(big) / drain_list(small) > 12)
print("deque wins at 80,000:", drain_deque(big) < drain_list(big) / 10)
```

```text
list grows faster: True
deque wins at 80,000: True
```

`timeit.repeat` runs the set-up again before each repetition, so every run gets a full queue. With `number=1`, the loop never starts with an empty one.

Eight times more items should cost about eight times more. For the deque it does. For the list it is much more, because each `pop(0)` is O(n) and the whole loop is O(n²).

The honest conclusion includes the other side. If the queue never has more than 100 items, both are fine, and this decision isn't worth a discussion.

## Recap

- Say the number and the goal first. Then measure, change one thing, and measure again.
- Wall time is what the user waits. CPU time is what your code computes. Their relation tells you where to look.
- Tracing (`cProfile`) gives exact call counts but charges for each call. Sampling (py-spy, `profiling.sampling` in 3.15) gives honest shares.
- In a flame graph only the width counts. Look for a wide box with little below it.
- Production: a sampler, one worker, 30 seconds. `py-spy dump` for a process that hangs.
- `tracemalloc` for the peak of a step, memray for a whole program.
- A benchmark needs realistic data, equal results, a clean start for each run, and several runs. Take the minimum.
- Amdahl's law: improving 2% of the time gives nothing. Work on the biggest part, and stop at the goal.
