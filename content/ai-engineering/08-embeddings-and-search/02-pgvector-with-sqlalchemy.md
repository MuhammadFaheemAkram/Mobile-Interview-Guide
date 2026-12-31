---
title: pgvector with SQLAlchemy
summary: "How to store embeddings in Postgres with pgvector: the model, inserts, nearest-neighbour queries with filters, async sessions, migrations and the mistakes that give wrong results without an error."
level: core
tags: [ai, pgvector, postgres, sqlalchemy, embeddings]
checked: 2026-12-23
---

## Overview

A group of clinics has a help page with a few hundred articles: how to move an appointment, what to eat before a blood test, how to get a repeat prescription. Patients ask in their own words, and the app should show the best articles **of their own clinic**.

You already know the first half. Turn each article into an embedding (a list of numbers that stands for its meaning), turn the question into one, and take the nearest. This topic is about the place where the vectors live.

**pgvector** is an extension for Postgres. It adds a column type for vectors and operators that measure the distance between two of them. So a vector is one more column, beside the clinic id, the title and the publication date.

That is why many teams start here and never leave. There is one database, one backup and one transaction for the text and its vector. Normal SQL filters work, and so do SQLAlchemy, Alembic and `EXPLAIN`.

Interviewers ask about it because it shows whether you can build semantic search with ordinary backend skills, and whether you know the traps.

## How it works under the hood

### A type and a few operators

`CREATE EXTENSION vector` adds the type `vector(n)`, where `n` is the number of dimensions. Postgres stores it as 4 bytes per number plus 8. A vector with 1,536 dimensions takes about 6 KB, which is more than most of your rows.

The operators compare two vectors:

| Measure | SQL | SQLAlchemy method |
| --- | --- | --- |
| Cosine distance | `a <=> b` | `cosine_distance` |
| L2 distance | `a <-> b` | `l2_distance` |
| Inner product, **negated** | `a <#> b` | `max_inner_product` |
| L1 distance (0.7+) | `a <+> b` | `l1_distance` |

All of them are **distances**: small means near. That is why the inner product is negated. Postgres indexes scan in ascending order, so the best row must have the smallest number.

Cosine distance goes from 0 (same direction) over 1 (unrelated) to 2 (opposite). Similarity is `1 - distance`.

### What a search does

A nearest-neighbour search is a normal query: sort by distance, take the first few.

```sql
SELECT id, title
FROM articles
WHERE clinic_id = 7
ORDER BY embedding <=> '[0.01, -0.2, ...]'
LIMIT 5;
```

Without a vector index, Postgres reads every row that passes the filter, computes the distance and keeps the best five. This is an **exact** search: always correct, and time grows with the number of rows.

At 1,536 dimensions, a thousand rows take roughly ten milliseconds. So start without a vector index. The Vector Indexes topic shows when you need one, and what you give up for it.

### Where to put the vector

You have two choices, and both are used in production.

| | Column on the main table | Separate table |
| --- | --- | --- |
| Good for | One vector per row, small app | Several vectors, model changes |
| Query | No join | One join |
| New model, same size | Add a column | Add rows |
| Row updates | Move with the article | Independent |

I prefer the separate table as soon as an article has more than one vector, for example one for the title and one for the body.

```mermaid
flowchart TD
  A["articles: clinic, title, body, published"] --> B["article_vectors: part, model, hash, embedding"]
  B --> C["Nearest vectors for one model"]
  C --> D["Best vector per article"]
```

Large values are moved out of the row by Postgres into a side storage called **TOAST**. For vectors this happens above about 2 KB, so at 1,536 dimensions every distance needs an extra read. That slows an exact search down on big tables.

### How the value travels

pgvector's SQLAlchemy type sends the vector as text, `'[0.1,0.2]'`, and turns the answer back into a Python list. Since version 0.5 of the Python package you get a plain **`list[float]`**. Older versions returned a numpy array, so old code that calls `.tolist()` on it now fails.

You don't need to register anything on the driver for normal `VECTOR` columns. Raw asyncpg or psycopg without SQLAlchemy is different: there you register the type on each connection.

### Which version do you have?

Versions matter more here than with most extensions, because the managed service decides:

| Version | What it brings |
| --- | --- |
| 0.5 | HNSW index, for fast approximate search |
| 0.7 | `halfvec` (2 bytes per number), binary quantisation |
| 0.8 | Iterative scans, which fix many filter problems |
| 1.0 (December 2026) | Iterative scans on by default for HNSW, better IVFFlat default |

In December 2026 Neon offers 0.8.7. Check yours with `SELECT extversion FROM pg_extension WHERE extname = 'vector'`. After your provider installs a newer one, each database still needs `ALTER EXTENSION vector UPDATE`.

> [!NOTE]
> **Coming from mobile or backend:** think of the vector column as a thumbnail of the text. It is derived from the source, large compared to the other fields, not readable by people, and you can always make it again. So never load it in a list query, and never treat it as the original.

## Code examples

All examples run on a real Postgres. The `embed` function is a small stand-in that only sees shared words. A real model captures meaning, but the database code is the same.

### The models

```python
import asyncio, hashlib, os, re
from sqlalchemy import ForeignKey, UniqueConstraint, func, select, text
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker, create_async_engine
from sqlalchemy.orm import DeclarativeBase, Mapped, mapped_column
from sqlalchemy.pool import NullPool
from pgvector.sqlalchemy import VECTOR

MODEL, DIM = "demo-v1", 256          # a real model: 1536, for example

class Base(DeclarativeBase): ...

class Article(Base):
    __tablename__ = "articles"
    id: Mapped[int] = mapped_column(primary_key=True)
    clinic_id: Mapped[int] = mapped_column(index=True)
    title: Mapped[str]
    body: Mapped[str]
    published: Mapped[bool] = mapped_column(default=True)

class ArticleVector(Base):
    __tablename__ = "article_vectors"
    __table_args__ = (UniqueConstraint("article_id", "part", "model"),)
    id: Mapped[int] = mapped_column(primary_key=True)
    article_id: Mapped[int] = mapped_column(
        ForeignKey("articles.id", ondelete="CASCADE"))
    part: Mapped[str]                # "title" or "body"
    model: Mapped[str]
    content_hash: Mapped[str]
    embedding: Mapped[list[float]] = mapped_column(VECTOR(DIM))
```

Three columns beside the vector do quiet but important work:

- `model` says which map the position belongs to. Vectors of different models can't be compared.
- `content_hash` tells you whether the text changed since the last run.
- `ON DELETE CASCADE` removes the vectors together with the article.

### Setup and the stand-in

```python
def embed(content: str) -> list[float]:
    vector = [0.0] * DIM
    for word in re.findall(r"\w+", content.lower()):
        h = int(hashlib.sha256(word.encode()).hexdigest(), 16)
        vector[h % DIM] += 1.0 if (h >> 200) % 2 else -1.0
    length = sum(x * x for x in vector) ** 0.5 or 1.0
    return [x / length for x in vector]

# NullPool only because these examples call asyncio.run several times
engine = create_async_engine(os.environ["DATABASE_URL"], poolclass=NullPool)
Session = async_sessionmaker(engine, expire_on_commit=False)

async def reset() -> None:
    async with engine.begin() as conn:
        await conn.execute(text("CREATE EXTENSION IF NOT EXISTS vector"))
        await conn.run_sync(Base.metadata.drop_all)
        await conn.run_sync(Base.metadata.create_all)
```

### Inserting

```python
ARTICLES = [
    (1, "Move an appointment", "Change the date of your visit in the app"),
    (1, "Before a blood test", "Do not eat for eight hours before the test"),
    (1, "Repeat prescription", "Ask for the same medicine again in the app"),
    (2, "Blood test results", "Results of a blood test arrive after two days"),
]

def digest(content: str) -> str:
    return hashlib.sha256(f"{MODEL}|{content}".encode()).hexdigest()

def vector_rows(article: Article) -> list[ArticleVector]:
    parts = {"title": article.title, "body": article.body}
    return [
        ArticleVector(article_id=article.id, part=name, model=MODEL,
                      content_hash=digest(content), embedding=embed(content))
        for name, content in parts.items()
    ]

async def load() -> None:
    await reset()
    async with Session.begin() as session:
        articles = [Article(clinic_id=c, title=t, body=b) for c, t, b in ARTICLES]
        session.add_all(articles)
        await session.flush()                 # gives the ids
        for article in articles:
            session.add_all(vector_rows(article))

asyncio.run(load())
```

With a real model, call the API for all texts **before** you open the transaction. A network call of several seconds inside an open transaction holds a connection and its locks for nothing.

### Nearest neighbours with filters

```python
async def nearest(session: AsyncSession, question: str, clinic_id: int, k: int = 3):
    distance = ArticleVector.embedding.cosine_distance(embed(question))
    stmt = (
        select(Article.title, ArticleVector.part, distance.label("distance"))
        .join(Article, Article.id == ArticleVector.article_id)
        .where(ArticleVector.model == MODEL)
        .where(Article.clinic_id == clinic_id, Article.published)
        .order_by(distance)
        .limit(k)
    )
    return (await session.execute(stmt)).all()

async def main():
    async with Session() as session:
        for row in await nearest(session, "can I eat before the blood test", 1):
            print(f"{row.distance:.2f} {row.part:5} {row.title}")

asyncio.run(main())
```

```text
0.43 title Before a blood test
0.50 body  Before a blood test
0.77 body  Move an appointment
```

Read the query again, because each line has a reason. The model filter keeps the comparison valid. The clinic filter is a **security rule**, not a relevance rule. The clinic id must come from the logged-in session, never from the text of the question.

### One row per article

The same article can appear twice, once for its title and once for its body. Take the best vector of each article, then sort the articles.

```python
async def search(session: AsyncSession, question: str, clinic_id: int, k: int = 2):
    distance = ArticleVector.embedding.cosine_distance(embed(question))
    best = func.min(distance).label("best")
    stmt = (
        select(Article.id, Article.title, best)
        .join(ArticleVector, Article.id == ArticleVector.article_id)
        .where(ArticleVector.model == MODEL)
        .where(Article.clinic_id == clinic_id, Article.published)
        .group_by(Article.id)
        .having(func.min(distance) < 0.9)     # nothing similar: return nothing
        .order_by(best)
        .limit(k)
    )
    return (await session.execute(stmt)).all()

async def main():
    async with Session() as session:
        for q in ("can I eat before the blood test", "parking near you"):
            print([(r.title, round(r.best, 2)) for r in await search(session, q, 1)])

asyncio.run(main())
```

```text
[('Before a blood test', 0.43), ('Move an appointment', 0.77)]
[]
```

This form must compute all distances, so a vector index can't help it. With an index, first take the nearest 50 vectors in a subquery with `ORDER BY ... LIMIT 50`, then group those.

The `HAVING` line lets the search return nothing. Without a limit on the distance, a nearest-neighbour query **always** returns rows, however bad they are. The value 0.9 fits only this toy. Find yours with labelled questions.

### Updating only what changed

A nightly import should pay only for changed texts. Compare hashes, then use Postgres' upsert.

```python
from sqlalchemy.dialects.postgresql import insert

async def sync_vectors(session: AsyncSession, article: Article) -> int:
    stmt = select(ArticleVector.part, ArticleVector.content_hash).where(
        ArticleVector.article_id == article.id, ArticleVector.model == MODEL)
    known = dict((await session.execute(stmt)).all())
    changed = 0
    for part, content in {"title": article.title, "body": article.body}.items():
        if known.get(part) == digest(content):
            continue
        values = {"content_hash": digest(content), "embedding": embed(content)}
        stmt = insert(ArticleVector).values(
            article_id=article.id, part=part, model=MODEL, **values)
        await session.execute(stmt.on_conflict_do_update(
            index_elements=["article_id", "part", "model"], set_=values))
        changed += 1
    return changed

async def main():
    async with Session.begin() as session:
        article = await session.get_one(Article, 1)
        print(await sync_vectors(session, article))   # -> 0
        article.body = "Change or cancel your visit in the app"
        print(await sync_vectors(session, article))   # -> 1

asyncio.run(main())
```

The unique constraint is what makes two parallel imports safe: the second one updates the row and doesn't add a duplicate. With a real model, find the changed parts first, call the API, and only then open the transaction that writes.

### Related articles without a model call

The vectors are already in the database. So "articles like this one" needs no API call at all: use the stored vector as the query.

```python
async def related(session: AsyncSession, article_id: int, k: int = 1):
    source = (
        select(ArticleVector.embedding)
        .where(ArticleVector.article_id == article_id,
               ArticleVector.part == "title", ArticleVector.model == MODEL)
        .scalar_subquery()
    )
    stmt = (
        select(Article.title)
        .join(ArticleVector, Article.id == ArticleVector.article_id)
        .where(ArticleVector.part == "title", ArticleVector.model == MODEL)
        .where(Article.id != article_id, Article.published)
        .order_by(ArticleVector.embedding.cosine_distance(source))
        .limit(k)
    )
    return (await session.scalars(stmt)).all()

async def main():
    async with Session() as session:
        print(await related(session, 2))   # -> ['Blood test results']

asyncio.run(main())
```

This query has no clinic filter, and it found an article of **another clinic**. For public help pages that may be fine. For anything private it is a data leak. It is an easy mistake, because the result looks good.

### The migration

```python
import sqlalchemy as sa
import pgvector.sqlalchemy                    # autogenerate forgets this line
from alembic import op

def upgrade() -> None:
    op.execute("CREATE EXTENSION IF NOT EXISTS vector")
    op.create_table(
        "article_vectors",
        sa.Column("id", sa.Integer, primary_key=True),
        sa.Column("article_id", sa.Integer,
                  sa.ForeignKey("articles.id", ondelete="CASCADE"), nullable=False),
        sa.Column("part", sa.String, nullable=False),
        sa.Column("model", sa.String, nullable=False),
        sa.Column("content_hash", sa.String, nullable=False),
        sa.Column("embedding", pgvector.sqlalchemy.VECTOR(1536), nullable=False),
        sa.UniqueConstraint("article_id", "part", "model"),
    )
```

Three details save time here:

- Autogenerate writes `pgvector.sqlalchemy...VECTOR(...)` but no import, so the first run fails with a `NameError`. Add the import to `script.py.mako` once.
- Import `pgvector.sqlalchemy` in `env.py` too. Then Alembic knows the type when it reads the existing tables.
- A vector index on a full table belongs in its own migration, built with `CREATE INDEX CONCURRENTLY`. The Migrations with Alembic topic in the Python track shows how.

### Two models at the same time

`VECTOR(1536)` accepts only 1,536 dimensions, and a new model often has another size. Create a **second table** or column with the new size, fill it, switch, and delete the old one.

A column without a size, `VECTOR()`, can hold both. But then every index needs a cast and a `WHERE model = ...`, and every query must repeat both exactly, or Postgres ignores the index. The second table is easier to read and to remove.

## Pitfalls and interview traps

> [!TRAP]
> **Sorting by similarity, not by distance.** `ORDER BY 1 - (embedding <=> :q) DESC` gives the correct rows, but no vector index can serve it. Sort by the plain distance, ascending, with a `LIMIT`, and compute the similarity in the select list.

> [!TRAP]
> **Reading `max_inner_product` as a similarity.** The operator returns the negative value. The best match has the smallest number, for example -0.93. Multiply by -1 before you show it.

> [!TRAP]
> **An all-zero vector.** An empty text can produce it in home-made embedders, and a failed call replaced by zeros does the same. Its cosine distance is `NaN`. Postgres sorts it after all numbers, so the article silently disappears from search. Reject empty texts.

> [!TRAP]
> **Registering pgvector's asyncpg codec on a SQLAlchemy engine.** SQLAlchemy's type already sends text, and the codec expects a list, so normal inserts break. Use the one or the other.

> [!WARNING]
> `select(ArticleVector)` loads the embedding of every row: 6 KB each at 1,536 dimensions, which Python must also parse. Select only the columns you need, or mark the column with `deferred=True`.

## Interview questions

### Q1. What is pgvector, and why would you use it?

It is a Postgres extension that adds a vector column type, distance operators and two kinds of vector index. I can store embeddings beside my normal data and ask for the nearest rows with `ORDER BY embedding <=> :query LIMIT 5`.

I use it first because the rest of the data is already there. One query can combine meaning with ordinary filters such as tenant, status or date. The text and its vector change in one transaction, and there is one backup and one system to operate.

The limit is scale. With many millions of vectors, the index should fit in memory, and search competes with the normal database work. Then a dedicated store can make sense. Most products never get there.

### Q2. Which distance operators does pgvector have, and how do you choose?

`<=>` is cosine distance, `<->` is L2 distance and `<#>` is the negative inner product. Newer versions also have L1, and Hamming and Jaccard for bit vectors.

For text embeddings I normally use cosine. If the vectors are normalised to length 1, cosine, L2 and inner product give the same order, and the inner product is the fastest. If I'm not sure, cosine is the safe choice.

Two things must match. The query's operator must fit the operator class of the index, for example `<=>` with `vector_cosine_ops`, or the index is ignored. And I must remember that all of them are distances, so smaller is better, also for the inner product.

### Q3. Do you put the embedding in the main table or in its own table?

For a small app with one vector per row, a column on the main table is fine and saves a join.

I move it to its own table when an entity has several vectors, such as chunks of a document or title and body. It also helps when I expect to change the model, because vectors of the same size can live side by side as rows with a `model` column.

There is a performance reason too. An `UPDATE` in Postgres writes a new version of the row. If the article has a view counter that changes all the time, I don't want a vector index on that same table. With a separate table, the counter updates never touch it.

### Q4. How do you make sure that one customer never sees another customer's documents in vector search?

The tenant id is a column, and every query filters on it in SQL, with the value from the authenticated session. I never search first and filter in Python: that returns too few results, and one forgotten line leaks data.

I put the filter in one place, a repository function that requires the tenant id as an argument. For stricter needs I add Postgres row-level security, so the database enforces it even if a query forgets.

Then I test it: insert the same text for two tenants, search as one, and check that only their row comes back. "Similar items" queries deserve the same test, since people often forget the filter there. With an approximate index I also check that filtered searches still return enough rows.

### Q5. What is wrong with this endpoint?

```python
@app.post("/search")
async def search(q: str, clinic_id: int, session: SessionDep):
    async with session.begin():
        await log_query(session, q)
        vector = await embed_with_api(q)
        rows = await session.scalars(
            select(ArticleVector).order_by(
                1 - ArticleVector.embedding.cosine_distance(vector)))
        return [r for r in rows if r.clinic_id == clinic_id][:5]
```

Several things. The clinic id comes from the client, so anyone can read another clinic. The filter runs in Python after loading the **whole table**, embeddings included. There is no `LIMIT`. And the order is wrong: similarity ascending puts the **worst** match first.

There is also an API call inside an open transaction, so under load the connection pool runs out while everybody waits for the provider.

I'd take the clinic from the session, call the embedding API first, then run one query with the filter, `order_by(distance)` and `limit(5)`, selecting only the title and id.

### Q6. How do embeddings stay in sync when an article changes?

I treat the vector as derived data with a hash. When an article is saved, I write the change and a job entry in the same transaction. A worker then embeds the new text and updates the vector. The save stays fast, and it doesn't fail when the embedding API is down.

The price is a short time in which search still uses the old text. For a help page some seconds are fine. If it isn't acceptable, I embed first and save both together, and accept a slower save.

I also run a nightly check that compares hashes and repairs what is missing. Deletes need no job, because the foreign key cascades. I'd monitor one number: how many published articles have no current vector.

### Q7. How do you handle a new embedding model with other dimensions?

Mixing models gives meaningless distances, and `VECTOR(1536)` rejects other sizes anyway. So I create a second table or column with the new size, write both versions for every change, and fill the old rows in the background.

When all rows have a new vector, I build the index concurrently and compare both on a fixed set of questions. Then I switch the query with a configuration flag, keep the old version for a while, and drop it.

The thing people forget is the query side. The question must be embedded with the same model as the rows. So the model name and the table name live in one configuration object and switch together.

### Q8. A search for "blood test" returns five results, but none of them is about blood tests. What happened?

A nearest-neighbour query has no idea of "no match". It returns the closest five rows, even if all are far away. So my first suspicion is that this clinic simply has no such article.

I'd look at the distances. If they are all high, compared with good matches in our data, the query works and we need a cut-off or a "nothing found" screen. If they are low, I check the data: is the article published, does it have a vector, is it from the same model as the query?

The fast test is an exact search for the article's own title. If that doesn't return the article, the vector is missing or from another model.

> [!SENIOR]
> Log the distances and the model name with every search. "The best distance per query" as a graph shows a mixed model, a failed import or a new kind of question on the day it starts, and not when a customer complains.

### Q9. How do you test code that uses pgvector?

Against a real Postgres, because SQLite has neither the type nor the operators. In CI I start the pgvector Docker image in the same version as production, run the migrations and roll back after each test.

I replace the embedding model with a small deterministic fake, such as hashed words. So tests are fast, free and stable. They check my code: the filters, the tenant rule, the order, the upsert and the delete.

They don't check search quality. For that I have a separate evaluation with the real model and a set of questions with known correct articles. I run it when I change the model, the splitting or the query, not on every commit.

### Q10. Would you call the embedding API inside the request?

For the user's question, yes: there is no other way, and it usually takes a small part of a second. I set a short timeout, and if the call fails, I fall back to keyword search, so the page still works. A small cache for frequent questions also helps.

For documents, no. One article may have fifty parts, the provider may limit my rate, and the user shouldn't wait for it. That goes to a background worker with retries.

In both cases I keep the call outside a database transaction, so that a slow provider can't hold my connections.

### Q11. When does pgvector stop being the right choice?

I look at signs, not at a fixed number. The vector index no longer fits in memory and latency becomes uneven. Index builds take hours and disturb the normal work. Or search needs many more machines than the rest of the application.

Before I leave, I use the cheaper options: fewer dimensions, `halfvec`, a partition per tenant, a read replica only for search. Together they often give a factor of four or more.

If I do move, Postgres stays the source of truth and the vector store is a copy that I can rebuild. The new cost is synchronisation: deletes, permissions and backups in two systems. I tell the team that this is the real price, and not the monthly bill.

> [!SENIOR]
> For a small client project, the best argument is operational. One database that the client already pays for and backs up is worth more than a faster search engine that nobody maintains after the handover.

### Q12. Storage: 200,000 articles with three vectors each at 1,536 dimensions. What do you expect?

600,000 vectors with 4 bytes per dimension plus 8 bytes: 6,152 bytes each, so about 3.7 GB before any index. An HNSW index holds the vectors again plus links, so I plan with at least the same amount once more, and I want that index in memory.

If the machine is small, I'd first ask whether we need three vectors per article. Then I'd store 512 dimensions if the model supports shortening, which brings the raw data to about 1.2 GB. With pgvector 0.7 or newer, `halfvec` halves it again. After each step I measure the hit rate on real questions.

## Problem solving

### Problem 1: Find what is missing

Search looks healthy, but some published articles never appear. Write a query that lists every published article without a current vector for the active model.

#### Solution

```python
async def missing(session: AsyncSession, model: str):
    has_vector = (
        select(ArticleVector.id)
        .where(ArticleVector.article_id == Article.id, ArticleVector.model == model)
        .exists()
    )
    stmt = select(Article.title).where(Article.published, ~has_vector)
    return (await session.scalars(stmt.order_by(Article.id))).all()

async def main():
    async with Session.begin() as session:
        session.add(Article(clinic_id=1, title="Parking", body="Behind the building"))
        await session.flush()
        print(await missing(session, MODEL))          # -> ['Parking']
        print(len(await missing(session, "demo-v2")))  # -> 5

asyncio.run(main())
```

Run it as a scheduled check and alert when the number stays above zero. The second call shows another use: during a model change it is the list of work still to do.

It doesn't find **old** vectors, whose text changed later. For that, also compare the stored hash with the hash of the current text.

## Recap

- pgvector adds a vector type and distance operators to Postgres, so semantic search is a normal query with filters.
- Search is `ORDER BY distance LIMIT k`, ascending. The inner product operator returns a negative number.
- Start with exact search and no vector index. Add one when measurements ask for it.
- Store the model name and a content hash beside every vector, with a unique constraint and `ON DELETE CASCADE`.
- Tenant filters belong in SQL, with the id from the session, also in "related items" queries.
- A nearest-neighbour query always returns something. Decide how far is too far, with labelled questions.
- Call the embedding API before you open a transaction, and embed documents in the background.
- In migrations, create the extension, add the pgvector import, and build indexes concurrently.
- Don't load embeddings you don't need: about 6 KB per row at 1,536 dimensions.
