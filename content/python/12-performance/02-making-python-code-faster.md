---
title: Making Python Code Faster
summary: "The order in which to attack slow Python: do less work, choose a better structure, use built-ins, then move the hot loop to native code, with measured before and after examples."
level: advanced
tags: [python, performance, optimisation, caching, native-extensions]
checked: 2026-12-23
---

## Overview

Making code faster means doing less work, or doing the same work in a cheaper place. In Python the "cheaper place" is usually C or Rust code that somebody has already written: a built-in function, a library, or the database.

Interviewers ask about this for a reason. Many candidates answer "I'd use Cython" or "I'd rewrite it in Go". A stronger answer has an **order**: measure, remove work, fix the algorithm, use built-ins, and only then change the language.

This topic starts after the measurement. How to find the slow part is covered in the Profiling and Measuring topic.

> [!NOTE]
> **Coming from Swift, Kotlin or Dart:** an optimising compiler removes much of your small waste: it inlines functions and moves constant work out of loops. CPython does almost none of this. If you write the work inside the loop, Python does it every time. On the other side, one call to a built-in can replace a million interpreted steps.

## How it works under the hood

### The order of attack

```mermaid
flowchart TD
  A["Measure: is this code the problem?"] --> B["Remove work: skip, batch, cache"]
  B --> C["Better algorithm or structure"]
  C --> D["Built-ins and C-backed libraries"]
  D --> E["Native code for one hot function"]
  E --> F["More processes or another service"]
```

Each step down costs more to build and maintain. The first three are cheap and can give 10 to 100 times. Go down only when the step above is not enough, and measure after each change.

### What one step costs

You can't guess well without a feeling for the sizes. These are times on one machine with Python 3.13. They include the small cost of the measuring loop, about 10 ns.

```text
add two local integers              19 ns
read d["a"] from a dict             16 ns
call an empty function              20 ns
build a dict with 3 keys            74 ns
create a dataclass, 3 fields        78 ns
create a Pydantic model, 3 fields  710 ns
datetime.fromisoformat              81 ns
datetime.strptime                3,700 ns
```

Two lessons:

- Single operations are cheap. They matter only when you repeat them a very large number of times.
- Some calls that look alike are not. Here `strptime` costs about 45 times more than `fromisoformat`, because it interprets a format string.

For scale: one query to a database on the same network often takes around a millisecond. That is 1,000,000 ns. One avoided query pays for a lot of Python.

### Why built-ins win

A `for` loop in Python runs several bytecode instructions per item. A built-in such as `sum`, `max` or `sorted` runs its loop in C and only touches your items.

One million integers, on one machine:

```text
for loop with +=                 20.8 ms
sum(n for n in numbers)          18.1 ms
sum(numbers)                      3.4 ms

for loop that tracks the max     24.0 ms
max(numbers)                      7.3 ms
```

The middle line is the interesting one. `sum` is in C, but the generator still runs Python for each item, so little is gained. **The gain comes from leaving the interpreter for the whole loop, not from the name of the function.**

A list comprehension is only a little faster than a loop with `append`. Choose it because it reads better.

### Amdahl's law: the limit of any optimisation

If a part takes a fraction `p` of the time and you make it `s` times faster, the whole becomes:

```text
speed-up = 1 / ((1 - p) + p / s)
```

A function that takes 30% of a request, made **infinitely** fast, gives 1 / 0.7 = 1.43 times. A function that takes 90%, made 10 times faster, gives 5.3 times. So the size of the part matters more than how clever the change is.

### Memory is speed too

Large objects cost time to create, and they push other data out of the CPU's cache. A class with `__slots__` has a fixed set of attributes and no per-instance dictionary.

Bytes per record with three fields, on one machine, without the values themselves:

```text
dict                184
normal class         96
tuple                64
class with slots     56
```

Slots change speed very little. They are worth it when you hold **many** objects at once, such as a million rows in memory. For a few hundred, ignore them.

### The options for native code

| Option | Good for | Price |
| --- | --- | --- |
| Existing library (NumPy, orjson, pydantic-core) | Most cases | A dependency |
| Numba (`@njit`) | Numeric loops over arrays | Compile time at first call, only part of Python |
| Cython | Loops, wrapping C libraries | A build step, its own dialect |
| Rust with PyO3 and maturin | Parsers, safety, threads | A second language in the team |
| C through `ctypes` or `cffi` | Calling an existing C library | Manual memory, slow per call |

Every option except the first two needs compiled **wheels** for each platform you deploy to. That is a real cost for CI and for the people who maintain it.

### Crossing the border costs time

A call from Python into native code has a fixed price: arguments are converted and checked. If you cross once per item, the price can be larger than the work.

The sum of squares of one million floats, on one machine, with a small C function called through `ctypes`:

```text
Python loop                              17.7 ms
Python loop, C function per item        299 ms
one C call for the whole array            0.7 ms
```

The same C code made it 17 times **slower** or about 25 times faster. `ctypes` is a slow way to cross, and other bindings are cheaper, but the rule is general: **move the loop, not the body.**

## Code examples

### A slow report, fixed step by step

Sales arrive as text with a time and an amount in cents. Each sale needs the exchange rate that was valid at that moment. The result is a total per day.

First, some data. The rate changes every six hours.

```python
import random
from datetime import datetime, timedelta


def make_data(rows, changes):
    rng = random.Random(1)
    start = datetime(2026, 1, 1)
    rates = [
        (start + timedelta(hours=6 * i), 1 + rng.random() / 10)
        for i in range(changes)
    ]
    seconds = changes * 6 * 3600
    sales = [
        (
            str(start + timedelta(seconds=rng.randrange(seconds))),
            rng.randrange(100, 10_000),
        )
        for _ in range(rows)
    ]
    return sales, rates
```

The first version is clear and correct:

```python
FORMAT = "%Y-%m-%d %H:%M:%S"


def report_v1(sales, rates):
    totals = {}
    for text, cents in sales:
        when = datetime.strptime(text, FORMAT)
        rate = [r for start, r in rates if start <= when][-1]
        day = when.strftime("%Y-%m-%d")
        totals[day] = totals.get(day, 0) + cents * rate
    return totals
```

**Step 1: the algorithm.** For every sale it scans all rates. The rates are sorted by time, so binary search finds the right one in about 11 steps instead of 1,460.

```python
from bisect import bisect_right


def report_v2(sales, rates):
    starts = [start for start, _ in rates]  # once, outside the loop
    totals = {}
    for text, cents in sales:
        when = datetime.strptime(text, FORMAT)
        rate = rates[bisect_right(starts, when) - 1][1]
        day = when.strftime("%Y-%m-%d")
        totals[day] = totals.get(day, 0) + cents * rate
    return totals
```

**Step 2: cheaper calls.** A new profile shows that nearly all remaining time is in `strptime` and `strftime`. The input is ISO format, so both have a cheap replacement.

```python
def report_v3(sales, rates):
    starts = [start for start, _ in rates]
    totals = {}
    for text, cents in sales:
        when = datetime.fromisoformat(text)
        rate = rates[bisect_right(starts, when) - 1][1]
        day = text[:10]
        totals[day] = totals.get(day, 0) + cents * rate
    return totals


sales, rates = make_data(rows=500, changes=1460)
first = report_v1(sales, rates)
print(first == report_v2(sales, rates) == report_v3(sales, rates))  # -> True
```

The comparison at the end is not decoration. A fast function with a different answer is a bug.

With 20,000 sales and 1,460 rates, on one machine:

```text
v1  scan and strptime      928 ms
v2  binary search          137 ms
v3  cheap date parsing       9 ms
```

A fourth version compared the ISO texts directly, without any `datetime`. It took 7.9 ms. That gains 1 ms and breaks if one input has another format or a time zone. **It was not worth it, so stop at v3.**

### Take work out of the loop

Look for expressions inside the loop that give the same result every time.

```python
def allowed_slow(emails, blocked):
    return [e for e in emails if e not in set(blocked)]


def allowed_fast(emails, blocked):
    blocked_set = set(blocked)
    return [e for e in emails if e not in blocked_set]


emails = ["ana@example.com", "bo@example.com"]
print(allowed_slow(emails, ["bo@example.com"]))  # -> ['ana@example.com']
print(allowed_fast(emails, ["bo@example.com"]))  # -> ['ana@example.com']
```

The slow version knows that a set is fast, but builds a new one for each email. With 2,000 emails and 1,000 blocked, on one machine, it took 19.4 ms against 0.08 ms.

The same mistake appears as `sorted(...)`, `json.loads(settings)` or a database query inside a loop.

### Stop early

`any`, `all` and `next` stop at the first answer, but only if you give them a generator. A list comprehension does all the work first.

```python
checked = 0


def is_late(order):
    global checked
    checked += 1
    return order > 5


orders = [1, 9, 2, 3, 4]
any([is_late(o) for o in orders])
print(checked)  # -> 5

checked = 0
any(is_late(o) for o in orders)
print(checked)  # -> 2
```

The difference is two characters. If the answer is usually near the start of a large collection, it removes almost all of the work.

### Ask for only what you need

To get the ten largest of a million numbers, you don't need all of them in order.

```python
import heapq

scores = [41, 97, 13, 88, 59, 72]
print(sorted(scores, reverse=True)[:2])  # -> [97, 88]
print(heapq.nlargest(2, scores))         # -> [97, 88]
```

For the top 10 of one million random floats, on one machine, sorting took 223 ms and `nlargest` 23 ms. If the data is in Postgres, `order_by(...).limit(10)` is better than both, because the million rows never travel.

### Cache a pure function

If the same inputs repeat and the result depends only on them, remember it.

```python
from functools import lru_cache

calls = 0


@lru_cache(maxsize=1024)
def shipping_zone(postcode: str) -> str:
    global calls
    calls += 1
    return "north" if postcode[0] in "ABC" else "south"  # imagine slow rules


zones = [shipping_zone(p) for p in ["A1", "X9", "A1", "A1", "X9"]]
print(calls, shipping_zone.cache_info().hits)  # -> 2 3
```

Always ask three questions before adding a cache. How often do inputs repeat? When does the value become wrong? How large can the cache grow? The traps of `lru_cache` are covered in the Functional Tools and itertools topic.

### Numba in one look

Numba compiles a numeric function to machine code the first time you call it. The code below stays normal Python.

```python
import numpy as np
from numba import njit


@njit
def longest_growth(values: np.ndarray) -> int:
    best = current = 1
    for i in range(1, len(values)):
        current = current + 1 if values[i] > values[i - 1] else 1
        best = max(best, current)
    return best
```

It suits this kind of loop: numbers in an array, where each step depends on the previous one, so a plain NumPy expression is awkward. It doesn't suit code full of dicts, strings and ORM objects, which is most backend code.

## Pitfalls and interview traps

> [!TRAP]
> "Python is slow, so I'd rewrite it in Rust." Without a profile this is a guess. If the function spends its time waiting for Postgres, a Rust version waits just as long.

> [!TRAP]
> Copying a global or a method into a local variable to save a lookup. This was a known trick for old versions. Since the specialising interpreter of 3.11, the gain is usually small, and the code is harder to read.

> [!TRAP]
> "A comprehension is much faster than a loop." In my measurement it was about 6% faster. The large gains come from built-ins that run the whole loop in C.

> [!TRAP]
> Adding a cache to hide a slow function. Now you have the slow function on every miss, plus wrong data after a change, plus memory that grows. Make it reasonably fast first.

> [!WARNING]
> Swapping in a faster library can change behaviour. For example, `orjson.dumps` returns `bytes`, not `str`, and writes no spaces after commas. A signature calculated over the JSON text would change.

## Interview questions

### Q1. How do you make a slow piece of Python code faster?

I follow an order. First I measure, so that I know which lines take the time and what "fast enough" means. Then I ask if the work is needed at all: can I skip it, do it once instead of per item, or cache it?

Next comes the algorithm and the data structure, because going from quadratic to linear beats any other change. Then I replace Python loops with built-ins or libraries that run in C. Only if one hot function is still too slow do I consider Numba, Cython or Rust.

After each step I measure again and check that the results are the same. I stop when the target is reached.

### Q2. Why is `sum(numbers)` faster than a loop that adds?

The loop runs bytecode for each item: get the next item, load two values, check their types, add, store. That is several instructions, each with its own overhead. `sum` does the same steps in one C loop, and it has a fast path for integers and floats.

On my machine it was about six times faster for a million integers. But `sum(f(n) for n in numbers)` gains very little, because the generator still runs Python code per item. The rule is to give the built-in the data directly.

### Q3. What does this print?

```python
def noisy(n):
    print("check", n)
    return n > 1


print(all(noisy(n) for n in [2, 1, 3]))
```

```text
check 2
check 1
False
```

`all` stops at the first false value, so 3 is never checked. The generator produces values only when they are asked for.

With square brackets inside, `all([...])`, Python would build the whole list first and print three checks. This matters when the check is expensive, and also when it has side effects: with the generator, some of them don't happen.

### Q4. What is wrong with this code?

```python
def active_names(users, active_ids):
    names = []
    for user in users:
        if user.id in [int(i) for i in active_ids.split(",")]:
            names.append(user.name)
    return sorted(set(names))[:20]
```

The function parses `active_ids` again for every user, and then searches the result as a list. With `n` users and `m` ids that is n x m work, done with the slow `int()` conversion.

I would build the set once before the loop: `wanted = {int(i) for i in active_ids.split(",")}`. Then the loop is linear.

The last line is fine for small data. But if these users come from the database, the better fix is one query: filter with `User.id.in_(wanted)`, `distinct()`, `order_by(User.name)` and `limit(20)`. Then we don't load users we throw away.

### Q5. When do you use `__slots__`, and what do you give up?

When I keep many small objects in memory at the same time, for example a million points or parsed log lines. It removes the per-instance attribute storage. I measured 56 bytes against 96 for three fields.

I give up adding attributes at run time, and multiple inheritance from several classes with non-empty slots doesn't work. Some libraries expect a `__dict__`. For a new value type I write `@dataclass(slots=True)`, which costs nothing to add.

I wouldn't promise speed from it. Attribute access was already optimised in recent versions. For really large numeric data I use a NumPy array instead of objects.

### Q6. Is `try/except` slow in Python?

Entering a `try` block costs almost nothing since 3.11, because the handler information is stored in a side table and is only read when an exception happens. Raising and catching costs more. I measured about 75 ns for a simple one, plus the time to build a longer traceback in real code.

So I choose by meaning and by frequency. If the exception is rare, `try` is the clearest and fastest form. If half of the items fail, a check such as `d.get(key)` is cheaper. In a normal web request this decision is never what makes it slow.

### Q7. A function takes 30% of the request time. How much can you gain?

At most 1.43 times, even if I make it take zero time. That is Amdahl's law: the other 70% stays. If I make it three times faster, the request goes from 100 ms to 80 ms.

I use this calculation before I start. It tells me whether the work is worth it and helps me explain the priority to the team. Often the honest answer is that no single function is big enough, and we should look at the number of queries or at the design of the endpoint.

### Q8. When is a cache the right solution, and what does it cost?

When the same expensive question is asked often, the answer can be slightly old, and the question can't be made cheap. Exchange rates, permissions and product details are typical.

The costs are invalidation, memory and complexity. Someone must decide when the value is wrong. An in-process cache is per worker, so four workers can give four different answers for some time. The first request after start-up or expiry is still slow, and many requests may miss at once.

So I first check the hit rate I can expect. A cache with 10% hits adds work to 90% of the requests.

### Q9. JSON serialisation shows up in your profile. What do you do?

First I look at how much we send. If a list endpoint returns 60 fields and the app uses 8, a smaller response model helps the server, the network and the phone. The same is true for a page of 1,000 items.

Then I check that we don't convert twice, for example ORM object to dict to Pydantic model to dict to JSON.

After that, a faster encoder makes sense. For 10,000 records on my machine, `json.dumps` took 8.1 ms and `orjson` 1.0 ms. In FastAPI with a response model, Pydantic already serialises in Rust, so switching the encoder may give nothing. I would measure the endpoint, not only the function.

### Q10. NumPy, Numba, Cython or Rust: how do you choose?

By the shape of the work and by the team.

If it is arithmetic on whole arrays, NumPy, because it needs no build step. If it is a numeric loop where each step depends on the previous one, Numba: one decorator, but the first call pays for compilation. If I need to wrap a C library or speed up an existing module gradually, Cython. For parsing, text or complex logic that must be safe and fast, Rust with PyO3.

For the last two I count the price: wheels for each platform, a second toolchain in CI, and at least two people who can maintain it. So first I search for a library that already did this work.

### Q11. You moved a function to Rust. The function is 50 times faster, but the job only 1.2 times. Why?

There are two likely reasons. The first is Amdahl's law: the function was only a small part of the total. Speeding up 17% of the time by 50 times gives exactly about 1.2. The profile before the work should have shown this.

The second is the border. If Python still loops and calls Rust once per item, each call converts arguments and results. Passing a list of a million Python objects also means converting a million objects. The fix is to move the whole loop, and to pass data in a compact form such as bytes or an array buffer.

I would profile the job again with a tool that shows native time, and compare the time inside the extension with the time around it.

### Q12. A nightly job takes 5 hours and must finish in 1. How do you approach it?

I start with a profile of a representative sample and split the time into waiting and computing.

If it waits, for example one query and one insert per record, I batch. Reading in chunks and writing with bulk inserts often solves the whole problem. If it computes, I fix the algorithm, then replace loops with built-ins or NumPy. Then I look at whether all the data must be processed, or only what changed since yesterday.

If one core is still not enough, I divide the work into independent parts and run several processes. That needs jobs that can be repeated safely, because parts will fail.

> [!SENIOR]
> Add the operational side: record the duration and row count of every run, alert when it passes 80% of the allowed time, and make it restart from the last finished chunk. A job that grows with the data will otherwise come back with the same problem in a year.

### Q13. Would threads, or a newer Python version, make this code faster?

For CPU work in pure Python, threads don't help on the default build. The GIL, a lock inside the interpreter, lets only one thread run Python code at a time. Threads help when the code waits, or when a library such as NumPy releases the GIL while it calculates.

For CPU work I use several processes. I can also test the free-threaded build, which has no GIL. There, threads really run in parallel, but a single thread is a little slower, and my C extensions must support it.

A newer version is a cheap step, because I change no code. The big jump was 3.11. The experimental JIT compiler of 3.15 adds about 7 to 8% on x86-64 Linux, and I have to switch it on.

So I upgrade for support and security, measure, and take the speed as a bonus. No version repairs a quadratic loop.

### Q14. When would you decide to leave Python for a component?

When the profile shows CPU work in our own code, the cheaper steps are done, and the gain has clear value: a smaller bill, or a latency target we can't reach. The component should have a small, stable interface and change rarely. A matching engine or a media parser fits. A CRUD API doesn't.

Then I prefer the smallest move. A native extension keeps one deployment and one codebase. A separate service in another language adds network calls, another pipeline and an on-call skill the team may not have.

I would build one slice, measure it with production-like data, and agree beforehand on the number that makes it a success. If it misses, we keep the Python version.

## Problem solving

### Problem 1: Moving average

This function returns the average of each window of `size` values. With a window of 365 it is too slow. Make its cost independent of the window size.

```python
def moving_average(values, size):
    return [
        sum(values[i - size + 1 : i + 1]) / size
        for i in range(size - 1, len(values))
    ]


print(moving_average([2, 4, 6, 8], 2))  # -> [3.0, 5.0, 7.0]
```

#### Solution

When the window moves by one, one value enters and one leaves. Keep the total and correct it.

```python
def moving_average_fast(values, size):
    total = sum(values[:size])
    result = [total / size]
    for new, old in zip(values[size:], values):
        total += new - old
        result.append(total / size)
    return result


data = [n * 37 % 101 for n in range(500)]
print(moving_average_fast(data, 30) == moving_average(data, 30))  # -> True
```

For 100,000 integers, on one machine:

```text
window     sum each time     running total
7               19 ms             9 ms
30              51 ms             9 ms
365            254 ms             9 ms
```

The cost goes from O(n x size) to O(n). Note how small the gain is for a window of 7: the slow version uses `sum` and slicing, which run in C.

Two follow-up points. With floats, a running total collects small rounding errors, so for long inputs recalculate it from time to time. And both versions need a decision for `len(values) < size`: the first returns an empty list, the second returns a wrong average. A guard at the top fixes it.

### Problem 2: "Did you mean ...?"

Users mistype product names. For a word, return all names that need at most two edits (insert, delete or replace a letter). There are 20,000 names. Comparing the full edit distance to each one is too slow. Improve it without native code.

#### Solution

Don't start with a faster distance function. Start with **comparing fewer names**, and stop each comparison as soon as the answer is clear.

```python
def within(a, b, limit):
    if abs(len(a) - len(b)) > limit:
        return False  # needs at least that many inserts
    row = list(range(len(b) + 1))
    for i, x in enumerate(a, 1):
        diagonal, row[0] = row[0], i
        for j, y in enumerate(b, 1):
            cost = diagonal + (x != y)
            diagonal = row[j]
            row[j] = min(cost, row[j] + 1, row[j - 1] + 1)
        if min(row) > limit:
            return False  # later rows can only stay equal or grow
    return row[-1] <= limit


names = ["headphones", "microphone", "headband", "phone"]
print([n for n in names if within("hedphones", n, 2)])  # -> ['headphones']
```

`row[j]` holds the distance between the first `i` letters of `a` and the first `j` letters of `b`. The two early exits do the real saving.

For 20,000 random names, on one machine, the full distance took 203 ms and this version 39 ms.

What next? As a separate test, I wrote the full distance in C. For two texts of 500 letters it took 0.26 ms against 27.6 ms, about 100 times faster. So a ready-made native library is the next step. If the names are in Postgres, its `pg_trgm` extension can use an index and compare only similar names, which scales better than both.

## Recap

- Work in order: measure, remove work, better algorithm, built-ins, native code, more machines.
- Built-ins win when the **whole loop** runs in C. A generator inside `sum` removes most of the gain.
- Move constant work out of loops: sets, sorting, parsing, queries.
- Stop early with `any`, `all` and `next` on generators. Use `nlargest` or `limit` instead of a full sort.
- Amdahl's law: a part that takes 30% can give at most 1.43 times.
- `__slots__` saves memory for many objects. It is not a speed trick.
- Cache only what repeats, may be a little old, and has a size limit.
- Native code pays when you cross the border once with a lot of data.
- Always check that the fast version gives the same answer, and stop when the target is reached.
