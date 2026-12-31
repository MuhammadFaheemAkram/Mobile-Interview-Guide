---
title: "Vector Indexes: HNSW and IVFFlat"
summary: "Why fast vector search is approximate, how HNSW and IVFFlat work, what the parameters cost, why filters lose results, and how to measure recall on your own data."
level: senior
tags: [ai, pgvector, hnsw, ivfflat, indexes, performance]
checked: 2026-12-23
---

## Overview

A delivery driver looks for the parcel shop that is nearest to an address. With 20 parcel shops, you measure the distance to each one. With two million, that takes too long. So you use a shortcut: take the motorway to the right region first, then smaller roads, then the street.

Vector search has the same problem. An embedding is a list of numbers that stands for the meaning of a text, and a search looks for the nearest ones. Comparing the question with **every** stored vector is correct but slow when there are many.

A **vector index** is the road network. It looks at a small part of the data and usually finds the right neighbours. Usually, not always. That is the big difference from the indexes you know:

- A B-tree index makes a query faster and never changes the result.
- A vector index makes it faster **and may change the result**.

Interviewers ask about this topic because many people add the index, see a fast query, and never notice that results went missing. A senior answer names what was given up, and how it was measured.

## How it works under the hood

### Exact, approximate and recall

**Exact search** computes all distances and sorts. **Approximate nearest neighbour** search (ANN) skips most of them.

**Recall** says how good the shortcut is. Take the true ten nearest rows from an exact search. Count how many of them the index also returned. Nine of ten is a recall of 0.9, often written recall@10.

This is recall of the **index**, compared with exact search. It says nothing about whether the results are useful for the user. An index with recall 1.0 on a poor embedding model gives you exactly the same poor results as before.

### Do you need an index at all?

Often you don't. These times come from one small test machine with four cores, for vectors with 1,536 dimensions and the ten nearest rows:

| Rows in the table | Method | Time |
| --- | --- | --- |
| 10,000 | Exact | about 80 ms |
| 50,000 | Exact | about 500 ms |
| 10,000 | HNSW index | about 4 ms |

What counts is the number of rows **after the filter**. A system with two million vectors and 5,000 customers compares only 400 per search, if every query filters by customer and that column has a normal B-tree index. This is fast, exact and simple.

So the first question is not "HNSW or IVFFlat?" but "how many rows does one search compare?" Below roughly ten to twenty thousand, stay exact.

### HNSW: motorways, roads, streets

**HNSW** stands for hierarchical navigable small world. It is a graph: each vector is a point with links to near neighbours. The graph has layers. The top layer has few points with long links, the bottom layer has all points with short links.

```mermaid
flowchart TD
  A["Question enters at the top"] --> B["Top layer: few points, long links"]
  B --> C["Middle layer: more points"]
  C --> D["Bottom layer: all points, short links"]
  D --> E["Keep the best candidates, return the nearest"]
```

A search starts at the top, always moves to the neighbour that is closest to the question, and goes down when no neighbour is closer. On the bottom layer it keeps a list of good candidates and explores around them.

It can miss a point because it only follows links. If no link leads from the visited area to the true neighbour, the search never sees it.

| Parameter | When | Meaning | Default |
| --- | --- | --- | --- |
| `m` | Build | Links per point | 16 |
| `ef_construction` | Build | Candidates while building | 64 |
| `hnsw.ef_search` | Query | Candidates while searching | 40 |

`ef_search` is the one you turn every day. Higher means better recall and slower queries, with no rebuild. It must be at least your `LIMIT`: with 40, you never get 100 rows.

### IVFFlat: look in the nearest groups

**IVFFlat** (inverted file) groups the vectors. While building, it finds a number of centre points and puts each vector into the list of its nearest centre. A search compares the question with all centres, opens the few nearest lists and compares everything inside them.

It misses a true neighbour that lies just across the border, in a list that wasn't opened.

- `lists` (build): the number of groups. Start with rows / 1000, and with the square root of the rows above one million.
- `ivfflat.probes` (query): how many lists to open. A good start is the square root of `lists`. Before pgvector 1.0 the default is 1, which is too low for almost everybody.

The centres are learned from the data that is there **at build time**. An index built on an empty or tiny table has useless centres and poor recall, until you rebuild it.

### Side by side

| | HNSW | IVFFlat |
| --- | --- | --- |
| Speed at the same recall | Better | Worse |
| Build | Slow, much memory | Fast, less memory |
| Empty table | Works | Build after loading |
| Many new rows | Copes well | Centres become outdated |

In practice: HNSW is the default. IVFFlat is for cases where build time or memory hurts and the data is loaded in bulk.

### The filter problem

This is the favourite senior question. The index doesn't know your `WHERE` clause. Postgres takes candidates from the index and applies the filter **afterwards**.

With `ef_search = 40` and a shop that owns 1% of the products, on average 0.4 of the 40 candidates belong to it. You asked for ten products and get zero or one, although the shop has many good matches. There is no error.

Four ways out:

1. **A B-tree index on the filter column.** If few rows remain, Postgres can filter first and search exactly. This is the best first step.
2. **Iterative scans** (pgvector 0.8 and newer). The index continues to deliver candidates until enough rows pass the filter, up to a limit. For HNSW this is on by default from 1.0. On 0.8 you switch it on yourself.
3. **Partial indexes**, one per value, if there are only a few values.
4. **Partitions** by customer, if there are many. Each partition has its own smaller index.

### Memory maths

An index is fast while it fits in memory. When Postgres must read it from disk, latency jumps, because a graph search touches pages in random places.

A `vector` takes 4 bytes per dimension plus 8. An HNSW index stores the vector **again**, plus links. Postgres also works in pages of 8 KB, and only one vector of 1,536 dimensions fits on a page, so some space is wasted. On the test machine, 10,000 such vectors gave an index of 82 MB, about 8.2 KB each.

```python
def vector_bytes(dims: int, bytes_per_number: float) -> float:
    return dims * bytes_per_number + 8

rows = 1_000_000
for name, dims, size in [("vector 1536", 1536, 4), ("halfvec 1536", 1536, 2),
                         ("vector 512", 512, 4), ("binary 1536", 1536, 1 / 8)]:
    print(f"{name:13} {rows * vector_bytes(dims, size) / 1e9:.1f} GB")
```

```text
vector 1536   6.2 GB
halfvec 1536  3.1 GB
vector 512    2.1 GB
binary 1536   0.2 GB
```

That is the raw data. The index comes on top, so a million vectors with 1,536 dimensions want roughly 8 GB of memory for a full HNSW index.

### Making vectors smaller

- **Fewer dimensions**, if the embedding model supports shortening (Matryoshka).
- **Half precision**: `halfvec` uses 2 bytes per number (pgvector 0.7+). The loss in quality is usually tiny. It also raises the limit: `vector` can be indexed up to 2,000 dimensions, `halfvec` up to 4,000.
- **Binary quantisation**: keep only the sign of each number, one bit. The numbers take 32 times less space (the links in the graph stay the same size), but the comparison is rough. So fetch more candidates, for example 200, and sort them again by the full vectors.

You can keep full vectors in the table and put only the small version in the index:

```sql
-- pgvector 0.7 or newer
CREATE INDEX CONCURRENTLY ON products
USING hnsw ((embedding::halfvec(1536)) halfvec_cosine_ops);
```

> [!NOTE]
> **Coming from mobile or backend:** recall is like JPEG quality. You accept a small loss for a large gain in speed and size. And as with JPEG, the right setting depends on the picture, so you look at the result and don't argue about the number.

## Code examples

### Load test data

We need data with known answers. 8,000 random points around 40 centres, with 64 dimensions, are enough. `COPY` is the fast way to load, and the index comes **after** the data.

```python
import os
import numpy as np
import psycopg

rng = np.random.default_rng(3)
ROWS, DIM = 8_000, 64
centres = rng.normal(size=(40, DIM))
data = centres[rng.integers(0, 40, ROWS)] + 2.5 * rng.normal(size=(ROWS, DIM))

def literal(v) -> str:
    return "[" + ",".join(f"{x:.4f}" for x in v) + "]"

url = os.environ["DATABASE_URL_SYNC"].replace("+psycopg", "")
conn = psycopg.connect(url, autocommit=True)
conn.execute("DROP TABLE IF EXISTS products")
conn.execute(f"CREATE TABLE products "
             f"(id int PRIMARY KEY, shop_id int, embedding vector({DIM}))")
with conn.cursor().copy("COPY products FROM STDIN") as copy:
    for i, v in enumerate(data):
        copy.write_row((i, i % 100, literal(v)))     # 100 shops, 80 products each
conn.execute("ANALYZE products")
```

### Measure recall

Save the exact answers first, then build the index and compare. This is the most important code of the topic, and it is short.

```python
def top10(question: str, where: str = "") -> list[int]:
    sql = (f"SELECT id FROM products {where} "
           "ORDER BY embedding <=> %s::vector LIMIT 10")
    return [row[0] for row in conn.execute(sql, (question,))]

noise = 0.3 * rng.normal(size=(40, DIM))
questions = [literal(v) for v in data[:40] + noise]
truth = [set(top10(q)) for q in questions]           # no index yet: exact

def recall() -> float:
    hits = [len(t & set(top10(q))) for t, q in zip(truth, questions)]
    return sum(hits) / (10 * len(questions))

conn.execute("CREATE INDEX products_hnsw ON products "
             "USING hnsw (embedding vector_cosine_ops)")
for ef in (10, 40, 100):
    conn.execute(f"SET hnsw.ef_search = {ef}")
    print(f"ef_search={ef:3}  recall={recall():.3f}")
```

One run printed this. Building the graph uses random numbers, so yours will differ a little:

```text
ef_search= 10  recall=0.983
ef_search= 40  recall=0.995
ef_search=100  recall=1.000
```

In production you don't want to drop the index to get the truth. Switch it off for one transaction:

```sql
BEGIN;
SET LOCAL enable_indexscan = off;
SELECT id FROM products ORDER BY embedding <=> '[...]' LIMIT 10;
COMMIT;
```

### The same data with IVFFlat

```python
conn.execute("DROP INDEX products_hnsw")
# rows / 1000 would give 8 lists: too few to show the effect on a tiny table
conn.execute("CREATE INDEX products_ivf ON products "
             "USING ivfflat (embedding vector_cosine_ops) WITH (lists = 80)")
for probes in (1, 9, 80):
    conn.execute(f"SET ivfflat.probes = {probes}")
    print(f"probes={probes:2}  recall={recall():.3f}")
```

One run printed:

```text
probes= 1  recall=0.330
probes= 9  recall=0.675
probes=80  recall=1.000
```

With the old default of 1, two thirds of the correct products are lost. With all 80 lists, the search is exact again, and as slow as without an index. The groups in this test data overlap strongly, so it is hard for IVFFlat. Real text often behaves better, and only your own measurement tells you.

### Watch the filter lose results

```python
conn.execute("DROP INDEX products_ivf")
conn.execute("CREATE INDEX products_hnsw ON products "
             "USING hnsw (embedding vector_cosine_ops)")
conn.execute("SET hnsw.ef_search = 40")
one_shop = "WHERE shop_id = 7"

found = [len(top10(q, one_shop)) for q in questions]
print("full pages with HNSW:", sum(n == 10 for n in found), "of", len(questions))

conn.execute("CREATE INDEX products_shop ON products (shop_id)")
conn.execute("ANALYZE products")
found = [len(top10(q, one_shop)) for q in questions]
print("full pages with B-tree:", sum(n == 10 for n in found), "of", len(questions))
```

```text
full pages with HNSW: 0 of 40
full pages with B-tree: 40 of 40
```

The shop has 80 products, and every search should return ten. With only the vector index, no search did. After the B-tree index, Postgres takes the shop's 80 rows first, computes 80 exact distances and returns ten correct ones.

This ran on pgvector 0.6, without iterative scans. On 0.8 you can also switch them on for one query:

```sql
-- pgvector 0.8 or newer; on by default for HNSW from 1.0
SET LOCAL hnsw.iterative_scan = strict_order;
```

### Read the plan

`EXPLAIN` answers one question: is the index used?

```text
Limit
  ->  Index Scan using products_hnsw on products
        Order By: (embedding <=> '[...]'::vector)
```

If you see `Seq Scan` and `Sort` on a large table, check the four usual reasons:

- The query sorts by an expression such as `1 - (embedding <=> q)`, or `DESC`.
- The operator doesn't fit the index, for example `<->` with `vector_cosine_ops`.
- There is no `LIMIT`.
- The table is small, and Postgres is right to ignore the index.

### In SQLAlchemy

Declare the index with the model, and set the query parameter inside the transaction. `SET LOCAL` ends with the transaction, so it can't leak to the next user of a pooled connection.

```python
from sqlalchemy import Index, select, text

Index(
    "ix_products_embedding", Product.embedding,
    postgresql_using="hnsw",
    postgresql_with={"m": 16, "ef_construction": 64},
    postgresql_ops={"embedding": "vector_cosine_ops"},
)

async def nearest(session, question: list[float], k: int = 10):
    async with session.begin():
        await session.execute(text("SET LOCAL hnsw.ef_search = 100"))
        distance = Product.embedding.cosine_distance(question)
        stmt = select(Product.id).order_by(distance).limit(k)
        return (await session.scalars(stmt)).all()
```

### Building it in production

- `CREATE INDEX CONCURRENTLY`, so writes continue. It can't run inside a transaction.
- Raise `maintenance_work_mem` for the build. When the graph doesn't fit, Postgres prints "hnsw graph no longer fits into maintenance_work_mem" and the build becomes much slower. On a managed service, stay below about half of the machine's memory.
- Expect real time. On the test machine, 10,000 vectors of 1,536 dimensions took 40 seconds.
- Keep pgvector up to date. Several 0.8 patch releases fixed memory errors in index builds.

## Pitfalls and interview traps

> [!TRAP]
> **"The index is correct, it's only faster."** It is approximate. Results can change the moment you create it. Record recall before and after.

> [!TRAP]
> **Testing filters with a big customer.** For a customer with half of the rows, the filter works well. The small customers get empty pages. Test with the smallest one.

> [!TRAP]
> **IVFFlat in the first migration, on an empty table.** The centres are learned from nothing. Load data first, or use HNSW.

> [!TRAP]
> **Asking for 100 rows with `ef_search = 40`.** Without iterative scans you get at most 40. Set `ef_search` to at least the `LIMIT`, better to twice that.

> [!WARNING]
> **A distance limit in the `WHERE` clause after an upgrade to 1.0.** With iterative scans on, `WHERE embedding <=> :q < 0.5 ORDER BY ... LIMIT 10` keeps scanning for rows that don't exist, and becomes slow. Take the nearest ten in a `MATERIALIZED` CTE, and apply the limit outside.

## Interview questions

### Q1. Why is vector search usually approximate?

Because exact search must compare the question with every row, and no sorted structure like a B-tree helps in hundreds of dimensions. There is no single order in which near vectors stand next to each other.

Approximate indexes accept a small error to avoid most of the work. HNSW follows links in a graph, and IVFFlat opens only a few groups. They look at perhaps one percent of the data and find most of the true neighbours.

For search and for RAG (answering questions from your own documents) this is normally fine, because the embedding itself is already an approximation of meaning. I'd stay exact when the data is small, or when a miss has a real cost, for example in a duplicate check for medical records.

### Q2. What is recall@k, and how do you measure it for an index?

It is the share of the true k nearest rows that the index returns. I take 50 to 100 real queries, run each with index scans switched off to get the truth, then again with the index, and compare the ids.

I do it on production data or a copy, since recall depends on how the data is distributed. I also include the filters that users really have, because these are where recall breaks.

I keep it apart from search quality. Index recall compares the index with exact search. Whether the exact result is any good for the user is another test, with questions and known correct documents. If quality is poor, I check exact search first. If that is poor too, no index setting will help.

### Q3. Explain HNSW without a whiteboard.

It is a graph of vectors with several layers, like a road network. The top layer has a few points with long connections, and each lower layer has more points, until the bottom has all of them.

A search enters at the top and moves to whichever neighbour is closest to the question. When it can't get closer, it goes one layer down. At the bottom it keeps a list of the best candidates, explores their neighbours, and stops when nothing improves.

Two build parameters control the graph: `m`, the links per point, and `ef_construction`, the care taken while building. One query parameter, `ef_search`, is the length of the candidate list. I normally keep the build defaults and adjust `ef_search`, since that needs no rebuild.

### Q4. When would you choose IVFFlat over HNSW?

Rarely, but there are cases. IVFFlat builds much faster and needs less memory. If I load the whole collection once a night, search it for a day and throw it away, a quick build matters more than the last bit of speed.

The conditions are that I build it after the data is loaded, choose `lists` sensibly, and set `probes` above the old default of 1. If the data changes a lot, the centres become outdated and recall falls slowly, with no error, so I'd rebuild on a schedule.

For a normal application with inserts during the day, I choose HNSW. It works on an empty table and holds its recall as rows arrive. I pay with a slower build and more memory.

### Q5. A search with a filter returns 2 results, although 500 rows match the filter. Why?

The vector index ignores the filter. It delivers its candidates, 40 by default, and Postgres throws away those that don't match. If the filter keeps 1% of the table, almost nothing is left.

First I look at the plan and the pgvector version. Then the fixes, in order. A B-tree index on the filter column, so that for small groups Postgres filters first and searches exactly. On 0.8 or newer, iterative scans, which continue until enough rows are found. For a few fixed values, partial indexes. For many tenants, partitions.

Raising `ef_search` to 1,000 is the fix I'd avoid. It makes every query slower and only moves the problem to the next smaller customer.

### Q6. What is wrong with this setup?

```sql
CREATE TABLE products (id int, name text, embedding vector(1536));
CREATE INDEX ON products USING ivfflat (embedding vector_l2_ops);
-- the import of 500,000 rows runs here

SELECT id, name FROM products
ORDER BY embedding <=> $1
LIMIT 20;
```

Three problems. The IVFFlat index is built **before** the import, so its centres are learned from an empty table. The index uses `vector_l2_ops`, but the query sorts with `<=>`, the cosine operator, so the index isn't used at all and every query scans 500,000 rows. And `lists` is left at the default, although 500 would fit this size.

I would load first, then create an HNSW index with `vector_cosine_ops`, concurrently and with more `maintenance_work_mem`. Then `EXPLAIN` to confirm it is used, and a recall check with real queries.

### Q7. Your embedding model returns 3,072 dimensions. What does that mean for pgvector?

I can store them, but a `vector` column can be indexed only up to 2,000 dimensions. So I have three options.

Many models support shorter output, so I can ask for 1,536 or 1,024 dimensions. That also cuts storage and speeds up every comparison. I test how much quality is lost, and often it is very little.

With pgvector 0.7 or newer I can index the vectors as `halfvec`, which allows up to 4,000 dimensions with 2 bytes per number. Or I use a binary index for the first step and sort the candidates again by the full vectors.

I'd start with the shorter output, because it is the simplest and makes everything after it cheaper.

### Q8. How much memory does an index for five million vectors need?

With 1,536 dimensions as 4-byte numbers, one vector is about 6 KB, so five million are 31 GB. An HNSW index holds the vectors again plus links and page overhead. I measured about 8 KB per vector, so about 41 GB, and I want most of it in memory.

That is an expensive machine, so I would shrink first. With `halfvec` it is about half. With 768 dimensions and `halfvec` it is about a quarter or less.

Then I'd ask whether every search touches everything. If each query belongs to one customer, partitions keep only the active customers' indexes in memory. After that I measure recall again, because each step trades some quality.

> [!SENIOR]
> Give the number, then the way to make it smaller, then the question behind it: do we need all of this data in one index? Interviewers listen for the last part.

### Q9. How do you choose ef_search?

By measuring a curve. I take real queries, run them with 40, 80, 120 and 200, and note recall and the 95th percentile of latency for each. Recall rises fast and then flattens. I pick the point where more time brings almost nothing, inside our latency budget.

The setting may differ per use. For autocomplete I accept less recall. For a RAG answer, a missed passage means a wrong answer, and the chat model needs seconds anyway, so 20 extra milliseconds don't matter.

I set it with `SET LOCAL` in the transaction, so it doesn't affect other queries on the pooled connection. And I measure again after the table has grown a lot.

### Q10. After adding an HNSW index, search is 20 times faster, but support tickets say "I can't find my product". What do you do?

I treat it as a correctness bug. First, reproduce one ticket: run that query with index scans on and off. If exact search finds the product, the index is the cause.

Then I look for the pattern. If the affected customers are small, it is the filter problem, and a B-tree index on the customer column or iterative scans fix it. If it affects everyone, recall is too low, so I raise `ef_search` at once and check whether the index was built with weak parameters.

If exact search doesn't find it either, the timing was a coincidence, and the cause is a missing or outdated vector.

For users, the quickest safe step is to go back to exact search for small customers. Afterwards I add a recall check to our monitoring, because this failure has no error in the logs.

> [!SENIOR]
> The lesson for the team: an index change on vectors is a **behaviour change**. It needs a before and after measurement in the pull request, like a model change, and not only a timing.

### Q11. How do inserts, updates and deletes affect a vector index?

Inserts into HNSW are fairly expensive, since each new vector must find its neighbours in the graph. With bulk loads I insert first and build the index afterwards, or drop and rebuild it.

An update in Postgres creates a new row version. If the row holds the vector and other columns that change often, that can mean extra index work. So I keep vectors in their own table, away from counters and status fields.

Deleted rows stay in the graph until vacuum removes them, and vacuum on HNSW is slow. If a large part was deleted, I run `REINDEX INDEX CONCURRENTLY` first and then vacuum. With IVFFlat I also rebuild after big changes, because the centres no longer fit.

### Q12. When would you tell the team not to add a vector index?

When the filter already leaves a small number of rows. In a business application where every search is inside one customer with a few thousand documents, exact search takes some tens of milliseconds, always has perfect recall and needs no tuning. A B-tree index on the customer id is all we need.

I'd also wait when the product is young. An index makes it harder to see whether bad results come from the model, the splitting or the index. Exact search removes one suspect.

I'd write down the trigger for changing it, for example "when the 95th percentile of the search query is above 150 ms". Then nobody has to argue about it later.

## Problem solving

### Problem 1: Binary search first, exact order second

You have 5,000 vectors with 1,024 dimensions. Build a two-step search: find candidates with one bit per dimension, then sort them by the full vectors. Show how recall changes with the number of candidates.

#### Solution

Two sign patterns are compared with the **Hamming distance**: the number of bits that differ.

```python
import numpy as np

rng = np.random.default_rng(3)
centres = rng.normal(size=(50, 1024))
data = centres[rng.integers(0, 50, 5_000)] + 1.5 * rng.normal(size=(5_000, 1024))
data /= np.linalg.norm(data, axis=1, keepdims=True)
queries = data[:50] + rng.normal(size=(50, 1024)) * 0.02

bits = np.packbits(data > 0, axis=1)                  # 1 bit per number

def exact(q):
    return set(np.argsort(-(data @ q))[:10].tolist())

def two_step(q, candidates):
    q_bits = np.packbits(q > 0)
    hamming = np.bitwise_count(bits ^ q_bits).sum(axis=1)
    near = np.argsort(hamming, kind="stable")[:candidates]
    order = np.argsort(-(data[near] @ q))[:10]        # full vectors decide
    return set(near[order].tolist())

for n in (10, 50, 200):
    hits = [len(exact(q) & two_step(q, n)) for q in queries]
    print(f"{n:3} candidates: recall {sum(hits) / (10 * len(queries)):.2f}")
print("4-byte size / bit size:", data.astype("f4").nbytes // bits.nbytes)
```

```text
 10 candidates: recall 0.42
 50 candidates: recall 0.87
200 candidates: recall 1.00
4-byte size / bit size: 32
```

Points to say out loud:

- The bits alone are too rough. The second step repairs that, but only if the right rows are among the candidates.
- The small bit index stays in memory. The full vectors can stay on disk, because only 200 are read per query.
- This works better with many dimensions. With 64 it would be poor, and it suits models that are trained for it.

### Problem 2: Choose an index plan

A platform hosts 3,000 small shops. Together they have 6 million product vectors with 768 dimensions. The largest shop has 400,000, and most have fewer than 2,000. Every search is inside one shop. What do you build?

#### Solution

Look at rows per search, not at the total.

- **Most shops:** 2,000 rows or fewer. A B-tree index on `shop_id` and exact search. Correct, and around ten milliseconds.
- **The few large shops:** a partial HNSW index for each, for example `WHERE shop_id = 12`. Perhaps ten shops are above 20,000 products, so this stays manageable.
- **Automation:** a weekly job lists shops that crossed the limit, and creates the index concurrently.

One HNSW index over all 6 million would be the wrong first idea. It would need more than 20 GB of memory, and it would cause exactly the filter problem for the 2,990 small shops.

Say what would change your mind: a "search in all shops" feature. That needs one large index, and then `halfvec` and iterative scans become important.

## Recap

- Exact search is always right. A vector index is faster and may lose results, so measure recall.
- Count the rows after the filter. Below ten to twenty thousand, you probably need no vector index.
- HNSW is a layered graph: the default choice, slower to build, hungry for memory. Tune `hnsw.ef_search`.
- IVFFlat groups vectors into lists: quick to build, but only after loading data. Tune `ivfflat.probes`.
- Filters are applied after the index. Use a B-tree index, iterative scans (0.8+), partial indexes or partitions.
- The index needs memory: about 8 KB per vector at 1,536 dimensions. Shrink with fewer dimensions, `halfvec` or bits.
- The index is used only for `ORDER BY distance LIMIT n`, ascending, with the matching operator class.
- Build concurrently, after loading, with enough `maintenance_work_mem`.
- Adding or changing a vector index is a behaviour change. Show recall before and after.
