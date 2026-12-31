---
title: NumPy and pandas for Backend Engineers
summary: "Why arrays beat lists, how vectorisation, broadcasting, views and dtypes work, the pandas 3 basics a backend needs, and when the database should do the job instead."
level: advanced
tags: [python, numpy, pandas, data, performance]
checked: 2026-12-23
---

## Overview

**NumPy** gives Python a fast array of numbers. **pandas** builds on it and gives you a table in memory, called a **DataFrame**: named columns, filters, groups and joins.

You may never need them for a CRUD endpoint. You meet them when a backend imports a large file, builds a report, cleans data for a customer, or works with **embeddings**, the lists of numbers that AI models produce for text.

Interviewers don't expect a data scientist. They check four things: why arrays are fast, whether you avoid Python loops over them, how you control memory, and whether you know when plain SQL is the better answer.

> [!NOTE]
> **Coming from Swift, Kotlin or Dart:** a NumPy array is close to Kotlin's `DoubleArray` or Dart's `Float64List`: raw numbers side by side, one fixed type. A Python `list` is closer to a list of boxed objects. But unlike a Swift array, a NumPy slice is **not** a copy. It is a window on the same memory.

## How it works under the hood

### Array against list

```mermaid
flowchart TD
  L["list: array of pointers"] --> P1["float object, 24 bytes"]
  L --> P2["float object, 24 bytes"]
  L --> P3["float object, 24 bytes"]
  N["ndarray: shape, dtype, strides"] --> D["one block: 8 bytes, 8 bytes, 8 bytes"]
```

A list holds pointers to separate objects. An **ndarray** ("n-dimensional array") has a small header and one block of memory with the raw values.

| | `list` | `ndarray` |
| --- | --- | --- |
| Items | Any objects | One type, the `dtype` |
| Size | Grows with `append` | Fixed when created |
| 1 million floats | About 32 MB | 8 MB |
| Maths | Loop in Python | Whole array in C |

The header describes how to read the block. The **shape** is the size of each dimension. The **strides** say how many bytes to jump for the next item in each dimension.

### Vectorisation

**Vectorised** code works on the whole array in one expression. NumPy checks the types once and then runs a compiled loop. There are no Python objects per item, and the CPU can process several numbers with one instruction.

`x * 1.2 + 3` for one million floats, on one machine:

```text
list comprehension               45 ms
NumPy expression                1.4 ms
Python loop over the array      119 ms
np.vectorize with a lambda      113 ms
```

The last two lines are the trap. A Python loop over an array is **slower** than over a list, because each number must first be wrapped in a Python object. And `np.vectorize` is only a convenience: it still calls your Python function a million times.

For three items, a list wins. Each NumPy call has a fixed cost, about 1 microsecond here, so arrays start to pay off at a few dozen items.

### Broadcasting

**Broadcasting** lets NumPy combine arrays with different shapes without copying. It compares the shapes from the **right**. Two sizes fit if they are equal, or if one of them is 1 or missing.

```text
prices   (3, 2)       prices  (3, 2)       prices  (3, 2)
rates       (2)       fees    (3, 1)       wrong      (3)
result   (3, 2)       result  (3, 2)       error: 2 and 3 differ
```

The size-1 dimension behaves as if it were repeated. No memory is used for the repeats.

### Views and copies

- A **slice** such as `a[10:20]`, a transpose or a `reshape` normally gives a **view**: a new header on the same memory. It is very cheap, and writing to it changes the original.
- Selecting with a **list or a mask**, such as `a[[1, 5]]` or `a[a > 0]`, gives a **copy**.

A view also keeps the whole original alive. If you store three numbers from an array of 8 MB as a slice, the 8 MB stay in memory. Use `.copy()` for a small part that lives long.

### dtypes decide memory and correctness

| dtype | Range or precision | Use |
| --- | --- | --- |
| `int64` | Very large | Default, ids, cents |
| `int8`, `int16` | -128 to 127, about ±32,000 | Large arrays of small values |
| `float64` | About 15 digits | Default for decimals |
| `float32` | About 7 digits | Embeddings, models |
| `bool` | True or False | Masks |

Unlike Python integers, these have a limit. When array maths passes it, the value **wraps around without an error**:

```python
import numpy as np

small = np.array([200, 100], dtype=np.uint8)  # 0 to 255
print(small + small)  # -> [144 200]
print(small.sum())    # -> 300
```

200 + 200 became 144. `sum` was correct, because NumPy uses a wider type for the total.

### What pandas adds

A **DataFrame** is a set of columns. Each column is a **Series** with one dtype. All rows share an **index**, which is a label per row.

So think in **columns**. An operation on a column is fast. An operation per row goes back to slow Python.

Two changes in pandas 3 matter for older code and older tutorials:

- **Copy-on-Write** is always on. Any selection behaves like a copy, and pandas copies the data only when someone writes. Changing one DataFrame never changes another.
- Text columns have the dtype `str` instead of `object`. With PyArrow installed they are also stored compactly. Without it they work the same but use more memory.

## Code examples

### Arrays, masks and conditions

A comparison gives an array of booleans, a **mask**. Use it to select, count or replace.

```python
import numpy as np

latency = np.array([40, 55, 900, 38, 1200, 60])
slow = latency > 500

print(latency.shape, latency.dtype)        # -> (6,) int64
print(slow.sum(), latency[slow])           # -> 2 [ 900 1200]
print(np.where(slow, 500, latency))        # -> [ 40  55 500  38 500  60]
print(np.percentile(latency, 50))          # -> 57.5
```

Combine masks with `&`, `|` and `~`, and put each part in brackets: `(a > 1) & (a < 5)`. The words `and` and `or` raise an error here, because an array has no single truth value.

### Broadcasting in practice

Three products with prices in two currencies. Apply one rate per currency, then one fee per product.

```python
import numpy as np

prices = np.array([[10, 20], [30, 40], [50, 60]])  # shape (3, 2)
rates = np.array([2, 3])                           # shape (2,)
fees = np.array([1, 2, 3])                         # shape (3,)

print((prices * rates).tolist())
print((prices + fees[:, np.newaxis]).tolist())     # fees as (3, 1)
print(prices.sum(axis=0), prices.sum(axis=1))
```

```text
[[20, 60], [60, 120], [100, 180]]
[[11, 21], [32, 42], [53, 63]]
[ 90 120] [ 30  70 110]
```

`axis=0` means "combine along the rows", so you get one result per column. `axis=1` gives one result per row. If you forget, read it as "the axis that disappears".

### A DataFrame in five steps

```python
import pandas as pd

orders = pd.DataFrame(
    {
        "order_id": [1, 2, 3, 4],
        "customer_id": [7, 8, 7, 9],
        "cents": [1500, 700, 2500, 900],
        "status": ["paid", "paid", "paid", "refunded"],
    }
)
paid = orders[orders["status"] == "paid"]  # filter with a mask
paid = paid.assign(fee=paid["cents"] * 3 // 100)  # new column
print(paid[["order_id", "cents", "fee"]].to_string(index=False))
```

```text
 order_id  cents  fee
        1   1500   45
        2    700   21
        3   2500   75
```

`groupby` splits the rows by a key and calculates one result per group. **Named aggregation** gives clear column names.

```python
summary = paid.groupby("customer_id", as_index=False).agg(
    orders=("order_id", "count"),
    total=("cents", "sum"),
)
print(summary.to_string(index=False))
```

```text
 customer_id  orders  total
           7       2   4000
           8       1    700
```

`merge` is a join. Always say how the keys should relate with `validate`.

```python
customers = pd.DataFrame({"customer_id": [7, 8], "name": ["Ana", "Bo"]})
report = summary.merge(
    customers, on="customer_id", how="left", validate="many_to_one"
)
print(report[["name", "total"]].to_dict("records"))
# -> [{'name': 'Ana', 'total': 4000}, {'name': 'Bo', 'total': 700}]
```

If a customer appeared twice on the right side, `validate` would raise a `MergeError`. Without it, the rows would be duplicated and the total would be wrong.

### Changing values in pandas 3

Use one `.loc[rows, column]` step. Two steps in a row change a temporary object.

```python
import warnings

import pandas as pd

df = pd.DataFrame({"city": ["Oslo", "Lima"], "stock": [5, 0]})

with warnings.catch_warnings(record=True) as caught:
    warnings.simplefilter("always")
    df["stock"][0] = 99  # chained: two steps
print(caught[0].category.__name__, df["stock"].tolist())
# -> ChainedAssignmentError [5, 0]

df.loc[df["city"] == "Oslo", "stock"] = 99  # one step
print(df["stock"].tolist())  # -> [99, 0]
```

`ChainedAssignmentError` is a warning, despite its name. The program continues and the value is not changed.

### From SQLAlchemy models to a DataFrame

`pd.read_sql` accepts a SQLAlchemy `select()`. Ask for columns, not for whole ORM objects.

```python
import os

import pandas as pd
from sqlalchemy import create_engine, func, select
from sqlalchemy.orm import DeclarativeBase, Mapped, Session, mapped_column


class Base(DeclarativeBase): ...


class Sale(Base):
    __tablename__ = "sales"
    id: Mapped[int] = mapped_column(primary_key=True)
    city: Mapped[str]
    cents: Mapped[int]


engine = create_engine(os.environ["DATABASE_URL_SYNC"])
Base.metadata.drop_all(engine)  # start clean
Base.metadata.create_all(engine)
with Session(engine) as session, session.begin():
    for city, cents in [("Oslo", 500), ("Lima", 300), ("Oslo", 250)]:
        session.add(Sale(city=city, cents=cents))

df = pd.read_sql(select(Sale.city, Sale.cents), engine)
print(df.groupby("city")["cents"].sum().to_dict())
# -> {'Lima': 300, 'Oslo': 750}
```

It works, but Postgres can do the same sum before sending anything:

```python
totals = select(Sale.city, func.sum(Sale.cents)).group_by(Sale.city)
with Session(engine) as session:
    rows = session.execute(totals.order_by(Sale.city)).all()
print([tuple(row) for row in rows])  # -> [('Lima', 300), ('Oslo', 750)]
```

For 500,000 rows, with a local Postgres, on one machine:

```text
load ORM objects, sum in Python      4,490 ms
load two columns, group in pandas      432 ms
group in Postgres                       45 ms
```

Over a real network the difference is larger, because the first two versions send every row.

### Files larger than memory: chunks

Read a part, reduce it to a small result, forget the part. At the end, combine the small results.

```python
import io

import pandas as pd

csv_file = io.StringIO("city,cents\nOslo,500\nLima,300\nOslo,250\nLima,100\n")

parts = []
for chunk in pd.read_csv(csv_file, chunksize=2, dtype={"cents": "int64"}):
    parts.append(chunk.groupby("city")["cents"].agg(["sum", "count"]))

total = pd.concat(parts).groupby(level=0).sum()
total["mean"] = total["sum"] / total["count"]
print(total)
```

```text
      sum  count   mean
city                   
Lima  400      2  200.0
Oslo  750      2  375.0
```

Sums and counts can be combined, so the mean is built from them. **The mean of the chunk means would be wrong** when chunks have different sizes. A median can't be combined this way at all.

### Pandas or SQL?

| Situation | Better place |
| --- | --- |
| Filter, join, sum over tables in Postgres | SQL through SQLAlchemy |
| Data from CSV, Excel or another API | pandas |
| Many steps of cleaning and reshaping | pandas |
| Result for a user request | SQL, perhaps a prepared table |
| Maths on arrays, embeddings | NumPy, or a vector index |

A good mix: let SQL reduce ten million rows to ten thousand, then use pandas for the last special steps.

## Pitfalls and interview traps

> [!TRAP]
> Looping over rows. For 10,000 rows, on one machine, multiplying two columns took 184 ms with `iterrows`, 47 ms with `apply(axis=1)`, 5.6 ms with `itertuples` and 0.06 ms as `df["a"] * df["b"]`.

> [!TRAP]
> A merge that multiplies rows. If the key repeats on both sides, every pair is produced. Totals grow silently, and memory can explode. Use `validate=` and compare the row count before and after.

> [!TRAP]
> Integers that become floats. In a default integer column, one missing value changes the dtype to `float64`, so id 7 becomes 7.0. Very large ids can even lose digits. Use the nullable dtype `"Int64"`, with a capital I.

> [!TRAP]
> Returning NumPy values from an API. `json.dumps(np.int64(3))` raises `TypeError`, and `NaN` is not valid JSON, so Starlette's `JSONResponse` raises `ValueError`. Convert with `.item()`, `.tolist()` or `to_dict("records")`, and replace missing values.

> [!WARNING]
> A pandas job inside an `async def` endpoint blocks the event loop for all users of that worker. It also makes the worker's memory jump. Put it in a background job.

## Interview questions

### Q1. What is the difference between a NumPy array and a Python list?

A list stores pointers to objects of any type and can grow. A NumPy array stores raw values of one type in one block of memory, with a fixed size.

This gives two advantages. Memory: a million floats take 8 MB instead of about 32. Speed: maths runs in a compiled loop over data that sits close together, which suits the CPU cache.

A list is better for mixed types, for data that grows by `append`, and for small collections. Appending to an array creates a new array each time, so I collect in a list and convert once at the end.

### Q2. What does vectorisation mean, and why is it fast?

It means that I write one operation for the whole array, such as `prices * 1.2`, and not a loop in Python. NumPy checks the types once and then runs a loop in C.

It saves the bytecode per item, the creation of a Python object per number, and it lets the CPU use instructions that handle several numbers together. In my test, it was about 30 times faster than a list comprehension.

The limits: temporary arrays use memory, and logic where each step depends on the previous one is hard to express. For that I look for a function such as `cumsum`, or use Numba.

### Q3. Explain broadcasting.

It is the rule that lets NumPy combine arrays of different shapes. It compares the sizes from the last dimension to the first. They are compatible if they are equal or if one is 1. A missing dimension counts as 1.

So a table of shape (1000, 3) minus the column averages of shape (3,) works, and each row gets the same subtraction. To use one value per **row**, I need shape (1000, 1), which I get with `values[:, np.newaxis]`.

The danger is an accident. Shape (1000,) plus shape (1000, 1) gives a million values, not a thousand. I check shapes in tests.

### Q4. What does this print?

```python
import numpy as np

a = np.array([1, 2, 3, 4])
first = a[:2]
picked = a[[0, 1]]
first[0] = 99
picked[1] = 77
print(a, picked)  # -> [99  2  3  4] [ 1 77]
```

It prints `[99  2  3  4] [ 1 77]`.

`first` is a slice, so it is a view on the same memory, and writing to it changes `a`. `picked` was selected with a list of positions, so it is a copy. It was created before the change, so it still holds 1, and writing 77 doesn't touch `a`.

If a function gets an array and changes it, the caller sees the change. I either document that or work on `.copy()`. With `np.shares_memory(a, first)` I can check.

### Q5. What is wrong with this code?

```python
for i, row in df.iterrows():
    if row["country"] == "NO":
        df.loc[i, "total"] = row["amount"] * 1.25
    else:
        df.loc[i, "total"] = row["amount"] * 1.20
```

It works row by row. `iterrows` builds a Series object for each row, and each `.loc` write is an expensive operation. A hundred thousand rows can take minutes.

The column version is one line: `df["total"] = df["amount"] * np.where(df["country"] == "NO", 1.25, 1.20)`. With many countries I would map a dict of rates: `df["country"].map(rates)`, and then check for missing values, because an unknown country gives `NaN`.

If `amount` is money, I also want integer cents and one clear rounding rule. Floats are not right for invoices.

### Q6. How do you reduce the memory of a DataFrame?

First I load less: only the columns I need with `usecols`, and only the rows I need by filtering in SQL.

Then the types. Text with few different values, such as country or status, becomes `category`: pandas stores each text once and a small number per row. In a test with a million rows and four cities, the column went from 54 MB to 1 MB, and `groupby` was five times faster. Numbers can use smaller integer types, if I'm sure about the range.

I check with `df.memory_usage(deep=True)`. If it still doesn't fit, I process in chunks. And I plan for peaks: a merge or a sort can need two or three times the size of the data.

### Q7. What is Copy-on-Write in pandas 3?

Every DataFrame or Series that I take from another one behaves like an independent copy. Internally they share the memory until one of them is changed, and only then is the data copied.

Before that, a selection was sometimes a view and sometimes a copy. The result was the famous `SettingWithCopyWarning` and bugs where a helper function changed the caller's data. Now the rule is simple.

The consequence for old code: chained assignment such as `df["a"][mask] = 0` never changes `df`. I write `df.loc[mask, "a"] = 0`. Also, `to_numpy()` may return a read-only array, so I copy it before writing.

### Q8. The daily revenue doubled after somebody added a merge. What happened?

Most likely the right table has more than one row per key, for example two addresses per customer. A merge returns every matching pair, so an order appears twice and its amount is counted twice.

I would check `customers["id"].is_unique` and compare the row count before and after. The fix depends on the meaning: pick one address by a rule, or aggregate before merging.

To prevent it, I add `validate="many_to_one"`, so that the job fails loudly. The same bug exists in SQL joins, so I also like a control total: the sum of revenue before the join must equal the sum after it.

### Q9. When do you use SQL instead of pandas?

When the data is already in the database, and the question is a filter, a join or an aggregate. The database has indexes, uses several cores if needed, and sends only the result. In my test, summing 500,000 rows took 45 ms in Postgres and 432 ms with pandas, and the rows didn't have to cross a real network.

I use pandas when the data comes from files, when there are many cleaning steps, or for shapes that are awkward in SQL, such as pivot tables for an Excel export.

There is also a correctness point. SQL works on one consistent snapshot. If I load three tables with three queries, they can be from different moments, unless I use one transaction with repeatable read.

### Q10. You must process a 20 GB CSV on a machine with 4 GB of memory. How?

I read it in chunks, reduce each chunk, and combine the partial results. That works for sums, counts, minimum, maximum and top N. For a mean I keep sum and count.

If the task needs a sort, a median or a join with another large file, chunks alone are not enough. Then I load the file into Postgres with `COPY` and let it do the work, or I use a tool that can spill to disk or stream, such as DuckDB or Polars.

I also make the job safe to restart: record the last finished chunk, and write results with an upsert. And I send bad rows to a separate file with the reason. In 20 GB there is always one.

### Q11. Product wants a CSV export with pandas from a FastAPI endpoint. What do you think about?

For a small, limited export I might do it directly, in a normal `def` endpoint, so that it runs in the thread pool and not on the event loop. But I would ask whether pandas is needed: streaming rows from the database into the `csv` module uses little memory.

For large exports I would use a background job. The endpoint returns 202 and an id, a worker creates the file and uploads it to object storage, and the user gets a link.

The reasons are memory and isolation. pandas needs all the data in memory, so five parallel exports can kill the worker, together with all other requests in it. A separate worker has its own memory limit. Importing pandas also makes each web process larger and slower to start.

### Q12. How do you handle money and dates in pandas?

Money: I keep integer cents in `int64`. Sums are exact and fast. A `Decimal` column is possible, but it is an `object` column, so each operation runs in Python. I convert to a decimal amount only for display. Rounding happens at one agreed place, not in each step.

Dates: I parse them explicitly, with `pd.to_datetime(column, utc=True)`, and I give a format when I know it. Then I convert to the business time zone before I group by day. An order at 23:30 UTC belongs to the next day in Tokyo. Many "wrong report" tickets come from this, not from the maths.

### Q13. Your service has 40 pandas jobs on version 2. How do you move to pandas 3?

I start with the jobs, not the version: list them, find the owners, and delete those nobody reads.

Then I prepare on the current version. The last 2.x release can warn about code that will change, and Copy-on-Write can be switched on there. I fix chained assignments, and checks such as `dtype == object` for text. I also look at code that turns timestamps into integers, because the default resolution changed from nanoseconds to microseconds. That bug gives dates wrong by a factor of 1,000, with no error.

For the switch I use comparison. Run old and new on the same input, and compare row counts, control totals and dtypes. I move in groups, the low-risk jobs first, each with its own locked environment, so one difficult job doesn't block the others.

> [!SENIOR]
> The valuable idea is the comparison run. For data jobs, "no exception" doesn't mean "correct". A senior answer names the control totals and says who in the business confirms them.

### Q14. A report job was fine for a year and is now killed for using too much memory. What do you do?

Tonight: run it on a larger machine or for a shorter period, so that the business has its report.

Then I find out what grew. I log rows and memory after each step. Either the data grew steadily, or one step multiplied the rows, usually a merge with duplicate keys.

For steady growth, I move filters and aggregates into SQL, load fewer columns, and use categories. Often the job loads all history to calculate one day. Then the real fix is incremental: calculate yesterday, store it in a summary table, and build the report from the summaries.

I add an alert on memory at 70% of the limit and on duration, so that next time we have weeks and not a night. I would only consider a distributed tool such as Spark if one machine with a good design isn't enough, because it is a big step in operations.

## Problem solving

### Problem 1: Daily revenue with gaps

You have orders with a UTC timestamp and an amount in cents. Return the revenue for each **local** day in `Asia/Tokyo` as a list of dicts that can go into a JSON response. Days without orders must appear with 0.

#### Solution

Convert the time zone first, then group, then fill the gaps.

```python
import pandas as pd

orders = pd.DataFrame(
    {
        "created_at": [
            "2026-12-01T10:00:00Z",
            "2026-12-01T20:30:00Z",  # already 2 December in Tokyo
            "2026-12-04T08:00:00Z",
        ],
        "cents": [1000, 500, 700],
    }
)


def daily_revenue(orders, zone):
    local = pd.to_datetime(orders["created_at"], utc=True).dt.tz_convert(zone)
    daily = orders.groupby(local.dt.date)["cents"].sum()
    days = pd.date_range(daily.index.min(), daily.index.max()).date
    daily = daily.reindex(days, fill_value=0)
    return [
        {"day": day.isoformat(), "cents": int(cents)}
        for day, cents in daily.items()
    ]


for row in daily_revenue(orders, "Asia/Tokyo"):
    print(row)
```

```text
{'day': '2026-12-01', 'cents': 1000}
{'day': '2026-12-02', 'cents': 500}
{'day': '2026-12-03', 'cents': 0}
{'day': '2026-12-04', 'cents': 700}
```

The loop at the end is fine, because it runs over a few days and not over all orders. `int(cents)` turns the NumPy integer into a Python one, so that JSON works.

If the orders are in Postgres, group there with `func.date_trunc("day", Order.created_at, "Asia/Tokyo")`, and fill the gaps in Python. An empty input needs its own rule: `min()` of nothing gives no valid range.

### Problem 2: Find the most similar items

Each product has an embedding: a row of numbers. Products with a similar meaning have vectors that point in a similar direction. Given all vectors and one query vector, return the positions of the `k` best matches, without a Python loop.

#### Solution

Similarity of direction is the **cosine**: the dot product of the vectors after each is scaled to length 1. The `@` operator calculates all dot products at once.

```python
import numpy as np


def normalise(vectors):
    return vectors / np.linalg.norm(vectors, axis=-1, keepdims=True)


def most_similar(items, query, k):
    scores = normalise(items) @ normalise(query)  # one score per item
    best = np.argpartition(-scores, k - 1)[:k]  # best k, any order
    best = best[np.argsort(-scores[best])]  # now sort only those k
    return [(int(i), round(float(scores[i]), 2)) for i in best]


items = np.array([[1, 0], [0, 1], [2, 1], [-1, 0]], dtype=np.float32)
query = np.array([1, 0.2], dtype=np.float32)
print(most_similar(items, query, k=2))  # -> [(0, 0.98), (2, 0.96)]
```

`keepdims=True` keeps the lengths in shape (4, 1), so broadcasting divides each row by its own length. `argpartition` finds the best `k` without sorting everything.

With 100,000 vectors of 384 numbers, on one machine, all the scores took 12 ms. A pure Python loop needed 38 ms for only 2,000 vectors, so about 1.9 s for all of them. In a service, normalise the items once when you store them.

The memory is 154 MB as `float32`, per worker process. When that is too much, or the items change often, keep the vectors in the database with an index made for them, such as the one in the `pgvector` extension.

## Recap

- An array is one block of same-type numbers. A list is pointers to objects.
- Vectorise: one expression for the whole array. A Python loop over an array is slower than over a list.
- Broadcasting compares shapes from the right. Sizes must be equal or 1.
- A slice is a view, a mask or list selection is a copy.
- Fixed-size integers wrap around silently. Choose dtypes with the range in mind.
- In pandas, think in columns. Avoid `iterrows` and `apply(axis=1)`.
- pandas 3: Copy-on-Write always, a real `str` dtype, and `.loc` for every change.
- Protect merges with `validate=` and control totals.
- If the data is in Postgres, let SQL filter and aggregate first.
- Large jobs belong in a worker: in chunks, restartable, with their own memory limit.
