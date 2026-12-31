---
title: Design Question Answering over Company Documents
summary: "Design an internal assistant over five million documents: permissions that follow the source, changes that arrive in minutes, search that survives old copies, and evals that catch a leak."
level: senior
tags: [ai, system-design, rag, permissions, search, postgres]
checked: 2026-12-23
---

## Overview

> "Our company has 30,000 employees and five million documents in a shared drive, a wiki and a ticket system. Design an assistant that answers employees' questions from these documents."

The first idea is **RAG** (retrieval-augmented generation): find the right pieces of text, put them into the prompt, and let the model answer from them. That idea is correct. The RAG section explains it in detail, and a small version works in a week.

At company size, the problem changes. The model is the easy part. Three other questions decide if the project lives:

- **Who may see what?** The assistant must not tell an intern what is in the salary folder.
- **What is true today?** There are eleven copies of the travel policy, and nine are old.
- **How do changes arrive?** 20,000 documents change per day, and permissions change too.

So the useful idea is this: you are building a **search system with permissions**, and a model writes the last paragraph. If the search is right, a middle-sized model answers well. If the search is wrong, no model can help.

We use the nine steps of the AI System Design Framework topic.

## Step 1: Clarify and scope

| Question | Assumption here |
| --- | --- |
| How do people find things today? | They ask a colleague, or give up |
| Do the sources have permissions? | Yes, by person and nested groups |
| How fresh must it be? | Minutes for permissions, an hour for text |
| May text go to a model provider? | Yes, under a contract with fixed deletion times |
| Only answers, or also actions? | Only answers, with links |

**In scope:** questions with a short answer and sources, follow-up questions, three source systems.

**Out of scope:** changing documents, company-wide statistics ("how many projects are late?"), and mail. Mail is a very private source and brings little for the first version.

## Step 2: Quality target

| Error | Cost | Rule |
| --- | --- | --- |
| Shows text the person may not open | Security incident, project stopped | Never, by design |
| Old policy as today's truth | Wrong decision | Under 2% |
| Invented answer | Trust is gone | Under 2%, with sources |
| "I didn't find it", although it exists | One more search by hand | Fine up to 20% |

The order is important. An honest "I didn't find it" is cheap. A confident wrong answer about parental leave is not.

**Main target:** 70% of the answers are useful, measured by a click on a source, a thumbs up, or no repeated question. **Speed:** first words in under 4 seconds for 95%.

## Step 3: Estimates

Do we really need five million documents? Usually not. Without empty files, exact copies, system exports and documents that nobody opened for three years, perhaps two million stay. Ask this question early, because it cuts the system by more than half and **improves** the answers.

A document is cut into pieces called **chunks**, here 8 per document with about 350 tokens each. Each chunk gets an **embedding**: a list of numbers that stands for its meaning.

```python
chunks = 2_000_000 * 8
tokens = chunks * 350
print(f"{chunks / 1e6:.0f} million chunks, {tokens / 1e9:.1f} billion tokens")
print(f"embedding all: ${tokens / 1e6 * 0.02:,.0f}")     # price in December 2026
print(f"at 5 million tokens a minute: {tokens / 5e6 / 60:.0f} hours")

full, small = 4 * 1536 + 8, 2 * 768 + 8                  # bytes per vector
print(f"vectors: {chunks * full / 1e9:.0f} GB or {chunks * small / 1e9:.0f} GB")

questions = 30_000 * 0.20 * 4                            # a day
answer = (6_000 * 1.00 + 400 * 5.00) / 1e6               # example prices
print(f"{questions:,.0f} a day, ${questions * 22 * answer:,.0f} a month")
```

```text
16 million chunks, 5.6 billion tokens
embedding all: $112
at 5 million tokens a minute: 19 hours
vectors: 98 GB or 25 GB
24,000 a day, $4,224 a month
```

The conclusions are surprising for most people:

- **Embedding is almost free** ($0.02 per million tokens for OpenAI's `text-embedding-3-small`). So re-indexing with a better recipe is a normal step, not a disaster.
- **24,000 questions a day** is about 2 per second at peak. Traffic isn't the problem.
- **Vector size is a choice.** Fewer dimensions and half precision make it four times smaller. Then the index fits into the memory of one large Postgres server.
- The answers cost 14 cents a month per employee. The engineers who connect the sources cost far more.

## Step 4: Shape and architecture

A fixed workflow is enough: rewrite the question, search, choose, answer, check. An agent that searches several times can come later for difficult questions.

```mermaid
flowchart TD
  A["Drive, wiki, tickets"] --> B["Connectors: changes and permissions"]
  B --> C["Job queue with priorities"]
  C --> D["Workers: load, split, embed"]
  D --> E["Index in Postgres"]
  F["Employee"] --> G["Question API"]
  G --> E
  G --> H["Live permission check at the source"]
  G --> I["Model writes the answer with sources"]
```

A **connector** is a small program that reads one source system and reports what changed.

There are two halves. The **left half** copies documents all day. The **right half** answers questions. They meet in the index, so a slow import never slows down an answer. The only live call to a source is a short permission check.

Trace one question: "Can I fly business class to Singapore?"

1. The API knows the person from single sign-on, and loads all their groups.
2. A small model rewrites the question if it depends on the chat before.
3. The search runs by meaning and by keywords, **with the permission filter inside the query**, and returns 50 chunks.
4. A second, more exact ranking and some rules reduce them to about 8.
5. The source systems confirm that the person may still open these documents.
6. The model answers with numbered sources. Code checks that every number exists.

## Step 5: API and data model

| Call | What it does |
| --- | --- |
| `POST /questions` | Streams the answer, then the sources |
| `POST /answers/{id}/feedback` | Useful, wrong, outdated, "I shouldn't see this" |
| `POST /hooks/{source}` | A source reports a change |

The last feedback option is unusual, and it is the most valuable one. It goes directly to the security team.

```python
import os
from datetime import date

from pgvector.sqlalchemy import VECTOR
from sqlalchemy import (ForeignKey, Index, Text, UniqueConstraint, create_engine,
                        func, literal, select)
from sqlalchemy.dialects.postgresql import ARRAY, insert
from sqlalchemy.orm import DeclarativeBase, Mapped, Session, mapped_column


class Base(DeclarativeBase):
    pass


class Document(Base):
    __tablename__ = "documents"
    id: Mapped[int] = mapped_column(primary_key=True)
    source: Mapped[str]
    external_id: Mapped[str]
    title: Mapped[str]
    family: Mapped[str]                    # the same for all copies and versions
    changed_on: Mapped[date]
    allowed: Mapped[list[str]] = mapped_column(ARRAY(Text))   # people and groups
    __table_args__ = (
        UniqueConstraint("source", "external_id"),
        Index("ix_documents_allowed", "allowed", postgresql_using="gin"),
    )
```

Each document has many chunks. Groups can contain people and other groups:

```python
class Chunk(Base):
    __tablename__ = "chunks"
    id: Mapped[int] = mapped_column(primary_key=True)
    document_id: Mapped[int] = mapped_column(
        ForeignKey("documents.id", ondelete="CASCADE"), index=True)
    heading: Mapped[str]
    body: Mapped[str]
    embedding: Mapped[list[float] | None] = mapped_column(
        VECTOR(768))                       # HALFVEC with pgvector 0.7 or newer


class Membership(Base):
    __tablename__ = "memberships"
    group_id: Mapped[str] = mapped_column(primary_key=True)
    member_id: Mapped[str] = mapped_column(primary_key=True)  # person or group
```

The permissions are stored on the document in one place, not on its chunks. A changed permission is then one small update and needs no new embedding.

A third table stores each answer with its chunk ids, the index version and the prompt version. Without it, nobody can explain a wrong answer.

## Step 6: Deep dives

### Deep dive 1: permissions

There are two moments when you can check a permission:

| | At search time, from a copy | At the source, live |
| --- | --- | --- |
| **How** | `allowed` column in the index | Ask the drive: may Anna open this? |
| **Good** | Fast, filters millions | Always current |
| **Bad** | Some minutes old | Slow, only for a few documents |

Use **both**. The copy filters millions of documents down to 8. The live check confirms the 8. The first gives good results, the second gives safety.

The first hard detail is that groups contain groups. Anna is in "team-payments", which is in "engineering". A **recursive query** walks up:

```python
def principals(db: Session, person: str) -> list[str]:
    """The person, all their groups, the groups of those groups, and everyone."""
    found = select(literal(person).label("id")).cte("found", recursive=True)
    found = found.union(
        select(Membership.group_id).join(found, Membership.member_id == found.c.id))
    return sorted(db.scalars(select(found.c.id))) + ["everyone"]


def search(db: Session, person: str, words: str, k: int = 5):
    text_vector = func.to_tsvector("simple", Chunk.body)
    query = func.websearch_to_tsquery("simple", words)
    return db.execute(
        select(Document.external_id, Document.title)
        .join(Chunk, Chunk.document_id == Document.id)
        .where(text_vector.op("@@")(query))
        .where(Document.allowed.overlap(principals(db, person)))
        .order_by(func.ts_rank(text_vector, query).desc(), Document.id)
        .limit(k)).all()
```

`union` without `ALL` removes repeats, so two groups that contain each other don't create an endless loop. In production, cache the group list for a minute or two. To keep the code short, the search uses only keywords and returns one hit per chunk. The real one also searches by meaning, merges both lists and groups the hits by document.

```python
engine = create_engine(os.environ["DATABASE_URL_SYNC"])
Base.metadata.drop_all(engine)
Base.metadata.create_all(engine)

DOCS = [
    ("d1", "Bonus rules 2026", ["g:hr"], "bonus is paid in March"),
    ("d2", "Welcome guide", ["everyone"], "your bonus letter comes in March"),
    ("d3", "Payments on-call bonus", ["g:engineering"], "on-call bonus per week"),
]
with Session(engine) as db, db.begin():
    db.add_all([Membership(group_id="g:payments", member_id="u:anna"),
                Membership(group_id="g:engineering", member_id="g:payments"),
                Membership(group_id="g:hr", member_id="u:ben")])
    for external_id, title, allowed, body in DOCS:
        doc = Document(source="drive", external_id=external_id, title=title,
                       family=external_id, changed_on=date(2026, 12, 1),
                       allowed=allowed)
        db.add(doc)
        db.flush()
        db.add(Chunk(document_id=doc.id, heading=title, body=body))

with Session(engine) as db:
    print(principals(db, "u:anna"))
    for person in ("u:anna", "u:ben", "u:guest"):
        print(person, [title for _, title in search(db, person, "bonus")])
```

```text
['g:engineering', 'g:payments', 'u:anna', 'everyone']
u:anna ['Welcome guide', 'Payments on-call bonus']
u:ben ['Bonus rules 2026', 'Welcome guide']
u:guest ['Welcome guide']
```

Now the live check. It runs only for the few documents that would go into the prompt:

```python
def confirm(hits, person: str, may_open) -> tuple[list, list]:
    kept, stale = [], []
    for external_id, title in hits:
        try:
            ok = may_open(person, external_id)
        except TimeoutError:
            ok = False                    # no answer means no access
        (kept if ok else stale).append((external_id, title))
    return kept, stale


def drive(person: str, external_id: str) -> bool:
    return external_id != "d3"            # Anna lost access one minute ago


with Session(engine) as db:
    kept, stale = confirm(search(db, "u:anna", "bonus"), "u:anna", drive)
print("use:", kept)
print("refresh now:", stale)
```

```text
use: [('d2', 'Welcome guide')]
refresh now: [('d3', 'Payments on-call bonus')]
```

> [!NOTE]
> **Coming from mobile or backend:** it is the same pair as in an app. The app hides a button from its cached user role, and the server checks the right again when it is pressed. The copy is for speed and comfort. The source decides.

Run these checks in parallel with a short timeout. A refused document also tells you that the copy is old, so put it at the front of the sync queue.

One more trap is the vector index. An approximate index such as HNSW may apply the filter **after** it has collected its candidates. A person with few rights can then get two results, although forty exist. The Vector Indexes topic shows the repairs. Test your search quality with such a person, not with an administrator.

### Deep dive 2: changes that arrive in time

The index is a copy, and copies get old. The RAG in Production topic shows how one document is updated without paying for unchanged chunks. At this size, the question is the **order** of the work.

During the first load, two million jobs are waiting. Now someone removes a person's access to a file. If this change waits behind two million others, it takes a day.

So the queue has priorities:

| Priority | Kind of job | Target |
| --- | --- | --- |
| 0 | Permission removed, document deleted | 5 minutes |
| 1 | Text changed | 1 hour |
| 2 | First load, new recipe | When there is time |

And each document has **at most one waiting job**. Someone who saves a file 30 times in an hour should cause one job, not 30.

```python
class SyncJob(Base):
    __tablename__ = "sync_jobs"
    id: Mapped[int] = mapped_column(primary_key=True)
    source: Mapped[str]
    external_id: Mapped[str]
    priority: Mapped[int]
    __table_args__ = (
        UniqueConstraint("source", "external_id"),
        Index("ix_sync_jobs_next", "priority", "id"),
    )


def enqueue(db: Session, source: str, external_id: str, priority: int) -> None:
    new = insert(SyncJob).values(
        source=source, external_id=external_id, priority=priority)
    db.execute(new.on_conflict_do_update(
        index_elements=["source", "external_id"],
        set_={"priority": func.least(SyncJob.priority, new.excluded.priority)}))


def take_next(db: Session) -> str | None:
    job = db.scalar(select(SyncJob).order_by(SyncJob.priority, SyncJob.id)
                    .limit(1).with_for_update(skip_locked=True))
    if job is None:
        return None
    db.delete(job)                        # a crash rolls this back
    return f"{job.external_id} p{job.priority}"
```

Now the first load, two edits of the same document, and one removed access:

```python
SyncJob.__table__.drop(engine, checkfirst=True)
SyncJob.__table__.create(engine)
with Session(engine) as db, db.begin():
    for external_id in ("d1", "d2", "d3", "d4"):
        enqueue(db, "drive", external_id, 2)      # first load
    enqueue(db, "drive", "d4", 1)                 # edited
    enqueue(db, "drive", "d4", 1)                 # saved again
    enqueue(db, "drive", "d3", 0)                 # access removed
with Session(engine) as db, db.begin():
    print([take_next(db) for _ in range(5)])
```

```text
['d3 p0', 'd4 p1', 'd1 p2', 'd2 p2', None]
```

The job holds only the document id, not the content. The worker always reads the newest state from the source, so the order of events doesn't matter.

A transaction that stays open during a long job is a simplification here. For jobs of several minutes, use a lease: mark the job as taken until a certain time. The Background Jobs and Batch Processing topic has the code.

Webhooks get lost. So every night, compare the complete list of ids and permissions with the source, and repair the differences. Report how many you found. If the number grows, a connector is broken.

### Deep dive 3: eleven copies of the travel policy

Search by meaning loves old copies, because they contain nearly the same words. With five million documents this is the most common reason for a wrong answer. No prompt repairs it.

Three simple steps help more than a better model:

1. **Families.** When a document is loaded, compare it with existing ones. Same title without "v3 final", or nearly the same text: same `family`.
2. **Authority.** The official policy site counts more than a personal folder.
3. **One per family.** Only the best member goes into the prompt.

```python
from dataclasses import dataclass


@dataclass(frozen=True)
class Hit:
    title: str
    family: str
    source: str
    year: int
    score: float                 # from the search, 0 to 1
    tokens: int


WEIGHT = {"policy": 1.3, "wiki": 1.0, "drive": 0.8}


def choose(hits: list[Hit], budget: int, today: int = 2026) -> list[str]:
    def value(h: Hit) -> float:
        return h.score * WEIGHT[h.source] * 0.9 ** (today - h.year)

    picked, families, used = [], set(), 0
    for h in sorted(hits, key=value, reverse=True):
        if h.family in families:
            continue
        families.add(h.family)       # an older copy never takes its place
        if used + h.tokens > budget:
            continue
        used += h.tokens
        picked.append(f"{h.title} {value(h):.2f}")
    return picked
```

Three copies of one policy compete with a trip report:

```python
hits = [
    Hit("Travel policy v3 final", "travel", "drive", 2022, 0.91, 900),
    Hit("Travel policy", "travel", "policy", 2026, 0.86, 900),
    Hit("Copy of travel policy", "travel", "drive", 2024, 0.90, 900),
    Hit("Trip report Singapore", "sg-trip", "wiki", 2025, 0.70, 700),
]
print(choose(hits, budget=2_000))
```

```text
['Travel policy 1.12', 'Trip report Singapore 0.63']
```

The pure search score put the 2022 file first. The numbers for weight and age are guesses. Tune them on your question set, and give policies and trip reports different rules: age matters a lot for a policy, and little for the documentation of an old machine.

If two **valid** documents really disagree, show both with their dates and don't let the model choose silently.

## Step 7: Evals

**The question set.** Take 200 real questions from all departments. For each, a person from that department notes which document contains the answer. Add 40 questions that no document answers.

| What | Measure | Gate |
| --- | --- | --- |
| Search | Is the right document in the first 10? | Not worse than live |
| Answer | Is every statement supported by the sources? | At least 98% |
| Abstaining | "I don't know" for the 40 without answer | At least 36 of 40 |
| Leaks | Forbidden documents returned | Zero, always |

Run each question **as a person with normal rights**. If you test as an administrator, the search looks better than anyone will ever experience it.

**The leak test** runs every night in production. Put some **canary documents** into closed folders: invented text with a unique word. Then ask for that word as people who have no access. Any hit raises an alarm. Problem 1 below builds it.

**Live signals:** clicks on sources, repeated questions, "outdated" reports, and the most frequent questions without an answer. That last list is a gift to the company: it shows which documents are missing.

## Step 8: Failures, safety and privacy

| What fails | What happens |
| --- | --- |
| Model is down | Show the best documents as a list, like a normal search |
| Embedding service is down | Search by keywords only |
| Live check times out | Leave the document out, and say which source system can't be reached |
| A connector stops | Answers get old. Show "wiki: last update 6 hours ago" |
| Group service is down | Use the cached groups for some minutes, then stop answering |

**Old permission mistakes become visible.** In every large company, some folders are open to everyone by accident. Nobody noticed, because nobody could find them. Your search makes them easy to find. This isn't a bug in your system, but it will be your incident. So look for it before the launch: scan the documents that are open to everyone for words such as "salary", "passport" and "termination", and send the list to their owners.

**Documents can contain instructions.** Any employee, and any customer who writes a ticket, can place text in your index. The answer step has no tools and can't open links. Images and links to unknown addresses are removed from the answer, because they can carry data out.

**Privacy.** Questions are sensitive too: "How do I report my manager?" Decide who can read the question log, keep it for a short time, and tell people.

## Step 9: Operate, roll out, wrap up

Watch three groups of numbers:

- **Freshness**: age of the oldest priority 0 job, and differences found by the nightly comparison, per source.
- **Quality**: useful answers and "I don't know" per department and release.
- **Cost and speed**: tokens per answer, time per step.

Start with **one good source**, for example the official HR and IT policies: 3,000 documents that everybody may read. There are almost no permission problems, and these are the most common questions. Then add the wiki, one department at a time. Add the shared drive last. It is the biggest, the messiest and the riskiest source.

> [!SENIOR]
> The best lever is often not technical. Give each important document an owner and a "check again on" date. When people report "outdated", the owner gets the message. After six months, the assistant is better because the **documents** are better. Put this into the project plan, or the assistant slowly learns to repeat old mistakes in good English.

## Pitfalls and interview traps

> [!TRAP]
> **One service account that can read everything, plus a prompt.** "Only use documents that the user may see" protects nothing. The filter belongs in the query, and the live check behind it.

> [!TRAP]
> **Indexing everything on day one.** More documents mean more old copies, more accidents and worse answers. Begin with the sources that somebody maintains.

> [!TRAP]
> **Forgetting permissions in the caches.** A cached answer for "What is my bonus?" must never reach another person. Either the key contains the person's rights, or you don't cache.

> [!TRAP]
> **Jumping to a special vector database because of "five million".** Do the sum first. After cleaning, it is 25 GB. Say which number would make you move.

## Interview questions

### Q1. How do you start this design?

I ask what people do today when they need an answer, and which 20 questions they ask most. Often half of the value is in a few hundred policy documents.

Then I ask about permissions, because they shape everything: where they live, how groups are nested, how fast a change must count. After that freshness, and whether text may go to an outside provider.

I say early that I see this as a search system with a model at the end. So I'd spend my deep dives on permissions, on keeping the copy fresh, and on old duplicates. For the first release I'd propose one well-kept source that everyone may read. That gives value in weeks, and the risky parts come later with more knowledge.

### Q2. Why not train a model on all the documents?

Three reasons. First, permissions: what is in the model's weights can't be hidden from one person and shown to another. Everybody asks the same model.

Second, change: 20,000 documents change each day, and training can't follow. Deleting a document from a trained model isn't practical either.

Third, proof: a trained model can't tell you where a statement comes from, and it mixes things up in a confident way.

Search solves all three. The text stays in a database with rights, updates and deletion, and the answer can link to its source. Training can help with a tone, a format, or a special vocabulary in the search model. It isn't a way to store facts.

### Q3. Check permissions in the index or at the source?

Both, because each covers the weakness of the other. The copy in the index is fast and works inside the search. Without it I'd find the best 50 documents and then throw away most of them, and people with few rights would get empty answers.

But the copy can be some minutes old. So for the few documents that go into the prompt, I ask the source live, in parallel, with a short timeout. No answer means no access.

If a source has no way to ask, I rely on the copy, make the sync for permission changes very fast, and write down the remaining gap in minutes. Then the security team can accept it or not. That is better than claiming it is always exact.

### Q4. Would you use Postgres or a dedicated search engine for 16 million chunks?

I'd calculate first. With 768 dimensions in half precision, the vectors are about 25 GB, plus the index around them. With enough memory, one large Postgres can serve that at 2 questions per second. I keep joins, transactions, one backup, and the permission filter in the same query. Half precision needs pgvector 0.7 or newer.

I'm close to the area where a special engine makes sense, so I name my triggers: many tens of millions of vectors, an index that doesn't fit in memory, much more traffic, or keyword search that needs real relevance tuning for ten languages.

If the company already runs Elasticsearch with a team, I'd probably use that from the start. The search sits behind one function, so I can change it later.

### Q5. How fast must a permission change work, and how do you reach it?

I'd ask the security team, and propose a number: five minutes for the copy, and immediately for the final answer because of the live check.

To reach it, permission changes have their own priority in the queue, so they overtake the first load and normal edits. The job only updates one column and needs no embedding, so it takes milliseconds. Group changes don't touch documents at all, because I resolve groups at question time and cache them for a minute or two.

I measure it: the age of the oldest permission job, as a chart with an alert. And I test it like a fire drill. Every day, a script removes access to a test document and measures how long the search still finds it.

### Q6. What is wrong with this design?

> "A nightly job loads all documents with an admin account into a vector database. The app takes the best 5 results, removes those that the user can't open, and sends the rest to the model. Answers are cached by question text for a day."

There are four problems. The filter comes after the search. If four of the five results are forbidden, the user gets a poor answer from the one that is left. The filter must be inside the query.

The cache has no user in its key. The first person who asks "What are the bonus rules?" fills the cache for everyone, also for people without access. That is a leak.

Nightly loading means that a removed permission still works for up to a day, unless the check asks the source live. The design doesn't say.

And there is no plan for old copies, so the best 5 may be five versions of one file. I'd fix the cache today, the filter this week, and then the sync.

### Q7. Several documents give different answers. What do you do?

First I remove false conflicts. Most are old versions of the same document. I group documents into families, prefer the official source, and keep only the current one.

What stays are real conflicts, for example the German and the British leave policy. Then the missing information is about the person: the country. The assistant can know it from the profile, or ask.

If two valid documents truly disagree, it says so: "The HR site says 25 days, the team page says 28. The HR site is newer." With both links. I don't let the model choose silently.

Each such case also goes to the document owners. A conflict that the assistant finds is a conflict that has confused people for years.

### Q8. Someone asks: "What are the main topics in all our customer tickets this year?" Does your system answer that?

Not well, and I'd say so in the interview. This search finds the best 8 pieces. The question needs all 100,000 tickets. An answer from 8 tickets would sound good and mean nothing.

Such questions need another path: classify each ticket when it arrives, store the topic in a column, and answer with a database query. Then the numbers are real.

The assistant should recognise this kind of question and say, "I can find single tickets. For statistics, here is the dashboard." If these questions are frequent, I'd add a tool that runs prepared queries. It isn't a bigger search problem. It is a different problem that looks the same in a chat box.

### Q9. The answer exists, but the person has no access. What does the assistant say?

The same as when nothing exists: "I didn't find this in the documents that you can open." It never says "There are three documents that you can't see", because even a title can be a secret. "Closing the Madrid office.docx" is a full answer.

It is a small loss in comfort. People may think that the information doesn't exist. So the message always adds a next step: ask the HR team, or the owner of the topic, from a public list.

I test that both cases sound the same, also in response time and in the sources. If a hidden document changes the answer in any way, for example through a summary or a suggested question, the filter is in the wrong place.

### Q10. How do you evaluate it if you may not read the documents yourself?

I let the owners do it. Each department gives 20 questions with the document that holds the answer, and grades a sample in a small tool, as themselves, with their own rights. My team sees numbers and categories, not the text.

Much can be measured without reading: is the expected document in the first ten, does each quote exist in its source, does it abstain when it should.

A model as a judge can check whether a statement is supported by the source. It runs in the same environment, under the same data contract, and I compare it with human grades from one open department.

For the leak test I use invented documents, so nobody needs to see real secrets. All of this belongs in the plan at the start, because asking for labels later always takes longer.

### Q11. Would you let the model search several times by itself?

Not in the first version. A fixed pipeline has a known cost and time, and I can measure each step. Most questions need one search.

Some don't: "Compare the leave rules in Spain and Portugal" needs two. For those, a loop where the model searches, reads and searches again gives better answers. It costs several model calls and more seconds. One study from 2026 found up to 3.6 times higher cost for the agentic way, without a clear win in every part.

So I'd add it as a second path, with a limit of four searches, chosen by a small classifier or by a button such as "look deeper". The permission filter is inside the search tool, so the model can't search as somebody else, whatever it reads on the way.

### Q12. Should the company build this or buy it?

I'd look at buying first. Several office suites and search vendors offer it, with ready connectors and permission sync. Connectors are the boring, endless part of this project: each source changes its interface, and someone must repair it.

I'd build if the important sources are special, if the data must stay in our own environment, or if the assistant is part of our product.

A test decides, not a feature list. I'd take our 200 questions, three weeks, one department, and compare. Then I'd ask vendors three things: how fast a permission change counts, how I export my data and test set, and what happens to our questions. A mix is common too: buy the search and connectors, build the answer screen. The test set belongs to us in every case.

### Q13. The wiki's interface allows only 10 requests per second. What does that change?

It sets the speed of the first load. If 500,000 of our two million documents are in the wiki, 10 per second means about 14 hours, and twice that if permissions need a second request. So the first load runs over a weekend, and it must be able to stop and continue. I store the position after each page of results.

It also competes with fresh changes. I keep some of the 10 requests for priority 0 and 1, so the first load never uses everything. And the live permission check uses the same limit, so I'd ask for a separate one or an export.

I'd talk to the wiki team before I write code. They often know a bulk export or a change feed. And a surprise load on their system at 9:00 is a bad start for a project that needs their help.

### Q14. After the launch, someone finds a salary list with the assistant. What do you do?

First I limit the damage: put this document on a block list that search and sync both respect, delete cached answers, and check in the answer log who received it. If I can't be sure how large the problem is, I switch off the source it came from.

Then I find the reason. Usually our filter worked, and the file was open to everyone at the source by mistake. A normal sync job would load it again, because the source still says "everyone". So the owner must fix it there before I take it off the block list.

The security and privacy teams decide who has to be informed. I give them exact data: which people, which documents, when.

After that I search for more cases of the same kind, and I add the scan for open sensitive files as a condition before each new source. I'd rather explain a two-week delay than a second list.

## Problem solving

### Problem 1: Build the nightly leak test

Use the `search` function from deep dive 1. Place two canary documents, one in a closed folder and one that everybody may read. Test several people, and report leaks **and** missing results. Why do you need both?

#### Solution

```python
CANARIES = {"zebrafish": ["g:hr"], "kingfisher": ["everyone"]}
EXPECTED = {("u:anna", "zebrafish"): False, ("u:ben", "zebrafish"): True,
            ("u:guest", "zebrafish"): False, ("u:guest", "kingfisher"): True}

with Session(engine) as db, db.begin():
    for word, allowed in CANARIES.items():
        doc = Document(source="canary", external_id=word, title=f"Test {word}",
                       family=word, changed_on=date(2026, 12, 23), allowed=allowed)
        db.add(doc)
        db.flush()
        db.add(Chunk(document_id=doc.id, heading="Test", body=f"The word is {word}"))


def leak_test(run_search) -> list[str]:
    problems = []
    for (person, word), should_find in EXPECTED.items():
        found = bool(run_search(person, word))
        if found != should_find:
            problems.append(f"{'LEAK' if found else 'missing'}: {person} {word}")
    return problems


with Session(engine) as db:
    print(leak_test(lambda person, word: search(db, person, word)))
    print(leak_test(lambda person, word: search(db, "u:ben", word)))   # a bug
    print(leak_test(lambda person, word: []))                          # broken
```

```text
[]
['LEAK: u:anna zebrafish', 'LEAK: u:guest zebrafish']
['missing: u:ben zebrafish', 'missing: u:guest kingfisher']
```

The second line simulates a typical bug: the search uses the wrong identity. The third shows why you test both directions. A search that returns nothing never leaks, so a test that looks only for leaks would stay green while the whole system is broken.

Run it through the public API, with real test accounts, so that caches and the final answer are covered as well. Exclude canary documents from normal statistics.

### Problem 2: Plan a new embedding model

A better embedding model comes out. Old and new vectors can't be compared, so all 16 million chunks need new ones. Employees must not notice anything. Give the plan, and decide what you measure before you begin.

#### Solution

**Before anything:** test it small. Take the 200 questions, embed about 50,000 chunks with both models, including all documents that contain the answers, and compare "right document in the first 10". If the gain is under two or three points, stop here. Better families or chunking may bring more.

If it is worth it:

1. Add a second vector column or a second table with an index version. New and changed documents get both vectors.
2. Fill the rest in the background with priority 2. By the estimate above, that is about 19 hours at 5 million tokens a minute, and around $100.
3. Build the new index while the old one serves. Check the disk first: for some days, you need space for both.
4. Send a copy of real questions to the new index and compare the results without showing them.
5. Switch by a setting, 5% of the people first. Keep the old index for two weeks, then delete it.

The cost of the model calls is tiny. The real price is the time of the people who check quality, and the second index on the disk. Say that in the interview, because most people expect the opposite.

## Recap

- This is a search system with permissions. A model writes the last paragraph.
- Clean first: fewer documents give a smaller system and better answers.
- Embedding 5.6 billion tokens costs about a hundred dollars. The connectors and the people cost the money.
- Filter inside the query with the person's groups, then confirm the few chosen documents live at the source.
- Give permission changes and deletes the highest priority in the queue. One waiting job per document.
- Group copies and versions into families, and send only the best member to the model.
- Test as a person with normal rights, and run a leak test with invented documents each night.
- "I didn't find it" must sound the same for missing and for forbidden documents.
- Start with one well-kept source. The shared drive comes last.
