---
title: Memory, Reference Counting and Garbage Collection
summary: "How CPython frees objects with reference counts, why it still needs a cycle collector, and how to find the leak when a service keeps growing."
level: advanced
tags: [python, memory, garbage-collection, leaks, internals]
checked: 2026-12-23
---

## Overview

An upload worker starts the day at 150 MB. In the afternoon it passes 1 GB and the platform kills it. Only one collection in the code grows, a list of recent errors for the support page, and it has a limit:

```python
recent_errors = deque(maxlen=200)

def import_file(body: bytes) -> None:
    try:
        save_rows(parse(body))
    except ValueError as error:
        recent_errors.append(error)
```

An exception looks small. But it keeps its traceback, the traceback keeps the function's frame, and the frame keeps `body`. With files of 8 MB, 120 bad uploads hold almost 1 GB. Python did nothing wrong here: every byte can still be reached.

Every Python value is an **object** on the heap. You never free one yourself. CPython does it with two mechanisms:

1. **Reference counting**: each object counts how many references point to it. At zero it is freed immediately.
2. **A cycle collector**: it runs from time to time and finds groups of objects that only point at each other, which counting can never free.

A phone app restarts often. A backend worker lives for days, so a small leak per request becomes an incident. Interviewers want to hear the mechanism, and then how you would find the leak.

> [!NOTE]
> **Coming from Swift, Kotlin or Dart:** reference counting is what ARC does in Swift, except that Python counts at run time in the interpreter. The big difference is the cycle collector. In Swift a retain cycle leaks for ever unless you write `weak`. In Python a cycle is freed later, automatically. Kotlin and Dart have no counts at all: a tracing collector finds everything.

## How it works under the hood

### Reference counting

Every object has a small header with a **reference count** and a pointer to its type. The count goes up when a name, a list slot, an attribute or an argument refers to the object. It goes down when that reference disappears.

```python
class Upload:
    def __init__(self, name):
        self.name = name

    def __del__(self):
        print("freed", self.name)


first = Upload("photo")
second = first          # two references to one object
del first               # removes a name, not the object
print("still here:", second.name)
second = None           # last reference gone
print("next line")
```

```text
still here: photo
freed photo
next line
```

Note two things. `del` removes a **name**. And the object was freed at an exact moment, before the next line ran.

`sys.getrefcount(x)` shows the count, but it can include a temporary reference made by the call itself, and the exact number differs between versions. Use it to learn, not in logic.

The good and bad sides:

| Good | Bad |
| --- | --- |
| Memory is freed at once | Every reference change costs a write |
| Work is spread out, no big pause | Cannot free cycles |
| Simple for C extensions | Hard to make thread-safe |

The last point is the historical reason for the GIL.

### Why cycles need a second mechanism

```mermaid
flowchart LR
  N["name: order"] -.->|removed| O["Order, count 1"]
  O -->|customer| C["Customer, count 1"]
  C -->|last_order| O
```

After the name is gone, each object still has one reference, from the other. Neither count reaches zero, although the program can't reach either one.

```python
import gc


class Node:
    def __init__(self, name):
        self.name = name
        self.other = None

    def __del__(self):
        print("freed", self.name)


def make_cycle():
    a, b = Node("a"), Node("b")
    a.other, b.other = b, a


gc.collect()            # clear what start-up left behind
gc.disable()            # only to make the demo predictable
make_cycle()
print("function returned, nothing freed")
print("collector found", gc.collect())
```

```text
function returned, nothing freed
freed a
freed b
collector found 2
```

### How the cycle collector finds garbage

The collector looks only at **container** objects: lists, dicts, sets, tuples, instances, functions, frames. Integers and strings can't refer to anything, so they are never part of a cycle.

For a group of containers it does this:

1. Copy each object's reference count.
2. For each reference from one object in the group to another, subtract one from the copy.
3. An object with a copy above zero is referenced from **outside** the group. It is alive, and so is everything it can reach.
4. The rest is unreachable. Run finalisers, then break the references so that normal counting frees them.

It does not move objects, so there is no compaction.

### Generations

Most objects die young. So CPython keeps three generations and checks the youngest most often.

- New containers go into generation 0. When allocations minus deallocations pass a threshold, generation 0 is collected.
- Survivors move to generation 1, then to generation 2.
- Generation 2 holds everything long-lived. A **full collection** walks all of it, so it is the one that causes a visible pause.

```python
import gc

print(gc.get_threshold())  # -> (2000, 10, 10)
```

That means: collect generation 0 after 2000 net new containers, generation 1 after 10 of those, and generation 2 after 10 of those. A full collection also waits until enough new long-lived objects exist (about a quarter of the old ones), so the cost doesn't explode as the heap grows.

The time for a full collection grows with the number of live containers. On one machine, with simple objects that each hold a list:

```text
   10,000 objects      1.4 ms
  100,000 objects      8.4 ms
1,000,000 objects    150 ms
```

> [!NOTE]
> Python 3.14.0 to 3.14.4 had a new **incremental** collector with shorter pauses. It was reverted because of memory growth reported in production. Python 3.14.5 and later, and 3.15, use the generational collector described here.

### Where the memory comes from: pymalloc

Asking the operating system for memory is slow, so CPython has its own allocator, **pymalloc**, for requests up to 512 bytes.

- It takes big **arenas** from the system (1 MiB each on 64-bit builds).
- Each arena is split into **pools** of 16 KiB.
- Each pool holds **blocks** of one size, such as 48 or 64 bytes.

Larger requests skip pymalloc and go to a general allocator: the C library's `malloc`, or `mimalloc` since 3.15.

An arena can go back to the system only when **every** block in it is free. This explains a common surprise: you delete a lot and the process stays big. Here is a list of one million dicts on one machine, measured as RSS (the physical memory that the process holds):

```text
start                              13 MB
one million dicts                 311 MB
deleted all but every 200th       303 MB
deleted the rest                   15 MB
```

99.5% of the objects were gone and almost nothing was returned, because the survivors were spread over all arenas. This is **fragmentation**, not a leak. Python reuses that free space for new objects.

### Immortal objects

`None`, `True`, `False` and small integers are used everywhere. Changing their count constantly would be wasted work. Since 3.12 (PEP 683) they are **immortal**: their count has a special value, never changes, and they are never freed. This helps processes that share memory after a fork, and it is important for the free-threaded build.

### Weak references

A **weak reference** lets you reach an object without keeping it alive. When the object dies, the weak reference returns `None`.

```python
import weakref


class Session:
    pass


session = Session()
ref = weakref.ref(session)
print(ref() is session)  # -> True
del session
print(ref())             # -> None
```

Use them for caches that should not own their values, for a child that points to its parent, and for listeners. Classes with `__slots__` need `"__weakref__"` in the slots to support them. Lists, dicts, integers and strings can't be weakly referenced.

## Code examples

### A cache that does not own its values

`WeakValueDictionary` drops an entry when nobody else uses the value.

```python
from weakref import WeakValueDictionary


class Tenant:
    def __init__(self, slug):
        self.slug = slug


class TenantRegistry:
    def __init__(self):
        self._live = WeakValueDictionary()

    def get(self, slug):
        tenant = self._live.get(slug)
        if tenant is None:
            tenant = Tenant(slug)
            self._live[slug] = tenant
        return tenant

    def __len__(self):
        return len(self._live)


registry = TenantRegistry()
a = registry.get("acme")
print(registry.get("acme") is a, len(registry))  # -> True 1
del a
print(len(registry))                             # -> 0
```

This guarantees one live object per key. It is not a speed cache: with no user, the value is gone at once.

### Clean-up without `__del__`

`__del__` is a poor place for important work. It may run late, in any thread, or not at all at exit, and exceptions in it are only printed. Use `with` for files, connections and locks. If you need a safety net, use `weakref.finalize`.

```python
import tempfile
import weakref
from pathlib import Path


def remove(path):
    path.unlink(missing_ok=True)
    print("temp file removed")


class Export:
    def __init__(self):
        with tempfile.NamedTemporaryFile(delete=False) as handle:
            self.path = Path(handle.name)
        self._cleanup = weakref.finalize(self, remove, self.path)

    def close(self):
        self._cleanup()  # runs at most once


export = Export()
path = export.path
export.close()
export.close()
print(path.exists())
```

```text
temp file removed
False
```

The callback must not hold a reference to `self`, or the object never dies. That is why it receives only the path. By default `finalize` also runs at a normal interpreter exit.

### Finding a leak with tracemalloc

`tracemalloc` is in the standard library. It records where each block was allocated. Take a snapshot, do the suspicious work, take another, and compare.

```python
import tracemalloc

audit_log = []


def handle_request(number):
    body = {"id": number, "items": list(range(50))}
    audit_log.append(body)  # nobody ever removes these
    return body["id"]


tracemalloc.start()
handle_request(0)
before = tracemalloc.take_snapshot()
for number in range(2000):
    handle_request(number)
after = tracemalloc.take_snapshot()

worst = after.compare_to(before, "lineno")[0]
print(worst.traceback.format()[-1].strip())
print("grew:", worst.size_diff > 500_000, "blocks:", worst.count_diff > 1000)
```

```text
body = {"id": number, "items": list(range(50))}
grew: True blocks: True
```

It shows where the memory was **allocated**, not who keeps it. The next question is always "who still refers to this?", and `gc.get_referrers(obj)` can help with that in a debug session.

`tracemalloc` slows the program and uses memory itself. Turn it on for one worker or in staging, not everywhere.

### Finding a leak with memray

`memray` is a third-party profiler that also sees allocations made by C and Rust extensions.

```bash
# Run a program under the profiler, then build an HTML flame graph
python -m memray run -o before.bin worker.py
python -m memray flamegraph --leaks before.bin

# Or attach to a running process for one minute
python -m memray attach --duration 60 -o live.bin 4242
```

The `--leaks` report shows memory that was allocated during tracking and never freed. Run with `PYTHONMALLOC=malloc` for that report. Otherwise pymalloc's reuse of memory hides individual objects.

### Watching collector pauses

`gc.callbacks` calls your function before and after each collection. It is enough for a metric.

```python
import gc
import time

pauses = []
started = 0.0


def measure(phase, info):
    global started
    if phase == "start":
        started = time.perf_counter()
    else:
        pauses.append((info["generation"], time.perf_counter() - started))


gc.callbacks.append(measure)
gc.collect()
gc.callbacks.remove(measure)

generation, seconds = pauses[-1]
print(generation, seconds < 1)  # -> 2 True
```

## Pitfalls and interview traps

> [!TRAP]
> "`del x` frees the object." It removes one name. The object is freed when the last reference goes, which may be a list, a closure, a cache or a saved exception.

> [!TRAP]
> "Python can't leak memory because it has garbage collection." The collector frees **unreachable** objects. A module-level dict that grows for ever is reachable, so it is never freed. This is the most common leak in services.

> [!TRAP]
> "Memory did not go down after the big request, so we have a leak." It may be fragmentation or free memory kept for reuse. A leak **keeps growing** under steady load. A high plateau does not.

> [!TRAP]
> "`gc.disable()` turns off memory management." It turns off only the cycle collector. Reference counting continues. But then every cycle leaks, and frameworks create cycles that you don't see.

> [!WARNING]
> A stored exception keeps its traceback, the traceback keeps every frame, and each frame keeps its locals. Saving `error` in a list for later can hold whole request bodies. Store the formatted text instead.

> [!WARNING]
> `@lru_cache` on a method puts `self` in the cache key. The cache then keeps each instance alive until the entry is evicted. Use `functools.cached_property`, or cache a plain function.

## Interview questions

### Q1. How does Python manage memory?

CPython uses two mechanisms. First, reference counting: every object stores how many references it has, and it is freed as soon as that number is zero. This handles most objects immediately.

Second, a generational garbage collector, only for reference cycles, where objects point at each other and the counts never reach zero. Under both, a special allocator serves small objects from large blocks to avoid calling the operating system each time. This is CPython's design. Other implementations, such as PyPy, use a tracing collector and no counts.

### Q2. How is this different from ARC in Swift?

Both count references and free at zero, so both give predictable release. ARC's counting is inserted by the compiler, and Swift has no cycle collector, so I must break cycles with `weak` or `unowned`.

In CPython the interpreter does the counting, and a collector finds cycles later. So forgetting a weak reference in Python is usually not a leak, only a delay. I still use weak references for caches and listeners, because there the object is reachable and the collector can't help.

### Q3. What does this print?

```python
class Lock:
    def __init__(self, name):
        self.name = name

    def __del__(self):
        print("release", self.name)


def work():
    lock = Lock("A")
    print("working")


work()
print("after work")
kept = [Lock("B")]
alias = kept
del kept
print("end")
```

```text
working
release A
after work
end
release B
```

`lock` is a local variable. When `work` returns, its frame goes away, the count reaches zero, and A is released before "after work".

For B, `del kept` removes one name, but `alias` still refers to the list. B survives until the interpreter shuts down, after "end". I would never rely on `__del__` for a real lock. The correct tool is a `with` block.

### Q4. What is a weak reference and when do you use one?

It refers to an object without increasing its count. If the object is freed, the weak reference gives `None`, or runs a callback.

I use it when something needs to **know about** an object but should not **own** it. Examples are a registry that guarantees one instance per key, a child node pointing back to its parent, and an event bus that should not keep listeners alive. Bound methods need `weakref.WeakMethod`, because a bound method object is temporary and would die immediately.

### Q5. What is wrong with this code?

```python
from functools import lru_cache


class ReportService:
    def __init__(self, session):
        self.session = session

    @lru_cache(maxsize=None)
    def totals(self, month):
        return self.session.run_report(month)
```

There are two problems. The cache belongs to the class, and its key includes `self`. So every `ReportService`, with its database session, stays alive as long as the cache does. With one service per request, that is a leak on every request. `maxsize=None` means nothing is ever evicted.

Second, the data is probably not constant. A cached total never expires.

I would move the cache out of the instance: a shared cache keyed by month and tenant, with a time limit and a size limit.

### Q6. What are generations in the garbage collector?

They are age groups. New container objects start in generation 0, which is collected often and quickly. Objects that survive move to generation 1 and then 2, which are collected less and less.

The idea is that most objects die young, so checking the young ones finds most garbage cheaply. A generation 2 collection walks all long-lived containers, so with millions of objects in memory it can pause the program for 100 milliseconds or more. Python 3.14 first shipped an incremental collector to shorten that pause, but it was reverted in 3.14.5.

### Q7. Why does the process not give memory back after I delete a large list?

Small objects live in 1 MiB arenas. An arena returns to the system only when it is completely empty. If a few long-lived objects are spread across many arenas, all of those arenas stay.

So resident memory follows the **peak**, not the current use. The free space is reused by Python later. If the peak is the problem, I lower it: stream rows instead of loading them all, process in batches, or run the heavy job in a separate process that exits afterwards. A process exit is the one reliable way to return everything.

### Q8. What typically leaks in a Python web service?

Almost always something reachable that grows:

- a module-level dict or list used as a cache without a limit
- `lru_cache(maxsize=None)`, or caching on methods
- callbacks or listeners added per request and never removed
- metrics with a label per user or per URL
- stored exceptions with their tracebacks
- a database session kept for too long, which holds every loaded object that is still referenced or changed

Native libraries can leak too, and then `tracemalloc` shows nothing while RSS grows. That difference is a useful clue.

### Q9. Memory of one service grows by 50 MB per hour until it is killed. Walk me through it.

First I stop the pain: a memory limit and a recycle of workers after a number of requests, for example `--max-requests` with jitter in Gunicorn. That buys time and is not the fix.

Then I look at the shape. Does it grow with traffic or with time? Did it start with a release? If it follows traffic, I reproduce it in staging with a load test on one endpoint at a time.

Next I compare snapshots with `tracemalloc`, or attach `memray` to one worker. If Python allocations explain the growth, I find who holds the objects. If RSS grows but Python allocations do not, I suspect a native library or fragmentation.

Finally I add a test or an alert on memory per worker, so it can't return silently.

> [!SENIOR]
> Say clearly that recycling workers is a **safety belt**. Many teams keep it permanently, which is fine, as long as somebody still owns the leak. Otherwise the limit slowly becomes too small and the workers restart during peak traffic.

### Q10. When is `__del__` acceptable?

Rarely. It has no guaranteed time, it may run in another thread, its exceptions are only printed, and at interpreter exit it may not run or may find modules partly gone.

For resources I write a context manager, so release is explicit. As a last safety net I prefer `weakref.finalize`, which keeps the callback outside the object. If a class does have `__del__`, I let it only warn that `close()` was forgotten. That is what the standard library does: an unclosed file or socket produces a `ResourceWarning`, which you see with `python -X dev`.

### Q11. How does `__slots__` save memory?

A normal instance stores its attributes in a per-instance structure that can grow, because any attribute may be added later. With `__slots__`, the class declares a fixed set, and values live at fixed positions inside the object.

With two attributes on one machine, I measured about 96 bytes per normal instance and 56 with slots, counting the list entry that points to it. That is worth it for millions of small objects and irrelevant for a few hundred. The cost is flexibility: no new attributes, some friction with multiple inheritance, and no weak references unless you add `__weakref__`. `@dataclass(slots=True)` is the easy way to get it.

### Q12. Would you tune or disable the garbage collector in production?

Only with a measurement. If full collections show up in p99 latency, I first look at why so many containers are alive. Often it is a large in-process cache that could live in Redis or in a compact form.

If the data is really static, `gc.freeze()` after start-up is a good step. It moves everything alive to a permanent generation, so later collections skip it. With pre-forked workers it also avoids touching shared memory pages. Raising the threshold makes collections rarer at the price of more memory. Disabling the collector completely suits short batch jobs. For a server I would avoid it, because every cycle then leaks.

### Q13. Why do forked workers use more memory over time, even with no leak?

After `fork`, parent and child share memory pages. The system copies a page only when somebody writes to it. In CPython, even **reading** an object changes its reference count, and that is a write. The garbage collector also writes to object headers. So shared pages slowly become private copies.

Immortal objects reduce this for `None`, small integers and similar. `gc.freeze()` before the fork helps with the collector's part. For large read-only data I would rather use something outside normal objects: a NumPy array, a memory-mapped file or shared memory. Its contents have no counts.

### Q14. How would you design a feature that exports two million rows without exhausting memory?

I would never hold all rows. The query streams in chunks with a server-side cursor, each chunk is written to the output, and references to it are dropped before the next one. Memory is then bounded by the chunk size.

I would run it in a background worker, not in the web process, so its peak can't hurt other requests. The file goes straight to object storage, and the client receives a link. In SQLAlchemy I would select columns rather than full ORM objects, which are heavier. I would also set a memory limit on the worker, so that a mistake kills one job and not the machine.

## Problem solving

### Problem 1: The event bus that keeps screens alive

An in-process event bus stores callbacks in a list. Handlers are objects that should disappear when their owner drops them, but they stay for ever and keep receiving events. Fix the bus without asking callers to unsubscribe.

```python
class Bus:
    def __init__(self):
        self.handlers = []

    def subscribe(self, handler):
        self.handlers.append(handler)

    def publish(self, event):
        for handler in self.handlers:
            handler(event)


class Dashboard:
    def on_event(self, event):
        print("dashboard got", event)


bus = Bus()
board = Dashboard()
bus.subscribe(board.on_event)
del board
bus.publish("paid")  # -> dashboard got paid
```

#### Solution

The list holds a bound method, and a bound method holds its object. Store a weak reference made for methods, and forget the dead ones.

```python
import weakref


class Bus:
    def __init__(self):
        self._handlers = []

    def subscribe(self, method):
        self._handlers.append(weakref.WeakMethod(method))

    def publish(self, event):
        alive = []
        for ref in self._handlers:
            handler = ref()
            if handler is not None:
                handler(event)
                alive.append(ref)
        self._handlers = alive
        return len(alive)


class Dashboard:
    def on_event(self, event):
        print("dashboard got", event)


bus = Bus()
board = Dashboard()
bus.subscribe(board.on_event)
print(bus.publish("paid"))
del board
print(bus.publish("refunded"))
```

```text
dashboard got paid
1
0
```

The trade-off: a caller who passes a lambda or a temporary object would lose it immediately, so this bus should accept methods only and say so. An explicit `unsubscribe`, used in a context manager, is clearer when the lifetime is known.

There is also a hidden bug if a handler subscribes someone while `publish` runs: the new list would overwrite the addition. Real code should iterate over a copy and remove dead entries separately.

### Problem 2: Prove that a function does not leak

Write a test helper that fails when repeated calls keep more and more memory.

#### Solution

Warm up first, so that caches and lazy imports don't count. Then compare the traced memory after a number of calls.

```python
import gc
import tracemalloc


def growth_per_call(func, calls=500):
    for _ in range(20):
        func()
    tracemalloc.start()
    gc.collect()
    before, _ = tracemalloc.get_traced_memory()
    for _ in range(calls):
        func()
    gc.collect()
    after, _ = tracemalloc.get_traced_memory()
    tracemalloc.stop()
    return (after - before) / calls


seen = []
print(growth_per_call(lambda: [0] * 100) < 5)               # -> True
print(growth_per_call(lambda: seen.append([0] * 100)) > 500)  # -> True
```

Use a tolerance, never zero, because small allocations inside the interpreter vary. This checks Python allocations only. A native leak needs `memray` or RSS over a longer run.

## Recap

- Reference counting frees most objects immediately. The cycle collector handles only groups that point at each other.
- The collector has three generations. A full collection walks all live containers, so its pause grows with the heap.
- 3.14.0 to 3.14.4 had an incremental collector. It was reverted, and 3.15 is generational too.
- `del` removes a name, not an object.
- pymalloc keeps arenas until they are empty, so memory follows the peak.
- Leaks in services are nearly always reachable data: unbounded caches, listeners, stored exceptions.
- `tracemalloc` tells where memory was allocated. `memray` also sees native allocations.
- Use `with` for resources and `weakref.finalize` as a safety net. Avoid `__del__`.
- Compared with ARC: same counting, plus a collector for cycles.
