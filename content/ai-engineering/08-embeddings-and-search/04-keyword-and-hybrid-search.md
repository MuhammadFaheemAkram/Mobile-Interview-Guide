---
title: Keyword and Hybrid Search
summary: "Why vector search misses codes and names, how BM25 and Postgres full-text search work, and how to combine both with reciprocal rank fusion and prove that it helped."
level: advanced
tags: [ai, search, bm25, full-text-search, hybrid-search, postgres]
checked: 2026-12-23
---

## Overview

A repair shop has a few thousand short notes about washing machines, ovens and fridges. Two technicians search on their phones:

- "my fridge is warm" should find *Refrigerator not cooling*. The words are different, the meaning is the same.
- "WX-4470" should find the hinge with exactly that part number, and not the similar one, WX-4410.

**Vector search** compares meaning, so it is good at the first and weak at the second. **Keyword search** compares words, so it is the other way round. Real users type both kinds, often in one sentence: "washer shows E24".

**Hybrid search** runs both and merges the two result lists. For many products it is the best improvement for the least work, and Postgres can do both halves.

Interviewers like this topic because it shows who has looked at failed searches. You should be able to explain BM25 in plain words, merge two rankings, and prove with numbers that it helped.

## How it works under the hood

### Why vectors miss codes and names

An embedding model places a text by its meaning. A part number has no meaning that the model could have learned. `WX-4410` and `WX-4470` are cut into nearly the same small pieces, so their positions are nearly equal.

The same happens with error codes, order numbers, people's names and new product names. The user typed the **exact** thing, and the search returns something similar. For the user that is simply wrong.

| Query | Vector search | Keyword search |
| --- | --- | --- |
| Other words, same meaning | Good | Misses |
| Codes, names, numbers | Weak | Good |
| Long natural question | Good | Noisy |
| Typing mistakes | Often fine | Misses |
| Another language | Good with a multilingual model | Misses |

### BM25: the idea in three rules

**BM25** is the classic formula for keyword ranking. Search engines have used it for decades, and it is still a strong baseline. It gives each document a score for the words of the query, with three rules:

1. **Rare words count more.** "E24" appears in one note, "machine" in a thousand. A match on "E24" says much more. This part is called **IDF**, inverse document frequency.
2. **Repeating helps less and less.** The second "filter" in a text adds something. The twentieth adds almost nothing. The setting `k1` controls it, usually 1.2 to 2.
3. **Long texts don't win by length.** A long page contains more words by accident, so its score is reduced. The setting `b` controls it, usually 0.75.

It needs no model, no training and no API call, and you can explain every result by pointing to a word.

### What Postgres does: tsvector and tsquery

Postgres has full-text search built in. It turns a text into a **tsvector**: a list of normalised words with their positions. "The drain filters were blocked" becomes `'block' 'drain' 'filter'`. Small words are removed, and the rest are cut to a stem, so "filters" and "filter" match.

The query becomes a **tsquery**, and `@@` asks "does it match?". A **GIN index** makes that fast: for each word it stores the list of rows that contain it.

The ranking function `ts_rank` sorts the matches. Know this detail for the interview: **`ts_rank` is not BM25**. It looks only at the one document, so it doesn't know which words are rare. "Machine" and "E24" count the same.

For real BM25 there are extensions, such as `pg_search` and `pg_textsearch`, but a managed service may not offer them. In hybrid search the weak ranking hurts less, because the other half corrects it. So start with what is built in.

### Merging two rankings: RRF

Now you have two lists. How do you combine them? Adding the scores doesn't work. A cosine similarity of 0.61 and a text rank of 0.08 are on different scales, and both scales change from query to query.

**Reciprocal rank fusion** (RRF) ignores the scores and uses only the **position**. Each list gives a document `1 / (k + position)` points, and the points are added.

```text
score(document) = 1 / (60 + position in list A) + 1 / (60 + position in list B)
```

The constant 60 comes from the original paper of 2009. The authors tried several values and reported that the choice wasn't critical. It makes the first places nearly equal, so one list alone can't dominate.

The effect: a document that is **quite good in both lists** beats one that is first in one list and missing in the other.

```mermaid
flowchart TD
  A["Question"] --> B["Vector search: top 50"]
  A --> C["Keyword search: top 50"]
  B --> D["Merge by position with RRF"]
  C --> D
  D --> E["Best 10 for the user or the reranker"]
```

RRF can also give one list more influence: multiply its points by a weight. Start with equal weights, and change them only when test questions show a gain.

## Code examples

### BM25 in twenty lines

```python
import math, re
from collections import Counter

def words(text: str) -> list[str]:
    return re.findall(r"[a-z0-9-]+", text.lower())

class BM25:
    def __init__(self, docs: list[str], k1: float = 1.5, b: float = 0.75):
        self.docs = [Counter(words(d)) for d in docs]
        self.lengths = [sum(d.values()) for d in self.docs]
        self.average = sum(self.lengths) / len(docs)
        self.k1, self.b, self.n = k1, b, len(docs)
        self.containing = Counter(w for d in self.docs for w in d)

    def idf(self, word: str) -> float:
        n = self.containing[word]
        return math.log(1 + (self.n - n + 0.5) / (n + 0.5))

    def score(self, query: str, i: int) -> float:
        total, doc = 0.0, self.docs[i]
        norm = 1 - self.b + self.b * self.lengths[i] / self.average
        for w in words(query):
            tf = doc[w]
            total += self.idf(w) * tf * (self.k1 + 1) / (tf + self.k1 * norm)
        return total
```

```python
notes = [
    "Washing machine shows E24: clean the drain filter",
    "Washing machine shows E21: check the motor",
    "Washing machine makes noise: check the belt of the machine",
    "Oven door hinge WX-4470 for model K300",
]
engine = BM25(notes)
print(f"idf machine={engine.idf('machine'):.2f}  e24={engine.idf('e24'):.2f}")
for i in range(3):
    print(f"{engine.score('washing machine E24', i):.2f}  {notes[i]}")
```

```text
idf machine=0.36  e24=1.20
1.92  Washing machine shows E24: clean the drain filter
0.76  Washing machine shows E21: check the motor
0.79  Washing machine makes noise: check the belt of the machine
```

The rare word decides. "Machine" appears twice in the third note, but that gives little.

### The table in Postgres

The search column is **generated**, so Postgres keeps it up to date by itself. Words in the title get weight A, words in the body weight B. This topic uses the sync session to keep the examples short.

```python
import os, re
from sqlalchemy import (Computed, Index, Text, cast, create_engine, func, literal,
                        select, text)
from sqlalchemy.dialects.postgresql import TSQUERY, TSVECTOR
from sqlalchemy.orm import DeclarativeBase, Mapped, Session, mapped_column
from pgvector.sqlalchemy import VECTOR

DIM = 64
SEARCH = ("setweight(to_tsvector('english', title), 'A') || "
          "setweight(to_tsvector('english', body), 'B')")

class Base(DeclarativeBase): ...

class Note(Base):
    __tablename__ = "notes"
    __table_args__ = (Index("ix_notes_search", "search", postgresql_using="gin"),)
    id: Mapped[int] = mapped_column(primary_key=True)
    title: Mapped[str] = mapped_column(Text)
    body: Mapped[str] = mapped_column(Text)
    search: Mapped[str] = mapped_column(TSVECTOR, Computed(SEARCH, persisted=True))
    embedding: Mapped[list[float]] = mapped_column(VECTOR(DIM))
```

### A toy model that knows synonyms

To run without a key, we need a stand-in that behaves like a real embedding model in two ways: it knows that some words mean the same, and it doesn't understand codes. This toy has a small list of ideas and ignores all other words.

```python
IDEAS = {
    "cold": "fridge refrigerator freezer", "temperature": "cooling warm",
    "laundry": "washing washer laundry", "water": "drain empty water pump",
    "sound": "noise noisy loud", "dry": "dryer tumble", "oven": "oven cooker",
    "door": "door hinge", "dishes": "dishwasher dishes", "error": "error shows",
}
IDEA_OF = {word: idea for idea, ws in IDEAS.items() for word in ws.split()}

def embed(content: str) -> list[float]:
    vector = [0.001] * DIM
    for word in re.findall(r"\w+", content.lower()):
        if idea := IDEA_OF.get(word):
            vector[list(IDEAS).index(idea)] += 1.0
    return vector
```

### Load the notes

```python
NOTES = [
    ("Washing machine error E24", "Water does not drain. Clean the filter."),
    ("Washing machine error E21", "The motor does not turn. Check the cable."),
    ("Refrigerator not cooling", "Clean the coils at the back."),
    ("Oven door hinge WX-4410", "Fits model K200."),
    ("Oven door hinge WX-4470", "Fits model K300."),
    ("Dryer is loud", "The belt is old. Replace it."),
    ("Dishwasher error E24", "Water at the bottom. Check the pump."),
    ("Washing machine does not empty", "The pump or the hose is blocked."),
]
engine = create_engine(os.environ["DATABASE_URL_SYNC"])
with engine.begin() as conn:
    conn.execute(text("CREATE EXTENSION IF NOT EXISTS vector"))
    conn.execute(text("CREATE EXTENSION IF NOT EXISTS pg_trgm"))
Base.metadata.drop_all(engine)
Base.metadata.create_all(engine)
with Session(engine) as session, session.begin():
    for title, body in NOTES:
        session.add(Note(title=title, body=body, embedding=embed(f"{title} {body}")))
```

### From words to a query: the AND trap

`websearch_to_tsquery` is the usual function for text typed by users. It never raises a syntax error, and it understands quotes and a minus sign. But it connects the words with **AND**. For a full sentence, every word must be present, so a natural question often finds nothing.

```python
def any_word(question: str):
    """Match rows with at least one word; the ranking sorts out the rest."""
    strict = cast(func.plainto_tsquery("english", question), Text)
    return cast(func.replace(strict, "&", "|"), TSQUERY)

QUESTION = "why does my washing machine smell when it drains"
with Session(engine) as session:
    strict = func.websearch_to_tsquery("english", QUESTION)
    for name, query in (("all words", strict), ("any word", any_word(QUESTION))):
        stmt = select(func.count()).where(Note.search.op("@@")(query))
        print(name, "->", session.scalar(stmt), "rows")
```

```text
all words -> 0 rows
any word -> 3 rows
```

No note mentions a smell, so AND returns nothing. In hybrid search, use "any word": a document with three of the four words is a good candidate, and the merge decides later.

### Two searches, two kinds of failure

```python
def by_keyword(session: Session, question: str, k: int = 3) -> list[str]:
    query = any_word(question)
    stmt = (
        select(Note.title)
        .where(Note.search.op("@@")(query))
        .order_by(func.ts_rank(Note.search, query).desc(), Note.id)
        .limit(k)
    )
    return list(session.scalars(stmt))

def by_vector(session: Session, question: str, k: int = 3) -> list[str]:
    distance = Note.embedding.cosine_distance(embed(question))
    return list(session.scalars(select(Note.title).order_by(distance, Note.id).limit(k)))

with Session(engine) as session:
    for question in ("my fridge is warm", "hinge WX-4470"):
        print(question)
        print("  keyword:", by_keyword(session, question, 1))
        print("  vector: ", by_vector(session, question, 1))
```

```text
my fridge is warm
  keyword: []
  vector:  ['Refrigerator not cooling']
hinge WX-4470
  keyword: ['Oven door hinge WX-4470']
  vector:  ['Oven door hinge WX-4410']
```

Exactly the two failures from the overview. Keyword search finds nothing for "fridge", and vector search returns the wrong hinge, with full confidence.

In `by_vector`, `Note.id` as second sort key keeps this small demo stable. Remove it when you add a vector index: with it, Postgres sorts the whole table and ignores the index.

### RRF in Python

```python
def rrf(*rankings: list, k: int = 60, weights: list[float] | None = None) -> list:
    scores: dict = {}
    for ranking, weight in zip(rankings, weights or [1.0] * len(rankings)):
        for position, item in enumerate(ranking, start=1):
            scores[item] = scores.get(item, 0.0) + weight / (k + position)
    return sorted(scores, key=lambda item: -scores[item])

print(rrf(["a", "b", "c"], ["c", "b", "d"]))   # -> ['c', 'b', 'a', 'd']
```

"c" is third and first, "b" is second twice. Both beat "a", which only one list knows. This version works for lists from any source, also from two different databases.

### RRF in one SQL query

With both halves in Postgres, one round trip is enough. Each half ranks its best 50, a full outer join keeps documents that appear in only one half, and the points are added.

```python
def hybrid(session: Session, question: str, k: int = 3, pool: int = 50) -> list[str]:
    distance = Note.embedding.cosine_distance(embed(question))
    vec = (
        select(Note.id, func.rank().over(order_by=distance).label("pos"))
        .order_by(distance, Note.id).limit(pool).cte("vec")
    )
    query = any_word(question)
    rank = func.ts_rank(Note.search, query).desc()
    key = (
        select(Note.id, func.rank().over(order_by=rank).label("pos"))
        .where(Note.search.op("@@")(query))
        .order_by(rank, Note.id).limit(pool).cte("key")
    )
    points = (func.coalesce(literal(1.0) / (60 + vec.c.pos), 0)
              + func.coalesce(literal(1.0) / (60 + key.c.pos), 0))
    merged = (
        select(func.coalesce(vec.c.id, key.c.id).label("id"), points.label("points"))
        .select_from(vec.join(key, vec.c.id == key.c.id, full=True)).cte("merged")
    )
    stmt = (select(Note.title).join(merged, Note.id == merged.c.id)
            .order_by(merged.c.points.desc(), Note.id).limit(k))
    return list(session.scalars(stmt))

with Session(engine) as session:
    for question in ("my fridge is warm", "hinge WX-4470"):
        print(hybrid(session, question, k=1))
```

```text
['Refrigerator not cooling']
['Oven door hinge WX-4470']
```

Both questions are now answered. The second one worked because the toy gives both hinges the same distance, and `rank()` gives equal rows the same position. A real model gives them slightly different distances, so the wrong hinge can still win by one place. When codes matter, give the keyword half more weight, or handle codes separately as in Problem 1.

In a real application, tenant and permission filters go into **both** halves.

### Measure the gain

Two correct examples prove nothing. Write down questions with the title that should be found, and compute two numbers. **Hit rate@1** is the share of questions with the right note in first place. **MRR** (mean reciprocal rank) gives 1 point for first place, 1/2 for second, 1/3 for third.

```python
CASES = [
    ("my fridge is warm", "Refrigerator not cooling"),
    ("hinge WX-4470", "Oven door hinge WX-4470"),
    ("washer shows E21", "Washing machine error E21"),
    ("tumble dryer is noisy", "Dryer is loud"),
    ("dishes E24", "Dishwasher error E24"),
    ("cooker door K300", "Oven door hinge WX-4470"),
]

def evaluate(session: Session, search) -> tuple[float, float]:
    places = []
    for question, expected in CASES:
        found = search(session, question, 3)
        places.append(found.index(expected) + 1 if expected in found else None)
    hit = sum(p == 1 for p in places) / len(places)
    mrr = sum(1 / p for p in places if p) / len(places)
    return hit, mrr

with Session(engine) as session:
    for search in (by_keyword, by_vector, hybrid):
        hit, mrr = evaluate(session, search)
        print(f"{search.__name__:11} hit@1={hit:.2f} mrr={mrr:.2f}")
```

```text
by_keyword  hit@1=0.67 mrr=0.75
by_vector   hit@1=0.67 mrr=0.83
hybrid      hit@1=1.00 mrr=1.00
```

These numbers belong to a toy, with questions picked to show both failures. A perfect score is not what you will see. The method is the point: the same questions for each version. For your project, collect 50 to 100 questions from real users. The Evaluating and Debugging RAG topic goes deeper.

### Typing mistakes with pg_trgm

Full-text search needs the correct word. The extension **`pg_trgm`** compares groups of three letters (trigrams), so "refridgerator" still looks like "refrigerator".

```python
with Session(engine) as session:
    typed = "refridgerator"
    score = func.word_similarity(typed, Note.title)
    stmt = select(Note.title, score).where(score > 0.4).order_by(score.desc())
    for title, value in session.execute(stmt):
        print(title, round(value, 2))   # -> Refrigerator not cooling 0.69
```

Use it as a **fallback** when keyword search finds nothing, or as a third list in RRF. Don't use it for codes, where a "similar" result is a wrong result. For large tables, a GIN index with `gin_trgm_ops` makes it fast, together with the operator `<%`.

### Languages

The first argument of `to_tsvector` is the language. It decides which small words are dropped and how endings are cut. The wrong one gives poor matches and no error, so name it explicitly on both sides. With several languages, store the language per row and choose the configuration from it.

If Postgres has no configuration for your language, use `'simple'`, which only splits and lowercases. Vectors then carry more of the work.

## Pitfalls and interview traps

> [!TRAP]
> **Adding cosine similarity and `ts_rank`.** The scales have nothing in common, so one side wins by accident. Merge positions with RRF, or normalise the scores carefully and test it.

> [!TRAP]
> **Codes written in several ways.** Postgres splits "WX-4470" into two parts, so a user who types "WX4470" finds nothing. Store a cleaned copy of each code (upper case, no spaces or dashes) in its own column and compare exactly.

> [!TRAP]
> **Filters in only one half.** If the tenant or permission filter is missing in the keyword query, private rows enter through the merge. Put it into both, or build both from one filtered base query.

> [!WARNING]
> RRF always produces a ranking, also from two bad lists. Points of 0.03 say nothing about quality. The decision "we found nothing useful" needs a separate check, for example a reranker score or a distance limit.

## Interview questions

### Q1. What is hybrid search, and why use it?

It runs a keyword search and a vector search for the same question and merges the two rankings. The two fail in different places. Vectors understand "fridge" and "refrigerator", but they mix up part numbers. Keywords find the exact part number, but they miss other wording.

Real users do both, so one method alone always leaves some of them unhappy. Merging costs one more query and no extra model call.

I would add it early, because it needs only what Postgres already has. But I'd still prove it on our own questions. For a collection with no codes and only long questions, the gain can be small.

### Q2. Explain BM25 to a colleague who never saw it.

It scores a document for a query with three ideas. First, rare words count more: a match on an error code says more than a match on "machine". Second, repetition has a limit, so writing "filter" twenty times doesn't help much more than three times. Third, long documents are reduced a little, because they contain many words by accident.

It has two settings, `k1` for the repetition and `b` for the length, and the defaults work well almost everywhere.

I like it as a baseline because it needs no model and is easy to debug. If a new semantic search can't beat it on our questions, we don't need the new search.

### Q3. How is Postgres full-text search different from BM25?

Postgres prepares the words in a similar way: it lowercases, drops small words, cuts endings, and a GIN index finds the rows quickly. The matching is fine. The difference is the ranking.

`ts_rank` looks only at the matching document: how often the words appear and with which weight. It has no statistics about the whole collection, so a rare error code and a common word count the same. That is the most important part of BM25.

I still start with the built-in version. If tests show that keyword ranking is the problem, I look at a BM25 extension that our hosting provider allows.

### Q4. Why merge by rank and not by score?

Because the scores aren't comparable. Cosine similarity may run from 0.3 to 0.7 for one model, and a text rank from 0 to 0.1. If I add them, one side dominates, and which one can change with each query.

RRF takes only the position: `1 / (60 + position)` from each list, added together. It needs no training and no scaling, and it is hard to break. A document that is good in both lists goes up.

The cost is lost information. If the first result is far better than the second, RRF doesn't see it. With enough labelled data, a tuned sum of normalised scores or a reranker can do better. RRF is my first version, not the final word.

### Q5. A user searches for "E24" and gets E21. How do you investigate?

I run the two halves separately for this query. Vector search is the first suspect, because short codes look nearly the same to an embedding model. If keyword search has E24 in first place, the merge or the weights push it down.

If keyword search doesn't find it either, I look at the words that Postgres stored, with `to_tsvector`. Codes with dashes or spaces may be split in a way that I didn't expect. Or the note writes "Error 24".

The lasting fix is to treat codes as data. I detect them in the question with a pattern, compare them with a cleaned code column, and put exact matches first. Then this example goes into the test set, so that it can't come back unnoticed.

### Q6. What is wrong with this query?

```sql
SELECT id, title,
       (1 - (embedding <=> :vector))
       + ts_rank(to_tsvector(body), plainto_tsquery(:question)) AS score
FROM notes
WHERE to_tsvector(body) @@ plainto_tsquery(:question)
ORDER BY score DESC
LIMIT 10;
```

The biggest fault is the `WHERE`. Only rows that contain **all** words survive, so the vector half can never bring in a note with other wording. This is keyword search with a different order.

Then the scores are added although their scales differ. No index can serve this sort by a mixed score. `to_tsvector` runs for every row at query time, without a stored column, and without a language, so the result depends on a server setting.

I'd build two ranked subqueries with their own limits, merge them with RRF, and store the tsvector as a generated column with a GIN index.

### Q7. How do you choose the weights and the pool size in RRF?

I start with equal weights and 50 results from each half. The pool must be clearly larger than the final list, because a document in place 30 of both lists can still win.

Then I use a set of questions with known answers and split it by type: codes, short keywords, long questions. I look at the numbers per type, since the average hides the trade. More weight for keywords helps the codes and hurts the questions.

If one weight can't serve both types, I choose it by query: when the question contains something like a code, keywords get more weight. I avoid fine tuning, because 1.1 against 1.0 on 60 questions is only noise.

### Q8. Is vector search better than keyword search?

Neither is better in general. It depends on what people type and what the documents look like. For part numbers, names and legal references, keywords win. For questions in everyday language or in another language, vectors win.

One 2026 study found that BM25 clearly beat vector search on a collection of half a million documents. That was one benchmark with deliberately difficult documents, not a law, but it is a good warning against skipping the baseline.

So I test keywords first, vectors second and hybrid third, on the same questions. If hybrid isn't better than the best single method, I ship the simpler one.

### Q9. Our app supports English, Spanish and Urdu. How does that change the search?

The vector half works across languages if the embedding model is multilingual, and one index is enough.

The keyword half needs care. Postgres has configurations for English and Spanish, but none for Urdu. So I store the language per row, build the tsvector with the matching configuration, and use `simple` for Urdu. For the question I use the app's language setting or a small language detection.

I'd expect the keyword half to be weaker for Urdu, partly because people also write it in Latin letters. So I measure each language separately, and I may give vectors more weight there. Codes work in every language, as long as they have their own column.

### Q10. How do you prove to a client that hybrid search was worth it?

With their own questions. I take about 100 real searches from the logs, including the failed ones, and the client's staff mark the right document for each. That takes a few hours and gives us a shared definition of "good".

Then I show a small table: hit rate in the first three results for the old search, for vectors alone and for hybrid, split by question type. I add two or three examples that everybody understands.

I'm careful with the claim. With 100 questions, a difference of two or three isn't proof. After the release I watch searches with no click and repeated searches, because these show whether real users notice.

> [!SENIOR]
> Offer the cheap version first. Sometimes the logs show that 70% of the failed searches are part numbers with different spelling. Then one cleaned column solves the client's problem in a day, and saying so earns more trust than a bigger project.

### Q11. The hybrid query takes 900 ms at peak. Where do you look?

I measure the parts separately: the embedding call for the question, the vector half, the keyword half and the merge. The embedding call is outside the database and is often the slowest, so I cache frequent questions and set a timeout.

In the database I use `EXPLAIN ANALYZE` on each half. A typical problem is the keyword half with common words: "washing machine" matches 100,000 rows, and `ts_rank` must read the tsvector of every one of them to sort. I limit it, for example by dropping very common words, adding a filter, or requiring two matching words.

For the vector half I check that the index is used, and that `hnsw.ef_search` is at least the pool size of 50. Running the halves in parallel also helps, but then each request takes two connections from the pool, so I do that last.

> [!SENIOR]
> Plan the degraded mode too. If the embedding provider is slow or down, return keyword results alone after the timeout. A slightly worse list in 100 ms is better than an error page, and hybrid gives you this fallback for free.

### Q12. Would you move to Elasticsearch for this?

Not for hybrid search alone. Postgres gives me vectors, full-text search and filters in one transaction, and for up to some millions of rows that is enough. A second system means synchronisation, another backup and another on-call topic.

I'd consider it when search is the product: facets with counts, complex language analysis, synonyms managed by editors, or a search load that disturbs the main database. If the company already runs it well, the balance also changes.

Before the move I'd write down what Postgres fails at, with numbers. "It isn't a real search engine" isn't a reason. "Ranking 20 million documents takes 2 seconds" is one.

## Problem solving

### Problem 1: Exact codes first

Technicians type codes in many ways: "wx 4470", "WX4470", "e-24". Write a function that finds codes in a question and returns them in one clean form, so that you can compare them with a code column.

#### Solution

A code here is one or two letters followed by two to four digits, with an optional space or dash between them.

```python
import re

CODE = re.compile(r"\b([a-z]{1,2})[\s-]?(\d{2,4})\b", re.IGNORECASE)

def codes(question: str) -> list[str]:
    return [f"{letters}{digits}".upper() for letters, digits in CODE.findall(question)]

for q in ("hinge wx 4470", "WX4470 or WX-4410?", "washer e-24", "open at 10"):
    print(codes(q))
```

```text
['WX4470']
['WX4470', 'WX4410']
['E24']
['AT10']
```

The last one is a trap: "at 10" looks like a code. That is harmless if you use the result correctly:

- Look up the found codes in a `codes` column with a normal B-tree index. Only codes that **exist** count, so `AT10` disappears.
- If one exists, put those rows first and fill the rest with hybrid results.
- Clean the stored codes with the same function, or the two sides will differ one day.

## Recap

- Vectors find meaning and miss codes and names. Keywords find exact words and miss other wording.
- BM25: rare words count more, repetition has a limit, long texts are reduced. A strong baseline without a model.
- Postgres full-text search matches well with `tsvector`, `@@` and a GIN index, but `ts_rank` has no idea of rare words.
- `websearch_to_tsquery` is safe for user input and joins words with AND. For hybrid search, match any word.
- RRF merges by position, `1 / (60 + position)`, so different score scales don't matter.
- Put tenant and permission filters into both halves.
- Use `pg_trgm` for typing mistakes, never for codes. Give codes a cleaned column of their own.
- Compare keyword, vector and hybrid on the same real questions, split by type, and ship the simplest one that wins.
