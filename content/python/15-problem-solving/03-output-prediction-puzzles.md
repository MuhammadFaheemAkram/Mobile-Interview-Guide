---
title: Output Prediction Puzzles
summary: "Twenty-eight short programs whose output surprises people, with the real result and the one rule behind each: names, closures, classes, generators, exceptions and asyncio."
level: advanced
tags: [python, puzzles, output, interview-practice]
checked: 2026-12-23
---

## Overview

An output puzzle is a short program and one question: what does it print? Interviewers like them because they take three minutes and show whether you know the rules or only the usual results.

The final answer is worth little. What counts is the reasoning you say aloud, because the same rules cause real bugs: a list shared between two requests, a lost exception, a price that is one cent wrong.

> [!TIP]
> For each puzzle, write your answer down first, with the line breaks. Then open the answer. If you were wrong, find the rule you missed, not only the correct output.

All outputs come from CPython 3.13. Most puzzles are independent, so ten minutes on a phone is enough for three or four.

## How to read a puzzle

Go through the same five questions every time. They cover almost every trick.

| Ask | It catches |
| --- | --- |
| Is this name **rebound**, or is the object **changed**? | Aliases, `+=`, shared defaults |
| **When** does this expression run? | Defaults, lambdas, generators |
| In **which scope** is the name looked up? | Class bodies, closures |
| Is this iterator **already used**? | `zip`, `in`, `map`, files |
| Where can **another task** run? | `await` points, `create_task` |

Then trace on paper. Draw a name on the left, an object on the right, and an arrow between them. When a line runs, either an arrow moves or an object changes. Never both, except with `+=`.

```mermaid
flowchart LR
  A["name a"] --> L["list object"]
  B["name b"] --> L
  C["name c"] --> M["another list"]
```

> [!NOTE]
> **Coming from Swift, Kotlin or Dart:** a Swift `Array` is a value, so `let b = a` behaves like a copy. A Python list behaves like a Dart `List` or a Kotlin `MutableList`: two names, one object. If you know Swift best, draw the arrows until this feels normal.

## Puzzles: names and mutability

### Puzzle 1: Two names

```python
a = [1, 2]
b = a
a = a + [3]
b += [4]
c = b
c.append(5)
print(a)
print(b)
```

#### Answer

```text
[1, 2, 3]
[1, 2, 4, 5]
```

`a = a + [3]` builds a **new** list and moves the name `a` to it. `b` stays on the old list. `b += [4]` changes that old list in place, and `c` is only a second name for it.

**Rule:** `x = x + y` rebinds. `x += y` changes a mutable object in place, then assigns it back to the same name.

### Puzzle 2: One list per team?

```python
teams = dict.fromkeys(["ios", "web"], [])
teams["ios"].append("Ana")
teams["web"] = teams["web"] + ["Bo"]
teams["ios"].append("Cy")
print(teams)

grid = [[0] * 2] * 2
grid[0][0] = 7
print(grid)
```

#### Answer

```text
{'ios': ['Ana', 'Cy'], 'web': ['Ana', 'Bo']}
[[7, 0], [7, 0]]
```

`fromkeys` uses the **same** list object for every key. So `"Ana"` appears in both teams. The third line gives `"web"` its own new list, and after that the two are separate.

The grid has the same problem: `* 2` on the outer list repeats a reference to one row.

**Fix:** use a comprehension, because it runs the expression each time: `{t: [] for t in names}` and `[[0] * 2 for _ in range(2)]`. Ruff's rule `RUF024` finds the `fromkeys` version.

### Puzzle 3: Remove the failures

```python
codes = [200, 500, 502, 200, 503]
for code in codes:
    if code >= 500:
        codes.remove(code)
print(codes)
```

#### Answer

```text
[200, 502, 200]
```

The `for` loop remembers an **index**, not an element. After `500` is removed, `502` moves to index 1, but the loop goes on to index 2. So the element after each removed one is skipped.

**Fix:** build a new list: `[c for c in codes if c < 500]`. It is also O(n), while `remove` in a loop is O(n²).

A dict is stricter. Adding or deleting a key while you loop over it raises `RuntimeError`.

### Puzzle 4: An error, and then?

```python
order = ("A-17", ["tea"])
try:
    order[1] += ["milk"]
except TypeError as error:
    print(error)
print(order)
```

#### Answer

```text
'tuple' object does not support item assignment
('A-17', ['tea', 'milk'])
```

Both things happen: the list is changed **and** you get an error. `order[1] += [...]` is two steps. First the list extends itself in place, which works. Then Python stores the result back into `order[1]`, and the tuple refuses.

**Rule:** a tuple protects its references, not the objects behind them. `order[1].append("milk")` has no second step, so it works without an error.

### Puzzle 5: When does the default run?

```python
def load_default():
    print("loading")
    return "en"


settings = {"language": "de"}
print(settings.get("language", load_default()))
print(settings.get("language") or load_default())
```

#### Answer

```text
loading
de
de
```

Arguments are evaluated **before** the call. So `load_default()` runs even though the key exists. `or` is not a function: it evaluates the right side only when the left side is falsy.

This matters when the default is a database query. But `or` has its own trap: it also replaces `0`, `""` and `False`. The safe form is `if (value := settings.get("language")) is None:`.

## Puzzles: values and operators

### Puzzle 6: Reading a flag

```python
import os

os.environ["DEBUG"] = "False"
print(bool(os.environ["DEBUG"]))
print([] or {} or "last")
print(0 and 1 / 0)
print(not [] == True)
```

#### Answer

```text
True
last
0
True
```

- Any non-empty string is truthy, and environment variables are always strings. This is how debug mode ends up switched on in production.
- `or` returns the first truthy **operand**, or the last one. It does not return a `bool`.
- `and` stops at `0`, so the division never runs.
- `not` binds more loosely than `==`. It reads as `not ([] == True)`, which is `not False`.

### Puzzle 7: Three ways to add

```python
import math

total = 0.0
for _ in range(10):
    total += 0.1
print(total == 1.0, sum([0.1] * 10) == 1.0, math.isclose(total, 1.0))

print(round(0.5), round(1.5), round(2.5))

nan = float("nan")
print(nan == nan, nan in [nan])
```

#### Answer

```text
False True True
0 2 2
False True
```

**Floats** are binary, so `0.1` is not exact and the loop collects small errors. Since Python 3.12, `sum` corrects such errors for floats, so it gets exactly `1.0`. Older versions print `False` there. For money, use `Decimal` or whole cents.

**`round`** uses "round half to even", so `0.5` goes to 0 and `2.5` goes to 2. It avoids always rounding up in long sums.

**`nan`** is not equal to anything, itself included. But `in` checks identity (`is`) before equality, so it finds the same object. Test with `math.isnan`.

### Puzzle 8: Clean this URL

```python
url = "https://shop.example.com"
print(url.lstrip("https://"))
print(url.removeprefix("https://"))
print("a  b ".split(" "))
print("a  b ".split())
```

#### Answer

```text
op.example.com
shop.example.com
['a', '', 'b', '']
['a', 'b']
```

`lstrip` takes a **set of characters**, not a prefix. It removes `h`, `t`, `p`, `s`, `:` and `/` from the left for as long as it can, so it also eats the `sh` of `shop`. `removeprefix` (Python 3.9) does what people expect.

`split(" ")` cuts at every single space. `split()` with no argument treats any run of whitespace as one separator and ignores the ends.

### Puzzle 9: Sort the versions

```python
versions = ["9", "10", "2"]
print(max(versions), max(versions, key=int))
print(versions.sort())
print(versions)
print(sorted([("b", 1), ("a", 1), ("c", 0)], key=lambda p: p[1], reverse=True))
```

#### Answer

```text
9 10
None
['10', '2', '9']
[('b', 1), ('a', 1), ('c', 0)]
```

Strings compare character by character, so `"9" > "10"`. With `key=int` the comparison uses numbers, but `max` still returns the original string.

`sort()` changes the list and returns `None`, so `versions = versions.sort()` loses your data.

Python's sort is **stable**, also with `reverse=True`: elements with equal keys keep their original order. That is why `b` stays before `a`.

## Puzzles: scope and closures

### Puzzle 10: Square or round brackets

```python
from_list = [lambda: n for n in range(3)]
from_generator = (lambda: n for n in range(3))

print([f() for f in from_list])
print([f() for f in from_generator])
print([f() for f in [lambda n=n: n for n in range(3)]])
```

#### Answer

```text
[2, 2, 2]
[0, 1, 2]
[0, 1, 2]
```

A closure keeps the **variable**, not its value at that moment. The list is complete before any lambda runs, so all three see the final `n`.

The generator makes one lambda at a time. Each one is called before `n` moves on, so it sees the current value. Nothing was fixed: wrap the generator in `list()` first and you get `[2, 2, 2]` again.

`n=n` is the real fix. A default value is computed when the lambda is created. `functools.partial` does the same more clearly.

### Puzzle 11: Which rate?

```python
rate = 1


class Invoice:
    rate = 5
    direct = rate * 10
    listed = [rate * n for n in (10, 20)]

    def total(self):
        return rate * 10


print(Invoice.direct, Invoice.listed, Invoice().total())
```

#### Answer

```text
50 [10, 20] 10
```

A class body is a scope, but functions and comprehensions inside it **cannot see** it. Lookup goes: local, enclosing functions, global, built-in. The class level is skipped.

So `direct` runs in the class body and finds 5. The comprehension and the method both find the global `rate`, which is 1. Without the global, you would get a `NameError`.

One detail for a senior answer: the first iterable of a comprehension (here `(10, 20)`) **is** evaluated in the class body. So `for n in some_class_list` works, and only the part before `for` fails.

**Fix:** in methods, write `self.rate` or `type(self).rate`.

### Puzzle 12: Where did it go?

```python
error = "none so far"
try:
    int("ten")
except ValueError as error:
    print(type(error).__name__)

print("error" in globals())
```

#### Answer

```text
ValueError
False
```

`except ... as error` binds the name, and at the end of the block Python **deletes** it. The old value was overwritten, so now there is nothing. Reading `error` here raises `NameError`.

The reason is memory. The exception holds its traceback, the traceback holds the frame, and the frame holds the name `error`. That is a reference cycle, and deleting the name breaks it.

**Fix:** to use it later, assign it to another name inside the block: `saved = error`.

### Puzzle 13: Two buttons

```python
def make_counter():
    count = 0

    def up():
        nonlocal count
        count += 1
        return count

    def show():
        return count

    return up, show


up, show = make_counter()
other_up, _ = make_counter()
up()
up()
other_up()
print(show(), other_up())
```

#### Answer

```text
2 2
```

`up` and `show` come from the same call, so they share one `count`. The second call of `make_counter` creates a new variable, so `other_up` has its own: it was 1, and now it returns 2.

**Rule:** one call of the outer function gives one set of variables. All inner functions of that call share them. Without `nonlocal`, `count += 1` makes `count` local to `up` and raises `UnboundLocalError`.

## Puzzles: classes

### Puzzle 14: Count the visits

```python
class Page:
    visits = 0
    tags = []

    def visit(self, tag):
        self.visits += 1
        self.tags += [tag]


home, about = Page(), Page()
home.visit("new")
home.visit("sale")
print(home.visits, about.visits, Page.visits)
print(about.tags, "tags" in vars(home))
```

#### Answer

```text
2 0 0
['new', 'sale'] True
```

`self.visits += 1` means `self.visits = self.visits + 1`. It **reads** 0 from the class and **writes** 1 on the instance. The class value never changes.

With a list, `+=` changes the shared class list in place, so `about` sees both tags. It then also stores a reference to that same list on `home`.

**Rule:** reading goes instance, then class. Assignment always goes to the instance. Create mutable attributes in `__init__`.

### Puzzle 15: Called too early

```python
class Screen:
    title = "untitled"

    def __init__(self):
        self.title = self.build_title()

    def build_title(self):
        return "screen"


class Profile(Screen):
    def __init__(self, user):
        super().__init__()
        self.user = user

    def build_title(self):
        return f"profile of {getattr(self, 'user', None)}"


print(Profile("Ana").title)
```

#### Answer

```text
profile of None
```

`super().__init__()` runs first. `self` is already a `Profile`, so it calls the **overridden** `build_title`. At that moment `self.user` does not exist yet.

Swift prevents this: all stored properties must be set before `super.init`. Python has no such check, and with a plain `self.user` this is an `AttributeError`.

**Fix:** set your own attributes before `super().__init__()`, or better, don't call overridable methods in a constructor. A property for `title` solves it.

### Puzzle 16: Two underscores

```python
class Base:
    def __init__(self):
        self.__token = "base"

    def token(self):
        return self.__token


class Child(Base):
    def __init__(self):
        super().__init__()
        self.__token = "child"


child = Child()
print(child.token())
print(sorted(vars(child)))
```

#### Answer

```text
base
['_Base__token', '_Child__token']
```

Inside a class body, a name that starts with two underscores is rewritten to `_ClassName__name`. So the two classes write to **two different attributes**, and `Base.token` reads its own.

This protects a base class from accidental overwriting. It is not privacy: `child._Base__token` works from anywhere. For "internal, please don't touch", one underscore is the convention.

### Puzzle 17: Is there a cart?

```python
class Cart:
    def __init__(self, items):
        self.items = items

    def __len__(self):
        return len(self.items)


def checkout(cart=None):
    if not cart:
        return "no cart given"
    return f"{len(cart)} items"


print(checkout(Cart(["tea"])))
print(checkout(Cart([])))
print(bool(Cart([])), Cart([]) is None)
```

#### Answer

```text
1 items
no cart given
False False
```

`if not cart` asks for the **truth value**. Python looks for `__bool__`, then for `__len__`. A length of 0 means false, so an empty cart looks like a missing one.

**Rule:** to ask "was it given?", write `if cart is None`. Use the truth value only to ask "is it empty?". The same bug hits `limit=0` and an empty filter list in APIs.

### Puzzle 18: How many statuses?

```python
from enum import Enum


class Status(Enum):
    NEW = 1
    PAID = 2
    DONE = 2


print(len(Status), Status.DONE)
print(Status["DONE"] is Status.PAID, Status.NEW == 1)
```

#### Answer

```text
2 Status.PAID
True False
```

Two members with the same value are one member with two names. The first name wins, and `DONE` becomes an **alias**. It is not counted, and it prints as `PAID`.

A copy-paste mistake like this gives no error. Add `@unique` above the class to get a `ValueError` at import, or use `auto()`.

`Status.NEW == 1` is false because a plain `Enum` member is not its value. `IntEnum` and `StrEnum` members do compare equal to their values.

## Puzzles: iterators and generators

### Puzzle 19: The lost ticket

```python
tickets = iter([1, 2, 3, 4, 5])
people = iter(["Ana", "Bo"])
print(list(zip(tickets, people)))
print(next(tickets))

numbers = iter([1, 2, 3, 4, 5])
print(list(zip(numbers, numbers)))
```

#### Answer

```text
[(1, 'Ana'), (2, 'Bo')]
4
[(1, 2), (3, 4)]
```

In the third round, `zip` takes ticket 3 first, and only then asks for a person. There is none, so it stops, and ticket 3 is thrown away.

In the last line both arguments are the **same iterator**, so each pair takes two items from it. The 5 has no partner and is lost without a message.

**Fix:** `zip(..., strict=True)` (Python 3.10) raises `ValueError` when the lengths differ. For groups of two, `itertools.batched(numbers, 2)` keeps the last short group.

### Puzzle 20: Is it in there?

```python
squares = (n * n for n in range(5))
print(4 in squares)
print(1 in squares)
print(list(squares))

view = map(str, [1, 2])
print(len(list(view)), bool(view), list(view))
```

#### Answer

```text
True
False
[]
2 True []
```

`in` on an iterator walks through it until it finds a match. The first check uses up 0, 1 and 4. The second one looks for 1 in what is left (9, 16), reaches the end and finds nothing.

`map`, `filter`, `zip` and open files work the same way: one pass only. And an iterator is always truthy, even when it is empty, so `if view:` tells you nothing.

**Fix:** if you need more than one pass, store the values in a list or a set.

### Puzzle 21: When is it closed?

```python
def rows(name):
    try:
        yield 1
        yield 2
    finally:
        print("close", name)


for row in rows("A"):
    break
print("after A")

source = rows("B")
for row in source:
    break
print("after B")
source.close()
```

#### Answer

```text
close A
after A
after B
close B
```

After `break`, nobody holds generator A any more. CPython counts references, so it frees the object at once. Freeing a paused generator closes it, and the `finally` block runs.

Generator B still has the name `source`, so it stays paused, with its file or connection open, until you close it or the name goes away.

**Rule:** don't build on this timing. Other implementations may free objects later. Use `with contextlib.closing(rows("B")) as source:`.

## Puzzles: exceptions

### Puzzle 22: The last word

```python
def number():
    result = 1
    try:
        return result
    finally:
        result = 2


def items():
    result = [1]
    try:
        return result
    finally:
        result.append(2)


print(number(), items())
```

#### Answer

```text
1 [1, 2]
```

`return result` evaluates the expression first and keeps that **object**. Then `finally` runs, then the function returns the kept object.

In `number`, `finally` only moves the name to another object. In `items`, it changes the object that will be returned.

It is Puzzle 1 again in a new form. A `return` **inside** `finally` is worse: it replaces the result and swallows any exception. Python 3.14 warns about it with a `SyntaxWarning`.

### Puzzle 23: Follow the path

```python
def parse(values):
    for value in values:
        try:
            number = int(value)
        except ValueError:
            print("skip", value)
            continue
        else:
            print("ok", number)
            if number == 2:
                break
        finally:
            print("done", value)
    else:
        print("all read")


parse(["1", "x", "2", "3"])
```

#### Answer

```text
ok 1
done 1
skip x
done x
ok 2
done 2
```

The `else` of a `try` runs only when there was no exception. `finally` runs on **every** way out, also on `continue` and `break`.

The `else` of the `for` runs only if the loop was not stopped by `break`. Here it was, so `"all read"` is missing.

**Tip:** say both `else` rules aloud. They look the same and mean different things: "no exception" and "no break".

### Puzzle 24: Hidden cause

```python
def read(mode):
    try:
        {}["price"]
    except KeyError as error:
        if mode == "plain":
            raise ValueError("bad row")
        raise ValueError("bad row") from (error if mode == "from" else None)


for mode in ("plain", "from", "none"):
    try:
        read(mode)
    except ValueError as e:
        print(mode, repr(e.__cause__), repr(e.__context__), e.__suppress_context__)
```

#### Answer

```text
plain None KeyError('price') False
from KeyError('price') KeyError('price') True
none None KeyError('price') True
```

Python **always** saves the exception that was being handled in `__context__`. `from error` adds it as the official `__cause__`. `from None` only hides it in the traceback: the context is still there for tools.

In a traceback, `from` prints "The above exception was the direct cause". The plain version prints "During handling of the above exception, another exception occurred", which looks like a bug in your handler.

## Puzzles: asyncio and threads

### Puzzle 25: Awaited in reverse

```python
import asyncio


async def job(name):
    print(name, "start")
    await asyncio.sleep(0)
    print(name, "end")
    return name


async def main():
    a = asyncio.create_task(job("A"))
    b = asyncio.create_task(job("B"))
    print("result", await b)
    print("result", await a)
    print("result", await job("C"))


asyncio.run(main())
```

#### Answer

```text
A start
B start
A end
B end
result B
result A
C start
C end
result C
```

Tasks start in the order they were **created**, at the first moment `main` pauses. The order of the `await` lines changes only when you read the results. By the time `b` is done, `a` is done too, so `await a` returns at once.

`C` is not a task. It starts only when it is awaited, so it can't overlap with anything here.

### Puzzle 26: Who is the user?

```python
import asyncio
from contextvars import ContextVar

user = ContextVar("user", default="nobody")


async def login(name):
    user.set(name)


async def main():
    await asyncio.create_task(login("Ana"))
    print(user.get())
    await login("Bo")
    print(user.get())


asyncio.run(main())
```

#### Answer

```text
nobody
Bo
```

A new task gets a **copy** of the current context. `login("Ana")` changes the copy, and `main` never sees it. Awaiting a coroutine directly runs it inside the same task, so `"Bo"` stays.

This is why a request id set in one request can't leak into another, as long as each runs in its own task. It is also why a value set inside a child task doesn't come back: return it instead.

### Puzzle 27: Out of time

```python
import asyncio


async def upload():
    await asyncio.sleep(0.02)
    print("uploaded")


async def main():
    task = asyncio.create_task(upload())
    done, pending = await asyncio.wait({task}, timeout=0.001)
    print(len(done), len(pending), task.cancelled())
    try:
        await asyncio.wait_for(task, timeout=0.001)
    except TimeoutError:
        print("timeout", task.cancelled())


asyncio.run(main())
```

#### Answer

```text
0 1 False
timeout True
```

The names are similar, the behaviour is not. `asyncio.wait` only **looks**: when the time is over, it gives you the two sets, raises nothing and cancels nothing. The upload continues.

`wait_for` **cancels** the task, waits until it has stopped, and raises `TimeoutError`. So `"uploaded"` is never printed.

**Tip:** in new code, `async with asyncio.timeout(...)` is usually clearer than both.

### Puzzle 28: Which thread?

```python
import threading


def report():
    print("report in", threading.current_thread().name)


thread = threading.Thread(target=report(), name="worker")
print("created")
thread.start()
thread.join()
print("finished")
```

#### Answer

```text
report in MainThread
created
finished
```

`target=report()` **calls** the function now, in the main thread, and passes its result, `None`. The thread then starts with nothing to do and ends without an error.

In a server this is easy to miss, because the work does happen: it only blocks the request while it runs. The same mistake exists with `pool.submit(report())` and `BackgroundTasks.add_task(report())`.

**Fix:** pass the function itself: `target=report`, with values in `args=(...)`.

## Pitfalls and interview traps

> [!TRAP]
> **Answering too fast.** The obvious answer is usually the trap. Say "let me trace it", and go line by line. Ten seconds of silence is fine.

> [!TRAP]
> **Naming the trick without the rule.** "That's late binding" is a label. "The lambda looks up `n` when it is called, and by then the loop has finished" shows understanding.

> [!TRAP]
> **Relying on implementation details.** Whether two equal integers are the same object, or when a generator is closed, can differ by version, or between the prompt and a file. Say that it depends on CPython, and that you would never write code that needs it.

> [!TRAP]
> **Forgetting the exception path.** If a line can raise, ask what was already changed before it did. Puzzle 4 is the classic: the error and the change both happen.

> [!SENIOR]
> Finish with one sentence about production: where you would meet this bug, and what stops it from coming back. For example, "Ruff rule `B006` finds mutable defaults, so we never discuss them in review".

## Interview questions

### Q1. How do you work through an output question in an interview?

I read the whole program once and look for the shape: functions, closures, loops, awaits. Then I trace from the first line that runs, and I say each step aloud.

For every assignment I ask whether a name moves or an object changes. For every function-like thing (lambda, generator, coroutine) I ask when its body runs. I write the output as I go, line by line, so I don't lose the order.

If I'm unsure about one step, I say which rule I'm assuming. A correct trace with one wrong assumption is a much better answer than a lucky guess.

### Q2. What do you do when you don't know the answer?

I say so, and I narrow it down. For example: "I'm sure the first two lines print 1 and 2. I'm not sure whether `sort` is stable with `reverse=True`."

Then I explain how I would find out: a small experiment in the interpreter, `dis` to see the bytecode, or the language reference. And I say what I would do in real code, which is usually to rewrite the line so that nobody has to know the answer.

Interviewers use these questions to see how I handle uncertainty. Pretending to be sure is the only really bad result.

### Q3. Which single rule explains most Python surprises?

Names are references, and assignment moves a reference. It never copies an object.

Aliased lists, shared default arguments, `[[0] * 2] * 2`, class attributes shared by all instances, and a `finally` that changes a returned list are all the same rule. If two names point to one mutable object, a change through one is visible through the other.

The second rule is about time: some expressions run once, early (default arguments, class bodies, decorators), and some run late (lambda bodies, generator expressions, coroutines). With those two rules I can answer most puzzles.

### Q4. What does this print?

```python
def tag(value, seen=set()):
    if value in seen:
        return f"{value}: again"
    seen.add(value)
    return f"{value}: first"


print(tag(1), "|", tag(True), "|", tag("1"), "|", tag(1, set()))
```

```text
1: first | True: again | 1: first | 1: first
```

There are two rules in it. The default set is created once, when `def` runs, so it is shared by the first three calls. And `True == 1` with the same hash, so the set treats them as one element. The string `"1"` is a different value.

The last call passes its own set, so it doesn't see the shared one.

### Q5. Are such puzzles useful, or just trivia?

It depends on the puzzle. Whether two equal integers are the same object is trivia: good code never depends on it. A shared default, a used-up iterator or a lost exception are real production bugs, and I have to see them in review.

When I interview others, I prefer a short function with a bug from real life, and I ask three things: what happens, why, and how would you prevent it in a team. That shows the reasoning, and a candidate who doesn't remember one rule can still do well.

I would never use a puzzle score alone to reject somebody.

### Q6. How do you predict the output of asyncio code?

I use a small model: one ready queue and one running task. `create_task` puts a task at the end of the queue and returns at once. The running task keeps going until an `await` really pauses. Then the next task from the queue runs.

Two details decide most puzzles. Awaiting a coroutine directly doesn't go through the queue, it runs immediately like a normal call. And `sleep(0)` means "go to the end of the queue".

With real delays I sort by time. With real network calls the order isn't defined, and the right answer is to say that and to stop depending on it.

### Q7. How do you stop your team from shipping these bugs?

I let tools catch what tools can catch. Ruff's bugbear rules find mutable defaults (`B006`), loop variables captured in closures (`B023`) and `zip` without `strict` (`B905`). A type checker finds `items = items.sort()`, because `None` is not a list.

For the rest I use design. Frozen dataclasses make sharing safe, small functions make scope simple, and structured task groups make lost exceptions rare.

When one still reaches production, I write a test that fails first, fix it, and check whether a lint rule exists for it. Knowledge in one person's head doesn't scale; a rule in CI does.

### Q8. A reviewer says your code is "clever". When do you change it?

Almost always. If a colleague has to stop and trace a line, the next reader will too, and some of them will read it wrong during an incident.

I check what the clever version gives us. If it is only two lines shorter, I rewrite it: a named variable, a plain loop, a guard at the top. If it gives a measured speed gain in a hot path, I keep it, isolate it in one small function, and add a comment with the reason and a test.

My test is simple: could this line be a puzzle in an interview? Then it shouldn't be in our code base.

## Problem solving

### Problem 1: Find the silent failure

A nightly job sends receipts with a thread pool. It reports success, but one customer never gets a receipt, and the log is empty. Predict the output, explain it, and fix it.

```python
from concurrent.futures import ThreadPoolExecutor

sent = []


def send(order_id):
    if order_id == 2:
        raise ConnectionError(f"order {order_id}")
    sent.append(order_id)


with ThreadPoolExecutor(max_workers=1) as pool:
    for order_id in (1, 2, 3):
        pool.submit(send, order_id)
print("finished", sent)
```

#### Solution

```text
finished [1, 3]
```

`submit` returns a `Future`. If the function raises, the exception is stored **in the future**, and nobody here looks at it. The `with` block waits for the threads, but it doesn't check results.

Keep the futures and read each result:

```python
from concurrent.futures import ThreadPoolExecutor, as_completed


def send(order_id):
    if order_id == 2:
        raise ConnectionError("mail server closed")
    return order_id


with ThreadPoolExecutor(max_workers=4) as pool:
    futures = {pool.submit(send, i): i for i in (1, 2, 3)}
    failed = {}
    for future in as_completed(futures):
        if error := future.exception():
            failed[futures[future]] = repr(error)
print(failed)
```

```text
{2: "ConnectionError('mail server closed')"}
```

The dict maps each future back to its order, so the report says **which** one failed. A real job then retries it, or exits with an error code so that monitoring sees it. The asyncio version of this bug is a `create_task` whose result nobody awaits. There, Python at least logs "Task exception was never retrieved" when the task object is freed.

### Problem 2: Write your own puzzle

Good practice, and a real interview task for seniors who will interview others. Write a puzzle of at most ten lines that tests one rule, and explain what a wrong answer tells you.

#### Solution

Start from a bug you have seen, then remove everything else. This one is from a permissions check:

```python
BASE = {"read"}


def rights(role):
    result = BASE
    if role == "admin":
        result |= {"delete"}
    return sorted(result)


print(rights("guest"), rights("admin"), rights("guest"))
```

```text
['read'] ['delete', 'read'] ['delete', 'read']
```

`result = BASE` is a second name, and `|=` changes the set in place. After the first admin request, every guest can delete.

What the answers tell you:

- `['read']` at the end: the candidate thinks that assignment copies.
- The right output, but no word about security: knows the rule, misses the impact.
- The right output, plus "use `result = BASE | {...}`, or make `BASE` a `frozenset`": this is what you want. With a frozenset, `|=` creates a new object, and the bug can't happen.

## Recap

- Ask for each line: does a name move, or does an object change?
- `x = x + y` makes a new object. `x += y` changes a mutable one in place.
- Default arguments and class bodies run once, early. Lambdas, generators and coroutines run later.
- Class scope is invisible to methods and comprehensions inside the class.
- An iterator gives its items once. `in`, `zip` and `list` all use them up.
- `finally` runs on every way out. A loop's `else` means "no break", a `try`'s `else` means "no exception".
- Test for a missing value with `is None`, not with the truth value.
- `create_task` schedules, `await coroutine` runs now, and a new task gets a copy of the context.
- Explain the rule, then say where the bug appears in production and what prevents it.
