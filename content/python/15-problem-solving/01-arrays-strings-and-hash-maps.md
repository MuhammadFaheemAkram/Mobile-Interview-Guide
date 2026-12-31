---
title: Arrays, Strings and Hash Maps
summary: "How to run a coding round in Python, the five patterns behind most array and string questions, and eleven backend-flavoured problems with tested solutions."
level: core
tags: [python, coding, algorithms, hash-map, sliding-window]
checked: 2026-12-23
---

## Overview

Most coding rounds for backend roles use lists, strings and dictionaries. The story changes (payments, logs, bookings), but five patterns solve most of them: **hashing, two pointers, sliding window, prefix sums and intervals**.

The interviewer isn't checking that you know a trick. They want to see that you ask about the input, choose a pattern for a reason, write clean Python, and test your own work.

This topic gives you the routine for the round first, then one small template per pattern. After that come eleven problems. Try each one with a timer (15 to 25 minutes) before you open the solution.

## How to run a coding round in Python

Follow the same steps every time, so nerves have less space.

1. **Restate and ask (2 minutes).** How large is the input? Can it be empty? Is it sorted? Are there duplicates or negative numbers? What do I return when there is no answer?
2. **One example by hand (1 minute).** One normal input and one edge case.
3. **Say the simple solution first.** "Comparing every pair is O(n²)." Then say how to improve it, and the new cost.
4. **Write the signature with type hints.** `def peak(sessions: list[tuple[int, int]]) -> int:` tells the interviewer that you understood the input.
5. **Code in small pieces.** Talk about decisions, not about every key you press.
6. **Test with `assert`.** Normal case, empty input, one item, a tie.
7. **Discuss the follow-up.** Bigger input, a stream, or many callers at once.

```mermaid
flowchart TD
  A["Ask about the input"] --> B["Example by hand"]
  B --> C["Simple solution and its cost"]
  C --> D["Better pattern"]
  D --> E["Code and assert"]
  E --> F["Follow-up"]
```

### Use the input size as a hint

Pure Python does very roughly ten million simple steps per second. So the size of the input tells you which complexity the interviewer expects.

| Input size n | Complexity that fits in about a second |
| --- | --- |
| up to 20 | O(2ⁿ), try every subset |
| up to 200 | O(n³) |
| up to 3,000 | O(n²), every pair |
| up to 500,000 | O(n log n), sorting |
| up to 10 million | O(n), one pass |

This is a rule of thumb, not a promise. Built-ins such as `sorted` and `sum` run in C and are many times faster than a loop you write.

### The Python toolbox

| Need | Use |
| --- | --- |
| Count things | `collections.Counter` |
| Group things | `collections.defaultdict(list)` |
| Queue with two fast ends | `collections.deque` |
| Neighbours in a list | `itertools.pairwise` |
| Running totals | `itertools.accumulate` |
| Position and value | `enumerate` |
| Two lists side by side | `zip(a, b, strict=True)` |
| Sort by a field | `sorted(rows, key=...)` |

> [!NOTE]
> **Coming from Swift, Kotlin or Dart:** a Python slice `items[1:]` **copies** the elements. A Swift `ArraySlice` and a Kotlin `subList` don't copy. So slicing inside a loop can turn an O(n) solution into O(n²). Pass indexes instead. A Python `dict` keeps insertion order, like a Dart `Map` literal and unlike a Swift `Dictionary`.

## The five patterns

### Hashing: remember what you have seen

A `dict` or `set` answers "have I seen this?" in O(1) on average. It replaces an inner loop with some memory.

```python
from collections import Counter, defaultdict

statuses = ["paid", "new", "paid", "failed", "paid"]
print(Counter(statuses).most_common(1))        # -> [('paid', 3)]

by_city: defaultdict[str, list[str]] = defaultdict(list)
for name, city in [("Ana", "Lisbon"), ("Raj", "Pune"), ("Bea", "Lisbon")]:
    by_city[city].append(name)
print(dict(by_city))       # -> {'Lisbon': ['Ana', 'Bea'], 'Pune': ['Raj']}
```

**Signal words:** duplicate, count, group, "find the partner of".

### Two pointers: use the order

Two indexes move through data that is sorted, or that must be compared from both ends. Each move throws away options that can't be the answer.

```python
def is_mirror(code: str) -> bool:
    left, right = 0, len(code) - 1
    while left < right:
        if code[left] != code[right]:
            return False
        left += 1
        right -= 1
    return True


print(is_mirror("7a3a7"), is_mirror("7a37"), is_mirror(""))   # -> True False True
```

`code == code[::-1]` is shorter and fine in real code. The two-pointer version needs no copy.

**Signal words:** sorted, pair, from both ends, merge two lists.

### Sliding window: keep a moving range

For a question about **consecutive** items, keep one range and update it. Add the item that enters on the right, remove the item that leaves on the left.

```python
def busiest(requests_per_minute: list[int], size: int) -> int:
    """Highest total over `size` minutes in a row."""
    if not 0 < size <= len(requests_per_minute):
        raise ValueError("size must fit in the data")
    total = best = sum(requests_per_minute[:size])
    for i in range(size, len(requests_per_minute)):
        total += requests_per_minute[i] - requests_per_minute[i - size]
        best = max(best, total)
    return best


print(busiest([3, 9, 4, 1, 8, 2], 3))          # -> 16
```

**Signal words:** consecutive, in a row, last N minutes, longest or shortest stretch.

### Prefix sums: answer range questions fast

Build a list of running totals once. Then the sum of any range is one subtraction.

```python
from itertools import accumulate

sales = [5, 2, 7, 1, 4]
prefix = list(accumulate(sales, initial=0))
print(prefix)                                  # -> [0, 5, 7, 14, 15, 19]


def total(start: int, stop: int) -> int:
    """Sum of sales[start:stop]."""
    return prefix[stop] - prefix[start]


print(total(1, 4), sum(sales[1:4]))            # -> 10 10
```

The extra `0` at the front removes the special case for ranges that start at index 0.

**Signal words:** many range questions, sum equals a target, negative numbers.

### Intervals: sort by start first

After sorting by start time, an interval can touch only the group you are building now. So one pass is enough. Always ask one question: does an interval that ends at 10 clash with one that starts at 10? With **half-open** intervals (the end is not included) it doesn't.

**Signal words:** bookings, meetings, windows, overlap.

## Pitfalls and interview traps

> [!TRAP]
> **`in` on a list is a loop.** `if user_id in seen_list` inside a `for` is O(n²). Use a `set`. For the same reason, don't use `list.pop(0)` as a queue, because every other item moves one place. Use `deque.popleft()`.

> [!TRAP]
> **Rows that share memory.** `[[0] * 3] * 2` creates one inner list with two references to it. Changing one row changes both. Write `[[0] * 3 for _ in range(2)]`.

> [!TRAP]
> **`list.sort()` returns `None`.** It sorts in place. `rows = rows.sort()` loses your data. Use `sorted(rows)` when you need a new list, and say it when you change the caller's list.

> [!TRAP]
> **Building a string with `+=` in a loop.** Strings can't change, so each `+=` may copy everything so far. CPython sometimes avoids the copy, but you can't rely on it. Collect parts in a list and call `"".join(parts)`.

> [!TRAP]
> **Division and rounding of negatives.** `/` always gives a `float`. `//` rounds down, so `-7 // 2` is `-4`. Swift, Kotlin and Dart's `~/` give `-3`.

> [!SENIOR]
> Offer a check against the simple solution: "I'll keep the O(n²) version and compare both on random small inputs." It takes five lines, finds off-by-one errors fast, and shows how you work. Problem 8 does this.

## Interview questions

### Q1. When do you choose two pointers and when a hash map?

I look at the order of the data and at what I must return. If the data is already sorted, two pointers give O(n) time and O(1) extra memory, so that's my first choice. If it isn't sorted, a hash map gives O(n) time and O(n) memory in one pass.

Sorting first and then using two pointers is a third option, at O(n log n). It's reasonable when memory matters, or when I need every pair in order. But sorting loses the original positions, so if the caller wants indexes, I'd have to sort `(value, index)` pairs. For "find the partner of each payment" on unsorted input, I'd use the hash map.

### Q2. Why is a sliding window O(n) when it has a loop inside a loop?

Because I count moves of the two edges, not levels of nesting. The right edge moves forward `n` times in total. The left edge also only moves forward, so over the whole run it moves at most `n` times. That's at most `2n` steps, which is O(n).

The inner `while` may run many times in one step, but then it has less to do later. This is called amortised cost. The argument breaks if the left edge ever moves back. It also breaks if the work per step isn't constant, for example calling `sum(window)` or `max(window)` each time. In that case I keep a running total or a counter instead.

### Q3. Why does a sliding window fail with negative numbers?

A window for a sum works because of a promise: adding an item makes the sum bigger, and removing one makes it smaller. So when the sum is too big, moving the left edge is the only useful step.

With negative numbers that promise is gone. A window that is too big could become right after adding the next item, so shrinking it may skip the answer. Then I use prefix sums with a dictionary. For each position, I ask whether an earlier prefix equals `current - target`. That works with any sign, at the cost of O(n) memory.

### Q4. Is dictionary lookup always O(1)?

On average, yes. Python computes the key's hash, goes to a slot in a table, and compares the key there. In the worst case many keys land on the same slots, and a lookup becomes O(n).

Python makes that hard for strings: their hash uses a random seed for each process, so an attacker can't easily prepare colliding keys. Two practical points matter more. First, hashing a key has a cost: a long string or a large tuple must be read once, so building a key of length `k` costs O(k). Second, keys must be hashable, so I convert a list to a `tuple` or a `frozenset`. And I'd mention memory: a dictionary with millions of entries is large, and sometimes sorting is the better trade.

### Q5. What is wrong with this code?

```python
def new_users(events: list[str], known: list[str]) -> list[str]:
    result = []
    while events:
        user = events.pop(0)
        if user not in known and user not in result:
            result = result + [user]
    return result
```

It gives the right answer, but it has four problems:

- `events.pop(0)` moves every remaining item, so the loop is O(n²).
- It also empties the caller's list, which is a surprise for the caller.
- `not in known` and `not in result` scan lists each time.
- `result + [user]` copies the whole result for each new user.

I'd loop with `for user in events`, keep `seen = set(known)`, and when a user isn't in `seen`, add them to `seen` and to `result`. That's O(n + k) and leaves the input alone. `list(dict.fromkeys(...))` also removes duplicates and keeps the order.

### Q6. Your solution sorts the input. When is that a problem?

There are four cases. If I call `.sort()` on the argument, I change the caller's data, so I use `sorted()` unless we agreed on it. If the caller needs original positions, I must carry the index with each value. If the data is a stream, I can't sort what I haven't received yet. And if the data doesn't fit in memory, I need an external sort or the database.

On the positive side, Python's sort is O(n log n) and stable, meaning equal items keep their order. It's also fast on data that is already partly sorted, which is common for logs. In practice, sorting is often simpler than a clever O(n) solution, and I'd say that trade-off out loud.

### Q7. This works for 1,000 rows. The table has 50 million. What changes?

I would stop loading rows into Python. The database can filter, group and use an index close to the data, so the first step is a `select()` with `group_by` or a window function. The network and the ORM objects usually cost more than the algorithm.

If the logic really can't be expressed there, I'd process a stream: read in batches with a server-side cursor (`stream_scalars` or `yield_per`), and keep only small state such as a counter or the last interval. Prefix sums, merging sorted intervals and a bounded top-k all work that way. A full in-memory index of 50 million keys doesn't. If the job repeats, I'd save progress by key so that it can restart, or keep a summary table up to date. I'd also measure first, with one realistic batch.

## Problem solving

### Problem 1: The two refunds

A customer received one bank credit. It is the sum of **exactly two** refunds. You have the refund amounts in cents, unsorted, and the credit amount. Return the positions of the two refunds, or `None`. A refund can't be used twice.

#### Solution

**Idea.** For each refund, the partner must be `credit - amount`. Remember each amount we've passed in a dictionary, and ask it for the partner. Look **before** storing, so that a refund never pairs with itself.

```python
def find_refunds(refunds: list[int], credit: int) -> tuple[int, int] | None:
    seen: dict[int, int] = {}                  # amount -> position
    for i, amount in enumerate(refunds):
        partner = seen.get(credit - amount)
        if partner is not None:                # position 0 is falsy, so test None
            return partner, i
        seen[amount] = i
    return None


assert find_refunds([1500, 700, 2300], 3000) == (1, 2)
assert find_refunds([500, 500], 1000) == (0, 1)
assert find_refunds([500], 1000) is None       # not the same refund twice
assert find_refunds([], 10) is None
print("ok")                                    # -> ok
```

**Complexity.** O(n) time, O(n) memory. Checking every pair is O(n²).

**Follow-up: what if three refunds add up?** Sort the list. Fix one refund, then run two pointers on the rest. That is O(n²) time, and nobody knows a much faster general solution.

**Interviewers watch for** `if partner:`. It fails when the partner is at position 0.

### Problem 2: Same basket

Each order is a list of product codes in any order, possibly with repeats. Group the ids of orders that contain exactly the same products in the same quantities. Return only groups with two or more orders.

#### Solution

**Idea.** Two equal baskets need the same dictionary key. Turn each basket into a **canonical** form: one fixed shape that doesn't depend on the order. A sorted tuple works. A `set` doesn't, because it loses quantities.

```python
from collections import defaultdict


def same_baskets(orders: dict[int, list[str]]) -> list[list[int]]:
    groups: defaultdict[tuple[str, ...], list[int]] = defaultdict(list)
    for order_id, products in orders.items():
        groups[tuple(sorted(products))].append(order_id)
    return [ids for ids in groups.values() if len(ids) > 1]


orders = {
    1: ["tea", "mug", "tea"],
    2: ["mug", "tea"],
    3: ["tea", "tea", "mug"],
    4: ["mug", "tea"],
}
print(same_baskets(orders))                    # -> [[1, 3], [2, 4]]
assert same_baskets({}) == []
assert same_baskets({1: [], 2: []}) == [[1, 2]]
```

**Complexity.** For `n` orders with at most `k` products: O(n · k log k) time, O(n · k) memory.

**Follow-up: baskets have thousands of repeated items. Can the key be smaller?** Yes: `frozenset(Counter(products).items())` holds one `(product, quantity)` pair per different product, and needs no sorting.

**Follow-up: could you store the key in the database?** Yes. Join the sorted codes, hash the text with SHA-256, and put the result in an indexed column. Don't use the built-in `hash()`, because its result for strings changes between processes.

### Problem 3: Which version is newer?

Mobile clients send their version as text, such as `"4.10.2"`. Return `-1`, `0` or `1` when the first version is older than, equal to, or newer than the second. A missing part counts as zero, so `"4.1"` equals `"4.1.0"`.

#### Solution

**Idea.** Comparing the text is wrong: `"4.10" < "4.9"` is true for strings, because `"1"` comes before `"9"`. Compare numbers part by part. `zip_longest` fills the shorter version with zeros.

```python
from itertools import zip_longest


def compare_versions(a: str, b: str) -> int:
    left = map(int, a.split("."))
    right = map(int, b.split("."))
    for x, y in zip_longest(left, right, fillvalue=0):
        if x != y:
            return -1 if x < y else 1
    return 0


print("4.10" < "4.9", compare_versions("4.10", "4.9"))        # -> True 1
assert compare_versions("4.1", "4.1.0") == 0
assert compare_versions("4.1", "4.1.3") == -1
assert compare_versions("4.01", "4.1") == 0
```

**Complexity.** O(n) in the length of the texts.

**Follow-up: sort 1,000 versions.** Don't use `functools.cmp_to_key` if you can build a key. Use `sorted(versions, key=lambda v: [int(p) for p in v.split(".")])`. Lists compare item by item. Note one difference: `[4, 1]` sorts before `[4, 1, 0]`, so remove trailing zeros if they must be equal.

**Follow-up: what about `"5.0.0-beta.2"`?** Say that pre-releases have their own rules, and that you would use a tested library such as `packaging` for Python versions, or a semantic-version library for app versions.

### Problem 4: Reconcile two ledgers

Your system and the payment provider each export transaction ids. Both exports are sorted and contain no duplicates. They are too large to keep in memory. Report the ids that exist on only one side.

#### Solution

**Idea.** Sorted input means two pointers. Compare the current id of each side. The smaller one can't appear later on the other side, so it is missing there. Move that side forward. When both are equal, move both.

The inputs are iterators, so only one id per side is in memory.

```python
from collections.abc import Iterable, Iterator


def reconcile(ours: Iterable[int], theirs: Iterable[int]) -> Iterator[tuple[str, int]]:
    left, right = iter(ours), iter(theirs)
    a, b = next(left, None), next(right, None)
    while a is not None or b is not None:
        if b is None or (a is not None and a < b):
            yield "only ours", a
            a = next(left, None)
        elif a is None or b < a:
            yield "only theirs", b
            b = next(right, None)
        else:
            a, b = next(left, None), next(right, None)


print(list(reconcile([1, 2, 5, 9], [2, 3, 9, 10])))
assert list(reconcile([], [7])) == [("only theirs", 7)]
assert list(reconcile([4, 5], [4, 5])) == []
```

```text
[('only ours', 1), ('only theirs', 3), ('only ours', 5), ('only theirs', 10)]
```

**Complexity.** O(n + m) time, O(1) memory.

**Follow-up: the files aren't sorted.** If the ids of one side fit in memory, use sets: `ours - theirs` and `theirs - ours`. If they don't, load both files into database tables and use an outer join, or sort the files on disk first.

**Follow-up: an id is on both sides but the amounts differ.** Yield `(id, amount)` pairs from both sides, compare the ids, and add a third result, `"different amount"`.

### Problem 5: Spend the voucher

A shop lets a customer pick **two different products** with one voucher. Prices are sorted from low to high, in cents. Return the highest total that isn't above the voucher, or `None` when no pair fits.

#### Solution

**Idea.** Start with the cheapest and the most expensive product. If the pair costs too much, the expensive one is too expensive with **every** partner that is left, so drop it. If the pair fits, no other partner left gives the cheap one a better total. Save it and move the left pointer up.

```python
def best_pair(prices: list[int], voucher: int) -> int | None:
    left, right = 0, len(prices) - 1
    best: int | None = None
    while left < right:
        total = prices[left] + prices[right]
        if total > voucher:
            right -= 1
        else:
            best = total if best is None else max(best, total)
            left += 1
    return best


assert best_pair([300, 450, 800, 1200], 1300) == 1250
assert best_pair([300, 450], 750) == 750
assert best_pair([900, 1000], 1000) is None
assert best_pair([500], 2000) is None          # one product isn't a pair
print("ok")                                    # -> ok
```

**Complexity.** O(n) time, O(1) memory. If the prices aren't sorted, sorting makes it O(n log n).

**Follow-up: how do you know you never skip the best pair?** Use the argument from the idea: each step removes one product, and only after proving that its best possible pair is already counted or doesn't fit. Saying this clearly is worth more than the code.

### Problem 6: Longest healthy stretch

You have the results of a health check, one per minute: `True` for success, `False` for failure. Return the length of the longest stretch that has **at most** `k` failures.

#### Solution

**Idea.** "Longest stretch" plus "at most" means a sliding window that grows and shrinks. Move the right edge one step at a time. While the window has too many failures, move the left edge.

```python
def longest_healthy(checks: list[bool], k: int) -> int:
    left = failures = best = 0
    for right, ok in enumerate(checks):
        if not ok:
            failures += 1
        while failures > k:
            if not checks[left]:
                failures -= 1
            left += 1
        best = max(best, right - left + 1)
    return best


day = [c == "1" for c in "1101110110"]
print([longest_healthy(day, k) for k in (0, 1, 2)])           # -> [3, 6, 9]
assert longest_healthy([], 1) == 0
assert longest_healthy([False, False], 0) == 0
```

**Complexity.** O(n) time, O(1) memory. Each edge moves at most `n` times.

**Follow-up: the results arrive as a live stream.** You can't read `checks[left]` from a stream. Keep a `deque` with the positions of the last `k + 1` failures. The window starts just after the oldest failure when there are more than `k`. Memory is O(k).

**Follow-up: at most `k` different values, for example endpoints in a log.** Same window, but the state is a dictionary of counts. Delete a key when its count becomes 0, so `len(counts)` stays correct.

### Problem 7: Shortest trace with all the steps

A log contains event names in time order. Given the steps you need (with repeats, if a step must happen twice), return the start and stop of the **shortest** slice that contains all of them, in any order. If two slices have the same length, return the earlier one. Return `None` if there is none.

#### Solution

**Idea.** Grow the window until it has everything. Then shrink it from the left while it still has everything, and save the best size. `missing` counts how many required events we still lack, so the check is O(1).

```python
from collections import Counter


def shortest_trace(events: list[str], steps: list[str]) -> tuple[int, int] | None:
    if not steps:
        return None
    need = Counter(steps)                      # below zero means "more than enough"
    missing = len(steps)
    left, best = 0, None
    for right, event in enumerate(events):
        if event in need:
            missing -= need[event] > 0
            need[event] -= 1
        while missing == 0:
            if best is None or right + 1 - left < best[1] - best[0]:
                best = (left, right + 1)
            leaving = events[left]
            if leaving in need:
                need[leaving] += 1
                missing += need[leaving] > 0
            left += 1
    return best


log = "login view pay view ship pay login pay".split()
print(shortest_trace(log, ["login", "pay"]))                  # -> (5, 7)
print(shortest_trace(log, ["ship", "pay", "pay"]))            # -> (2, 6)
assert shortest_trace(log, ["refund"]) is None
assert shortest_trace(["pay"], ["pay", "pay"]) is None
```

The first answer is `pay login`: the order inside the slice doesn't matter.

`missing -= need[event] > 0` works because `True` is `1` in arithmetic. If you think the interviewer will find it hard to read, write an `if`.

**Complexity.** O(n + m) time for `n` events and `m` steps. Memory is O(m).

**Follow-up: the steps must happen in the given order.** Then this window isn't enough. For each position where the slice could end, track the latest start that has matched the first `i` steps. That is a small dynamic programming table, O(n · m).

### Problem 8: Stretches that cancel out

You have daily changes of an account balance, positive and negative. Count the stretches of consecutive days whose total equals `target`. A target of 0 finds periods where the balance came back to the same value.

#### Solution

**Idea.** Negative numbers mean no sliding window. Use prefix sums. The total of a stretch is `prefix[end] - prefix[start]`. So at each day, count how many earlier prefixes equal `current - target`. A dictionary holds those counts.

Start the dictionary with `{0: 1}`: the empty prefix. Without it, you miss every stretch that begins on the first day.

```python
import random
from collections import Counter


def count_stretches(changes: list[int], target: int) -> int:
    earlier = Counter({0: 1})
    running = found = 0
    for change in changes:
        running += change
        found += earlier[running - target]     # Counter gives 0 for a missing key
        earlier[running] += 1
    return found


def slow(changes: list[int], target: int) -> int:
    n = len(changes)
    return sum(sum(changes[i:j]) == target
               for i in range(n) for j in range(i + 1, n + 1))


assert count_stretches([5, -5, 3, -3], 0) == 3
for _ in range(500):
    data = [random.randint(-3, 3) for _ in range(random.randint(0, 9))]
    assert count_stretches(data, 2) == slow(data, 2), data
print("500 random cases agree")                # -> 500 random cases agree
```

**Complexity.** O(n) time and memory. The slow version is O(n³), but on nine items nobody notices.

**Follow-up: return the longest stretch instead of the count.** Store the **first** position of each prefix instead of a count, and never overwrite it.

**Follow-up: find stretches divisible by 7.** Store `running % 7`. In Python, `%` with a positive number on the right is never negative, so no correction is needed.

### Problem 9: Maintenance windows

Teams send maintenance windows as `(start, end)` in minutes from midnight, in any order. Merge windows that overlap or touch. Then return the free gaps of at least `minimum` minutes inside the day (0 to 1440).

#### Solution

**Idea.** Sort by start. Compare each window with the **last merged** one. If it starts before that one ends, extend the end. Use `max`, because a short window can be completely inside a long one.

For the gaps, walk through the merged list and remember where the last window ended.

```python
Window = tuple[int, int]


def merge(windows: list[Window]) -> list[Window]:
    merged: list[Window] = []
    for start, end in sorted(windows):
        if merged and start <= merged[-1][1]:
            merged[-1] = (merged[-1][0], max(merged[-1][1], end))
        else:
            merged.append((start, end))
    return merged


def free_gaps(windows: list[Window], minimum: int, day: int = 1440) -> list[Window]:
    gaps, free_from = [], 0
    for start, end in [*merge(windows), (day, day)]:
        if start - free_from >= minimum:
            gaps.append((free_from, start))
        free_from = end
    return gaps


busy = [(600, 660), (60, 300), (90, 120), (660, 700)]
print(merge(busy))                             # -> [(60, 300), (600, 700)]
print(free_gaps(busy, 120))                    # -> [(300, 600), (700, 1440)]
assert merge([]) == []
assert free_gaps([], 60) == [(0, 1440)]
```

The extra window `(day, day)` closes the last gap, so the loop needs no special case after it. A dummy item like this is called a sentinel.

**Complexity.** O(n log n) time for the sort, O(n) memory.

**Follow-up: do it in the database.** Postgres has range types. An exclusion constraint stops overlapping bookings at write time, and `range_agg` merges ranges. Say that a check in Python alone has a race condition when two requests arrive together.

### Problem 10: Peak sessions

Each session has a start and an end second. A session that ends at 10 doesn't overlap one that starts at 10. Return the highest number of open sessions and the first second when it happened.

#### Solution

**Idea.** Don't compare sessions with each other. Turn each one into two events: `+1` at the start, `-1` at the end. Sort the events by time and keep a running count. This is called a sweep line.

Tuples sort by time first, then by the second value. `-1` comes before `+1`, so at the same second we close before we open. That is exactly the half-open rule.

```python
def peak_sessions(sessions: list[tuple[int, int]]) -> tuple[int, int | None]:
    events = sorted(
        event
        for start, end in sessions
        for event in ((start, 1), (end, -1))
    )
    current = peak = 0
    peak_at = None
    for second, change in events:
        current += change
        if current > peak:
            peak, peak_at = current, second
    return peak, peak_at


print(peak_sessions([(0, 10), (5, 20), (10, 15), (12, 14)]))  # -> (3, 12)
assert peak_sessions([(0, 10), (10, 20)]) == (1, 0)
assert peak_sessions([]) == (0, None)
```

**Complexity.** O(n log n) time, O(n) memory.

**Follow-up: times are the 86,400 seconds of one day and there are 100 million sessions.** Don't sort. Use an array of 86,400 counters: add 1 at the start and subtract 1 at the end. Then `accumulate` gives the count for each second. That is O(n + seconds) with fixed memory, and several workers can each build an array and add them together.

### Problem 11: Wait for a better price

You have the price of a product for each day. For each day, say how many days a customer had to wait for a **lower** price. Use 0 when no lower price came.

#### Solution

**Idea.** Keep a stack of days that still wait for a lower price. When a new price arrives, it answers every waiting day with a higher price. Those days are always at the top of the stack, because the prices in the stack never go down from bottom to top. This is called a **monotonic stack**.

```python
def days_to_lower(prices: list[int]) -> list[int]:
    wait = [0] * len(prices)
    waiting: list[int] = []                    # positions, prices never decrease
    for day, price in enumerate(prices):
        while waiting and prices[waiting[-1]] > price:
            earlier = waiting.pop()
            wait[earlier] = day - earlier
        waiting.append(day)
    return wait


print(days_to_lower([50, 60, 55, 40, 45]))     # -> [3, 1, 1, 0, 0]
assert days_to_lower([5, 5, 5]) == [0, 0, 0]   # equal isn't lower
assert days_to_lower([3, 2, 1]) == [1, 1, 0]
assert days_to_lower([]) == []
```

**Complexity.** O(n) time: each day enters the stack once and leaves at most once. O(n) memory.

**Follow-up: how would you spot this pattern in another question?** The words are "next greater", "next smaller" or "how long until". If you catch yourself scanning forward from every item, a stack of unanswered items usually removes the inner loop.

## Recap

- Ask about size, order, duplicates, negatives and "no answer" before you code.
- State the simple solution and its cost, then improve it.
- Hash map: "have I seen it?" in O(1). Look up before you store.
- Two pointers: sorted data, O(1) memory. Be ready to explain why no answer is skipped.
- Sliding window: consecutive items. Both edges only move forward, so it's O(n).
- Prefix sums with a dictionary: range sums with negative numbers. Start with `{0: 1}`.
- Intervals: sort by start, and agree whether touching means overlapping.
- Watch the hidden loops: `in` on a list, `pop(0)`, slices, and `+=` on strings.
- Test with `assert`: normal, empty, one item, tie. Random checks against the slow version find the rest.
