---
title: How Dicts, Lists and Strings Work Inside
summary: "The data structures behind dict, set, list and str, so that you can explain each entry of the complexity table and spot the accidental quadratic loop."
level: advanced
tags: [python, data-structures, complexity, hashing, internals]
checked: 2026-12-23
---

## Overview

Four built-in types carry most Python programs. Each one is a simple idea implemented carefully in C:

- `list`: an array of pointers with some spare room at the end.
- `dict`: a hash table that remembers insertion order.
- `set`: a hash table with keys only.
- `str`: an immutable array of characters.

Interviewers ask for two reasons. In coding rounds you must state complexity, and "O(1)" needs a reason. In design and debugging rounds, many slow endpoints are one wrong structure inside a loop.

**Big O** describes how work grows with the size `n`. O(1) means constant, O(n) means proportional to the size, and O(n²) means that double the data takes four times as long. **Amortised** O(1) means that single operations may be slow, but the average over many is constant.

> [!NOTE]
> **Coming from Swift, Kotlin or Dart:** `list` is like `Array`, `ArrayList` or `List`, but it always stores references. `dict` keeps insertion order, like Kotlin's `LinkedHashMap` and Dart's default `Map`, and unlike Swift's `Dictionary`. Swift arrays copy when assigned (copy-on-write). Python lists never do: two names share one list.

## How it works under the hood

### List: an array with spare room

A list object holds a pointer to an array of pointers, its length, and its **capacity**. The values live elsewhere on the heap.

- `items[i]` calculates an address, so it is O(1) for any index.
- `append` writes into the spare room. When the room is full, CPython allocates a larger array and may have to copy all pointers.
- `insert(0, x)` and `pop(0)` must move every other pointer, so they are O(n).

The new capacity is about 1/8 larger than needed. This is the growth on one machine, while appending one item at a time:

```text
length when it grew:   1   5   9   17   25   33   41   53   65
new capacity:          4   8  16   24   32   40   52   64   76
```

**Why is append amortised O(1)?** Capacity grows in proportion to the size, so the longer the list, the rarer a resize. The total copying for `n` appends is a constant times `n`. One append can still be slow, which matters only in very strict latency work.

### Dict: a hash table in two parts

A dict finds a key without searching. It calls `hash(key)`, a function that turns the key into an integer, and uses that number to choose a slot.

Since Python 3.6, CPython uses a **compact** layout with two arrays:

1. A small, sparse **index table**. Each slot is empty or holds a position in the second array.
2. A dense **entries array**, in insertion order: hash, key, value.

```mermaid
flowchart TD
  K["key: city"] --> H["hash, keep the low bits: slot 5"]
  H --> I["index table, slot 5 holds 1"]
  I --> E["entries, position 1"]
  E --> C{"Same hash and equal key?"}
  C -->|yes| V["return value"]
  C -->|no| N["try next slot"]
  N --> I
```

The benefits: iteration walks the dense array, which is fast and gives insertion order (a language guarantee since 3.7). The sparse part is small, because its slots can be one byte each.

### Collisions

Two different keys can lead to the same slot. That is a **collision**. CPython then tries another slot, using a formula that mixes in the other bits of the hash. This is **open addressing**: everything stays in the table, with no linked lists.

To compare keys, it checks identity first, then the stored hash, and only then calls `==`. So most wrong slots are rejected by one integer comparison.

If many keys have the same hash, every lookup walks through all of them. The worst case is O(n) for one lookup and O(n²) to build the dict.

```python
class BadKey:
    comparisons = 0

    def __init__(self, value):
        self.value = value

    def __hash__(self):
        return 1  # every key lands in the same place

    def __eq__(self, other):
        BadKey.comparisons += 1
        return self.value == other.value


table = {BadKey(n): n for n in range(100)}
print(len(table), BadKey.comparisons)  # -> 100 4950
```

100 inserts needed 4950 comparisons, which is 0 + 1 + 2 + ... + 99.

An attacker could send thousands of such keys in one JSON body. To prevent that, Python mixes a random value, chosen per process, into the hash of `str` and `bytes`. So `hash("a")` differs between runs. **Never store it or use it to choose a shard.**

### Resizing and deletion

A dict stays at most two thirds full. When that limit is reached, it builds a larger table and places all keys again. The stored hashes are reused, so your `__hash__` isn't called again. Like list growth, this is amortised O(1).

Deleting a key marks its place as "was used" so that later searches don't stop too early. The table does **not** shrink when you delete:

```python
import sys

data = {n: n for n in range(1000)}
full = sys.getsizeof(data)
for n in range(990):
    del data[n]

print(len(data), sys.getsizeof(data) == full)  # -> 10 True
print(sys.getsizeof(dict(data)) < full / 10)   # -> True
```

A dict that was once huge keeps its memory. Copy it, or build a new one, to get it back.

### What can be a key

A key must be **hashable**: its hash never changes during its life, and equal objects have equal hashes. Immutable built-ins qualify. Lists, dicts and sets do not. A tuple is hashable only if all its items are.

Equal numbers have equal hashes, even across types. This gives a classic puzzle:

```python
print(hash(1) == hash(1.0) == hash(True))  # -> True
print({1: "a", True: "b", 1.0: "c"})       # -> {1: 'c'}
```

All three are the same key. The **first key** stays and the **last value** wins.

### Set: keys only

A `set` is a hash table with a hash and a key per slot, in one array. It does not use the compact two-part layout, so it does **not** keep insertion order.

- `x in items` is O(1) on average for a set, and O(n) for a list.
- `a & b` walks the smaller set and looks up in the larger one.
- `a | b` and `a - b` are also linear in the sizes, not quadratic.

A set uses clearly more memory than a list of the same length, because it needs empty slots and stores hashes.

### String: immutable, with a flexible width

A `str` is a sequence of Unicode **code points**. CPython looks at the widest character and stores the **whole** string with 1, 2 or 4 bytes per character (PEP 393). Indexing and `len()` are therefore O(1).

One emoji makes every character in that string four bytes wide. On one machine:

```text
1000 x "a"                    1041 bytes
1000 x Cyrillic letter        2058 bytes
1000 x "a" plus one emoji     4064 bytes
```

Because strings are immutable:

- Every "change" creates a new string. Slicing copies.
- The hash can be calculated once and stored inside the object, so repeated dict lookups are cheap.
- Two names can safely share one string.

### Why `+=` on strings is dangerous

In theory, building a string with `+=` copies everything each time: 1 + 2 + 3 + ... characters, which is O(n²).

In practice CPython has a trick. If nothing else refers to the string, it tries to extend it in place. So a simple loop looks fast, until something else holds a reference. The two loops below differ only in one line, `keep = text`. Times are in milliseconds, on one machine:

```text
lines     simple +=     += with a second reference     "".join
20,000        0.8                   25                    0.6
40,000        1.7                   98                    1.1
80,000        3.0                  382                    2.2
```

In the middle column, double the lines takes four times as long. That is what quadratic looks like. Use `"".join(parts)` or `io.StringIO`, which don't depend on a trick.

### Sorting: Timsort and Powersort

`sorted()` and `list.sort()` use a merge sort made for real data, known as **Timsort**. It looks for **runs**, parts that are already in order, and merges them. Since 3.11 it decides the order of merges with a better rule called **Powersort**.

- Worst case O(n log n). Already sorted input is O(n).
- It is **stable**: equal items keep their original order.
- It needs up to O(n) extra memory.

We can count comparisons to see the effect:

```python
import random


class Item:
    count = 0

    def __init__(self, value):
        self.value = value

    def __lt__(self, other):
        Item.count += 1
        return self.value < other.value


def comparisons(values):
    Item.count = 0
    sorted(Item(v) for v in values)
    return Item.count


ordered = list(range(1000))
shuffled = random.Random(1).sample(ordered, 1000)
print("sorted  ", comparisons(ordered))
print("reversed", comparisons(ordered[::-1]))
print("two runs", comparisons(ordered[500:] + ordered[:500]))
print("shuffled", comparisons(shuffled))
```

```text
sorted   999
reversed 999
two runs 1026
shuffled 8652
```

Adding a few rows to a sorted list and sorting again is therefore cheap.

### The complexity table, with reasons

| Operation | Cost | Why |
| --- | --- | --- |
| `list[i]` | O(1) | Address calculation |
| `list.append`, `list.pop()` | O(1) amortised | Spare room at the end |
| `list.insert(0, x)`, `list.pop(0)` | O(n) | All pointers move |
| `x in list` | O(n) | Compares one by one |
| `list[a:b]` | O(b - a) | Copies pointers |
| `dict[k]`, `k in dict` | O(1) average | Hash selects the slot |
| `x in set` | O(1) average | Same |
| `sorted(list)` | O(n log n) | Merge sort, O(n) if ordered |
| `s1 + s2` | O(n + m) | New string |
| `x in str` | O(n) typical | Scans the text |
| `deque.appendleft` | O(1) | Linked blocks |
| `len(x)` | O(1) | Stored in the object |

> [!SENIOR]
> Big O hides constants. For ten items, a list scan can beat a set. For a million, memory layout matters: a list of integers is an array of pointers to objects, while a NumPy array holds the numbers side by side. Say which size you expect before you choose.

## Code examples

### A simplified compact dict

This version leaves out deletion. It shows the index table, the entries and the resize.

```python
class MiniDict:
    def __init__(self):
        self._index = [None] * 8
        self._entries = []  # (hash, key, value) in insertion order

    def _find(self, key, hashed):
        mask = len(self._index) - 1  # size is a power of two
        slot = hashed & mask
        while (pos := self._index[slot]) is not None:
            stored_hash, stored_key, _ = self._entries[pos]
            if stored_hash == hashed and stored_key == key:
                return slot, pos
            slot = (slot + 1) & mask  # real dict: a smarter jump
        return slot, None

    def __getitem__(self, key):
        _, pos = self._find(key, hash(key))
        if pos is None:
            raise KeyError(key)
        return self._entries[pos][2]

    def __iter__(self):
        return (key for _, key, _ in self._entries)
```

Writing needs one more step: grow before the table is two thirds full.

```python
class WritableMiniDict(MiniDict):
    def __setitem__(self, key, value):
        hashed = hash(key)
        slot, pos = self._find(key, hashed)
        if pos is not None:
            self._entries[pos] = (hashed, self._entries[pos][1], value)
            return
        self._index[slot] = len(self._entries)
        self._entries.append((hashed, key, value))
        if len(self._entries) * 3 >= len(self._index) * 2:
            self._grow()

    def _grow(self):
        self._index = [None] * (len(self._index) * 2)
        for pos, (hashed, _, _) in enumerate(self._entries):
            self._index[self._find_free(hashed)] = pos

    def _find_free(self, hashed):
        mask = len(self._index) - 1
        slot = hashed & mask
        while self._index[slot] is not None:
            slot = (slot + 1) & mask
        return slot
```

```python
ages = WritableMiniDict()
for name, age in [("Ana", 31), ("Bo", 25), ("Cy", 40), ("Ana", 32)]:
    ages[name] = age
for n in range(20):
    ages[n] = n * n

print(ages["Ana"], ages[19])  # -> 32 361
print(list(ages)[:4])         # -> ['Ana', 'Bo', 'Cy', 0]
```

Updating "Ana" kept her first position, as a real dict does. Resizing moved only small integers. The entries stayed where they were.

### Choosing the structure

Finding duplicates between two lists is the most common quadratic loop in reviews.

```python
def shared_slow(first, second):
    return [x for x in first if x in second]  # scans second each time


def shared_fast(first, second):
    lookup = set(second)  # one pass
    return [x for x in first if x in lookup]


a, b = [5, 1, 9, 3], [3, 4, 5]
print(shared_slow(a, b), shared_fast(a, b))  # -> [5, 3] [5, 3]
```

With 100,000 items on one machine, one failed or late `in` check took about 400 microseconds in the list and 0.04 in the set. Repeat that 100,000 times and it is 40 seconds against a few milliseconds.

### A queue: list or deque

`pop(0)` moves everything. `collections.deque` is a chain of small blocks and is fast at both ends.

```python
from collections import deque

recent = deque(maxlen=3)
for page in ["home", "cart", "pay", "done"]:
    recent.append(page)

print(list(recent))      # -> ['cart', 'pay', 'done']
print(recent.popleft())  # -> cart
```

On one machine, 50,000 inserts at the front took 226 ms with a list and 1.3 ms with a deque. The trade-off: indexing in the middle of a deque is O(n).

## Pitfalls and interview traps

> [!TRAP]
> "Dict lookup is O(1)." Say "O(1) **on average**". With many collisions it is O(n), and hashing a long string for the first time costs time proportional to its length.

> [!TRAP]
> "Sets keep insertion order like dicts." They don't. The layout is different. If you need unique items in order, use `dict.fromkeys(items)`.

> [!TRAP]
> "`x in big_list` is one operation, so the loop is O(n)." The hidden scan makes it O(n²). Look for `in`, `index`, `count`, `remove`, `pop(0)` and slicing inside loops.

> [!TRAP]
> Changing an object that is used as a key. If its hash depends on a mutable attribute, the entry can't be found any more, although it is still in the dict. Use frozen dataclasses or tuples as keys.

> [!WARNING]
> Adding or removing keys while iterating a dict raises `RuntimeError: dictionary changed size during iteration`. With a list there is no error, only skipped items, which is worse. Iterate over a copy or build a new collection.

## Interview questions

### Q1. How does a Python list work internally?

It is a dynamic array of pointers. The object stores the length, the capacity and a pointer to that array. The elements are separate objects.

Index access is O(1), because it is an address calculation. Appending is amortised O(1), because the array keeps spare room and grows by about one eighth when it is full. Inserting or removing at the front is O(n), because all the pointers move. If I need both ends, I use `collections.deque`. If I need millions of numbers, I use NumPy, because it stores the values themselves.

### Q2. How does a dict find a value?

It computes the hash of the key and uses the low bits to choose a slot in an index table. The slot holds a position in an array of entries. There it compares the stored hash and then the key. If they match, it returns the value.

If another key is there, it tries the next slot from a fixed sequence until it finds the key or an empty slot. The table is never more than two thirds full, so the search is short. That is why a lookup is O(1) on average, whatever the size of the dict.

### Q3. Why do dicts keep insertion order?

Because of the compact layout. The entries are stored in a dense array in the order they were added, and a separate small table holds the positions. Iteration simply walks the dense array.

It came with Python 3.6 as a memory optimisation, and it became a language guarantee in 3.7. Updating an existing key keeps its position. Deleting it and adding it again moves it to the end. Two dicts with the same items in a different order are still equal. If order must count in the comparison, `OrderedDict` does that.

### Q4. What does this print?

```python
class Point:
    def __init__(self, x):
        self.x = x

    def __eq__(self, other):
        return self.x == other.x

    def __hash__(self):
        return hash(self.x)


p = Point(1)
seen = {p}
p.x = 2
print(p in seen, len(seen))       # -> False 1
print(Point(1) in seen)           # -> False
```

`False 1`, then `False`.

The set stored `p` with the hash of 1. After the change, looking up `p` uses the hash of 2 and finds an empty slot. Looking up `Point(1)` finds the right slot and the same hash, but the equality check compares 1 with 2.

The object is in the set and can't be found. A hash must depend only on values that never change. I would use `@dataclass(frozen=True)`.

### Q5. Why must equal objects have equal hashes?

Because the hash chooses where to look. If `a == b` but their hashes differ, a dict looks in the wrong slot for `b` and never compares it with `a`. You would get two entries for the same logical key.

The opposite isn't required. Different objects may share a hash, and that is a normal collision. In Python, when a class defines `__eq__` without `__hash__`, its instances become unhashable. That is a protection against this bug.

### Q6. What is wrong with this code?

```python
def build_csv(rows):
    text = ""
    for row in rows:
        text += ",".join(row) + "\n"
    return text


def unique(rows):
    result = []
    for row in rows:
        if row not in result:
            result.append(row)
    return result
```

Both functions can be quadratic.

In `build_csv`, each `+=` may copy the whole text so far. CPython often avoids it, but only while no other reference exists, so I wouldn't rely on it. I would collect the lines and use `"\n".join`, or better, use the `csv` module, because this code also breaks when a value contains a comma.

In `unique`, `row not in result` scans the list each time. I would use `list(dict.fromkeys(rows))`, with each row converted to a tuple so that it is hashable.

### Q7. How does Python store strings, and why does it matter?

As an array of code points, with one, two or four bytes per character. The widest character decides the width for the whole string. That keeps indexing O(1) and makes plain ASCII text compact.

It matters in two situations. One emoji in a large text can make it four times bigger in memory. And `len()` counts code points, not bytes and not what a user sees as one character. A database column limit, a push notification limit in bytes and a character counter on the client can all give different numbers. I encode to UTF-8 when I need bytes.

### Q8. What sorting algorithm does Python use, and what does "stable" mean?

It uses Timsort, a merge sort that takes advantage of parts that are already ordered. Since 3.11 the merge order follows the Powersort rule. The worst case is O(n log n), and ordered input is O(n).

Stable means that items that compare equal keep their original order. This lets me sort by several keys in steps: first by name, then by department, and inside each department the names stay ordered. For mixed directions this is often simpler than one complicated key. The `key` function is called once per item, not once per comparison.

### Q9. Set or list: when is the list better?

When I need order, duplicates or index access. Also when the collection is small, or when I only iterate. A list uses much less memory and is faster to walk.

A set wins as soon as I test membership repeatedly on more than a handful of items. But building the set costs O(n), so for **one** check on an existing list, scanning is fine. The items must also be hashable. A common pattern is to keep the list for order and build a set beside it for the lookups.

### Q10. Why does `hash("abc")` change between runs, and what breaks because of it?

String hashes include a random value created when the process starts. Without it, an attacker could prepare many keys with the same hash, send them in one request, and make our dict operations quadratic. That is a denial-of-service attack.

What breaks is any code that assumes the value is the same everywhere: choosing a shard or a cache node with `hash(user_id) % n`, or saving the hash. Two workers would choose differently. For that I use a stable function such as `hashlib.sha256` or a CRC. Setting `PYTHONHASHSEED` can make a test repeatable, but I wouldn't set it in production.

### Q11. Are dict and list operations thread-safe?

Single operations are safe for the structure itself. `d[key] = value` or `items.append(x)` from two threads doesn't corrupt anything. In the default build the GIL gives that, and in the free-threaded build each container has its own small lock.

Combined operations are not atomic. "If the key is missing, add it" can run twice. `d[key] += 1` can lose an update. For these I use a lock, `queue.Queue`, or one counter per thread that I add up later. I also avoid iterating over a dict while another thread changes it, and take a copy first.

### Q12. An endpoint takes 200 ms with test data and 40 seconds for one large customer. Where do you look?

A jump like that points to quadratic work. If the large customer has 15 times more rows and the time grows about 200 times, that is close to the square.

There are two usual suspects. The first is one query per row, which I check by counting queries. If the time is CPU, I look at loops with a hidden scan: `in` on a list, `list.index`, `pop(0)`, or matching two lists with a nested loop. A profiler shows it quickly, because one line holds nearly all the time.

The fix is normally an index in memory: build a dict by id once, then look up. Often it is better to let the database do the join.

> [!SENIOR]
> Add the prevention. Test with realistic sizes: one test that runs with n and 4n and fails if the time grows much more than four times, or that counts operations. Small fixtures hide every quadratic bug until your best customer finds it.

### Q13. You need to keep ten million user ids in memory for fast membership checks. What do you use?

First I ask whether it must be in the process. Each worker would hold its own copy, and it has to be refreshed.

A Python set of ten million integers takes close to 600 MB (measured on one machine), because each slot stores a hash and a pointer, and each integer is an object. Alternatives, by need:

- a sorted NumPy array with binary search: 8 bytes per id
- a bitmap, if the ids are dense integers: about one bit per possible id
- a Bloom filter, if rare false positives are acceptable, with a real check behind it
- a Redis set, or an indexed table in Postgres, if several services share it

For most services I would start with the indexed table and measure. A lookup by primary key is often fast enough, and it is always up to date.

### Q14. How would you explain "amortised O(1)" and when does it stop being good enough?

A single append is usually one write. Sometimes the array is full and everything is copied. Because the array grows by a proportion, copies become rarer as it gets longer, so the total cost of `n` appends is proportional to `n`. Divided by `n`, each one is constant.

It stops being good enough when one slow operation matters more than the average: audio, trading, or a lock held during the append. Then I allocate the size in advance, for example `[None] * n` or a fixed ring buffer, so that no resize happens in the critical part. In a normal web service this never matters.

## Problem solving

### Problem 1: Join orders to customers

This function is fine in tests and takes minutes in production. Rewrite it and give the complexity before and after.

```python
def attach_names(orders, customers):
    result = []
    for order in orders:
        for customer in customers:
            if customer["id"] == order["customer_id"]:
                result.append({**order, "name": customer["name"]})
                break
    return result


orders = [{"id": 1, "customer_id": 7}, {"id": 2, "customer_id": 9}]
customers = [{"id": 9, "name": "Bo"}, {"id": 7, "name": "Ana"}]
print([o["name"] for o in attach_names(orders, customers)])  # -> ['Ana', 'Bo']
```

#### Solution

Build an index once, then look up.

```python
def attach_names_fast(orders, customers):
    names = {c["id"]: c["name"] for c in customers}
    return [
        {**order, "name": names[order["customer_id"]]}
        for order in orders
        if order["customer_id"] in names
    ]


print(attach_names_fast(orders, customers) == attach_names(orders, customers))
# -> True
```

Before: O(orders × customers). After: O(orders + customers), with O(customers) extra memory.

Two follow-up points earn credit. If ids are repeated, the original takes the **first** match and the dict keeps the **last**, so say which you want. And if both lists come from the same database, one join is better than either version.

### Problem 2: Count distinct visitors in a sliding window

Events arrive in time order as `(second, user)`. After each event, return how many different users were seen in the last 10 seconds, including the current one. It must handle a long stream.

#### Solution

Use a deque for the window and a dict that counts events per user.

```python
from collections import deque


def distinct_in_window(events, seconds=10):
    window = deque()
    counts = {}
    for now, user in events:
        window.append((now, user))
        counts[user] = counts.get(user, 0) + 1
        while window[0][0] <= now - seconds:
            _, old = window.popleft()
            counts[old] -= 1
            if counts[old] == 0:
                del counts[old]
        yield len(counts)


events = [(0, "ana"), (3, "bo"), (5, "ana"), (12, "cy"), (16, "cy")]
print(list(distinct_in_window(events)))  # -> [1, 2, 2, 3, 1]
```

Check one step: at second 12 the event from second 0 leaves, but "ana" also has one at second 5, so three users remain. At second 16 the events from 3 and 5 are gone, and only "cy" is left.

Each event enters and leaves the window once, so the work is amortised O(1) per event. With a list and `pop(0)` it would be O(window). Deleting users with a zero count keeps memory bounded by the window.

## Recap

- A list is an array of pointers with spare room. Fast at the end, slow at the front.
- Appending is amortised O(1), because the array grows in proportion to its size.
- A dict has a sparse index table and a dense entries array. That gives fast lookup and insertion order.
- Collisions are solved by trying other slots. Lookup is O(1) on average and O(n) at worst.
- A dict doesn't shrink after deletions. Copy it to recover memory.
- Keys need a stable hash, and equal keys need equal hashes. String hashes change per process.
- A set has no order. Use `dict.fromkeys` for unique items in order.
- Strings use 1, 2 or 4 bytes per character. Build long ones with `join`.
- Sorting is stable, O(n log n), and close to O(n) for nearly ordered data.
- Look for hidden scans inside loops: `in` on a list, `pop(0)`, nested matching.
