---
title: Lists, Tuples, Dicts and Sets
summary: "Which built-in collection to choose, what each operation costs, how sorting works, and the extra tools in collections, heapq and bisect."
level: core
tags: [python, collections, dict, sorting, complexity]
checked: 2026-12-23
---

## Overview

Python has four built-in collections that you use every day:

- **list**: an ordered row of items that can grow and change.
- **tuple**: an ordered row of items that is fixed after creation.
- **dict**: a mapping from a key to a value, with fast lookup by key.
- **set**: a group of unique items, with a fast "is it in here?" test.

Interviewers ask about them because the choice decides how fast the code is. A list where a set belongs turns a fast endpoint into a slow one, and nobody sees it with ten rows of test data. In a coding round, most solutions become simple once you pick the right collection.

This topic is about choosing and using them. How hash tables and list growth work inside is covered in the How Dicts, Lists and Strings Work Inside topic.

## How it works under the hood

### When to use each one

| You need | Use | Why |
| --- | --- | --- |
| Items in order, changing | `list` | Fast append and index |
| A small fixed record | `tuple` | Immutable, can be a key |
| Lookup by key | `dict` | O(1) on average |
| Uniqueness or membership | `set` | O(1) on average |
| A constant set, or a set as a key | `frozenset` | Immutable and hashable |
| Add and remove at both ends | `deque` | O(1) at both ends |
| Always the smallest item next | `heapq` on a list | O(log n) push and pop |

```mermaid
flowchart TD
  A{"Look up by key?"} -->|yes| B["dict"]
  A -->|no| C{"Only membership or uniqueness?"}
  C -->|yes| D["set"]
  C -->|no| E{"Remove from the front?"}
  E -->|yes| F["deque"]
  E -->|no| G{"Fixed fields?"}
  G -->|yes| H["tuple or dataclass"]
  G -->|no| I["list"]
```

### What operations cost

`n` is the number of items. "Average" means with a normal spread of hashes.

| Operation | list | dict or set | deque |
| --- | --- | --- | --- |
| Get by index | O(1) | none | O(n) in the middle |
| `x in c` | O(n) | O(1) average | O(n) |
| Add at the end | O(1) amortised | O(1) average | O(1) |
| Add or remove at the front | **O(n)** | none | **O(1)** |
| Remove by value or key | O(n) | O(1) average | O(n) |
| Copy | O(n) | O(n) | O(n) |

"Amortised" means that one append is sometimes slow, because the list needs a bigger block of memory. Averaged over many appends, the cost is constant.

These are real differences, not theory. On one machine, with 100,000 integers:

- Searching a list for a missing value took about 470 microseconds. A set took about 0.014 microseconds.
- Emptying a list with `pop(0)` took about 0.8 seconds. A deque with `popleft()` took about 0.004 seconds.

### list: an array of references

A list stores references, not the values themselves. So one list can hold different types, and `items[i]` is a direct jump. Inserting or deleting anywhere except the end moves everything after it.

It is a dynamic array, not a linked list. The name confuses many people.

### tuple: a record, not a frozen list

Use a list for "many of the same thing" and a tuple for "one thing with a few parts", such as `(latitude, longitude)`. A tuple is a little smaller and is hashable when its items are.

The comma makes the tuple, not the brackets. `(5)` is an `int`; `(5,)` is a tuple with one item.

### dict: insertion order is guaranteed

Since Python 3.7 the language guarantees that a dict keeps **insertion order**. Updating an existing key keeps its position. Deleting a key and adding it again moves it to the end.

Order does not affect equality. Two dicts with the same pairs in a different order are equal.

`keys()`, `values()` and `items()` return **views**, not copies. A view is live: it shows later changes. Key views also behave like sets.

```python
stock = {"pen": 3, "cup": 0}
names = stock.keys()
stock["bag"] = 7
print(list(names))           # -> ['pen', 'cup', 'bag']

wanted = {"cup", "bag", "hat"}
print(sorted(stock.keys() & wanted))   # -> ['bag', 'cup']
print(sorted(wanted - stock.keys()))   # -> ['hat']
print({"a": 1, "b": 2} == {"b": 2, "a": 1})  # -> True
```

### set: uniqueness and algebra

A set keeps unique hashable items and has **no order you can rely on**. For strings, the order can even change between two runs of the same program, because string hashing is randomised for security. Sort before you print, compare output or cache.

`{}` is an empty **dict**. An empty set is `set()`.

> [!NOTE]
> **Coming from Swift, Kotlin or Dart:** a Python `dict` keeps insertion order, like the default map in Dart and Kotlin. Swift's `Dictionary` has no order. A Python `set` is the opposite: default sets in Dart and Kotlin keep insertion order, and a Python set does not.

## Code examples

### Everyday dict work

```python
prices = {"pen": 2, "cup": 9}

print(prices.get("hat"))        # -> None
print(prices.get("hat", 0))     # -> 0
print(prices | {"cup": 8, "bag": 30})  # -> {'pen': 2, 'cup': 8, 'bag': 30}
print(prices.pop("pen"), prices)       # -> 2 {'cup': 9}

for name, price in prices.items():
    print(name, price)          # -> cup 9
```

`prices["hat"]` raises `KeyError`. Use the square brackets when the key **must** exist, because a loud error is better than a silent `None`. Use `get` when it is normal for the key to be missing.

### Grouping and counting

These two jobs appear in almost every service and every coding round.

```python
from collections import Counter, defaultdict

orders = [("Ana", 30), ("Bo", 15), ("Ana", 20), ("Cy", 5)]

by_user: defaultdict[str, list[int]] = defaultdict(list)
for user, amount in orders:
    by_user[user].append(amount)
print(dict(by_user))   # -> {'Ana': [30, 20], 'Bo': [15], 'Cy': [5]}

counts = Counter(user for user, _ in orders)
print(counts.most_common(1), counts["Zed"])  # -> [('Ana', 2)] 0
```

`defaultdict(list)` calls `list()` to create a value when a key is missing. `Counter` is a dict for counting. A missing key gives 0 and does not add the key.

### Sorting with a key

`sorted(x)` returns a new list. `x.sort()` sorts in place and returns `None`. Both take `key`, a function that is called **once per item** and returns the value to compare.

```python
from dataclasses import dataclass
from operator import attrgetter


@dataclass(frozen=True)
class Task:
    title: str
    priority: int
    minutes: int


tasks = [
    Task("deploy", 1, 20),
    Task("review", 2, 10),
    Task("hotfix", 1, 45),
    Task("audit", 1, 30),
]
by_priority = sorted(tasks, key=attrgetter("priority"))
print([t.title for t in by_priority])
# -> ['deploy', 'hotfix', 'audit', 'review']
```

The sort is **stable**: items with an equal key keep their earlier order. That is why the three tasks with priority 1 stay in the order of the original list.

For several criteria, return a tuple. Put a minus sign in front of a number to reverse only that part.

```python
ranked = sorted(tasks, key=lambda t: (t.priority, -t.minutes))
print([t.title for t in ranked])
# -> ['hotfix', 'audit', 'deploy', 'review']

# Text cannot be negated. Use stability: sort by the second key first.
step = sorted(tasks, key=attrgetter("title"), reverse=True)
final = sorted(step, key=attrgetter("priority"))
print([t.title for t in final])
# -> ['hotfix', 'deploy', 'audit', 'review']
```

`None` cannot be compared with a number. To put missing values last, use a key such as `(t.due is None, t.due or 0)`.

### Named tuples

A plain tuple with four positions is hard to read. A `NamedTuple` gives the positions names and keeps tuple behaviour.

```python
from typing import NamedTuple


class Point(NamedTuple):
    lat: float
    lng: float


here = Point(59.91, 10.75)
lat, lng = here
print(here.lat, lng, here == (59.91, 10.75))  # -> 59.91 10.75 True
```

Use it for small, plain records. For anything with behaviour or many fields, prefer a dataclass. Dataclasses, Enums and Value Types compares them.

### deque: queues and "last N" windows

```python
from collections import deque

recent: deque[int] = deque(maxlen=3)
for status in [200, 200, 500, 404]:
    recent.append(status)
print(list(recent))        # -> [200, 500, 404]

queue = deque(["a", "b"])
queue.append("c")
print(queue.popleft(), list(queue))  # -> a ['b', 'c']
```

With `maxlen`, the oldest item falls out at the other end. That gives you a fixed-size buffer in one line.

### heapq and bisect in brief

`heapq` keeps a normal list in **heap** order, so that the smallest item is always at index 0. `bisect` finds a position in a list that is already sorted.

```python
import heapq
from bisect import bisect_right

jobs: list[tuple[int, str]] = []
heapq.heappush(jobs, (3, "email"))
heapq.heappush(jobs, (1, "refund"))
heapq.heappush(jobs, (2, "invoice"))
print(heapq.heappop(jobs))             # -> (1, 'refund')
print(heapq.nlargest(2, [5, 9, 1, 7])) # -> [9, 7]

limits = [100, 500, 1000]              # must be sorted
tiers = ["free", "basic", "pro", "enterprise"]
print(tiers[bisect_right(limits, 500)])  # -> pro
```

For a max-heap, push negative numbers, or use `heappush_max` and `heappop_max`, which are public since 3.14. If two priorities are equal, Python compares the next tuple item, so add a counter before items that cannot be compared: `(priority, counter, item)`.

## Pitfalls and interview traps

> [!TRAP]
> `if user_id in ids:` inside a loop, where `ids` is a list. That is O(n × m). Build the set **once** before the loop: `known = set(ids)`. Writing `in set(ids)` inside the loop is no better, because it builds the set again every time.

> [!TRAP]
> Reading a `defaultdict` adds the key. `if groups[name]:` creates an empty list for every name you check. Use `name in groups` or `groups.get(name)`.

> [!TRAP]
> `list(set(items))` removes duplicates but loses the order. `list(dict.fromkeys(items))` removes duplicates and keeps the first of each, in order.

> [!TRAP]
> `1`, `1.0` and `True` are equal and have the same hash, so they are the **same dict key**. `{1: "a", True: "b"}` has one item: `{1: 'b'}`. The first key stays and the last value wins.

> [!WARNING]
> Adding or removing keys while looping over a dict raises `RuntimeError: dictionary changed size during iteration`. Loop over `list(d)` or build a new dict with a comprehension.

## Interview questions

### Q1. What is the difference between a list and a tuple?

A list is mutable and a tuple is not. That has consequences: a tuple can be a dict key or a set member if its items are hashable, it can be shared safely, and it uses a bit less memory.

The difference in meaning matters more to me. A list is a collection of similar items, and its length changes. A tuple is a record, where each position has its own meaning, such as `(status, body)`. Type hints show it: `list[int]` against `tuple[int, str]`.

When a tuple has more than two or three positions, I switch to a `NamedTuple` or a dataclass, because `row[3]` tells the reader nothing.

### Q2. What are the time complexities of the common list and dict operations?

For a list: index access is O(1), append is O(1) amortised, and `in`, `insert(0, x)`, `pop(0)` and `remove` are O(n), because they scan or shift items. A slice of k items is O(k).

For a dict or a set: get, set, delete and `in` are O(1) on average. The worst case is O(n), when many keys collide, which is rare in practice. Python randomises string hashes to make it hard to cause on purpose.

Sorting is O(n log n), and close to O(n) when the data is already mostly sorted. The most useful consequence is this: if I test membership more than once, I build a set first.

### Q3. Are dictionaries ordered in Python?

Yes, by insertion. It is a language guarantee since Python 3.7. Updating a value keeps the key's position. Deleting and adding it again puts it at the end. `popitem()` removes the last pair.

It means "in the order I added them", not "sorted by key". If I need sorted output, I sort: `dict(sorted(d.items()))`.

`OrderedDict` still exists. It has `move_to_end`, and its equality check with another `OrderedDict` does compare order. That makes it handy for a small LRU cache. I also avoid designs where the order carries meaning across a network, because JSON objects are not ordered by the standard and another client may change the order.

### Q4. How do you remove duplicates from a list?

If order doesn't matter: `list(set(items))`. If order matters: `list(dict.fromkeys(items))`, which keeps the first of each and is still O(n).

Both need hashable items. For dictionaries or model objects I choose a key and keep the first or the last one:

```python
latest = {event["id"]: event for event in events}
unique = list(latest.values())
```

That keeps the **last** event for each id, but in the position of the first one. I always ask which one should win, because for updates it is usually the newest. If the rows come from a database, I remove duplicates there with `distinct()` instead of loading everything first.

### Q5. What does this print?

```python
data = {"a": 1, "b": 2, "c": 3}
data["a"] = 10
del data["b"]
data["b"] = 20
keys = data.keys()
data["d"] = 4
print(list(data.values()))
print(list(keys))
print({True: "yes", 1: "one", 1.0: "float"})
```

```text
[10, 3, 20, 4]
['a', 'c', 'b', 'd']
{True: 'float'}
```

Updating `a` keeps its place. Deleting and adding `b` moves it to the end. `keys` is a live view, so it also shows `d`, which was added later.

In the last line, `True`, `1` and `1.0` are equal and have the same hash. They are one key. The first key object is kept and the value is replaced twice, which gives `{True: 'float'}`.

### Q6. How does sorting work in Python? What does "stable" mean?

`list.sort()` and `sorted()` use a merge sort built for real data. It finds parts that are already in order and merges them. It was called Timsort, and the merge rule was improved in Python 3.11 (Powersort). It is O(n log n) in the worst case and close to O(n) on nearly sorted data.

Stable means that items with equal keys keep their original relative order. So I can sort by a second criterion first and by the main one after it, and the result is correct for both.

I give a `key` function, which runs once for each item. The items need only support `<`. For large data in a database, I sort there with an index and use `LIMIT`, and never load everything to sort it in Python.

### Q7. When would you use `deque`, `heapq` or `bisect` instead of a list?

`deque` when I add or remove at the front: a FIFO queue, breadth-first search, or a "last 100 events" buffer with `maxlen`. With a list, `pop(0)` shifts every remaining item.

`heapq` when I repeatedly need the smallest item while new ones arrive: a scheduler, Dijkstra's algorithm, or the top k of a long stream. For the top 10 of a million rows, a heap of size 10 costs O(n log k) and keeps only 10 items in memory.

`bisect` when I have a sorted list that rarely changes and I look up a range, such as price tiers or an IP range table. Finding is O(log n), but inserting is still O(n), because the list shifts.

### Q8. What is wrong with this code?

```python
def find_missing(sent: list[int], received: list[int]) -> list[int]:
    return [i for i in sent if i not in received]


print(find_missing([1, 2, 3, 4], [2, 4]))  # -> [1, 3]
```

It is correct but slow. `i not in received` scans the whole list for every `i`, so it is O(n × m). With 50,000 ids on each side, that is up to 2.5 billion comparisons, and in an async server it blocks the event loop the whole time.

The fix is one line: `seen = set(received)`, then test against `seen`. That is O(n + m), and it costs some memory for the set.

If the order of the result does not matter, `set(sent) - set(received)` is even shorter. If both lists come from the same database, I would let Postgres do it with a `NOT EXISTS` query and not load the ids at all.

### Q9. What is the difference between `d[key]`, `d.get(key)`, `setdefault` and `defaultdict`?

`d[key]` raises `KeyError` if the key is missing. I use it when a missing key is a bug. `d.get(key, default)` returns the default and does not change the dict.

`d.setdefault(key, [])` returns the existing value, or stores the default and returns it. It is fine for one-off grouping, but the default object is created on every call, even when it isn't needed. `defaultdict(list)` creates the value only when it is missing, so it is cleaner for grouping in a loop.

The trap with `defaultdict` is that a simple read also creates the key. So I convert it with `dict(...)` before I return it from a function. Then callers get a normal `KeyError` for a typo, and the dict doesn't grow while they read it.

### Q10. When would you use a `frozenset`?

When I need a set that is a constant or that must be hashable.

As a constant, `ALLOWED_ROLES = frozenset({"admin", "editor"})` tells the reader, and the interpreter, that nobody should change it. That matters in a server, where module-level objects are shared by all requests.

As a key, it fits "a combination without order". For example, a cache of the conversation between two users can use `frozenset({a, b})`, so the pair (1, 2) and the pair (2, 1) find the same entry. A tuple would need sorting first.

One thing to watch: `frozenset({5, 5})` has one item. If a user can talk to themselves, a sorted tuple is the safer key.

### Q11. How would you implement a small LRU cache with the standard library?

For a function, I use `functools.lru_cache(maxsize=...)` and I'm done. If the interviewer wants the structure, I use an `OrderedDict`:

```python
from collections import OrderedDict


class LRU[K, V]:
    def __init__(self, capacity: int) -> None:
        self._data: OrderedDict[K, V] = OrderedDict()
        self._capacity = capacity

    def get(self, key: K) -> V | None:
        if key not in self._data:
            return None
        self._data.move_to_end(key)
        return self._data[key]

    def put(self, key: K, value: V) -> None:
        self._data[key] = value
        self._data.move_to_end(key)
        if len(self._data) > self._capacity:
            self._data.popitem(last=False)


cache = LRU[str, int](2)
cache.put("a", 1)
cache.put("b", 2)
cache.get("a")
cache.put("c", 3)
print(cache.get("b"), cache.get("a"))  # -> None 1
```

Every operation is O(1). The oldest key is at the front, and each access moves a key to the end. It has no lock and no expiry time, and each worker process has its own copy. For data shared by several workers I would use Redis.

### Q12. When should data be a list of dicts, and when should it be something else?

Plain dicts are fine at the edge, for JSON that just arrived or is about to leave. Inside the code they cause problems. A typo in a key fails only at run time, the editor can't help, and nobody knows which keys exist.

So I turn them into typed objects at the boundary: a Pydantic model for validated input, a dataclass for internal values. If I look items up by id many times, I build an index once: `by_id = {u.id: u for u in users}`. That removes nested loops.

For very large numeric data, all of these are heavy, because each value is a separate object. Then I use NumPy, pandas, or an SQL query that returns only the totals.

### Q13. An endpoint got slow as data grew. The profile shows time inside a `for` loop in Python, not in SQL. What do you do?

I first look for a hidden O(n²). The usual suspects are `in` on a list, `list.index`, `pop(0)`, `remove`, and a nested loop that joins two lists by id. Each of them looks innocent and is fast with test data.

The fix is normally an index: build a dict or set once, then do a single pass. I prove the effect with a timing at production size.

Then I ask why Python handles so many rows. Often the right fix is to filter, join or aggregate in the database, or to add pagination. In an async service I also check the damage around it: a loop of 300 ms blocks every other request on that worker.

Finally I add a test with a realistic data size, or an alert on p95 latency, so that the next one is found by us and not by users.

> [!SENIOR]
> Name the general pattern: small test data hides quadratic code. A strong answer includes how the team will catch it next time, not only the one-line fix.

### Q14. A worker keeps an in-memory dict as a cache and its memory grows every day. How do you handle it?

A dict without a limit is a memory leak with a nice name. I confirm it first: log `len(cache)` as a metric, or compare `tracemalloc` snapshots.

Then I decide on a policy: a maximum size, an expiry time, or both. `lru_cache(maxsize=10_000)` covers the size for a pure function. For an expiry time I would use a library such as `cachetools`, or Redis if several workers need the same data. I also check the keys. If a key contains a timestamp or a full URL with a query string, it is never hit again, and the cache only grows.

There is a trade-off. An in-process cache is the fastest, but each worker has its own copy, so four workers use four times the memory and can disagree with each other for a while. That is fine for reference data and wrong for permissions.

> [!SENIOR]
> Ask whether the cache is needed at all. If the hit rate is low, removing it is the best fix.

## Problem solving

### Problem 1: First repeated check-in

You receive a list of `(user_id, venue)` check-ins in time order. Return the first pair that appears for the second time, or `None`. The list can have a million entries.

#### Solution

Tuples are hashable, so a set of seen pairs is enough. One pass, O(n) time and O(n) memory.

```python
from collections.abc import Iterable

type CheckIn = tuple[int, str]


def first_repeat(check_ins: Iterable[CheckIn]) -> CheckIn | None:
    seen: set[CheckIn] = set()
    for item in check_ins:
        if item in seen:
            return item
        seen.add(item)
    return None


log = [(1, "gym"), (2, "cafe"), (1, "cafe"), (2, "cafe"), (1, "gym")]
print(first_repeat(log))   # -> (2, 'cafe')
print(first_repeat([]))    # -> None
```

It takes any iterable, so it also works on a generator that reads a file line by line. If the memory for a million tuples is a problem, ask whether an approximate answer is allowed (a Bloom filter), or let the database find it.

### Problem 2: Top products per category

Input: rows of `(category, product, units)`. The same product can appear several times. Return, for each category, the `k` best-selling products with their totals. Break ties by product name, A to Z.

#### Solution

Add up the units with a `Counter` for each category, then sort with a two-part key.

```python
from collections import Counter, defaultdict
from collections.abc import Iterable

type Row = tuple[str, str, int]


def top_products(
    rows: Iterable[Row], k: int
) -> dict[str, list[tuple[str, int]]]:
    totals: defaultdict[str, Counter[str]] = defaultdict(Counter)
    for category, product, units in rows:
        totals[category][product] += units
    return {
        category: sorted(c.items(), key=lambda p: (-p[1], p[0]))[:k]
        for category, c in totals.items()
    }


rows = [
    ("desk", "lamp", 4), ("desk", "chair", 9), ("desk", "lamp", 5),
    ("bath", "towel", 7), ("desk", "mat", 2),
]
print(top_products(rows, 2)["desk"])  # -> [('chair', 9), ('lamp', 9)]
```

`Counter.most_common(k)` looks like the shorter answer, but it keeps ties in the order they were first seen, not by name. That is why the sort key is explicit: `-units` for descending, then the name for ascending.

The cost is O(n) to count plus O(m log m) to sort `m` products. When `k` is small and `m` is huge, `heapq.nsmallest(k, items, key=...)` avoids the full sort. In a real service, this is one SQL query with a window function.

## Recap

- List for ordered, changing data. Tuple for a fixed record. Dict for lookup. Set for membership.
- `in` is O(n) on a list and O(1) on average on a dict or set.
- `pop(0)` and `insert(0, x)` are O(n). Use `deque` for a queue.
- Dicts keep insertion order. Sets have no order you can rely on.
- `keys()` and `items()` are live views, and key views support set operations.
- Sorting is stable, takes a `key`, and handles several criteria with a tuple.
- `Counter` counts, `defaultdict` groups, `heapq` gives the next smallest, `bisect` searches sorted data.
- `{}` is an empty dict. `(5)` is an `int`. `1` and `True` are the same key.
- Do not change a dict or list while you loop over it.
