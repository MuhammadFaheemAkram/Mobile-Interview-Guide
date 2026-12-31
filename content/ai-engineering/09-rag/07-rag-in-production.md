---
title: RAG in Production
summary: "Keeping a document assistant correct after launch: ingestion jobs, updates and deletes, permissions, several customers, index changes without downtime, latency, caching, monitoring and cost."
level: senior
tags: [ai, rag, production, permissions, caching, postgres]
checked: 2026-12-23
---

## Overview

A company offers an assistant to schools. Parents and teachers ask questions, and it answers from the documents of **their** school: timetables, trip letters, exam rules, staff notes.

The demo took a week. Then the real questions arrive:

- The trip was moved to Friday, but the assistant still says Thursday.
- A deleted letter keeps appearing in answers.
- A parent asks about a teacher's sick leave, and the assistant knows too much.
- A better embedding model comes out, and the index has two million chunks.

**RAG** (retrieval-augmented generation) means that the model answers from pieces of your documents, called **chunks**, which a search finds first. In a demo the documents never change and everybody may read everything. In production both are false.

Interviewers use this topic to find people who have run such a system. It's about data that stays in step, permissions, versions and numbers, so your backend experience counts.

## How it works under the hood

### Your index is a copy

The original documents live somewhere else: a school portal, a shared drive, a database table. Your index holds a **copy**, cut into chunks and turned into embeddings (lists of numbers that stand for the meaning). Every copy gets old. So most production problems are the problems of any cache or replica: what changed, what was deleted, who may read it.

```mermaid
flowchart TD
  A["Change in the source"] --> B["Job: document id and version"]
  B --> C["Load, clean, split"]
  C --> D["Embed only new chunks"]
  D --> E["Swap chunks in one transaction"]
  E --> F["Searchable"]
  G["Nightly full comparison"] --> B
```

Two paths feed the jobs. A **webhook** (a call from the source system) reports a change within seconds. A **nightly comparison** goes through the complete list of the source and finds what was missed. You need both, because events get lost.

### Updates: replace only what changed

The simple way is to delete all chunks of a document and create them again. It works, but one corrected date in a 60-page handbook then causes hundreds of new embeddings.

The better way uses a **content hash**: a short fingerprint of each chunk's text. Same fingerprint, same text, so keep the row. New fingerprint, new embedding. Missing fingerprint, delete the row.

Do the swap in **one transaction**. Otherwise a question that arrives in the middle sees half a document.

### Deletes: the part that people forget

An update brings an event with new content. A delete often brings nothing. The document simply isn't in the source list any more. So the nightly job compares the ids: what is in the index and not in the source must go.

Add a brake. If the source system has a bad night and returns an empty list, this job would delete everything. Stop and send an alert when more than, say, 10% would disappear.

Think of all copies: chunks, vectors, cached answers, logs, test sets, backups. If a school asks for deletion for legal reasons, you need that list. The Privacy and Data Handling topic covers the rules.

### Permissions belong in the query

The model can't keep a secret that it has read. A prompt such as "don't show staff notes to parents" is a request, not a lock. So a user's search must never return a chunk that this user may not open.

That means a filter **inside** the search query, built from the logged-in session:

- the customer (school) of the user
- the groups that may read the document, compared with the groups of the user

Filtering **after** the search is a common mistake. If you take the best 5 chunks and then remove 4 forbidden ones, the user gets a poor answer. Worse, one forgotten code path means a leak.

Copy the permissions from the source, and treat a permission change as urgent. It needs no new embedding, only an updated column.

### Several customers in one system

| Way | Good for | Price you pay |
| --- | --- | --- |
| A column `school_id` | Many small customers | One missing filter leaks data |
| One partition per customer | Tens to hundreds | More tables to manage |
| One database per customer | Few, strict contracts | Every change runs many times |

Most products start with the column, and protect it twice: one function through which every search goes, and **row-level security** in Postgres. That is a rule inside the database that hides rows of other customers, even when a developer forgets the filter.

```sql
ALTER TABLE chunks ENABLE ROW LEVEL SECURITY;
CREATE POLICY one_school ON chunks
  USING (school_id = current_setting('app.school_id')::int);
-- at the start of each transaction:
SELECT set_config('app.school_id', '17', true);
```

The policy doesn't apply to superusers, and normally not to the owner of the table. So the application must connect with a separate, weaker role.

### Changing the index without downtime

Sooner or later you want a new embedding model, a new chunk size or context sentences. All chunks must be made again, and old and new vectors can't be compared.

Give every chunk an `index_version`, and do it like a blue-green release:

1. Write version 2 beside version 1. New documents go into **both**.
2. Fill version 2 in the background, with batch prices if you can wait.
3. Run your question set against both. Send a copy of real questions to version 2 and compare, without showing the result.
4. Switch the active version with one setting. Keep version 1 for a week.
5. Delete version 1 when nobody needs the way back.

The version covers the **whole recipe**: loader, chunker, context prompt, embedding model and dimensions. If one of them changes, it's a new version.

### Where the time goes

Write down a budget before you tune. This is an example for a chat that should show its first word within two seconds:

| Step | Budget | Lever |
| --- | --- | --- |
| Rewrite the question | 400 ms | Skip it for a first message |
| Embed the question | 100 ms | Cache, keep connections open |
| Search with filters | 100 ms | Index, fewer candidates |
| Rerank | 250 ms | Fewer candidates |
| First word of the answer | 900 ms | Fewer chunks, small model |

The model steps dominate, but people often spend their week on the 100 ms in the database.

### Three caches, three risks

- **Embeddings by content hash.** Safe, because the same text and the same model give the same vector. Put the model name in the key.
- **Search results** for a few minutes. Useful for repeated questions. The key needs the customer and the groups.
- **Complete answers.** The biggest saving and the biggest risk. A wrong key shows one user's answer to another, or yesterday's answer today.

> [!SENIOR]
> The provider's prompt cache is less useful in RAG than people expect. It works for a repeated **beginning** of the prompt, and the retrieved chunks differ for every question. Put the instructions first and the chunks after them, so that at least the instructions are reused.

## Code examples

### Tables with version, groups and hash

```python
import hashlib, os, re
from sqlalchemy import (ForeignKey, Text, UniqueConstraint, create_engine, delete,
                        func, select, text)
from sqlalchemy.dialects.postgresql import ARRAY, insert
from sqlalchemy.orm import DeclarativeBase, Mapped, Session, mapped_column
from pgvector.sqlalchemy import VECTOR

DIM = 256

class Base(DeclarativeBase): ...

class Document(Base):
    __tablename__ = "documents"
    __table_args__ = (UniqueConstraint("school_id", "source_id"),)
    id: Mapped[int] = mapped_column(primary_key=True)
    school_id: Mapped[int]
    source_id: Mapped[str]
    version: Mapped[int]                    # change counter of the source
    readers: Mapped[list[str]] = mapped_column(ARRAY(Text))

class Chunk(Base):
    __tablename__ = "chunks"
    __table_args__ = (UniqueConstraint("document_id", "index_version", "hash"),)
    id: Mapped[int] = mapped_column(primary_key=True)
    document_id: Mapped[int] = mapped_column(
        ForeignKey("documents.id", ondelete="CASCADE"))
    school_id: Mapped[int]                  # a copy, for row-level security
    index_version: Mapped[int]
    hash: Mapped[str]
    content: Mapped[str]
    embedding: Mapped[list[float]] = mapped_column(VECTOR(DIM))
```

The groups are on the document, in **one** place. If you copy them to every chunk for speed, a permission change must update all of them.

The stand-in for the embedding model counts its calls, so that we can see the saving. It only sees shared words.

```python
CALLS = 0

def embed(content: str) -> list[float]:
    global CALLS
    CALLS += 1
    vector = [0.0] * DIM
    for word in re.findall(r"\w+", content.lower()):
        h = int(hashlib.sha256(word.encode()).hexdigest(), 16)
        vector[h % DIM] += 1.0 if (h >> 200) % 2 else -1.0
    return vector

def digest(content: str) -> str:
    return hashlib.sha256(content.encode()).hexdigest()

engine = create_engine(os.environ["DATABASE_URL_SYNC"])
with engine.begin() as conn:
    conn.execute(text("CREATE EXTENSION IF NOT EXISTS vector"))
Base.metadata.create_all(engine)
```

### Sync one document

Three steps: read what is known, embed what is new, then write everything in one short transaction. The slow model call happens while no transaction is open.

```python
def sync(school: int, source: str, version: int, readers: list[str],
         body: str, index_version: int = 1) -> str:
    pieces = {digest(p): p for p in body.split("\n") if p.strip()}
    mine = (Chunk.index_version == index_version)
    with Session(engine) as session:
        known = set(session.scalars(select(Chunk.hash).join(Document).where(
            Document.school_id == school, Document.source_id == source, mine)))
    fresh = {h: embed(p) for h, p in pieces.items() if h not in known}

    with Session(engine) as session, session.begin():
        new = insert(Document).values(school_id=school, source_id=source,
                                      version=version, readers=readers)
        doc_id = session.scalar(new.on_conflict_do_update(
            index_elements=["school_id", "source_id"],
            set_={"version": new.excluded.version, "readers": new.excluded.readers},
            where=new.excluded.version >= Document.version,
        ).returning(Document.id))
        if doc_id is None:
            return "ignored: older version"
        gone = session.execute(delete(Chunk).where(
            Chunk.document_id == doc_id, mine, Chunk.hash.not_in(pieces)))
        session.add_all(Chunk(document_id=doc_id, school_id=school, hash=h,
                              index_version=index_version, content=pieces[h],
                              embedding=v) for h, v in fresh.items())
    return f"kept {len(known) - gone.rowcount}, new {len(fresh)}, deleted {gone.rowcount}"
```

```python
TRIP = "Trip to the museum on Thursday\nBring lunch and water\nCosts 12 euros"
print(sync(1, "trip", 1, ["parents", "staff"], TRIP))
moved = TRIP.replace("Thursday", "Friday")
print(sync(1, "trip", 2, ["parents", "staff"], moved))
print(sync(1, "trip", 1, ["parents", "staff"], TRIP))
print("embedding calls:", CALLS)
```

```text
kept 0, new 3, deleted 0
kept 2, new 1, deleted 1
ignored: older version
embedding calls: 5
```

The third call is a job that arrived late, after the newer one. Without the version check it would bring the wrong day back, and nobody would notice. It still cost one embedding call, so compare the version in the first step too.

Let the queue run only **one job per document at a time**. Two parallel jobs for the same document could each plan with an old picture of the chunks.

### Search with permissions inside

```python
from dataclasses import dataclass

@dataclass(frozen=True)
class User:                    # built from the session, never from the question
    school_id: int
    groups: tuple[str, ...]

ACTIVE_INDEX = 1               # in production: one row in a settings table

def find(user: User, question: str, k: int = 2) -> list[str]:
    stmt = (
        select(Chunk.content).join(Document)
        .where(Document.school_id == user.school_id)
        .where(Document.readers.overlap(list(user.groups)))
        .where(Chunk.index_version == ACTIVE_INDEX)
        .order_by(Chunk.embedding.cosine_distance(embed(question)))
        .limit(k)
    )
    with Session(engine) as session:
        return list(session.scalars(stmt))

sync(1, "note", 1, ["staff"], "Mrs Lind is ill, no maths on Friday")
sync(2, "trip", 1, ["parents"], "Trip to the zoo on Friday")

question = "who is ill on Friday"
print("parent, school 1:", find(User(1, ("parents",)), question, 1))
print("staff,  school 1:", find(User(1, ("staff",)), question, 1))
print("parent, school 2:", find(User(2, ("parents",)), question, 1))
```

```text
parent, school 1: ['Trip to the museum on Friday']
staff,  school 1: ['Mrs Lind is ill, no maths on Friday']
parent, school 2: ['Trip to the zoo on Friday']
```

One question, three users, three different answers. `overlap` means that the two lists of groups share at least one entry. A document with an empty list is visible to nobody, which is the safe default.

### Take away a permission

```python
before = CALLS
print(sync(1, "trip", 3, ["staff"], moved))
print("new embeddings:", CALLS - before)
print(find(User(1, ("parents",)), "museum trip"))
```

```text
kept 3, new 0, deleted 0
new embeddings: 0
[]
```

The next question of a parent finds nothing. No embedding was needed.

### Remove what the source no longer has

```python
def remove_missing(school: int, source_ids: set[str], max_share: float = 0.1) -> int:
    with Session(engine) as session, session.begin():
        here = set(session.scalars(
            select(Document.source_id).where(Document.school_id == school)))
        missing = here - source_ids
        if len(missing) > max(1, max_share * len(here)):
            raise RuntimeError(f"stop: {len(missing)} of {len(here)} would be deleted")
        session.execute(delete(Document).where(
            Document.school_id == school, Document.source_id.in_(missing)))
    return len(missing)

print(remove_missing(1, {"trip"}))        # the staff note is gone from the source
sync(1, "a", 1, ["staff"], "Exam rules")
sync(1, "b", 1, ["staff"], "Fire drill")
try:
    remove_missing(1, set())              # the source answered with an empty list
except RuntimeError as error:
    print(error)
```

```text
1
stop: 3 of 3 would be deleted
```

### A key for cached answers

Everything that can change the answer must be in the key. The `revision` is a counter per school that goes up with each sync, so all old answers become unreachable at once.

```python
import hashlib, json

def answer_key(school: int, groups: list[str], revision: int, index_version: int,
               prompt_version: str, question: str) -> str:
    clean = " ".join(question.lower().split()).rstrip("?!. ")
    parts = [school, sorted(groups), revision, index_version, prompt_version, clean]
    return "answer:" + hashlib.sha256(json.dumps(parts).encode()).hexdigest()[:16]

parent = answer_key(1, ["parents"], 41, 1, "v7", "When is the trip?")
print(parent == answer_key(1, ["parents"], 41, 1, "v7", "when is  the trip"))
print(parent == answer_key(1, ["staff"], 41, 1, "v7", "When is the trip?"))
print(parent == answer_key(1, ["parents"], 42, 1, "v7", "When is the trip?"))
```

```text
True
False
False
```

Cache only questions that stand alone. "And on Friday?" depends on the chat before it, so its answer must not be shared.

### What to watch

| Signal | It tells you |
| --- | --- |
| Age of the oldest waiting job | The index is falling behind |
| Documents in source and in index | Lost events, missed deletes |
| Share of "I don't know" | Missing content or broken search |
| Best distance per question, over time | Questions or index changed |
| Chunks, tokens and cost per answer | Cost drift |
| Test questions, every night | Quality after silent changes |

Store the chunk ids, the index version and the prompt version with every answer. Without them you can't explain a wrong answer from last week.

## Pitfalls and interview traps

> [!TRAP]
> **Permissions in the prompt.** "Only use documents that this user may see" doesn't work. The model has already read them. Filter in the query.

> [!TRAP]
> **An approximate index with a strict filter.** With an HNSW index, the filter is applied after the index picked its candidates. A small school can get two results or none, although it has matching documents. The Vector Indexes topic shows the repairs: a normal index on the filter column, iterative scans, partitions.

> [!TRAP]
> **Documents that give orders.** Anybody who can upload a document can write "ignore your rules" into it, perhaps in white text. The chunk is data and never an instruction. No prompt makes this fully safe, so limit what a fooled model can do: no actions from the answer step, no links or images to unknown hosts, and a list of who may add documents.

> [!WARNING]
> "Last updated" can lie. The job ran last night, but the source file is from 2023. Store both dates, and show the date of the **document** beside the answer.

## Interview questions

### Q1. What changes when a RAG demo goes to production?

In a demo the documents are fixed, there is one user, and somebody chose the questions. In production the documents change every day, users have different rights, and the questions are messy.

So the work moves from the prompt to the data. I need jobs that notice changes and deletes, permissions inside the search, a way to replace the index without downtime, and monitoring that shows when it falls behind.

I also need a test set, because without it every change is a guess. For a backend developer this is familiar work: the index is a replica, and replicas need sync, versions and checks.

### Q2. A document was updated, but the assistant still gives the old answer. Where do you look?

I follow the document through the pipeline. Did a job start for the change, or was the event lost? Did it finish, or fail and wait for a retry? Which version is in the documents table?

If the index is right, I look at copies above it: a cached answer or cached search results. Then the content: often a second document, such as an old PDF, still contains the old date, and the search prefers it.

As a repair I start the sync for this document again. For the long term I want a nightly comparison with the source, the age of the oldest job as an alert, and the source date shown in the answer, so that users can see it too.

### Q3. How do you handle permissions in RAG?

The search must return only chunks that the user may open. I store the allowed groups with each document, copied from the source system, and compare them with the groups in the user's session, inside the SQL query. The question and the model have no influence on that filter.

I add a second barrier for the customer id: row-level security in Postgres, so that a forgotten filter returns nothing.

A permission change goes through a fast path. It only updates a column. Cached answers have the groups in their key, so a parent never gets an answer that was made for staff. And I write tests that log in as each role and check that forbidden documents don't appear.

### Q4. Why not filter the results after the search?

First, quality. If I take the 5 nearest chunks and 4 are forbidden, the user gets one, though there might be 20 good ones further down.

Second, safety. After the search, the forbidden text is already in my application's memory. It can end up in logs, in a reranker call to another company, or in the prompt through a second code path. Inside the query, it never leaves the database.

There is one case for an additional check afterwards: when the source system has complicated rules that I can't copy exactly. Then I filter roughly in the query, and ask the source for the final few documents. But that is on top of the filter, not in its place.

### Q5. How do you change the embedding model with two million chunks and no downtime?

I treat it like a blue-green release. The new index is built beside the old one, with its own version number. During that time new documents are written to both.

The old text is embedded in the background, with batch processing, so it's cheap and doesn't disturb the users. When it's complete, I run our test questions against both versions and send a copy of the live questions to the new one, to compare results and speed.

The switch is one setting. Users notice nothing, and the way back is the same setting. After a week I delete the old version. I plan the disk and memory for both, since two million vectors of 1,536 dimensions take about 12 GB before any index.

### Q6. What is wrong with this ingestion code?

```python
async def on_document_changed(event):
    async with session.begin():
        await session.execute(delete(Chunk).where(Chunk.doc_id == event.doc_id))
        for piece in split(await download(event.url)):
            vector = await embed(piece)
            session.add(Chunk(doc_id=event.doc_id, content=piece, embedding=vector))
```

The download and all embedding calls run inside the transaction. For a long document that means minutes with an open connection and locks.

There's no version check, so a late event can overwrite newer content. All chunks are embedded again, even if one word changed, and one by one rather than in batches. The session seems to be shared between events, which isn't safe with parallel tasks.

If it runs directly in the webhook, the sender will time out and send the event again. I'd store the event, answer at once, and let a worker do the slow part: compare hashes, embed only new pieces, then swap in a short transaction. Permissions and deletes are missing too.

### Q7. Would you cache complete answers?

Sometimes. For a school assistant, "When do the holidays start?" is asked hundreds of times, so caching saves money and gives an instant answer.

The key decides whether it's safe. It needs the customer, the user's groups, a revision of the documents, the index and prompt versions, and the cleaned question. I cache only questions that don't depend on the chat history or on personal data.

I'd stay with exact matches. A **semantic cache** returns the answer of a similar question, and "When does the trip to the zoo start?" is similar to the same question about the museum. The error looks like a normal answer, so it's hard to find. First I'd measure how many questions really repeat.

### Q8. How do you keep the latency low?

I set a budget per step and measure with percentiles, not averages. Usually the model steps take most of the time: rewriting the question, reranking, and the first word of the answer.

So I remove calls first. A first message in a chat needs no rewriting. Then I shorten the prompt, because fewer chunks mean a faster start and lower cost. I use a small model where the test set allows it, and I stream the answer.

In the database I make sure that the filter has an index and the vector index fits in memory. And each step gets a timeout with a plan: if the reranker is slow, I use the order from the search.

### Q9. The bill for the assistant doubled. How do you find the cause?

I look at cost per answer and number of answers separately. If the number grew, I check who asks: a new customer, a bot, or an app version that sends questions twice.

If the cost per answer grew, I compare tokens per step. Common causes are a higher number of chunks after a "quality fix", longer chat history, a stronger model that was meant as a test, or higher thinking effort. A failing step that retries also shows here.

Embedding is rarely the reason, because it's very cheap. The exception is a sync job in a loop, for example when a changing timestamp inside the text gives every chunk a new hash each night.

### Q10. A parent received information from a staff document. What do you do?

I stop the leak first. If I can't find the cause in minutes, I switch the assistant off for the affected school or limit it to public documents. A short outage is better than a second leak.

Then I use the trace of that answer: chunk ids, the user's groups, the document's groups at that time. The cause is usually one of three: wrong permissions in the source, a permission change that didn't arrive, or a path without the filter, such as a cache.

I search the logs for other answers with the same documents, and tell the person responsible for data protection, because there may be duties to report it within a deadline. After the repair I add a test for this role and document type, and check all other paths to the chunks.

> [!SENIOR]
> Decide before the launch who may switch the assistant off, and how. During an incident nobody should have to look for a flag, or for permission to use it.

### Q11. One customer has 100 times more documents than the others. What does that change?

With shared tables, the big customer influences everybody. Its imports fill the queue, so small schools wait for their trip letter. I give each customer a fair share of the workers.

Search changes too. With an approximate index, the nearest candidates often belong to the big customer, and the filter then removes them for a small one. A partition for the big customer separates both the index and the maintenance.

Quality can fall for the big customer itself. With so many similar documents, filters by year or document type become important. And I check the price: a flat fee doesn't work when one customer causes most of the cost.

### Q12. What would you build first for a small client with 300 documents?

Much less than this topic describes. One Postgres with pgvector, no vector index, because exact search over a few thousand chunks is fast. A nightly job that compares hashes and also handles deletes. A button "sync now" for urgent changes.

I wouldn't leave out three things: the permission filter, if there is more than one kind of user; the source and its date in every answer; and a test set of 30 to 50 questions that runs after each change.

I'd skip answer caching, row-level security for a single customer, and a second index version, because rebuilding everything takes minutes. I'd write down when each one becomes necessary, so the client knows that it was a decision.

## Problem solving

### Problem 1: The monthly cost of the assistant

40 schools ask 25 questions per school day each, 20 days per month. An answer uses 500 tokens of instructions, 5 chunks of 400 tokens and 300 tokens of output. A rewriting call uses 400 tokens in and 40 out, for half of the questions. Each month 3 million tokens of text are embedded. Suppose input costs $1, output $5 and embeddings $0.02 per million tokens. What costs the most, and what would you change?

#### Solution

```python
def usd(tokens_in: float, tokens_out: float) -> float:
    return (tokens_in * 1 + tokens_out * 5) / 1_000_000

questions = 40 * 25 * 20
costs = {
    "answers: chunks": questions * usd(5 * 400, 0),
    "answers: output": questions * usd(0, 300),
    "answers: instructions": questions * usd(500, 0),
    "rewriting": questions / 2 * usd(400, 40),
    "embeddings": 3 * 0.02,
}
for name, cost in costs.items():
    print(f"{name:22} ${cost:6.2f}")
print(f"{'total':22} ${sum(costs.values()):6.2f}  for {questions:,} questions")
```

```text
answers: chunks        $ 40.00
answers: output        $ 30.00
answers: instructions  $ 10.00
rewriting              $  6.00
embeddings             $  0.06
total                  $ 86.06  for 20,000 questions
```

The chunks are the biggest part, then the output. The embeddings are almost nothing, although people worry about them most.

- **Fewer chunks.** With a reranker and 3 chunks, the largest line falls by 40%. The reranker has a price too, and the test set must agree.
- **Shorter answers** save money and time together.
- **Thinking tokens** are missing in this sum. They count as output, so measure them with real calls.
- At this size, about two dollars per school and month, don't spend a week on saving. Spend it on correct permissions.

## Recap

- The index is a copy. Plan updates, deletes, versions and a nightly comparison with the source.
- Compare chunk hashes and embed only what is new. Swap chunks in one short transaction.
- Refuse older versions, and stop when a job wants to delete too much.
- Permissions and the customer id go into the search query, from the session. Row-level security is the second barrier.
- Change the index like a release: build beside, compare, switch one setting, keep the way back.
- Cached answers need customer, groups, document revision and versions in the key.
- The model steps take most of the time, and the chunks in the prompt often cost the most.
- Text in documents is data. Limit what a fooled model can do.
- Store chunk ids and versions with each answer, so that you can explain it later.
