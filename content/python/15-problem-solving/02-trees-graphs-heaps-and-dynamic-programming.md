---
title: Trees, Graphs, Heaps and Dynamic Programming
summary: "Short Python templates for BFS, DFS, topological sort, Dijkstra, heaps, binary search and dynamic programming, then eleven original problems that use them."
level: advanced
tags: [python, coding, algorithms, graphs, dynamic-programming]
checked: 2026-12-23
---

## Overview

These topics sound academic, but backend work is full of them. Comments and folders are trees. Services that depend on each other are a graph. A job scheduler is a heap. "Did you mean ...?" is dynamic programming.

You don't need fifty algorithms. You need about seven templates that you can write without thinking, and the skill to see which one fits. The hard part of the round is usually to **turn the story into a tree, a graph or a table**.

This topic gives you each template in its smallest form, then eleven problems. The routine for the round itself (questions, example, cost, code, tests) is covered in the Arrays, Strings and Hash Maps topic.

## Choose the template

| The question says | Use |
| --- | --- |
| Fewest steps, all steps cost the same | BFS |
| Visit everything, is it connected | DFS or BFS |
| "Must come before" | Topological sort |
| Cheapest route, different costs | Dijkstra |
| Next smallest, top k | Heap |
| Smallest value that works | Binary search on the answer |
| Best total, number of ways | Dynamic programming |

```mermaid
flowchart TD
  A{"Things with links?"} -->|yes| B{"Links have costs?"}
  A -->|no| C{"Repeated choices?"}
  B -->|yes| D["Dijkstra"]
  B -->|no| E["BFS or DFS"]
  C -->|yes| F["Dynamic programming"]
  C -->|no| G["Heap or binary search"]
```

In Python a graph is usually a dictionary: each node maps to its neighbours. This is an **adjacency list**. In the complexities below, `V` is the number of nodes and `E` is the number of links.

> [!NOTE]
> **Coming from Swift, Kotlin or Dart:** Kotlin has `PriorityQueue` as a class. Python has functions (`heapq.heappush`, `heapq.heappop`) that work on a normal `list`, and the smallest item comes out first. Recursion is also different: Python stops at about 1,000 nested calls by default, much earlier than a compiled language.

## The templates

### BFS: fewest steps

Breadth-first search visits all nodes at distance 1, then distance 2, and so on. It needs a queue. The first time you reach a node, you have the shortest way to it.

```python
from collections import deque

calls = {
    "gateway": ["orders", "users"],
    "orders": ["billing", "stock"],
    "users": ["billing"],
    "billing": ["ledger"],
}


def hops(graph: dict[str, list[str]], start: str) -> dict[str, int]:
    distance = {start: 0}                      # also works as "seen"
    queue = deque([start])
    while queue:
        node = queue.popleft()
        for neighbour in graph.get(node, []):
            if neighbour not in distance:
                distance[neighbour] = distance[node] + 1
                queue.append(neighbour)
    return distance


print(hops(calls, "gateway"))
```

```text
{'gateway': 0, 'orders': 1, 'users': 1, 'billing': 2, 'stock': 2, 'ledger': 3}
```

Mark a node as seen when you **add** it to the queue, not when you take it out. Otherwise the same node enters the queue many times. The cost is O(V + E).

### DFS: go deep, then come back

Depth-first search follows one path to the end first. Recursion is the shortest way to write it. With your own stack, depth isn't limited.

```python
def reachable(graph: dict[str, list[str]], start: str) -> set[str]:
    seen = {start}
    stack = [start]
    while stack:
        node = stack.pop()
        for neighbour in graph.get(node, []):
            if neighbour not in seen:
                seen.add(neighbour)
                stack.append(neighbour)
    return seen


chain = {str(i): [str(i + 1)] for i in range(50_000)}
print(len(reachable(chain, "0")))              # -> 50001
```

A recursive version of this function would raise `RecursionError` on that chain. The cost is O(V + E).

### Topological sort: what must come first

A topological order puts each item after everything it depends on. Count the open dependencies of each item. Take the ones with zero, and lower the count of the items that waited for them. If some items never reach zero, there is a cycle.

The standard library does it for you:

```python
from graphlib import CycleError, TopologicalSorter

needs = {"api": {"database", "cache"}, "worker": {"database"}, "database": {"disk"}}
order = list(TopologicalSorter(needs).static_order())
assert order.index("disk") < order.index("database") < order.index("api")

try:
    list(TopologicalSorter({"a": {"b"}, "b": {"a"}}).static_order())
except CycleError as error:
    print(error.args[0])                       # -> nodes are in a cycle
```

Say that you know `graphlib`, then ask whether you should write it by hand. Problem 6 shows the manual version.

### Heaps: the next smallest item

A heap keeps the smallest item at index 0. Push and pop cost O(log n). Finding the smallest costs O(1).

The common use is **top k from a stream**: keep only `k` items, with the weakest one at the front, ready to be replaced.

```python
import heapq
from collections.abc import Iterable


def slowest(durations: Iterable[int], k: int) -> list[int]:
    if k <= 0:
        return []
    heap: list[int] = []
    for ms in durations:
        if len(heap) < k:
            heapq.heappush(heap, ms)
        elif ms > heap[0]:
            heapq.heapreplace(heap, ms)        # pop the smallest, push the new one
    return sorted(heap, reverse=True)


print(slowest(iter([120, 30, 900, 45, 310, 880]), 3))         # -> [900, 880, 310]
```

This is O(n log k) time and O(k) memory. In real code, `heapq.nlargest(k, durations)` does the same.

For the **largest** item first, push negative numbers. Since Python 3.14 there are also max-heap functions:

```python
import heapq

jobs = [3, 9, 5]
heapq.heapify_max(jobs)
print(heapq.heappop_max(jobs))                 # -> 9
```

### Dijkstra: cheapest route

Dijkstra is BFS with a heap in place of the queue. It always continues from the cheapest node it knows. Costs must not be negative.

```python
import heapq

Graph = dict[str, dict[str, int]]              # node -> {neighbour: cost}


def cheapest(graph: Graph, start: str) -> dict[str, int]:
    best = {start: 0}
    heap = [(0, start)]
    while heap:
        cost, node = heapq.heappop(heap)
        if cost > best[node]:
            continue                           # an old, worse entry
        for neighbour, price in graph.get(node, {}).items():
            new_cost = cost + price
            if new_cost < best.get(neighbour, float("inf")):
                best[neighbour] = new_cost
                heapq.heappush(heap, (new_cost, neighbour))
    return best


latency = {"eu": {"us": 80, "me": 40}, "me": {"asia": 60}, "us": {"asia": 150}}
print(cheapest(latency, "eu"))   # -> {'eu': 0, 'us': 80, 'me': 40, 'asia': 100}
```

`heapq` can't change the cost of an item that is already inside. So we push a second entry and skip the old one when it comes out. The cost is O((V + E) log V).

### Binary search: halve the range

On a sorted list, use `bisect`. `bisect_left` gives the first position where the value could go, and `bisect_right` gives the position after equal values.

```python
from bisect import bisect_left, bisect_right

seconds = [10, 20, 20, 20, 35]
first, after = bisect_left(seconds, 20), bisect_right(seconds, 20)
print(first, after, after - first)             # -> 1 4 3
```

The stronger idea is binary search **on the answer**. If "10 workers are enough" means that 11 are also enough, you can search for the smallest number that works. Problem 8 uses it.

### Dynamic programming: solve each small problem once

Dynamic programming (DP) means: the big answer is built from smaller answers, and the small ones repeat. So you save them. There are two ways to write it.

**Top down:** write the recursion, then add a cache. **Bottom up:** fill a table from small to large.

Example: a client can retry after 1, 2 or 5 seconds. In how many ways can the waits add up to exactly `n` seconds?

```python
from functools import cache

WAITS = (1, 2, 5)


@cache
def ways(n: int) -> int:
    if n == 0:
        return 1
    return sum(ways(n - wait) for wait in WAITS if wait <= n)


def ways_table(n: int) -> int:
    table = [1] + [0] * n                      # table[i] = ways to wait i seconds
    for i in range(1, n + 1):
        table[i] = sum(table[i - wait] for wait in WAITS if wait <= i)
    return table[n]


print(ways(5), ways_table(5), ways(100) == ways_table(100))   # -> 9 9 True
```

Four steps get you from story to code:

1. **State:** what does one saved answer mean? Say it in one sentence.
2. **Choice:** which options lead to this state?
3. **Base case:** which answer do I know without work?
4. **Order:** are the smaller answers ready when I need them?

> [!TIP]
> In an interview, write the cached recursion first. It follows your explanation and is hard to get wrong. Move to a table when the depth is a problem or when the interviewer asks for less memory.

## Pitfalls and interview traps

> [!TRAP]
> **Recursion depth.** The default limit is 1,000 nested calls. A linked chain of 5,000 comments breaks a recursive solution. Raising it with `sys.setrecursionlimit` is a weak fix. Use your own stack, or fill a table.

> [!TRAP]
> **Ties in a heap of tuples.** When two priorities are equal, Python compares the next item of the tuple. If that is a `dict` or a plain object, you get a `TypeError`. Put a counter in the middle: `(priority, next(counter), job)`.

> [!TRAP]
> **A heap isn't a sorted list.** Only `heap[0]` has a guaranteed place. Printing the list or using `heap[-1]` as "the largest" is a bug.

> [!TRAP]
> **`@cache` on the wrong function.** Arguments must be hashable, so a list argument fails. On a method, the cache also keeps `self` alive. And a module-level cache keeps results from one call to the next. In a coding answer, define the cached helper **inside** your function.

> [!TRAP]
> **Forgetting the parts that aren't connected.** A search from one start node sees only its own part. To visit everything, loop over all nodes and start a search from each one you haven't seen.

> [!SENIOR]
> Say where the data comes from. If the tree lives in Postgres, loading one level per query is the N+1 problem in a new form. Load all rows of the tree in one query and build it in memory, as in Problem 1, or let the database walk it with a recursive CTE.

## Interview questions

### Q1. When do you use BFS and when DFS?

I use BFS when I need the fewest steps and every step costs the same, because it reaches nodes in order of distance. I use DFS when I must explore everything or need information from the children first, for example the size of a folder.

Both cost O(V + E) time. Memory is different. BFS holds a whole level, which is a lot in a wide graph. DFS holds one path plus its waiting neighbours, which is a lot in a deep graph. In Python I'd also mention depth: recursive DFS fails after about 1,000 levels, so for data I don't control I write DFS with my own stack. If the steps have different costs, neither is right for the cheapest path, and I use Dijkstra.

### Q2. What is wrong with this scheduler?

```python
import heapq

queue: list[tuple[int, dict[str, str]]] = []
heapq.heappush(queue, (1, {"job": "email"}))
try:
    heapq.heappush(queue, (1, {"job": "report"}))
except TypeError as error:
    print(error)   # -> '<' not supported between instances of 'dict' and 'dict'
```

It works until two jobs have the same priority. Tuples compare item by item. With equal priorities, Python compares the dictionaries, and they have no order. So this bug passes simple tests and appears later in production.

I'd add a counter as the second item: `(1, next(counter), job)` with `counter = itertools.count()`. The comparison never reaches the job, and jobs with the same priority come out in the order they were added. A dataclass with `order=True` and `field(compare=False)` on the payload is the tidier version for real code.

### Q3. You need the top 10 of 10 million values. Sort or heap?

With a heap of 10 items, I read the values once. The time is O(n log k), and memory is only 10 values, so it also works for a stream or a big file. Sorting costs O(n log n) and needs all values in memory.

In Python I'd call `heapq.nlargest(10, values)`. For a small list, `sorted(values)[-10:]` is just as good, because the sort runs in C. When `k` is close to `n`, sorting wins. If the values are in Postgres, I'd do neither: `order_by(...).limit(10)` with an index on that column reads about 10 rows. It's worth saying this before writing any code.

### Q4. Why does Dijkstra fail with negative costs?

Dijkstra assumes that when a node comes out of the heap, its cost is final. That's true because every other path in the heap already costs at least as much, and adding more steps can't make it cheaper. A negative step breaks this: a path that looks worse now can become better later.

For negative costs I'd use Bellman-Ford. It relaxes every link `V - 1` times, so it costs O(V · E), and one more round tells you whether there is a negative cycle. In practice I'd first question the input. A negative cost is often a discount, and then the model may need a different state, for example "city and whether the coupon was used".

### Q5. How do you see that a problem is dynamic programming?

I look for two signs. The question asks for a best value, a count, or whether something is possible, and I'd solve it by trying choices. And different choices lead to the same smaller problem, so plain recursion repeats work.

Then I test the idea by writing the state in one sentence, for example "the fewest packs for exactly `i` items". If I can't say it, I don't have the solution yet. I also check whether a simple greedy rule works, such as "always take the biggest pack". It often fails, and a small counterexample proves it. The cost is the number of states multiplied by the choices per state, so I can give the complexity before I write the code.

### Q6. Cached recursion or a table?

They have the same complexity. Cached recursion is quicker to write, looks like the explanation, and only solves the states it needs. Its costs in Python are function calls, a dictionary for the results, and the recursion limit.

A table has no depth problem and is usually faster. It also lets me save memory: if row `i` needs only row `i - 1`, I keep two rows. The price is that I must find the right order to fill it.

I start with the cached version in an interview. In production I'd choose the table for large inputs. If I keep `functools.cache`, I'd use `lru_cache(maxsize=...)` or a cache inside the function, because an unlimited module-level cache grows for the life of the process.

### Q7. The hierarchy is in Postgres. Do you walk it in Python or in SQL?

It depends on how much of the tree I need. For one branch, or all ancestors of one node, I'd use a recursive CTE, which SQLAlchemy builds with `select(...).cte(recursive=True)`. One round trip, and only the needed rows leave the database.

For a whole small tree, such as 500 categories, I'd load all rows with one simple query, build the tree in memory in O(n), and cache it. What I'd avoid is following `node.children` lazily, because that sends one query per node.

If the tree is large and reads are frequent, I'd change the storage: a path column with `ltree`, or a closure table with one row per ancestor pair. Reads become cheap, and moving a branch becomes more expensive. I'd also protect against cycles, with a check when a parent changes.

### Q8. When would you not write the algorithm yourself?

In production, nearly always. `heapq`, `bisect` and `graphlib` are tested and already there. For heavy graph work I'd look at `networkx` for convenience, or a compiled library when speed matters. For route planning on real maps I'd use a routing engine, and for fuzzy search the trigram index of Postgres.

I'd write my own when the rules are special, the input is small, and a dependency would cost more than forty lines with tests. Then the important parts are around the algorithm: limits on input size, a timeout, protection against cycles, and moving slow work out of the event loop, because a two-second graph search in an `async` endpoint blocks every other request.

## Problem solving

### Problem 1: Build a comment thread

The database returns comments as flat rows: `(id, parent_id, text)`, sorted by creation time. A top-level comment has `parent_id` `None`. Return the lines in display order, each reply under its parent and indented by its depth. Threads can be very deep.

#### Solution

**Idea.** Group the rows by parent in one pass. Then walk from the top-level comments with a stack. A stack returns the last item first, so push the children in reverse order.

```python
from collections import defaultdict

Row = tuple[int, int | None, str]


def render(rows: list[Row]) -> list[str]:
    children: defaultdict[int | None, list[Row]] = defaultdict(list)
    for row in rows:
        children[row[1]].append(row)

    lines: list[str] = []
    stack = [(row, 0) for row in reversed(children[None])]
    while stack:
        (comment_id, _, text), depth = stack.pop()
        lines.append("  " * depth + text)
        stack.extend((row, depth + 1) for row in reversed(children[comment_id]))
    return lines


rows = [(1, None, "Great"), (2, None, "Bad"), (3, 1, "Why?"), (4, 3, "Fast"),
        (5, 1, "Same here")]
print("\n".join(render(rows)))
deep = [(i, i - 1 if i else None, "x") for i in range(5_000)]
assert len(render(deep)) == 5_000 and render([]) == []
```

```text
Great
  Why?
    Fast
  Same here
Bad
```

**Complexity.** O(n) time and memory, not counting the spaces of the indentation. Searching all rows for the children of each comment would be O(n²).

**Follow-up: a parent was deleted, so its replies point to a missing id.** They disappear silently here. Ask what the product wants: keep a "deleted" placeholder row, or show those replies at the top level.

**Follow-up: page through the thread.** Page the top-level comments, then load the replies for that page only. Indentation without a limit is also unreadable on a phone, so limit the depth.

### Problem 2: Is this search tree valid?

A colleague wrote a binary search tree by hand. For every node, **all** keys on the left must be smaller and all keys on the right must be larger. Check it.

#### Solution

**Idea.** Comparing a node only with its two children is the classic mistake. A key deep on the left can still be too large for the root. So pass down the allowed range: going left lowers the upper limit, going right raises the lower limit.

```python
from __future__ import annotations

from dataclasses import dataclass
from math import inf


@dataclass
class Node:
    key: int
    left: Node | None = None
    right: Node | None = None


def is_valid(root: Node | None) -> bool:
    stack = [(root, -inf, inf)]
    while stack:
        node, low, high = stack.pop()
        if node is None:
            continue
        if not low < node.key < high:
            return False
        stack.append((node.left, low, node.key))
        stack.append((node.right, node.key, high))
    return True


assert is_valid(Node(50, Node(20, right=Node(40)), Node(70)))
assert not is_valid(Node(50, Node(20, right=Node(60)), Node(70)))   # 60 is left of 50
assert not is_valid(Node(5, Node(5)))                               # equal keys
assert is_valid(None)
print("ok")                                    # -> ok
```

The `__future__` import lets the class use its own name in the hints. Python 3.14 and newer don't need it.

**Complexity.** O(n) time. The stack needs O(h) memory, where `h` is the height.

**Follow-up: another way?** Visit the nodes in order (left, node, right). The keys of a valid tree come out strictly increasing, so compare each key with the one before.

**Follow-up: why don't databases use this tree?** It has two children per node, so it's deep, and each level could mean one disk read. A B-tree page holds hundreds of keys, so a few levels are enough for millions of rows.

### Problem 3: Closest shared manager

Each employee has one manager, given as a dictionary. The head of the company isn't a key. For two employees, find the closest manager above both, for example to approve a transfer. A person counts as above themselves.

#### Solution

**Idea.** Walk up from the first person and store everyone on the way. Then walk up from the second person. The first one already stored is the closest.

```python
def chain(manager: dict[str, str], person: str) -> list[str]:
    """The person and everyone above, from bottom to top."""
    line = [person]
    while person in manager:
        person = manager[person]
        line.append(person)
        if len(line) > len(manager) + 1:
            raise ValueError("cycle in the hierarchy")
    return line


def shared_manager(manager: dict[str, str], a: str, b: str) -> str | None:
    above_a = set(chain(manager, a))
    return next((p for p in chain(manager, b) if p in above_a), None)


manager = {"ali": "eva", "ben": "eva", "eva": "zoe", "kim": "tom", "tom": "zoe"}
print(shared_manager(manager, "ali", "ben"))   # -> eva
print(shared_manager(manager, "ali", "kim"))   # -> zoe
assert shared_manager(manager, "ali", "eva") == "eva"
assert shared_manager(manager, "ali", "stranger") is None
```

`None` means that the two people have no manager in common. The length check stops an endless loop if bad data contains a cycle: a real chain can't be longer than the number of people.

**Complexity.** O(h) time and memory, where `h` is the height of the hierarchy.

**Follow-up: a million questions on the same tree.** Store the depth of each person and jump up in powers of two (binary lifting). Each question then costs O(log h), after O(n log h) of preparation.

### Problem 4: One person, many accounts

Support wants to merge duplicate accounts. You get the accounts, each with a set of e-mail addresses. Two accounts belong to the same person if they share an address, directly or through other accounts. Return the groups of account ids.

#### Solution

**Idea.** Accounts are nodes, and a shared address is a link. We need the connected parts. **Union-find** fits well: each group has one leader, and joining two groups means that one leader follows the other.

Remember the first account of each address. When the address appears again, join the two accounts.

```python
from collections import defaultdict


def merge_accounts(accounts: dict[int, set[str]]) -> list[list[int]]:
    leader = {account: account for account in accounts}

    def find(x: int) -> int:
        while leader[x] != x:
            leader[x] = leader[leader[x]]      # shorten the path as we walk
            x = leader[x]
        return x

    owner: dict[str, int] = {}                 # address -> first account seen
    for account, emails in accounts.items():
        for email in emails:
            first = owner.setdefault(email.lower(), account)
            leader[find(account)] = find(first)

    groups: defaultdict[int, list[int]] = defaultdict(list)
    for account in sorted(accounts):
        groups[find(account)].append(account)
    return sorted(groups.values())


accounts = {
    1: {"a@example.com"},
    2: {"b@example.com", "c@example.com"},
    3: {"A@example.com", "b@example.com"},
    4: {"d@example.com"},
}
print(merge_accounts(accounts))                # -> [[1, 2, 3], [4]]
assert merge_accounts({}) == []
```

**Complexity.** For `m` addresses in total, O(m log n) at worst with this path shortening alone. If you also attach the smaller group to the larger one, it is very close to O(m).

**Follow-up: why not DFS?** DFS is equally good when all data is there. Union-find is better when links arrive one by one, because you never search again.

**Follow-up: what could go wrong in real life?** A shared address such as `info@example.com` joins people who aren't the same person. Merge only on verified addresses, keep a log, and make the merge reversible.

### Problem 5: The warehouse robot

A warehouse is a grid with at least one cell: `.` is free, `#` is a shelf. A robot moves up, down, left or right, one cell per second. Return the fewest seconds from the top-left to the bottom-right cell, or `-1` if there is no way.

#### Solution

**Idea.** A grid is a graph: cells are nodes, and neighbours are links. Every move costs the same, so BFS. Go through the queue one level at a time and count the levels.

```python
def fewest_seconds(grid: list[str]) -> int:
    rows, cols = len(grid), len(grid[0])
    goal = (rows - 1, cols - 1)
    if grid[0][0] == "#":
        return -1
    level, seen, seconds = [(0, 0)], {(0, 0)}, 0
    while level:
        if goal in level:
            return seconds
        next_level = []
        for r, c in level:
            for cell in ((r + 1, c), (r - 1, c), (r, c + 1), (r, c - 1)):
                y, x = cell
                if not (0 <= y < rows and 0 <= x < cols) or cell in seen:
                    continue
                if grid[y][x] == ".":
                    seen.add(cell)
                    next_level.append(cell)
        level, seconds = next_level, seconds + 1
    return -1


print(fewest_seconds(["..#.", "#...", "...."]))               # -> 5
assert fewest_seconds([".#", "#."]) == -1
assert fewest_seconds(["."]) == 0
```

**Complexity.** O(rows · cols) time and memory. Each cell is visited once.

Check the borders yourself. In Python `grid[-1]` is the last row, not an error, so a missing check lets the robot jump across the warehouse.

**Follow-up: the robot can break one shelf.** Add it to the state: `(row, column, broke_one)`. The same cell can then be visited twice, once with each value.

### Problem 6: Start services in waves

Each service lists the services it needs. Services without open dependencies can start at the same time. Return the waves, or raise an error that names the services stuck in or behind a cycle. Write the sort by hand.

#### Solution

**Idea.** Count the open dependencies of each service. Everything with a count of zero is one wave. When a wave has started, lower the counts of the services that needed it. Those that reach zero form the next wave.

```python
from collections import defaultdict


def waves(needs: dict[str, set[str]]) -> list[list[str]]:
    open_count = {service: len(deps) for service, deps in needs.items()}
    needed_by: defaultdict[str, list[str]] = defaultdict(list)
    for service, deps in needs.items():
        for dep in deps:
            needed_by[dep].append(service)
            open_count.setdefault(dep, 0)      # named only as a dependency

    result = []
    wave = sorted(s for s, count in open_count.items() if count == 0)
    while wave:
        result.append(wave)
        ready = []
        for started in wave:
            for service in needed_by.get(started, []):
                open_count[service] -= 1
                if open_count[service] == 0:
                    ready.append(service)
        wave = sorted(ready)
    stuck = sorted(s for s, count in open_count.items() if count > 0)
    if stuck:
        raise ValueError(f"cycle, can't start: {stuck}")
    return result
```

Check a normal case, an empty one and a cycle:

```python
needs = {"api": {"db", "cache"}, "worker": {"db"}, "web": {"api"}, "db": set()}
print(waves(needs))        # -> [['cache', 'db'], ['api', 'worker'], ['web']]
assert waves({}) == []
try:
    waves({"a": {"b"}, "b": {"a"}, "c": {"a"}})
except ValueError as error:
    print(error)           # -> cycle, can't start: ['a', 'b', 'c']
```

**Complexity.** O(V + E), plus sorting inside each wave to make the output stable for tests.

**Follow-up: don't wait for a whole wave.** Start a service as soon as its own count is zero. `TopologicalSorter` supports this with `prepare()`, `get_ready()` and `done()`, which fits well with `asyncio` tasks.

### Problem 7: Assign jobs to workers

Jobs arrive in a fixed order, each with a duration in minutes. There are `n` workers. Each job goes to the worker who is free first (the lowest number on a tie). Return the worker for each job and the minute when everything is done.

#### Solution

**Idea.** We ask again and again "who is free first?", so use a heap. Each entry is `(free_at, worker)`. The tuple order also gives us the tie rule for free.

```python
import heapq


def assign(durations: list[int], n: int) -> tuple[list[int], int]:
    if n < 1:
        raise ValueError("need at least one worker")
    heap = [(0, worker) for worker in range(n)]   # already a valid heap
    chosen, finished = [], 0
    for minutes in durations:
        free_at, worker = heap[0]
        done = free_at + minutes
        heapq.heapreplace(heap, (done, worker))
        chosen.append(worker)
        finished = max(finished, done)
    return chosen, finished


print(assign([5, 2, 4, 1, 3], 2))              # -> ([0, 1, 1, 0, 0], 9)
assert assign([], 3) == ([], 0)
assert assign([4, 4], 5) == ([0, 1], 4)
print(assign(sorted([5, 2, 4, 1, 3], reverse=True), 2)[1])    # -> 8
```

**Complexity.** O(j log n) for `j` jobs. Scanning all workers for each job would be O(j · n).

**Follow-up: finish earlier.** If you may change the order, start the longest jobs first. The last line shows 8 minutes instead of 9. This rule is good but not always perfect: the exact optimum is a hard problem with no known fast solution.

**Follow-up: you don't know the durations.** That is the normal case. Then let free workers **pull** from one shared queue. You get the same behaviour without predicting anything.

### Problem 8: The slowest speed that is fast enough

An import has files with different numbers of rows. One worker processes one file per hour, at most `speed` rows of it. A bigger file continues in the next hour. A file that finishes early still uses its whole hour. Find the smallest `speed` that finishes within `hours`.

#### Solution

**Idea.** Calculating the speed directly is hard, but **checking** one speed is easy. If a speed is enough, every higher speed is enough too. So the answers look like no, no, no, yes, yes. Binary search finds the first yes.

```python
def smallest_speed(files: list[int], hours: int) -> int:
    if len(files) > hours:
        raise ValueError("every file needs at least one hour")

    def enough(speed: int) -> bool:
        return sum((rows + speed - 1) // speed for rows in files) <= hours

    low, high = 1, max(files, default=1)
    while low < high:
        middle = (low + high) // 2
        if enough(middle):
            high = middle                      # maybe a smaller one works too
        else:
            low = middle + 1
    return low


print(smallest_speed([30, 11, 23, 4, 20], 6))  # -> 23
assert smallest_speed([30, 11, 23, 4, 20], 5) == 30
assert smallest_speed([10], 10) == 1
```

`(rows + speed - 1) // speed` rounds up with whole numbers. `math.ceil(rows / speed)` goes through a `float`, which is not exact for very large numbers.

**Complexity.** O(n log m) for `n` files, where `m` is the largest file.

**Follow-up: shorter code?** `bisect` accepts a `range` and a `key`: `1 + bisect_left(range(1, high), True, key=enough)`. It works because `False < True`. Write the loop first, because it is easier to explain.

**Follow-up: how do you avoid an endless loop?** Every step must make the range smaller. With `middle` rounded down, `high = middle` and `low = middle + 1` always do.

### Problem 9: Fewest packs

A product is sold in packs, for example 1, 6 and 10 pieces. An order must be filled **exactly**. Return the smallest list of packs, or `None` when it's impossible.

#### Solution

**Idea.** "Take the biggest pack first" fails: for 12 pieces it gives 10 + 1 + 1, but 6 + 6 is better. So use DP.

- **State:** `best[i]` is the fewest packs for exactly `i` pieces.
- **Choice:** the last pack added.
- **Base case:** `best[0]` is 0.

Save the chosen pack for each amount, so that we can rebuild the list at the end.

```python
def fewest_packs(packs: list[int], order: int) -> list[int] | None:
    best: list[float] = [0] + [float("inf")] * order
    last = [0] * (order + 1)
    for pieces in range(1, order + 1):
        for pack in packs:
            if pack <= pieces and best[pieces - pack] + 1 < best[pieces]:
                best[pieces] = best[pieces - pack] + 1
                last[pieces] = pack
    if best[order] == float("inf"):
        return None
    chosen = []
    while order:
        chosen.append(last[order])
        order -= last[order]
    return chosen


print(fewest_packs([1, 6, 10], 12))            # -> [6, 6]
assert fewest_packs([6, 10], 14) is None
assert fewest_packs([6, 10], 0) == []
```

**Complexity.** O(order · packs) time, O(order) memory. Note that this grows with the **size of the number**, not with the length of the input. An order of 50 million pieces needs a different idea.

**Follow-up: each pack type has limited stock.** Then one amount can be reached with different stock left, so the state must know which pack types you've already used. Process one pack type at a time.

### Problem 10: Did you mean?

A user types a city name with mistakes. Count the fewest single-letter edits (add, remove, replace) that turn one word into another. Then suggest the closest known name, if it needs at most two edits.

#### Solution

**Idea.** Compare the starts of both words.

- **State:** the edits between the first `i` letters of `a` and the first `j` letters of `b`.
- **Choice:** if the letters are equal, no cost. Otherwise add one to the best of remove, add or replace.
- **Base case:** turning an empty word into `j` letters costs `j`.

Each row needs only the row above, so two rows are enough. The result is called the Levenshtein distance.

```python
def edits(a: str, b: str) -> int:
    above = list(range(len(b) + 1))
    for i, x in enumerate(a, start=1):
        row = [i]
        for j, y in enumerate(b, start=1):
            if x == y:
                row.append(above[j - 1])
            else:
                row.append(1 + min(above[j], row[j - 1], above[j - 1]))
        above = row
    return above[-1]


def suggest(typed: str, names: list[str], limit: int = 2) -> str | None:
    distance, name = min(
        ((edits(typed.lower(), name.lower()), name) for name in names),
        default=(limit + 1, ""),
    )
    return name if distance <= limit else None


cities = ["Lahore", "Lisbon", "London"]
print(edits("lahor", "lahore"), edits("", "abc"))             # -> 1 3
print(suggest("Lodnon", cities), suggest("Paris", cities))    # -> London None
assert edits("same", "same") == 0
```

**Complexity.** O(a · b) time for two words, O(b) memory.

**Follow-up: there are two million names.** Don't compare with all of them. Skip names whose length differs by more than the limit, or let Postgres find candidates with a trigram index (`pg_trgm`), then rank only those with `edits`.

**Follow-up: swapped letters should cost one edit, not two.** Add a fourth option that looks two rows back. The known name is Damerau-Levenshtein distance.

### Problem 11: The best set of bookings

A studio receives booking requests as `(start, end, price)`. It has one room, and a booking may start when another one ends. Choose requests that don't overlap and bring the most money. Return the total.

#### Solution

**Idea.** Sort by end time. For each request there are two choices:

- **Skip it:** the total stays the same as for the requests before it.
- **Take it:** its price plus the best total of the requests that end before it starts. `bisect_right` finds how many there are.

`best[i]` is the most money from the first `i` requests.

```python
from bisect import bisect_right


def most_money(requests: list[tuple[int, int, int]]) -> int:
    by_end = sorted(requests, key=lambda request: request[1])
    ends = [end for _, end, _ in by_end]
    best = [0]
    for i, (start, _, price) in enumerate(by_end):
        compatible = bisect_right(ends, start, hi=i)
        best.append(max(best[i], price + best[compatible]))
    return best[-1]


requests = [(9, 12, 50), (11, 13, 90), (12, 15, 60), (13, 14, 20)]
print(most_money(requests))                    # -> 110
assert most_money([(9, 10, 5), (10, 11, 5)]) == 10
assert most_money([]) == 0
```

**Complexity.** O(n log n) time, O(n) memory. Trying every subset is O(2ⁿ).

**Follow-up: return the chosen bookings.** Walk back from the end. If `best[i + 1] == best[i]`, the request was skipped. Otherwise add it and jump to its `compatible` position.

**Follow-up: all prices are equal.** Then it is only about the number of bookings, and greedy is enough: always take the next request that ends first. Knowing when the simple rule is correct is a strong answer.

## Recap

- Turn the story into nodes and links, or into a state you can describe in one sentence.
- BFS finds the fewest equal steps. Mark nodes when they enter the queue.
- Use your own stack for deep data: Python's recursion limit is about 1,000.
- Topological sort: count open dependencies. Leftover items mean a cycle.
- Dijkstra is BFS with a heap, and costs must not be negative.
- `heapq` is a min-heap on a list. Add a counter so that ties never compare the payload.
- Binary search also works on the answer, when "enough" stays enough for bigger values.
- DP: state, choice, base case, order. Start with `@cache`, move to a table when depth or memory matters.
- In production, use `graphlib`, `heapq`, `bisect` or the database before your own version.
