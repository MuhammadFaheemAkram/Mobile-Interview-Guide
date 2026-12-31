---
title: Choosing a Vector Database
summary: "When Postgres with pgvector is enough, what dedicated vector stores do better, what a second database really costs, and how to move without losing data or trust."
level: senior
tags: [ai, embeddings, pgvector, vector-database, architecture]
checked: 2026-12-23
---

## Overview

A city library wants a search box that understands meaning: "a sad story about a lighthouse" should find the right novel. The catalogue is already in Postgres. A consultant says: "For AI search you need a vector database." Is that true?

A **vector database** is a store that is good at one question: *which saved vectors are closest to this one?* A vector is the list of numbers that an embedding model makes from a text. Postgres can answer the same question with the extension **pgvector**. So the choice is usually not "vector database or nothing". It's "one database or two".

The short answer for most products: **start with pgvector, and leave when you can name the measured problem that forces you to.** The second system isn't expensive because of its monthly price. It's expensive because your data now lives in two places.

Interviewers like this question because there is no single right product name. They listen for how you decide: size, filters, tenants, consistency, operations and cost.

## How it works under the hood

### Three kinds of store

| Kind | Examples | What you get |
| --- | --- | --- |
| Your database plus an extension | Postgres with pgvector | Vectors beside your data, one transaction, one backup |
| A dedicated vector store | Qdrant, Weaviate, Pinecone, Milvus | Search that scales alone, many search features |
| A search engine that also does vectors | Elasticsearch, OpenSearch | Mature keyword search, facets, language tools |

Inside, they are less different than the marketing suggests. Most of them use the same family of index, a graph called HNSW, explained in the Vector Indexes topic. So "faster algorithm" is rarely the real reason to change. The reasons are around the algorithm: memory, filters, sharding, updates and who runs the server.

### Why Postgres first

- **One transaction.** The book and its vector are saved together, or not at all.
- **Joins and filters.** "Similar books, in stock, in my branch" is one SQL query.
- **One permission model.** The same tenant filter or row-level security protects rows and vectors.
- **One backup.** After a restore, everything fits together.
- **One thing to learn, pay for and watch at night.**

For a small product with 10,000 to 1 million chunks, this is normally enough.

### Where it starts to hurt

Look at signs, not at one magic number. A common rough figure is "some tens of millions of vectors", but it comes from vendors and depends on dimensions and hardware.

| Sign | Try first in Postgres |
| --- | --- |
| Index is larger than memory, slow and uneven searches | `halfvec`, fewer dimensions, partitions |
| Searches slow down the normal application | A read replica only for search |
| Index build disturbs production | Build concurrently, more build memory |
| Filters return too few results | B-tree index, iterative scan, partial index |
| Very high search or write rate, all day | Now a dedicated store is a real candidate |

The left column is something you can *measure*. Without a measurement, you're solving a problem you only read about.

### The candidates, one line each

Checked in December 2026. Versions and prices change quickly, so look again before you decide.

| Store | Strong side | Remember |
| --- | --- | --- |
| **Qdrant** | Fast filters, open source, written in Rust | Run it yourself or use their cloud, small free cluster |
| **Weaviate** | Hybrid search built in, open source | More concepts to learn |
| **Pinecone** | Nothing to operate | Only as a service; free tier, then from $20 a month |
| **Milvus / Zilliz** | Very large collections | Many moving parts for a small team |
| **Chroma** | Quick start inside a Python script | Best for prototypes |
| **turbopuffer** | Cheap for many tenants that are rarely active | Service on object storage, from $16 a month |
| **Elasticsearch / OpenSearch** | Best when you already run it | Heavy, if vectors are all you need |
| **Redis** | Vector sets built in since version 8 | Data must fit in memory |

There is also a middle way: extensions that make Postgres itself stronger, such as pgvectorscale. They keep one database, but not every host offers them.

### A decision guide

```mermaid
flowchart TD
  A["Do you already use Postgres?"] -->|yes| B{"Measured problem with pgvector?"}
  B -->|no| C["Stay with pgvector"]
  B -->|yes| D{"Fixed by smaller vectors, partitions, replica?"}
  D -->|yes| C
  D -->|no| E["Test two stores on your data"]
  A -->|no, we run Elasticsearch| F["Try its vector search first"]
```

When you get to the bottom, compare with your own requirements in this order:

1. **Filters.** Which filters does every search have? How many rows are left?
2. **Tenancy.** Ten customers or 50,000? Equal or very different in size?
3. **Freshness.** How soon after saving must a new item be findable?
4. **Operations.** Who updates it, and who wakes up when it's down?
5. **Data location and contract.** Region, processing agreement, deletion.
6. **Cost at three sizes**: today, ten times, and with no traffic at all.

Speed isn't first on the list, because at normal sizes every candidate is fast enough. Remember the time next to it: a model call takes seconds.

### The real price: two sources of truth

With a second store, every change must arrive twice. Four things go wrong:

| Failure | What the user sees |
| --- | --- |
| Saved in Postgres, not in the vector store | "I added it, but search doesn't find it" |
| Deleted in Postgres, not in the vector store | Search shows a removed or private item |
| Backup of one is older than the other | Results that don't exist |
| Permission changed in one place | The wrong person sees a text |

The rule that keeps you safe: **Postgres stays the source of truth. The vector store is a copy that you can delete and build again.** Three habits follow:

- Save only ids, vectors and filter fields there, and load the real text from Postgres by id. A stale entry then finds no row and disappears from the answer.
- Move changes through an **outbox**: a table that is written in the same transaction as the change. The Messaging, Events and the Outbox topic in the Python track explains the pattern.
- Run a **reconciliation** each night: compare ids and versions on both sides and repair the difference.

> [!NOTE]
> **Coming from mobile or backend:** it's the offline cache problem again. An app has a server and a local database, and most hard bugs live between them. A second search store gives your backend the same problem.

### Moving, if you must

```mermaid
flowchart TD
  A["Hide search behind one interface"] --> B["Write to both stores"]
  B --> C["Backfill old data"]
  C --> D["Compare results in shadow"]
  D --> E["Switch reads by flag"]
  E --> F["Keep the old index for some weeks"]
```

The vectors themselves can move: copy the numbers, and don't pay for embeddings again. Only a new embedding model forces you to re-embed. That is why you shouldn't change the model and the store in one step. If quality drops, you won't know which one did it.

## Code examples

### How big is it really?

Do this calculation before you open any vendor's website.

```python
def size_gb(chunks: int, dims: int, bytes_per_number: int = 4) -> tuple[float, float]:
    one = dims * bytes_per_number + 8            # pgvector's storage formula
    data = chunks * one / 1e9
    return round(data, 2), round(data * 2.3, 2)  # rows plus index, a rough factor

cases = {
    "library, 80,000 books": (80_000, 1536, 4),
    "city archive, 2 million pages": (2_000_000, 1536, 4),
    "the same with halfvec, 768 dims": (2_000_000, 768, 2),
}
for name, (chunks, dims, width) in cases.items():
    print(f"{name}: data {size_gb(chunks, dims, width)[0]} GB,"
          f" with index about {size_gb(chunks, dims, width)[1]} GB")
```

```text
library, 80,000 books: data 0.49 GB, with index about 1.13 GB
city archive, 2 million pages: data 12.3 GB, with index about 28.3 GB
the same with halfvec, 768 dims: data 3.09 GB, with index about 7.1 GB
```

The factor 2.3 is a rough assumption: the index holds the vectors again, plus links between them. Measure it on your data. The library doesn't have a vector database problem. The archive has one only until someone uses smaller vectors.

### One interface, so you can change your mind

Feature code should know "search", not the name of a product.

```python
from dataclasses import dataclass
from typing import Protocol

@dataclass(frozen=True)
class Item:
    id: int
    branch: str                 # the tenant: one library branch
    version: int
    vector: tuple[float, ...]

class VectorStore(Protocol):
    def upsert(self, item: Item) -> None: ...
    def delete(self, id: int) -> None: ...
    def versions(self) -> dict[int, int]: ...
    def search(self, vector, branch: str, k: int) -> list[int]: ...

class MemoryStore:              # the fake for tests, or a very small product
    def __init__(self): self.items: dict[int, Item] = {}
    def upsert(self, item):
        old = self.items.get(item.id)
        if old is None or item.version >= old.version:   # late events can't win
            self.items[item.id] = item
    def delete(self, id): self.items.pop(id, None)
    def versions(self): return {i.id: i.version for i in self.items.values()}
    def search(self, vector, branch, k):
        def score(i): return sum(a * b for a, b in zip(i.vector, vector))
        mine = [i for i in self.items.values() if i.branch == branch]
        return [i.id for i in sorted(mine, key=score, reverse=True)[:k]]
```

Two details matter more than the product behind it. `branch` is a **required** argument, so nobody can forget the tenant. And `upsert` ignores an older version, because events can arrive in the wrong order.

### Change and event in one transaction

The books live in Postgres. Each change also writes a row into the outbox.

```python
import os
from sqlalchemy import create_engine, text

db = create_engine(os.environ["DATABASE_URL_SYNC"])

with db.begin() as c:
    c.execute(text("DROP TABLE IF EXISTS books, outbox"))
    c.execute(text("""CREATE TABLE books (id int PRIMARY KEY, branch text NOT NULL,
        title text NOT NULL, version int NOT NULL, embedding vector(2) NOT NULL)"""))
    c.execute(text("""CREATE TABLE outbox (seq bigserial PRIMARY KEY,
        book_id int NOT NULL, done boolean NOT NULL DEFAULT false)"""))

def save(id, branch, title, vec):
    with db.begin() as c:                     # both rows, or none
        done = c.execute(text("""INSERT INTO books VALUES (:i, :b, :t, 1, :v)
            ON CONFLICT (id) DO UPDATE SET title = :t, embedding = :v,
            version = books.version + 1 WHERE books.branch = :b"""),
            dict(i=id, b=branch, t=title, v=str(vec)))
        if done.rowcount == 0:
            raise PermissionError("this book belongs to another branch")
        c.execute(text("INSERT INTO outbox (book_id) VALUES (:i)"), dict(i=id))

def remove(id, branch):
    with db.begin() as c:
        c.execute(text("DELETE FROM books WHERE id = :i AND branch = :b"),
                  dict(i=id, b=branch))
        c.execute(text("INSERT INTO outbox (book_id) VALUES (:i)"), dict(i=id))
```

The event contains only the id. The worker reads the **current** row, so it never copies an old state:

```python
import json

def copy_book(c, store: VectorStore, id: int) -> None:
    row = c.execute(text("SELECT * FROM books WHERE id = :i"), dict(i=id)).first()
    if row is None:
        store.delete(id)
    else:
        vec = tuple(json.loads(str(row.embedding)))
        store.upsert(Item(row.id, row.branch, row.version, vec))

def sync(store: VectorStore) -> int:
    with db.begin() as c:
        events = c.execute(text("""SELECT seq, book_id FROM outbox WHERE NOT done
            ORDER BY seq LIMIT 100 FOR UPDATE SKIP LOCKED""")).all()
        for seq, book_id in events:
            copy_book(c, store, book_id)      # safe to repeat after a crash
            c.execute(text("UPDATE outbox SET done = true WHERE seq = :s"), dict(s=seq))
        return len(events)

store = MemoryStore()
save(1, "north", "The Last Lighthouse", [0.9, 0.1])
save(2, "north", "Gardens for Beginners", [0.1, 0.9])
save(3, "south", "Keeper of the Light", [0.95, 0.05])
remove(2, "north")
print(sync(store), store.versions())          # -> 4 {1: 1, 3: 1}
print(store.search([1, 0], "north", k=5))     # -> [1]
```

If the vector store is down, `sync` raises, the transaction rolls back and the events stay. The next run tries again. Two limits: never reuse an id, because its versions would start at 1 again. And with several workers, a late copy can bring back a deleted book until the nightly comparison below.

This demo keeps the transaction open while it talks to the store. For a slow store, claim the events first, as in the Background Jobs and Batch Processing topic.

### The nightly comparison

Even with an outbox, copies drift: a restored backup, a manual SQL fix, a bug from last month.

```python
def reconcile(store: VectorStore) -> dict[str, list[int]]:
    with db.begin() as c:
        truth = dict(c.execute(text("SELECT id, version FROM books")).all())
        copy = store.versions()
        found = {
            "missing": sorted(truth.keys() - copy.keys()),
            "extra": sorted(copy.keys() - truth.keys()),
            "wrong version": sorted(i for i in truth.keys() & copy.keys()
                                    if truth[i] != copy[i]),
        }
        for id in {i for ids in found.values() for i in ids}:
            copy_book(c, store, id)
        return found

store.upsert(Item(99, "north", 1, (1.0, 0.0)))          # a forgotten delete
with db.begin() as c:                                   # a manual fix, no event
    c.execute(text("UPDATE books SET version = 5 WHERE id = 1"))

print(reconcile(store))   # -> {'missing': [], 'extra': [99], 'wrong version': [1]}
print(reconcile(store))   # -> {'missing': [], 'extra': [], 'wrong version': []}
```

Send these three numbers to your monitoring. "Extra" is the dangerous one, because it can mean that search still offers something a person asked you to delete. If a restore can set version numbers *back*, empty the copy and build it again.

### Compare two stores before the switch

Send real questions to both stores and count how many of the top five ids are the same. A small difference is normal between two approximate indexes. Read the questions with a low overlap yourself:

```python
def overlap(old: list[int], new: list[int]) -> float:
    return len(set(old) & set(new)) / max(len(old), 1)

print(overlap([4, 8, 1, 9, 3], [4, 8, 9, 1, 7]))         # -> 0.8
print(overlap([21, 24, 22, 27, 25], [21, 30, 31, 33, 36]))  # -> 0.2
```

Overlap shows *difference*, not quality. For quality you need questions with known right answers, as in the Evaluating and Debugging RAG topic. A very low overlap often comes from a filter that works differently, not from the index.

## Pitfalls and interview traps

> [!TRAP]
> **Choosing by benchmark chart.** Published speed tests use another dataset, no filters, and often settings chosen by the vendor. A store that wins without filters can lose when each search is limited to one customer. Test with your filters and your sizes.

> [!TRAP]
> **Writing to both stores in the request handler.** `save_to_postgres()` and then `save_to_vector_store()` works until the second call fails. Then the two differ forever, and nobody gets an error. Use an outbox and a comparison.

> [!TRAP]
> **Filtering after the search.** If you fetch the best 20 and then remove what the user may not see, you can end with zero results, or forget the second step once. The filter belongs inside the query, in every store.

> [!TRAP]
> **Changing the store to fix bad answers.** If the right text isn't found, the cause is usually chunking, missing keyword search or the embedding model. A new database returns the same wrong neighbours, only faster.

> [!SENIOR]
> Ask what happens when the vector store is **gone**. If the answer is "we rebuild it from Postgres in three hours, and until then we use keyword search", you have a healthy design. If the answer is "we'd lose data", the copy has become a source of truth by accident.

## Interview questions

### Q1. Do you need a vector database to build RAG or semantic search?

You need a place that can store vectors and find the nearest ones. That doesn't have to be a separate product.

If the application already runs on Postgres, I start with pgvector. The text, the permissions and the vectors are in one place, saved in one transaction and covered by one backup. With some hundred thousand chunks that works well, and with only a few thousand I don't even need an index.

I move to a dedicated store when I can show a problem: the index doesn't fit in memory any more, search disturbs the rest of the application, or we need a scale that the main database shouldn't carry. For most small and medium products that day never comes.

### Q2. What do dedicated vector databases do better than Postgres?

They scale search separately from the rest. They can split a collection over several machines, keep parts of the index on disk or object storage, and add copies for more traffic.

Many have better answers for filtered search, because the filter is used while walking through the index. Some bring hybrid search, reranking or many small tenants as ready features.

What they don't have is my business data. No joins, no shared transaction, usually simpler permissions. So I compare the search features I really need against the cost of keeping two systems equal.

### Q3. How do you keep a separate vector store consistent with the main database?

I accept that it's eventually consistent, which means a short delay, and I make sure that it always catches up.

Every change writes a row into an outbox table in the same transaction. A worker reads the outbox, loads the current row and updates the vector store. The operation can be repeated safely, and versions stop an old event from overwriting a new one.

Each night a job compares ids and versions on both sides and repairs the differences. It also reports them, because a growing number means a bug.

At read time I take only ids from the vector store, and load the content from Postgres with the permission check. So a stale entry can cost one result, but it can't show a deleted text.

### Q4. What is wrong with this code?

```python
async def delete_document(doc_id: int, db: AsyncSession, vectors: VectorClient):
    await db.execute(delete(Document).where(Document.id == doc_id))
    await db.commit()
    await vectors.delete(ids=[doc_id])
    return {"deleted": True}
```

If the process stops or the vector call fails after the commit, the document is gone from Postgres but still in the search. If the user asked for the deletion, for example for privacy reasons, that's a serious error, and there's no record that something is left to do.

Turning the order around doesn't help. Then the vector is gone and the document may remain.

I'd write the delete and an outbox row in one transaction, and let a worker remove the vectors with retries. The search loads documents from Postgres by id, so the text disappears at once for users.

Also, `doc_id` alone isn't enough. Without the tenant or owner in the query, anybody can delete any document.

### Q5. Which questions do you ask before you choose a product?

About us first. How many vectors today and in a year, how many dimensions, which filters are in every search, how many tenants, how fresh must results be, and who will operate it?

Then about the product. Does the filter run during the search or after it? How soon is a written item visible? How do I export everything? Is there a backup, and has anyone tested the restore? Which regions, which processing agreement, how long until a deletion is really done? What does it cost with no traffic, and what happens to the price at ten times the size?

Then I test two candidates with our data and our filters for a day or two.

### Q6. How does multi-tenancy influence the choice?

It decides a lot, because almost every search has a tenant filter.

With few large tenants, I'd give each one a partition in Postgres, or its own collection. Their indexes are separate, and removing a customer means dropping one part.

With thousands of small tenants, a filter with a normal B-tree index is often the best answer. One tenant has perhaps 2,000 vectors, so an exact search over them takes milliseconds and is always correct.

The difficult case is many tenants who are mostly asleep. In memory-based stores I pay for all of them all the time. Stores that keep cold data on object storage are attractive there, and the first search of a sleeping tenant is slower.

In all cases the tenant id comes from the session and not from the request.

### Q7. When would you choose Elasticsearch or OpenSearch for vectors?

When the company already runs it for its product or log search. Then the team knows it, it's monitored, and vector search is one more field. A third system would be harder to justify.

Also when keyword search is the main thing: many languages, synonyms, facets such as "colour" and "size", highlighting. Postgres full-text search covers simple cases, but a search engine is far ahead for a large shop.

I wouldn't introduce it only for vectors in a small product. It needs memory, care and knowledge, and it has the same synchronisation problem as any second store.

### Q8. (Senior) The team wants to move from pgvector to a dedicated store "to be ready for scale". What do you say?

I ask which number worries them. Then we look at it together: vectors now, growth per month, index size against memory, the p95 time of the search itself.

Often the search takes 15 ms inside a request of four seconds, and the growth reaches the limit in three years. Then I'd write down a trigger, for example "when the index passes 70% of memory or p95 passes 100 ms", and add a graph for it. I'd also put the search behind one interface, so a later move is small.

If the numbers do show a problem in six months, I'd first try the cheaper steps: `halfvec`, fewer dimensions, partitions, a replica. And if we still move, I'd start early and calmly, with a comparison of both systems. Being ready for scale means having the trigger and the interface, not a second database today.

### Q9. (Senior) How do you migrate 20 million vectors to a new store without downtime?

I don't change the embedding model at the same time. So I can copy vectors and need no new embeddings.

First, all access goes through one interface. Then new changes go to both stores through the outbox. After that I backfill the old rows in batches ordered by id, with a stored position so the job can continue after a stop. Because writes carry a version, the backfill can't overwrite a newer change.

When counts and a sample match, I send a copy of real searches to the new store and compare overlap, latency and errors. I also run our test questions, because overlap alone isn't quality.

Then a flag moves reads: 5% of tenants, then more. The old index stays for some weeks. I also practise the rebuild once, since that's our recovery plan later.

### Q10. (Senior) How do you handle backup and disaster recovery for a vector store?

I treat it as derived data. The primary recovery is a rebuild from Postgres, and I keep the embeddings there too. Then a rebuild needs no new embedding calls.

I measure how long it takes, and the business decides whether that's fine. If not, I add snapshots of the vector store to start from, and the nightly comparison repairs the rest.

The tricky case is a restore of Postgres. The database goes back to 03:00, and the vector store still knows changes until 10:00. The versions there are now higher than in the truth. So after a restore I empty the copy and build it again, and that step is in the runbook.

During the outage, keyword search in Postgres is the fallback. Less clever, but the search box works.

### Q11. Managed service or self-hosted?

For a small team or one developer, managed, almost always. Running a stateful system means updates, disk alarms, backups and nights. My hours cost more than the monthly fee.

I check four things in a managed offer: the region and the processing agreement, a full export in a usable format, the price at zero traffic and at ten times today, and what happens to my index when I stop paying.

Self-hosting makes sense when data must not leave the client's servers, when the volume makes the service much more expensive, or when the client already has people who run databases well.

And I remember the third option: no new system. A managed Postgres with pgvector is already managed.

### Q12. (Senior) Search got slower after 18 months on pgvector. Walk me through your analysis.

First I check in the trace that it's the search, and not the embedding call before it or the model after it.

If it's the query, I read the plan. Is the vector index still used? A changed query, a missing `LIMIT` or a new filter can switch it off. Then size: has the index grown past the memory? A sudden, uneven p95 with many disk reads is the typical picture.

I also look at the neighbours. A nightly report or a big import can take the memory away. And many updates leave dead entries, so a rebuild of the index may help.

Then I choose the smallest repair: fix the query, rebuild, `halfvec`, a partition per tenant, a replica. I measure recall and time after each step. Only if these fail do I put a second store on the table, with the numbers beside it.

## Problem solving

### Problem 1: Three clients, three decisions

Choose a store for each case and give the reason in two sentences.

1. A museum: 12,000 objects, Postgres already there, 300 searches a day.
2. A software company: 9,000 small customers with about 1,500 documents each, most of them inactive for weeks. The customer filter is in every query. Postgres exists.
3. A marketplace: 60 million adverts, 400 searches per second, five filters on each, one million changes a day.

#### Solution

**1. pgvector without a vector index.** The data is under 100 MB, and an exact search over 12,000 rows takes about a tenth of a second. A second system would cost more care than the whole feature.

**2. pgvector, partitioned or filtered by customer.** 13.5 million documents in total sounds large, but no search looks at more than one customer. With a B-tree index on the customer id, each search compares about 1,500 vectors exactly. If storage becomes the main cost, a store on object storage is the candidate, because most customers sleep.

**3. Test two dedicated stores.** At 768 dimensions and 2 bytes per number, the vectors alone need about 93 GB, and the index comes on top. With this many searches and changes, search needs its own machines. Compare candidates with the five real filters, not without. If the company already runs a search engine for its adverts, that's the first candidate.

### Problem 2: Is a rebuild an acceptable backup?

The city archive has 2 million chunks with about 500 tokens each. Suppose embeddings cost $0.05 per million tokens, the provider allows 3 million tokens per minute, and the vector store accepts 2,000 vectors per second. How long does a rebuild take, and what does it cost, with and without stored embeddings?

#### Solution

```python
chunks, tokens = 2_000_000, 500
total = chunks * tokens

embed_minutes = total / 3_000_000
load_minutes = chunks / 2_000 / 60
print(f"embed again: ${total / 1e6 * 0.05:.0f}, {embed_minutes / 60:.1f} hours")
print(f"load only:   $0, {load_minutes:.0f} minutes")
```

```text
embed again: $50, 5.6 hours
load only:   $0, 17 minutes
```

The money doesn't matter. The hours do. So keep the embeddings in Postgres or in files beside the backup, about 12 GB at 1,536 dimensions, or half of that with 2-byte numbers. Then a rebuild is a realistic recovery plan, and you should run it once per quarter to know that it works.

One more risk: stored vectors only help as long as you can still embed new *questions* with the same model. Watch its retirement date.

## Recap

- The question is usually "one database or two", and one is a strong default.
- Start with pgvector. Leave when a measured problem remains after smaller vectors, partitions and a replica.
- Most stores use similar indexes. The differences are filters, tenancy, scaling, operations and price.
- The real cost of a second store is keeping it equal to the first. Deletes and permissions are the dangerous part.
- Keep Postgres as the source of truth, move changes through an outbox, compare both sides each night.
- Take ids from the vector store and load the content from Postgres with the permission check.
- Hide search behind one interface with a required tenant argument. Then a later move is small.
- Never change the store and the embedding model in the same step.
- Plan the rebuild, keep the embeddings, and know how long recovery takes.
