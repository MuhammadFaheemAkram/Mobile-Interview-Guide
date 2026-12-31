---
title: Control Flow, Comprehensions and Pattern Matching
summary: "How Python loops really iterate, when a comprehension or a generator expression is the better loop, and how match takes structured data apart."
level: core
tags: [python, loops, comprehensions, generators, pattern-matching]
checked: 2026-12-23
---

## Overview

Python has the usual `if`, `for` and `while`. What makes Python code look like Python is what it adds around them:

- A `for` loop walks over **any iterable**, not over a counter.
- **Unpacking** takes a structure apart in one assignment.
- A **comprehension** builds a list, dict or set in one expression.
- A **generator expression** does the same lazily, one item at a time.
- `match` checks the *shape* of data and binds its parts to names.

Interviewers use these to see whether you write Python or "Swift with Python syntax". They also like the details that bite in real code: `else` on a loop, `zip` that silently drops data, a generator that is empty the second time, and a `case` that matches everything by mistake.

## How it works under the hood

### A for loop asks for the next item

`for x in items` does three things:

1. It calls `iter(items)` to get an **iterator**.
2. It calls `next()` on the iterator again and again, and binds each result to `x`.
3. It stops when the iterator raises `StopIteration`.

That is why the same loop works on a list, a file, a dict, a database result or a generator. There is no C-style `for (i = 0; ...)`. When you need numbers, you loop over `range(n)`, which creates each number only when it is asked for.

The loop variable is a normal name in the surrounding scope, and it is **still there after the loop**.

```python
for number in range(3):
    pass
print(number)                   # -> 2
print(list(range(10, 0, -4)))   # -> [10, 6, 2]
```

### break, continue and the else nobody uses

`break` leaves the loop. `continue` jumps to the next round. Python loops can also have an `else` block, and its name is misleading. It runs when the loop finished **without `break`**. Read it as "no break".

```mermaid
flowchart TD
  A{"Next item?"} -->|yes| B["Run the body"]
  B --> C{"break reached?"}
  C -->|no| A
  C -->|yes| D["Continue after the whole loop"]
  A -->|no more items| E["Run the else block"]
  E --> D
```

It fits a search loop: "try each one, and if none worked, do this".

### Comprehensions have their own scope

A comprehension is an expression that builds a collection from an iterable:

```text
[ expression  for name in iterable  if condition ]
```

There are three collection forms: `[...]` for a list, `{...}` for a set and `{key: value ...}` for a dict. The loop name lives inside the comprehension only. It does not leak out, unlike the loop variable of a `for` statement.

Since Python 3.12 the compiler usually inlines comprehensions into the surrounding function (PEP 709), so they no longer cost a function call. The scope rule did not change.

```python
x = "outside"
squares = [x * x for x in range(4)]
print(squares, x)   # -> [0, 1, 4, 9] outside
```

### Generator expressions produce items on demand

Replace the square brackets with round ones and nothing is computed yet. You get a **generator**: an object that calculates the next item when someone asks.

- It uses a small, constant amount of memory, whatever the number of items.
- It can be consumed **once**. After that it is empty.
- Work and errors happen when you iterate, not where you wrote the expression.

```python
import sys

numbers = range(1_000_000)
as_list = [n * 2 for n in numbers]
as_gen = (n * 2 for n in numbers)

print(sys.getsizeof(as_list) > 8_000_000)  # -> True
print(sys.getsizeof(as_gen) < 500)         # -> True
print(sum(as_gen), sum(as_gen))            # -> 999999000000 0
```

The second `sum` is 0 because the generator is already exhausted. Generators with `yield` are covered in the Iterators and Generators topic.

> [!NOTE]
> **Coming from Swift, Kotlin or Dart:** a list comprehension is `filter` plus `map` in one expression. A generator expression is closest to `lazy` in Swift, `Sequence` in Kotlin or a lazy `Iterable` in Dart. The important difference: those can usually be iterated again, and a Python generator cannot.

### match checks shape, then binds names

`match` (Python 3.10) compares a value with patterns from top to bottom and runs the first `case` that fits. There is no fall-through. If nothing fits, **nothing happens**: there is no error.

| Pattern | Matches |
| --- | --- |
| `200` or `"ok"` | An equal value |
| `name` | Anything, and binds it |
| `_` | Anything, binds nothing |
| `[a, b, *rest]` | A sequence with at least 2 items |
| `{"id": x}` | A mapping with that key, extra keys allowed |
| `Point(x=0)` | An instance of `Point` with that attribute |
| `401 \| 403` | Either one |
| `Status.PAID` | An equal value, because of the dot |

A pattern can end with a **guard**: `case [x, y] if x == y:`. The guard runs only after the pattern has matched.

> [!NOTE]
> **Coming from Swift, Kotlin or Dart:** `match` looks like `switch` or `when`, but it is a statement, so you can't assign its result. The interpreter also never checks that you covered every case. A type checker can do that, as shown below.

## Code examples

### enumerate, zip and reversed

Index arithmetic is rarely needed.

```python
steps = ["build", "test", "deploy"]
seconds = [40, 95, 20]

for position, step in enumerate(steps, start=1):
    print(position, step)
# -> 1 build
# -> 2 test
# -> 3 deploy

print(dict(zip(steps, seconds, strict=True)))
# -> {'build': 40, 'test': 95, 'deploy': 20}
print(list(zip(["a", "b", "c"], [1, 2])))  # -> [('a', 1), ('b', 2)]
```

By default `zip` stops at the **shortest** input and drops the rest without a word. Pass `strict=True` when the lengths must be equal, and it raises `ValueError` if they are not. Make it your default habit.

### Unpacking

```python
first, *middle, last = [1, 2, 3, 4, 5]
print(first, middle, last)      # -> 1 [2, 3, 4] 5

left, right = "a", "b"
left, right = right, left       # swap, no temporary name
print(left, right)              # -> b a

(user, _), total = ("Ana", "admin"), 30
print(user, total)              # -> Ana 30

base = [1, 2]
print([0, *base, 3], {**{"a": 1}, "b": 2})  # -> [0, 1, 2, 3] {'a': 1, 'b': 2}
```

The right side is evaluated completely before any name on the left is bound. That is why the swap works. `_` is a normal name that by convention means "I don't need this".

### A search loop with else

```python
def pick_server(servers: dict[str, int], needed: int) -> str:
    for name, free in servers.items():
        if free >= needed:
            break
    else:
        raise LookupError(f"no server has {needed} free slots")
    return name


print(pick_server({"eu-1": 1, "eu-2": 6}, needed=4))  # -> eu-2
```

Many teams find `for ... else` confusing. An early `return` inside the loop is usually clearer, and `next()` with a default is shorter:

```python
servers = {"eu-1": 1, "eu-2": 6}
match_name = next((n for n, free in servers.items() if free >= 9), None)
print(match_name)   # -> None
```

### Comprehensions in practice

```python
orders = [
    {"id": 1, "city": "Oslo", "total": 40, "tags": ["new", "vip"]},
    {"id": 2, "city": "Rome", "total": 0, "tags": []},
    {"id": 3, "city": "Oslo", "total": 25, "tags": ["new"]},
]

paid = [o["id"] for o in orders if o["total"] > 0]
labels = ["paid" if o["total"] else "free" for o in orders]
by_id = {o["id"]: o["city"] for o in orders}
tags = {tag for o in orders for tag in o["tags"]}

print(paid, labels)   # -> [1, 3] ['paid', 'free', 'paid']
print(by_id)          # -> {1: 'Oslo', 2: 'Rome', 3: 'Oslo'}
print(sorted(tags))   # -> ['new', 'vip']
```

Two positions of `if` confuse beginners:

- At the **end**, it filters items out.
- At the **front**, `a if test else b` chooses a value, and every item stays.

With two `for` parts, read them left to right, as if they were nested loops from outside to inside.

Python 3.15 allows unpacking inside a comprehension (PEP 798), so flattening becomes shorter:

```python
all_tags = [*o["tags"] for o in orders]   # Python 3.15 or newer
```

### Generator expressions with any, all, sum and max

```python
readings = [12, 48, 7, 90]

print(any(r > 40 for r in readings))   # -> True
print(all(r > 5 for r in readings))    # -> True
print(sum(1 for r in readings if r > 40))  # -> 2
print(max((r for r in readings if r > 99), default=0))  # -> 0
```

`any` and `all` stop at the first item that decides the answer. With square brackets inside, the whole list would be built first and that advantage would be gone. Without `default`, `max` of an empty input raises `ValueError`.

### match on API payloads

Mapping patterns are good at taking JSON apart. They check that the keys exist, check the types and bind the values in one step.

```python
from typing import Any


def handle(event: dict[str, Any]) -> str:
    match event:
        case {"type": "payment", "amount": int(amount)} if amount > 0:
            return f"charge {amount}"
        case {"type": "refund", "order": {"id": str(order_id)}}:
            return f"refund {order_id}"
        case {"type": "ping"}:
            return "pong"
        case {"type": str(kind)}:
            return f"unknown type {kind}"
        case _:
            return "not an event"


print(handle({"type": "payment", "amount": 30, "id": 7}))  # -> charge 30
print(handle({"type": "refund", "order": {"id": "A9"}}))   # -> refund A9
print(handle({"type": "payment", "amount": -1}))  # -> unknown type payment
print(handle({}))                                 # -> not an event
```

`int(amount)` in a pattern does **not** convert. It means "is an `int`, and bind it to `amount`". Order matters too: the specific cases come first.

### match on classes, with an exhaustiveness check

First, two small types and a union of them:

```python
from dataclasses import dataclass
from typing import assert_never


@dataclass(frozen=True)
class Card:
    last4: str


@dataclass(frozen=True)
class Transfer:
    bank: str
    instant: bool = False


type Payment = Card | Transfer
```

Then one case per shape:

```python
def describe(payment: Payment) -> str:
    match payment:
        case Card(last4=digits):
            return f"card ending {digits}"
        case Transfer(bank, instant=True):
            return f"instant transfer via {bank}"
        case Transfer(bank):
            return f"transfer via {bank}"
        case _:
            assert_never(payment)


print(describe(Card("4242")))            # -> card ending 4242
print(describe(Transfer("Nord", True)))  # -> instant transfer via Nord
```

`Transfer(bank)` works by position because a dataclass generates `__match_args__`, which lists the field order. For your own classes, use keyword patterns or define `__match_args__`.

`assert_never` makes a type checker report an error if someone adds a third payment type and forgets this function. It is the nearest thing to an exhaustive `switch` over a Swift enum.

## Pitfalls and interview traps

> [!TRAP]
> A plain name in a `case` is a **capture**, not a comparison. `case NOT_FOUND:` matches anything and overwrites the name. Use a literal, or a dotted name such as `HTTPStatus.NOT_FOUND`. Python raises a `SyntaxError` only if more cases follow it.

> [!TRAP]
> "The `else` of a loop runs when the loop had no items." It runs whenever there was no `break`. An empty loop is only one example of that.

> [!TRAP]
> Passing one generator to two consumers. The first one drains it and the second one sees nothing, with no error. If you need the data twice, build a list.

> [!TRAP]
> A comprehension used only for its side effects, such as `[send(u) for u in users]`. It builds a list of `None` values and hides the intent. Write a `for` loop.

> [!WARNING]
> A sequence pattern such as `case [a, b]:` matches lists and tuples but **not** strings, bytes, sets or generators. A mapping pattern ignores extra keys, so `case {}:` matches **every** dict, not only an empty one.

## Interview questions

### Q1. How does a `for` loop work in Python?

It works on any iterable. Python calls `iter()` on the object to get an iterator, then calls `next()` until the iterator raises `StopIteration`. The loop hides that exception.

So one loop handles lists, dicts, files, generators and database results. I can make my own class iterable by giving it an `__iter__` method.

I never write `for i in range(len(items))` just to read items. I loop over the items directly, use `enumerate` when I need the position, and `zip` when I walk through two sequences together. If I see `range(len(...))` in a review, it is usually a sign that the code can be simpler.

### Q2. What does `else` do on a loop?

It runs when the loop ends normally, meaning without `break`. If the loop hits `break`, `else` is skipped. A `return` or an exception skips it as well.

The use case is a search: loop over candidates, `break` when one fits, and use `else` to handle "none of them fits". It saves a `found = False` flag.

I use it rarely, because many readers think it means "if the loop was empty". In most cases I move the search into a small function and `return` from inside the loop, or I use `next(generator, default)`. If I do keep it, I add a short comment such as `# no break`.

### Q3. What is the difference between a list comprehension and a generator expression?

The list comprehension, `[...]`, runs at once and gives a full list. I can index it, take its length and loop over it many times. The generator expression, `(...)`, runs nothing at first. It produces one item each time someone asks, uses constant memory, and can be consumed only once.

I use a generator when the result goes straight into `sum`, `any`, `max` or a loop, or when the data is too big for memory. I use a list when I need the data more than once, or when I want errors to appear here and not later.

For small data, a list comprehension is often slightly faster, because pausing and resuming a generator has a cost. So the generator is about memory and stopping early, not about raw speed.

### Q4. What does this print?

```python
for n in [2, 4, 6]:
    if n % 2:
        break
else:
    print("all even")

pairs = ((a, b) for a in "xy" for b in range(2))
print(next(pairs), len(list(pairs)))
print([n for n in range(3)], n)
```

```text
all even
('x', 0) 3
[0, 1, 2] 6
```

No number is odd, so there is no `break` and the `else` block runs.

The generator would produce four pairs. `next` takes one, so `list` gets the other three.

In the last line, the `n` inside the comprehension is local to it. The outer `n` still has the value from the `for` statement, which was 6. A `for` loop leaks its variable, and a comprehension does not.

### Q5. When should you not use a comprehension?

When it is hard to read, or when it isn't building a collection.

My limits are one `for` with one condition, or two `for` parts if they are very simple. If I need a nested condition, error handling with `try`, or a comment in the middle, I write a normal loop or move the logic into a named function: `[to_row(o) for o in orders if is_paid(o)]`.

I also avoid it for side effects, such as sending emails, because the reader expects a value. And I avoid it when an existing tool says it better, for example `set(items)` instead of `{x for x in items}`. Ruff flags many of these cases. In a review I judge one thing: can a teammate understand the line in one reading?

### Q6. What is `zip(strict=True)` and why does it matter?

By default `zip` stops when the shortest input ends, and the extra items disappear silently. With `strict=True`, available since Python 3.10, it raises `ValueError` if the lengths are different.

It matters because the silent version corrupts data without an error. Say I send 100 texts to an API and get 99 results back because one failed. A plain `zip` pairs them, and every result after the gap goes to the wrong record. `strict=True` at least tells me that the counts differ. The proper fix is to match by id and not by position.

If different lengths are expected, I use `itertools.zip_longest` with a fill value, so that the choice is visible in the code.

### Q7. How is `match` different from a chain of `if` and `elif`?

`match` tests the structure of the data and binds its parts in one step. A case such as `{"type": "refund", "order": {"id": str(order_id)}}` checks two keys, a nested dict and a type, and gives me `order_id`. With `if`, that is four lines with `get` and `isinstance`.

It is not a faster `switch`. The cases are tried one after another, so it is about readability.

I use it for messages with different shapes, for syntax trees and commands, and for unions of dataclasses. For comparing one value with a few constants, `if` or a dict lookup is just as good. For JSON from outside, I prefer a Pydantic discriminated union, because it validates everything and reports errors to the client.

### Q8. What is wrong with this code?

```python
NOT_FOUND = 404


def explain(status: int) -> str:
    match status:
        case 200:
            return "ok"
        case NOT_FOUND:
            return "missing"


print(explain(500), explain(200))  # -> missing ok
```

`case NOT_FOUND:` does not compare with the constant. A plain name in a pattern captures the value, so this case matches everything, and 500 is reported as "missing". Inside the function, `NOT_FOUND` is now a local name with the value 500.

Python looks the name up as a value only if it contains a dot. So the fix is `case HTTPStatus.NOT_FOUND:` with the enum from `http`, or the literal `404`.

There is a second problem. After the fix, a status of 500 matches nothing, and the function returns `None` although its type says `str`. I would add a `case _:` that raises or returns a clear default. A type checker reports the missing return.

### Q9. How do you flatten a list of lists?

For one level: `[item for row in rows for item in row]`. The order of the `for` parts is the same as in nested loops: the outer one first.

If I only need to iterate, I use `itertools.chain.from_iterable(rows)`, which is lazy and copies nothing. On Python 3.15 I can write `[*row for row in rows]`.

What I avoid is `sum(rows, [])`. It looks clever, but every `+` creates a new list and copies everything so far, so it is O(n²). For any depth I would write a small recursive generator with `yield from`, and I'd be careful with strings. A string is iterable and its items are strings, so a naive version never ends.

### Q10. Why can a comprehension inside a class body fail with `NameError`?

```python
class Report:
    factor = 3
    values = [factor * n for n in range(2)]
```

A class body is a special scope. Names in it are not visible from nested scopes, and a comprehension is a nested scope. So `factor` is looked up in the global names and is not found.

One detail surprises people: the **first** iterable is evaluated outside, in the class body itself. So `[n for n in range(factor)]` works, and the version above does not.

The fix is to calculate the value outside the class, use a plain `for` loop in the class body, or make it a property. It is the same reason why methods must write `self.factor` or `Report.factor` and not only `factor`.

### Q11. How do you check that a `match` handles every case?

The interpreter does not check it. If no case fits, the `match` does nothing and the code goes on. In Swift that would be a compile error, so I add the check myself in two places.

At type-check time: I model the options as an enum, a `Literal` or a union of dataclasses, and end with `case _: assert_never(value)`. If somebody adds an option, mypy or pyright reports this line. At run time `assert_never` raises an `AssertionError`, so an unknown value can't pass in silence.

For data from outside, a new value is normal and must not crash the service. An unknown webhook type should be logged, counted and acknowledged. So I use `assert_never` for my own types and a tolerant default at the boundary.

### Q12. What is wrong with this function?

```python
from collections.abc import Iterable


def share_of_errors(statuses: Iterable[int]) -> float:
    errors = sum(1 for s in statuses if s >= 500)
    total = sum(1 for _ in statuses)
    return errors / total if total else 0.0


print(share_of_errors([200, 500]))                   # -> 0.5
print(share_of_errors(s for s in [200, 500]))        # -> 0.0
```

It loops over its input twice. With a list that is fine. With a generator, the first `sum` consumes everything, `total` is 0, and the function returns a wrong answer without an error. The type hint promises that any iterable works, so the function is at fault and not the caller.

There are two honest fixes. Count both numbers in one loop, which also works for huge streams. Or change the hint to `Collection[int]`, which says "you must give me something that can be read again", and a type checker then rejects a generator.

I prefer the single loop. In tests, I pass a generator to every function that claims to accept an `Iterable`.

### Q13. A nightly job reads a 5 GB file and gets killed for using too much memory. How do you fix it?

I look for the place where everything becomes a list: `file.readlines()`, `file.read()`, `json.load`, a list comprehension over all rows, or `sorted` on the full data.

Then I make it a pipeline. The file object is already an iterator over lines, so I chain generator expressions: parse each line, filter, map. Then I write to the database in batches with `itertools.batched(rows, 1000)`. Memory then depends on the batch size and not on the file size.

Some steps need all the data, such as sorting or removing duplicates. I move those to the database, or keep only the keys in memory. Errors need a plan too: a generator fails in the middle, when some batches are already saved. So I make each write idempotent, for example with an upsert, and I record progress so the job can continue from there.

> [!SENIOR]
> Laziness moves the work and the errors to the point where the data is consumed. A senior answer covers that second half: partial progress, retries, and how long a file or a database cursor stays open.

### Q14. Your team argues about comprehensions, `for ... else` and `match`. How do you set a standard?

I separate taste from risk. What causes bugs goes into automated rules: `zip` without `strict` (Ruff B905), an unnecessary list inside `any` or `all` (C419), an unused loop variable. Nobody should spend review time on those.

For readability I write a short guide with examples from our own code: one simple condition in a comprehension, no side effects, `match` for data with different shapes and not for two constants. For `for ... else`, I'd suggest an early return, because it needs no explanation for new people.

Then I apply it to new and changed code only. Rewriting old code for style creates large diffs and hides real changes in the history. If people disagree strongly, I choose one option, write down why, and review it in some months. Being consistent is worth more than being right about a small style point.

> [!SENIOR]
> Interviewers listen for the process here: automate what can be automated, keep the written guide short, and don't rewrite working code for style.

## Problem solving

### Problem 1: Group consecutive days into ranges

You get a sorted list of unique day numbers when a user was active, for example `[1, 2, 3, 7, 9, 10]`. Return the ranges as text: `1-3, 7, 9-10`.

#### Solution

Keep the start and the end of the current range. When the next day is not `end + 1`, close the range and open a new one.

```python
from collections.abc import Iterable


def day_ranges(days: Iterable[int]) -> str:
    ranges: list[tuple[int, int]] = []
    for day in days:
        match ranges:
            case [*_, (start, end)] if day == end + 1:
                ranges[-1] = (start, day)
            case _:
                ranges.append((day, day))
    return ", ".join(
        str(a) if a == b else f"{a}-{b}" for a, b in ranges
    )


print(day_ranges([1, 2, 3, 7, 9, 10]))  # -> 1-3, 7, 9-10
print(repr(day_ranges([])))             # -> ''
```

This shows a sequence pattern with a guard, but it has a hidden cost. `*_` in a pattern does not build a list, because `_` binds nothing. If you wrote `*rest`, every step would copy the list and the function would be O(n²). A plain `if ranges and day == ranges[-1][1] + 1:` is just as good, and many reviewers would prefer it.

Time is O(n). Ask what to do with unsorted input or repeated days. This version expects neither.

### Problem 2: A command parser

A chat bot receives lines such as `remind 10 call Sam`, `list`, `delete 4` and `help`. Write `parse(line)`. It returns a dict with the action and its arguments, or an error message for anything else. Numbers must be positive.

#### Solution

Split the line into words and match on the shape of the list.

```python
def positive(text: str) -> bool:
    return text.isdecimal() and int(text) > 0


def parse(line: str) -> dict[str, object]:
    match line.split():
        case ["remind", minutes, *words] if words and positive(minutes):
            return {
                "do": "remind",
                "minutes": int(minutes),
                "text": " ".join(words),
            }
        case ["delete" | "remove", item] if positive(item):
            return {"do": "delete", "id": int(item)}
        case ["list" | "help" as action]:
            return {"do": action}
        case [unknown, *_]:
            return {"error": f"cannot understand: {unknown}"}
        case _:
            return {"error": "empty command"}


print(parse("remind 10 call Sam"))
# -> {'do': 'remind', 'minutes': 10, 'text': 'call Sam'}
print(parse("remove 4"))    # -> {'do': 'delete', 'id': 4}
print(parse("list"))        # -> {'do': 'list'}
print(parse("delete 0"))    # -> {'error': 'cannot understand: delete'}
```

Each `case` reads like the documentation of one command. `|` accepts two spellings, `as` keeps the word that matched, and the guard rejects `delete all` and `delete 0`.

The error message is the weak part: it names the command but not what is wrong with it. Say so, and offer a second, looser case such as `["delete", *_]` that returns "usage: delete NUMBER". When the number of commands grows, move to a dict of handler functions, so that each command lives in its own place.

## Recap

- A `for` loop calls `iter()` and then `next()` until `StopIteration`. Loop over items, not indexes.
- `else` on a loop means "no `break` happened".
- Use `enumerate` for positions and `zip(..., strict=True)` for parallel sequences.
- The right side of an unpacking is evaluated first, so swaps are safe.
- Comprehensions have their own scope. A `for` statement leaks its variable.
- Generator expressions are lazy, use little memory and can be consumed once.
- Move a comprehension to a loop when it needs side effects, `try` or a comment.
- In `match`, a plain name captures, a dotted name compares, and extra dict keys are ignored.
- Nothing happens if no `case` fits. Add `case _` or `assert_never`.
