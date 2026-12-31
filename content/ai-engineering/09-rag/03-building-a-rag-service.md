---
title: Building a RAG Service with FastAPI
summary: "A complete small service in steps: tables, upload endpoint, background worker, hybrid search and a streamed answer with sources, tested on Postgres without calling a model."
level: advanced
tags: [ai, rag, fastapi, postgres, streaming, workers]
checked: 2026-12-23
---

## Overview

A property manager looks after forty apartment buildings. Each building has its own house rules, waste calendar and laundry times. Residents ask in the app: "Can I use the washing machine on Sunday?" The answer is different in each building.

This topic builds the backend for that app, from the first table to a tested endpoint. The earlier topics gave you the parts: chunking, embeddings, pgvector, hybrid search and streaming. Here you see how they fit together, and what the tutorials leave out:

- What happens when a document is uploaded twice, or changes while it is being processed?
- What does the user see when the embedding provider is down?
- How do you make sure that nobody gets the rules of another building?
- How do you test all this without paying for a model?

A small RAG app is also a common take-home task. The answers to these four questions are what separates a good submission from a tutorial.

## How it works under the hood

### Three processes, one database

```mermaid
flowchart TD
  A["Staff uploads a document"] --> B["API saves it as pending"]
  B --> P["Postgres: documents, chunks"]
  P --> W["Worker: split, embed, save"]
  W --> P
  R["Resident asks"] --> S["API: search chunks of this building"]
  P --> S
  S --> M["Model writes, API streams"]
```

**Upload** only saves the text and answers at once with `202 Accepted`. Embedding may take seconds or fail, so it doesn't belong in the request.

**The worker** takes pending documents, one at a time. The table itself is the queue. For a small service this is simpler than a message broker, and the document and its status can never disagree.

**The question** runs in the request, because a person is waiting.

### What the app receives

The answer endpoint sends server-sent events, as in the Streaming Responses topic. There are four kinds:

| Event | Content | When |
| --- | --- | --- |
| `sources` | Titles and ids of the passages | First, before the model starts |
| `delta` | A piece of text | Many times |
| `done` | A status, such as `answered` | Last, if all is well |
| `failed` | An error code | Last, if the model broke |

Sending the sources first has a nice effect. The user sees something useful after the search, while the model is still reading.

### Where connections are held

A model answer can take ten seconds. If the request keeps a database connection during that time, a pool of ten connections serves only ten people at once. So the service follows one rule: **never hold a connection or a transaction during a call to a model.** Search, close the session, then stream.

The worker does the same: one short transaction to claim, the model call, a second one to save.

> [!NOTE]
> **Coming from mobile or backend:** the upload flow is like sending a photo in a chat app. The message appears at once with a clock symbol, the work happens in the background, and the state changes to "sent" or "failed, try again". Your admin screen shows `pending`, `ready` and `failed` in the same way.

## Code examples

### Step 1: the tables

```python
import asyncio, hashlib, os, re
from datetime import datetime, timedelta
from pgvector.sqlalchemy import VECTOR
from sqlalchemy import (Computed, DateTime, ForeignKey, Index, Text,
                        UniqueConstraint, and_, cast, delete, func, or_, select, text)
from sqlalchemy.dialects.postgresql import TSQUERY, TSVECTOR
from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine
from sqlalchemy.orm import DeclarativeBase, Mapped, mapped_column
from sqlalchemy.pool import NullPool

DIM = 512

class Base(DeclarativeBase): ...

class Document(Base):
    __tablename__ = "documents"
    __table_args__ = (UniqueConstraint("building_id", "source"),)
    id: Mapped[int] = mapped_column(primary_key=True)
    building_id: Mapped[int]
    source: Mapped[str]                       # a stable name, "house-rules"
    title: Mapped[str]
    body: Mapped[str] = mapped_column(Text)
    content_hash: Mapped[str]
    status: Mapped[str] = mapped_column(default="pending", index=True)
    attempts: Mapped[int] = mapped_column(default=0)
    claimed_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
```

```python
class Chunk(Base):
    __tablename__ = "chunks"
    __table_args__ = (Index("ix_chunks_search", "search", postgresql_using="gin"),)
    id: Mapped[int] = mapped_column(primary_key=True)
    document_id: Mapped[int] = mapped_column(
        ForeignKey("documents.id", ondelete="CASCADE"), index=True)
    building_id: Mapped[int] = mapped_column(index=True)
    title: Mapped[str]
    content: Mapped[str] = mapped_column(Text)
    search: Mapped[str] = mapped_column(TSVECTOR, Computed(
        "to_tsvector('english', title || ' ' || content)", persisted=True))
    embedding: Mapped[list[float]] = mapped_column(VECTOR(DIM))

# NullPool only because these examples start several event loops
engine = create_async_engine(os.environ["DATABASE_URL"], poolclass=NullPool)
Session = async_sessionmaker(engine, expire_on_commit=False)

async def reset() -> None:
    async with engine.begin() as conn:
        await conn.execute(text("CREATE EXTENSION IF NOT EXISTS vector"))
        await conn.run_sync(Base.metadata.drop_all)
        await conn.run_sync(Base.metadata.create_all)
```

`building_id` is repeated on the chunk on purpose. The permission filter then sits in the same table as the search and can't be forgotten in a join.

### Step 2: hide the model behind two functions

The service needs two things from AI: vectors and text. A small protocol describes them, and nothing else in the code knows a provider.

```python
from collections.abc import AsyncIterator
from typing import Protocol

class AI(Protocol):
    async def embed(self, texts: list[str]) -> list[list[float]]: ...
    def answer(self, rules: str, prompt: str) -> AsyncIterator[str]: ...

class FakeAI:
    """Sees shared words only. Answers with a fixed text."""
    broken: set[str] = set()                  # "embed" or "answer"

    async def embed(self, texts: list[str]) -> list[list[float]]:
        if "embed" in self.broken:
            raise ConnectionError("embedding provider is down")
        return [self._vector(t) for t in texts]

    def _vector(self, content: str) -> list[float]:
        vector = [0.0] * DIM
        for word in re.findall(r"\w+", content.lower()):
            h = int(hashlib.sha256(word.encode()).hexdigest(), 16)
            vector[h % DIM] += 1.0 if (h >> 200) % 2 else -1.0
        return vector

    async def answer(self, rules: str, prompt: str) -> AsyncIterator[str]:
        yield "Yes, "
        if "answer" in self.broken:
            raise ConnectionError("model is down")
        yield "until 8 pm [1]."
```

### Step 3: upload

`PUT` with a stable name makes the upload **idempotent**: sending the same document twice changes nothing. Only a failed document gets a new try.

```python
from typing import Annotated
from fastapi import Depends, FastAPI, Header, Request
from pydantic import BaseModel, Field

app = FastAPI()
app.state.ai = FakeAI()

def current_building(x_building: Annotated[int, Header()]) -> int:
    return x_building        # a stand-in: read it from the verified token

Building = Annotated[int, Depends(current_building)]

class Upload(BaseModel):
    title: str = Field(max_length=200)
    body: str = Field(min_length=1, max_length=500_000)

@app.put("/documents/{source}", status_code=202)
async def put_document(source: str, data: Upload, building: Building) -> dict:
    digest = hashlib.sha256(f"{data.title}|{data.body}".encode()).hexdigest()
    async with Session.begin() as session:
        doc = await session.scalar(select(Document).where(
            Document.building_id == building, Document.source == source
        ).with_for_update())
        if doc and doc.content_hash == digest and doc.status != "failed":
            return {"status": doc.status, "changed": False}
        doc = doc or Document(building_id=building, source=source)
        doc.title, doc.body, doc.content_hash = data.title, data.body, digest
        doc.status, doc.attempts = "pending", 0
        session.add(doc)
    return {"status": "pending", "changed": True}
```

Two first uploads of the same name at the same moment can still collide. The unique constraint stops the second one: turn that error into a `409`. A real route also checks the role: staff may upload, residents may only ask.

### Step 4: the worker claims a document

Several workers may run. `FOR UPDATE SKIP LOCKED` gives each one a different row. A document that has been "working" for ten minutes belongs to a worker that crashed, so it may be taken again.

```python
from dataclasses import dataclass

@dataclass(frozen=True)
class Job:
    id: int
    title: str
    body: str
    content_hash: str

async def claim() -> Job | None:
    stale = func.now() - timedelta(minutes=10)   # the database's clock
    async with Session.begin() as session:
        doc = await session.scalar(
            select(Document)
            .where(or_(Document.status == "pending",
                       and_(Document.status == "working",
                            Document.claimed_at < stale)))
            .order_by(Document.id).limit(1).with_for_update(skip_locked=True))
        if doc is None:
            return None
        doc.status, doc.claimed_at = "working", func.now()
        doc.attempts += 1
        return Job(doc.id, doc.title, doc.body, doc.content_hash)
```

### Step 5: embed and save

```python
def split(body: str) -> list[str]:
    return [p.strip() for p in re.split(r"\n\s*\n", body) if p.strip()]

async def index_one(ai: AI) -> str | None:
    job = await claim()
    if job is None:
        return None
    try:
        parts = split(job.body)
        vectors = await ai.embed([f"{job.title}\n{p}" for p in parts])
    except Exception:                          # log it with the document id
        return await finish(job, [], ok=False)
    rows = list(zip(parts, vectors, strict=True))
    return await finish(job, rows, ok=True)

async def finish(job: Job, rows: list, ok: bool) -> str:
    async with Session.begin() as session:
        doc = await session.get(Document, job.id, with_for_update=True)
        if doc is None or doc.content_hash != job.content_hash:
            return "outdated"                  # changed meanwhile: a new run follows
        if not ok:
            doc.status = "failed" if doc.attempts >= 3 else "pending"
            return doc.status
        await session.execute(delete(Chunk).where(Chunk.document_id == doc.id))
        session.add_all(
            Chunk(document_id=doc.id, building_id=doc.building_id, title=doc.title,
                  content=content, embedding=vector) for content, vector in rows)
        doc.status = "ready"
        return doc.status
```

Three details carry the reliability:

- **Old chunks stay until the new ones are ready.** Delete and insert happen in one transaction, so a search never sees half a document.
- **The hash check** protects against a slow worker that saves the text of yesterday over the text of today.
- **Three attempts, then `failed`.** Otherwise one broken document blocks a worker forever. In production, also wait longer after each attempt.

The simple `split` cuts at empty lines. Use the chunker of the Loading and Chunking topic in a real service.

### Step 6: search

Both halves filter by building and return ids. RRF merges the two lists by position, as explained in the Keyword and Hybrid Search topic.

```python
def rrf(*rankings: list[int]) -> list[int]:
    points: dict[int, float] = {}
    for ranking in rankings:
        for place, item in enumerate(ranking, start=1):
            points[item] = points.get(item, 0) + 1 / (60 + place)
    return sorted(points, key=lambda item: -points[item])

async def search(ai: AI, building: int, question: str, k: int = 4) -> list[Chunk]:
    try:
        async with asyncio.timeout(2):
            vector = (await ai.embed([question]))[0]
    except Exception:                          # log it: search is degraded
        vector = None
    strict = cast(func.plainto_tsquery("english", question), Text)
    query = cast(func.replace(strict, "&", "|"), TSQUERY)     # any word
    base = select(Chunk.id).where(Chunk.building_id == building).limit(30)
    rank = func.ts_rank(Chunk.search, query).desc()
    async with Session() as session:
        lists = [(await session.scalars(
            base.where(Chunk.search.op("@@")(query)).order_by(rank, Chunk.id))).all()]
        if vector is not None:
            distance = Chunk.embedding.cosine_distance(vector)
            stmt = base.where(distance < 0.8).order_by(distance)
            lists.append((await session.scalars(stmt)).all())
        best = rrf(*lists)[:k]
        chunks = (await session.scalars(select(Chunk).where(Chunk.id.in_(best)))).all()
    return sorted(chunks, key=lambda c: best.index(c.id))
```

The embedding call happens **before** the session opens. If it fails or takes longer than two seconds, the search goes on with keywords only. The limit of 0.8 fits this toy. Find yours with test questions.

### Step 7: the answer endpoint

The search runs in a **dependency**. That is a small trick with a good reason: once a stream has started, the status is 200 forever. A dependency runs before that, so a database error still becomes a real `500`.

```python
from fastapi.sse import EventSourceResponse, ServerSentEvent

RULES = """You answer questions from residents about their building.
Use only the passages. Name the passage, like [1].
If they don't contain the answer, say so and tell them to call the office."""

class Question(BaseModel):
    text: str = Field(min_length=2, max_length=1000)

async def passages(question: Question, building: Building, request: Request):
    return await search(request.app.state.ai, building, question.text)

def event(kind: str, **data) -> ServerSentEvent:
    return ServerSentEvent(data={"type": kind, **data})

def build_prompt(question: str, chunks: list[Chunk]) -> str:
    lines = [f"[{n}] {c.title}: {c.content}" for n, c in enumerate(chunks, 1)]
    return ("<passages>\n" + "\n\n".join(lines) + "\n</passages>\n\n"
            f"<question>{question}</question>")
```

```python
@app.post("/answers", response_class=EventSourceResponse)
async def answers(
    question: Question, request: Request,
    chunks: Annotated[list[Chunk], Depends(passages)],
) -> AsyncIterator[ServerSentEvent]:
    yield event("sources", items=[
        {"n": n, "document": c.document_id, "title": c.title}
        for n, c in enumerate(chunks, 1)])
    if not chunks:
        yield event("done", status="nothing_found")
        return
    ai: AI = request.app.state.ai
    try:
        async for piece in ai.answer(RULES, build_prompt(question.text, chunks)):
            yield event("delta", text=piece)
    except Exception:                          # log it with the request id
        yield event("failed", code="model_error")
        return
    yield event("done", status="answered")
```

If the search finds nothing, no model is called. The app shows its own text with the phone number of the office. That is cheaper, faster and safer than asking a model to write it.

This version saves nothing. A real one stores the question, chunk ids and answer in a shielded `finally` block, as the Streaming Responses topic shows. Without that record you can't explain a bad answer.

### Step 8: try it

```python
import json
from fastapi.testclient import TestClient

client = TestClient(app)
LAUNDRY = "The laundry room is open on Sunday until {}.\n\nPay with the blue card."

def upload(building: int, closing: str) -> dict:
    body = {"title": "Laundry", "body": LAUNDRY.format(closing)}
    headers = {"X-Building": str(building)}
    return client.put("/documents/laundry", json=body, headers=headers).json()

def ask(building: int, question: str) -> list[dict]:
    reply = client.post("/answers", json={"text": question},
                        headers={"X-Building": str(building)})
    lines = reply.text.splitlines()
    return [json.loads(line[5:]) for line in lines if line.startswith("data:")]

asyncio.run(reset())
print(upload(1, "8 pm"), upload(2, "6 pm"))
while status := asyncio.run(index_one(app.state.ai)):
    print("worker:", status)
print(upload(1, "8 pm"))
for item in ask(1, "Is the laundry open on Sunday?"):
    print(item)
```

```text
{'status': 'pending', 'changed': True} {'status': 'pending', 'changed': True}
worker: ready
worker: ready
{'status': 'ready', 'changed': False}
{'type': 'sources', 'items': [{'n': 1, 'document': 1, 'title': 'Laundry'}, {'n': 2, 'document': 1, 'title': 'Laundry'}]}
{'type': 'delta', 'text': 'Yes, '}
{'type': 'delta', 'text': 'until 8 pm [1].'}
{'type': 'done', 'status': 'answered'}
```

### Step 9: tests for the bad days

Each test breaks one thing. These are the tests that a reviewer hopes to find.

```python
def test_no_leak_between_buildings():
    for building, closing in ((1, "8 pm"), (2, "6 pm")):
        found = asyncio.run(search(FakeAI(), building, "laundry on Sunday"))
        assert closing in found[0].content
        assert {c.building_id for c in found} == {building}

def test_search_survives_without_embeddings():
    ai = FakeAI()
    ai.broken = {"embed"}
    found = asyncio.run(search(ai, 1, "laundry on Sunday"))
    assert "Sunday" in found[0].content

def test_broken_model_ends_with_failed():
    app.state.ai.broken = {"answer"}
    kinds = [item["type"] for item in ask(1, "Is the laundry open?")]
    app.state.ai.broken = set()
    assert kinds == ["sources", "delta", "failed"]

def test_change_during_indexing():
    async def scenario():
        upload(1, "9 pm")
        job = await claim()
        await asyncio.to_thread(upload, 1, "10 pm")
        return await finish(job, [], ok=True)
    assert asyncio.run(scenario()) == "outdated"

for test in (test_no_leak_between_buildings, test_search_survives_without_embeddings,
             test_broken_model_ends_with_failed, test_change_during_indexing):
    test()
print(ask(3, "Is the laundry open?")[-1])
```

```text
{'type': 'done', 'status': 'nothing_found'}
```

### Step 10: plug in a real provider

Only this class knows OpenAI:

```python
from openai import AsyncOpenAI

class OpenAIService:
    def __init__(self):
        self.client = AsyncOpenAI(timeout=30)

    async def embed(self, texts: list[str]) -> list[list[float]]:
        reply = await self.client.embeddings.create(
            model="text-embedding-3-small", input=texts, dimensions=DIM)
        return [item.embedding for item in reply.data]

    async def answer(self, rules: str, prompt: str) -> AsyncIterator[str]:
        stream = await self.client.responses.create(
            model="gpt-6-luna", instructions=rules, input=prompt, stream=True,
            max_output_tokens=2000)
        async with stream:
            async for item in stream:
                if item.type == "response.output_text.delta":
                    yield item.delta
                elif item.type == "response.completed":
                    return
        raise ConnectionError("the answer is not complete")

async def main():
    ai = OpenAIService()
    print("".join([piece async for piece in ai.answer(RULES, "Hello")]))

asyncio.run(main())
```

The last line matters: OpenAI's raw stream doesn't raise when it ends early or hits the output limit, so the code must notice that `response.completed` never came. For many chunks, also split the embedding call into batches.

With Claude or Gemini, write another class with the same two methods. Claude has no embedding model, so there you would combine two providers.

## Pitfalls and interview traps

> [!TRAP]
> **Taking the building from the request body.** Then anyone can read any building's rules by changing a number. The tenant comes from the verified token, on the server.

> [!TRAP]
> **Embedding inside the upload request.** A 200-page document takes long, the app's request times out, the user tries again, and you pay twice. Save, answer `202`, work in the background.

> [!TRAP]
> **A search failure that looks like "nothing found".** If the code catches a database error and returns an empty list, users read "we have no information" during an outage. Only the embedding call has a fallback here. Everything else must fail loudly.

> [!WARNING]
> `BackgroundTasks` in FastAPI is not this worker. It runs in the web process, and a restart loses the work without a trace. The status column in the database survives a restart.

## Interview questions

### Q1. Describe the architecture of a small RAG service.

There are two paths around one Postgres database. On upload, the API stores the document with the status "pending" and answers at once. A worker claims it, splits it, gets the embeddings and replaces the chunks in one transaction.

For a question, the API reads the tenant from the token, runs a vector and a keyword search with that filter, merges the lists, and builds a prompt. The model's answer is streamed to the app, after an event with the sources.

I'd start with one codebase, one database and two processes. That runs on one small server.

### Q2. Why not embed the document inside the upload request?

Because it is slow and depends on another company. A large document needs many calls, and one of them can hit a rate limit. The client would wait, reach its timeout and send the file again.

With a status column, the upload takes milliseconds. The worker can retry, limit its speed and survive a restart. The price is that a new document isn't searchable for some seconds, so the screen must show "processing".

### Q3. Why use Postgres as the queue?

The document and its job are the same row, so they can't disagree. With a separate broker, I could save the document and then fail to send the message, and I would need an outbox to fix that.

`FOR UPDATE SKIP LOCKED` lets several workers take different rows without waiting for each other. For some thousands of documents per hour that is plenty.

I'd move to a real queue when I need very high rates, priorities, or many kinds of jobs with their own retry rules.

### Q4. How do you make ingestion idempotent?

On three levels. The upload uses a stable key, building plus source name, with a unique constraint, and compares a content hash. The same file again changes nothing and costs nothing.

The worker replaces all chunks of a document in one transaction. If it runs twice, the result is the same.

And before saving, it checks that the hash is still the one it started with. Without that check, two versions uploaded shortly after each other could finish in the wrong order, and the old text would win.

### Q5. What happens when the embedding provider is down?

For questions, the search continues with keywords only, after a timeout of two seconds. The results are weaker for free wording, but fine for many questions. I log it and count it, since a hidden fallback can run for weeks.

Uploads go back to "pending" and are tried again. After several failures somebody gets an alert. The old chunks stay available all the time.

I can't switch to another embedding model as a fallback, because its vectors can't be compared with the stored ones. That is why the keyword half is so valuable.

### Q6. What is wrong with this endpoint?

```python
@app.post("/ask")
async def ask(q: Question, session: SessionDep):
    vector = await ai.embed([q.text])
    chunks = await search(session, vector, q.building_id)
    answer = await ai.complete(build_prompt(q.text, chunks))
    session.add(Answer(text=answer))
    await session.commit()
    return {"answer": answer}
```

The building id comes from the client, so everybody can read every building. That is a security bug and the first thing to fix.

The session takes a connection at the search and keeps it during the model call. With slow answers the pool is soon empty, and then all other endpoints wait too.

There are no sources, no handling of an empty search and no timeout. The answer is saved without the question and the chunk ids, so nobody can investigate it. I'd take the tenant from the token, close the session before the model call, stream, and save a full record at the end.

### Q7. How do you test this service?

I split it by what is deterministic. Splitting, merging and prompt building are plain functions with unit tests. Search, worker and endpoints run against a real Postgres with a fake AI class, because the SQL is where the bugs are.

The fake can be told to fail, so I can test the bad days: provider down, stream broken, document changed during indexing. And I always test isolation: the same question in two buildings must find two different documents.

A few live tests cover the real adapter. Whether the answers are **good** is a question for evals and not for these tests.

### Q8. Why does the search run before the stream starts?

Because of the HTTP status. When the first byte is sent, the status 200 is fixed. An error after that can only be reported as an event inside the stream.

So I do everything that can fail in a normal way first: authentication, validation, search. In FastAPI a dependency is a good place. If the database is down, the app gets a real 500, and its normal error handling works.

After the first event, the app needs a second kind of handling, for `failed` and for a stream that simply stops.

### Q9. How do you delete a document?

I delete the row, and the foreign key removes the chunks in the same transaction. The next search can't find it. If a worker is processing the document at that moment, it finds no row when it wants to save, and stops.

Then I think about copies: cached answers, logs with prompts, backups, and old chats that quote the document. For personal data, all of these need a rule and a time limit.

### Q10. (Senior) The service gets slow at 200 questions per minute. Where do you look?

At the time per step, which I log for each request: embedding, search, first token, whole answer.

By simple maths, 200 per minute with 8 seconds each means about 27 open streams at once. That is nothing for async Python, if no stream holds a database connection. So I check the pool first. Then I check the provider's limits for tokens per minute, because a client that silently retries on 429 looks like slowness.

If the search is slow, I look at `EXPLAIN`: with a filter by building, an exact search over a few hundred chunks should take milliseconds. The last lever is a shorter prompt or a smaller model, checked with the test set.

### Q11. (Senior) Would you use a hosted file search and not build this?

It is a fair option. OpenAI and Gemini both offer one: you upload files, and they split, embed, search and return citations. For a prototype, or an internal tool with one group of users, I'd start there.

I'd build my own when I need permissions per user, hybrid search that I can tune, updates in the same transaction as my data, or freedom to change the provider. With a hosted search I also can't always see why a passage wasn't found.

> [!SENIOR]
> Keep the original files and your thirty test questions in your own hands, whichever way you choose. Then changing the engine is a project of days, and you can prove that the new one is better.

### Q12. (Senior) A document makes the worker process crash each time. What happens in your design?

The code around the embedding call only catches exceptions. If the process is killed, for example because a huge file uses all memory, `finish` never runs. After ten minutes the document counts as stale, another worker takes it and dies too. One file can stop the whole queue.

So `claim` must check the attempts as well: with three attempts already, mark it "failed" and take the next one. The count is increased when claiming, so it survives the crash.

I'd also parse files in a separate process with a memory limit, and add an alert for the age of the oldest pending document. That one number shows most worker problems.

## Problem solving

### Problem 1: Rules for all buildings

The company has some documents that are valid everywhere, such as "How to report damage". Uploading them forty times is silly. Change the design so that a resident finds the documents of the own building **and** the shared ones, and never those of another building.

#### Solution

Make `building_id` nullable, where `NULL` means "shared", and widen the filter in **one** place:

```python
visible = or_(Chunk.building_id == building, Chunk.building_id.is_(None))
base = select(Chunk.id).where(visible).limit(30)
```

What else changes:

- **The unique constraint.** In Postgres two `NULL` values count as different, so the same shared document could exist twice. Use `UniqueConstraint(..., postgresql_nulls_not_distinct=True)` (Postgres 15 or newer).
- **Writing.** Only head office may upload shared documents. A building manager must not reach that path, so it gets its own permission check.
- **Conflicts.** The shared rule says "quiet after 10 pm", building 7 says 9 pm. Send the origin with each passage ("Building 7", "All buildings") and tell the model that the building's own rule wins.
- **Tests.** Building 1 sees its own and the shared document, and still nothing of building 2.

## Recap

- Upload saves and answers `202`. A worker splits, embeds and replaces the chunks in one transaction.
- The document row is the job: status, attempts, claim time. `SKIP LOCKED` lets several workers share it.
- A stable key and a content hash make uploads and indexing safe to repeat.
- Never hold a database connection or a transaction while a model works.
- The tenant comes from the token and filters both halves of the search.
- Search before the stream starts, so errors get a real HTTP status. Send the sources first.
- If embeddings are down, search by keywords. If nothing is found, don't call the model.
- Hide the provider behind two functions, and test isolation, outages and changes with a fake.
