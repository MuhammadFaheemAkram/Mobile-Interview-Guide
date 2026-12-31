---
title: Design Semantic Product Search and Recommendations
summary: "Search two million products by meaning, by exact word and by hard limits such as price, rank them in 300 ms, and reuse the same vectors for 'similar items'."
level: senior
tags: [ai, system-design, search, embeddings, recommendations, pgvector]
checked: 2026-12-23
---

## Overview

> "We sell two million products for home and garden. People type 'something to keep drinks cold at a picnic' and get zero results, because no product has these words. Design a search that understands meaning, and use it for recommendations too."

**Semantic search** finds things by meaning. The shop turns each product text into an **embedding**: a list of numbers that works like a position on a map of meanings. "Cool box" and "keep drinks cold" land close together, although they share no word.

It sounds like one table and one query. The interview is about the rest:

- Someone types `BX-4410`. Meaning doesn't help, only the exact code does.
- "Under 50 euros" is a limit, not a wish. Being *near* it isn't enough.
- 290 searches per second at peak, and people expect results at once.
- "Better" must be proven with numbers, because every colleague has a different favourite query.

One surprise is worth saying early: **there may be no chat model in the main path at all.** An embedding model and a good ranking do most of the work.

We use the nine steps of the AI System Design Framework topic.

> [!NOTE]
> **Coming from mobile or backend:** you know the front half: debounce, cancel the old request, keep the scroll position, show a skeleton. You also know list endpoints with filters. New here is that "matches" becomes "how close", so there is always a result, also when there shouldn't be one.

## Step 1: Clarify and scope

| Question | Assumption here |
| --- | --- |
| How many products and languages? | 2 million, 3 languages |
| How many searches? | 5 million a day |
| How fresh must prices and stock be? | Seconds. New products: 5 minutes |
| Do sellers write the texts? | Yes, so quality varies |
| What does the business want? | More orders, fewer "no result" pages |
| Is there a log of past searches? | Yes, one year |

**Functional:** search with filters, similar products on the product page, "for you" on the home screen.

**Out of scope:** a shopping chat, ads, spelling suggestions while typing.

## Step 2: Quality target

A normal design stops at speed and uptime. An AI design also needs a **quality target**, because the system can be fast, green and wrong.

| Kind | Target |
| --- | --- |
| Speed | p95 under 300 ms on the server |
| Uptime | 99.9%, also when the embedding provider is down |
| Finding | recall@100 of at least 0.90 on the test set |
| Order | nDCG@10 clearly better than today's search |
| Hard limits | 0 results that break a filter |
| Cost | Under $0.0001 per search |

**Recall@100** asks: of all products that fit, how many are among the first 100 candidates? **nDCG@10** asks: are the best ones at the top of the first page? The Evaluating and Debugging RAG topic builds both in code.

p95 means that 95 of 100 requests are faster than this.

## Step 3: Estimates

Prices are from December 2026 for the embedding model ($0.02 per million tokens). The reranker price ($0.02 per million) and the small chat model ($0.10 in, $0.50 out) are also real examples from that month. Check them again before you use them.

```python
searches = 5_000_000                       # per day
print("average per second:", round(searches / 86_400))
print("peak per second:", round(searches / 86_400 * 5))      # 5 x the average

catalogue = 2_000_000 * 150                # products x tokens
print(f"embed everything once: ${catalogue / 1e6 * 0.02:.2f}")
print(f"embed all queries: ${searches * 8 / 1e6 * 0.02:.2f} a day")

rerank = 50 * 100                          # candidates x tokens
print(f"hosted reranker on all: ${searches * rerank / 1e6 * 0.02:.0f} a day")

per_call = 400 / 1e6 * 0.10 + 50 / 1e6 * 0.50
print(f"chat model on all queries: ${searches * per_call:.0f} a day")
print(f"chat model on 5% of them: ${searches * 0.05 * per_call:.0f} a day")

for name, size in {"vector(1536)": 4 * 1536 + 8, "halfvec(512)": 2 * 512 + 8}.items():
    print(f"{name}: {2_000_000 * size / 1e9:.1f} GB")
```

```text
average per second: 58
peak per second: 289
embed everything once: $6.00
embed all queries: $0.80 a day
hosted reranker on all: $500 a day
chat model on all queries: $325 a day
chat model on 5% of them: $16 a day
vector(1536): 12.3 GB
halfvec(512): 2.1 GB
```

What I conclude from this, out loud:

1. **Embedding is nearly free.** So I can re-embed the catalogue when I change the text or the model.
2. **A hosted reranker on every search is the biggest line.** It uses up the whole cost target alone, so it has to earn its place or run only where it helps.
3. **A chat model per search** costs the same order of money and, worse, adds hundreds of milliseconds. Only the difficult 5% should see one.
4. **Memory decides the hardware.** With 512 half-precision dimensions, the vectors fit easily into the RAM of one machine. The index comes on top.

## Step 4: Shape and architecture

```mermaid
flowchart TD
  A["App"] --> S["Search API"]
  S --> U["Understand the query"]
  U --> K["Keyword search"]
  U --> V["Vector search"]
  K --> R["Merge and rank"]
  V --> R
  R --> A
  A -->|events| L["Search log"]
```

And the slow side, which nobody waits for:

```mermaid
flowchart LR
  P["Product changed"] --> O["Outbox"]
  O --> W["Embedding worker"]
  W --> D["Vectors in Postgres"]
```

One search has five steps:

1. **Understand:** clean the text, find hard limits, make the query vector.
2. **Retrieve:** keyword and vector search run at the same time, each returns about 100 candidates.
3. **Merge** the two lists by rank.
4. **Rank** with more signals: popularity, price, stock.
5. **Log** what was shown.

This is the **funnel**. Two million products become 200 candidates with cheap methods, and only these see the more expensive steps.

### The time budget

| Step | Budget (p95) |
| --- | --- |
| Network and API | 40 ms |
| Query vector (cache hit 1 ms) | 90 ms |
| Both searches, in parallel | 80 ms |
| Rank and load product data | 50 ms |
| Reserve | 40 ms |

The query vector is the biggest part when it comes from a hosted API. People type the same things again and again, so a cache keyed by model name and cleaned query text helps a lot. If it isn't enough, a small open embedding model on your own server removes the network call.

## Step 5: API and data model

### API

```http
GET /v1/search?q=keep+drinks+cold+at+picnic&max_price=50&limit=24 HTTP/1.1
Accept-Language: en

{
  "search_id": "s_81f3",
  "applied": {"max_price": 50, "in_stock": true},
  "items": [{"product_id": 7, "title": "Cool box 24 l", "price_cents": 3990}],
  "next": "eyJwYWdlIjoyfQ"
}
```

Two details matter more than they look:

- **`applied`** shows the limits that the server used, also the ones it read from the text. The app shows them as chips that the user can remove. A wrong guess is then one tap away from being fixed.
- **`search_id`** comes back with every later event. Without it you can't connect a click or an order to the list that caused it.

| Endpoint | For |
| --- | --- |
| `GET /v1/products/{id}/similar` | "Similar items" on the product page |
| `GET /v1/home` | Personal suggestions |
| `POST /v1/events` | Seen, clicked, added to basket, ordered |

### Data model

The product row is the truth. The vector is a **copy made from it**, so it lives in its own table and remembers what it was made from.

```python
import hashlib, math, os, re
from datetime import datetime
from pgvector.sqlalchemy import VECTOR
from sqlalchemy import Computed, ForeignKey, Index, Integer, create_engine, func, select
from sqlalchemy.dialects.postgresql import ARRAY, JSONB, TSVECTOR, insert
from sqlalchemy.orm import DeclarativeBase, Mapped, mapped_column, sessionmaker

DIMS = 64                                  # 512 in production

class Base(DeclarativeBase):
    pass

class Product(Base):
    __tablename__ = "products"
    id: Mapped[int] = mapped_column(primary_key=True)
    title: Mapped[str]
    category: Mapped[str]
    description: Mapped[str]
    price_cents: Mapped[int]
    stock: Mapped[int]
    orders_30d: Mapped[int] = mapped_column(default=0)
    words: Mapped[str] = mapped_column(TSVECTOR, Computed(
        "to_tsvector('english', title || ' ' || description)", persisted=True))
    __table_args__ = (Index("ix_words", "words", postgresql_using="gin"),)
```

```python
class ProductVector(Base):
    __tablename__ = "product_vectors"
    product_id: Mapped[int] = mapped_column(
        ForeignKey("products.id", ondelete="CASCADE"), primary_key=True)
    model: Mapped[str] = mapped_column(primary_key=True)
    source_hash: Mapped[str]
    embedding: Mapped[list[float]] = mapped_column(VECTOR(DIMS))
    __table_args__ = (Index(
        "ix_embedding", "embedding", postgresql_using="hnsw",
        postgresql_ops={"embedding": "vector_cosine_ops"}),)

class SearchLog(Base):
    __tablename__ = "search_logs"
    id: Mapped[str] = mapped_column(primary_key=True)     # the search_id
    user_id: Mapped[int | None]           # set to NULL after a few weeks
    query: Mapped[str]
    applied: Mapped[dict] = mapped_column(JSONB)
    shown: Mapped[list[int]] = mapped_column(ARRAY(Integer))
    ranker: Mapped[str]
    created_at: Mapped[datetime] = mapped_column(server_default=func.now())

engine = create_engine(os.environ["DATABASE_URL_SYNC"])
Session = sessionmaker(engine)
Base.metadata.drop_all(engine)
Base.metadata.create_all(engine)
```

- `model` is part of the key, so an old and a new embedding can live side by side during a change.
- `source_hash` tells the worker if the text has really changed.
- `ranker` in the log says which version made the list. Without it, an A/B test can't be analysed.
- With one table for two models, each model needs its own partial index in production. The Vector Indexes topic covers those.

## Step 6: Deep dives

### Deep dive 1: keeping the index right

#### What text do you embed?

Not the whole row. Price and stock change every hour and have no meaning. A useful text has the title, the category path, the important attributes and the start of the description.

```python
def text_for(p: Product) -> str:
    return f"{p.title}\nCategory: {p.category}\n{p.description[:600]}"

def digest(text: str) -> str:
    return hashlib.sha256(text.encode()).hexdigest()

MEANING = {"cool": "cold", "ice": "cold", "chilled": "cold", "outdoors": "picnic",
           "garden": "picnic", "beverages": "drinks", "bottles": "drinks",
           "seat": "chair", "stool": "chair"}

def embed(text: str) -> list[float]:       # stand-in for a real model
    vec = [0.0] * DIMS
    for word in re.findall(r"[a-z]{3,}", text.lower()):
        word = MEANING.get(word, word)
        h = int(hashlib.sha256(word.encode()).hexdigest(), 16)
        vec[h % DIMS] += 1.0 if h >> 200 & 1 else -1.0
    norm = math.sqrt(sum(x * x for x in vec)) or 1.0
    return [x / norm for x in vec]
```

The small `MEANING` table plays the role of a real model here, so the example runs without a key. A real model has learned such relations from huge amounts of text.

#### Update only what changed

A price update must not pay for a new embedding. The worker compares the hash first:

```python
MODEL = "toy-v1"

def index_product(session, product_id: int) -> str:
    p = session.get(Product, product_id)
    if p is None:
        return "gone"
    text, key = text_for(p), (product_id, MODEL)
    old = session.get(ProductVector, key)
    if old and old.source_hash == digest(text):
        return "unchanged"
    row = {"source_hash": digest(text), "embedding": embed(text)}
    session.execute(
        insert(ProductVector)
        .values(product_id=product_id, model=MODEL, **row)
        .on_conflict_do_update(index_elements=["product_id", "model"], set_=row))
    return "embedded"

CATALOGUE = [
    (1, "Cool box 24 l", "outdoor", "Keeps beverages chilled outdoors", 3990, 12, 40),
    (2, "Cool box 40 l pro", "outdoor", "Chilled beverages for days", 14900, 5, 90),
    (3, "Folding chair", "outdoor", "Light seat for the garden", 2490, 30, 70),
    (4, "Bar stool", "kitchen", "Tall seat, steel legs", 5900, 8, 20),
    (5, "Ice cube tray", "kitchen", "Makes ice for drinks", 690, 0, 55),
    (6, "Lamp BX-4410", "lighting", "Warm light for the desk", 3200, 9, 10)]
```

```python
COLUMNS = ("id", "title", "category", "description", "price_cents", "stock",
           "orders_30d")
with Session.begin() as session:
    session.add_all(Product(**dict(zip(COLUMNS, row))) for row in CATALOGUE)
with Session.begin() as session:
    print([index_product(session, i) for i in range(1, 7)])
    session.get(Product, 1).price_cents = 3590          # price change
    session.get(Product, 3).title = "Folding camping chair"
    session.flush()
    print([index_product(session, i) for i in (1, 3)])
```

```text
['embedded', 'embedded', 'embedded', 'embedded', 'embedded', 'embedded']
['unchanged', 'embedded']
```

The job gets only a product id and reads the current row. Jobs can still overlap or get lost, so a nightly job compares hashes and repairs every vector that doesn't match its product.

#### Price and stock stay in the main table

If you copy price and stock into a separate search engine, you get a second truth. Then a sold-out product still appears for some minutes. With pgvector (vectors inside Postgres), the filter reads the live row. That is a strong reason to start there. The Choosing a Vector Database topic covers when to move.

### Deep dive 2: from words to candidates

#### Hard limits are filters

"Under 50 euros" in an embedding is only a flavour. The nearest products may cost 60 or 600. So limits leave the text and become a `WHERE` condition.

```python
from dataclasses import dataclass

@dataclass(frozen=True)
class Plan:
    text: str
    max_cents: int | None = None

LIMIT = re.compile(r"\b(?:under|below|max)\s*€?\s*(\d+(?:[.,]\d{3})*)(?:[.,](\d\d))?"
                   r"(?![\d.,]*\d|\s*(?:mm|cm|m|kg|g|l)\b)\s*(?:euros?\b|eur\b|€)?",
                   re.I)

def understand(q: str) -> Plan:
    q = " ".join(q.split())[:200]
    if m := LIMIT.search(q):
        rest = " ".join((q[:m.start()] + q[m.end():]).split())
        whole = int(re.sub(r"[.,]", "", m[1]))              # 1,500 is 1500
        return Plan(rest, whole * 100 + int(m[2] or 0))
    return Plan(q)

print(understand("cold drinks picnic under 50 euros"))
print(understand("sofa under 1,499.50"))
print(understand("shelf under 90 cm"))
```

```text
Plan(text='cold drinks picnic', max_cents=5000)
Plan(text='sofa', max_cents=149950)
Plan(text='shelf under 90 cm', max_cents=None)
```

The last example shows why such rules need tests: 90 cm is a size, not a price. And if only a limit remains ("under 20 euros"), show bestsellers below that price instead of searching for an empty text.

Rules cover the common patterns for free. Long and unclear queries ("gift for my dad who likes fishing, not too expensive") can go to a small model with a schema. It runs only for that small part, **beside** the normal search and not before it:

```python
from typing import Literal
from openai import OpenAI
from pydantic import BaseModel, Field

class Understood(BaseModel):
    search_text: str = Field(description="Product words only, no limits, no greeting")
    max_price: int | None = Field(description="Only if the user states a number")
    category: Literal["outdoor", "kitchen", "lighting", "unknown"]

client = OpenAI(timeout=0.8, max_retries=0)
result = client.responses.parse(
    model="gpt-6-luna",
    reasoning={"effort": "none"},
    instructions="Turn a shop search into fields. Never invent a limit.",
    input="gift for my dad who likes fishing, max 40",
    text_format=Understood,
).output_parsed
print(result)
```

The plain results appear at once, within the normal 300 ms. If the model answers in time, the app updates the list and shows the limits as chips. If it times out, nothing happens. So the user never waits for the clever part. With Claude the same call is `messages.parse(output_format=...)`, with Gemini a `response_format` schema.

#### Two searches, merged by rank

Vector search finds meaning, keyword search finds codes and names. Both apply the same filters. **RRF** (reciprocal rank fusion) merges the lists: each product gets `1 / (60 + rank)` from each list. The Keyword and Hybrid Search topic explains it fully.

```python
def candidates(session, plan: Plan, limit: int = 100) -> dict[int, float]:
    rules = [Product.stock > 0]
    if plan.max_cents is not None:
        rules.append(Product.price_cents <= plan.max_cents)
    distance = ProductVector.embedding.cosine_distance(embed(plan.text))
    near = select(Product.id, distance).join(ProductVector).where(
        ProductVector.model == MODEL, *rules).order_by(distance).limit(limit)
    query = func.websearch_to_tsquery("english", plan.text)
    exact = select(Product.id).where(
        Product.words.op("@@")(query), *rules
    ).order_by(func.ts_rank(Product.words, query).desc()).limit(limit)
    by_meaning = [pid for pid, d in session.execute(near) if d < 0.8]
    scores: dict[int, float] = {}
    for ids in (by_meaning, session.scalars(exact)):
        for rank, pid in enumerate(ids, start=1):
            scores[pid] = scores.get(pid, 0) + 1 / (60 + rank)
    return scores

with Session() as session:
    for q in ("cold drinks picnic", "cold drinks picnic under 50 euros", "BX-4410"):
        found = candidates(session, understand(q))
        print(q, "->", sorted(found, key=found.get, reverse=True))
```

```text
cold drinks picnic -> [1, 2]
cold drinks picnic under 50 euros -> [1]
BX-4410 -> [6]
```

No product contains the word "picnic", but the cool boxes come first. The ice tray is missing because it's out of stock. With the limit, the expensive box disappears completely. The code finds the lamp through the keyword half.

The `0.8` limit on the distance removes far products, so nonsense queries can return nothing. Take the number from your own data: it's different for each model. The check runs after the `LIMIT` on purpose. Inside `WHERE`, it can make an index scan in pgvector 1.0 go on much longer than needed.

> [!WARNING]
> **Strict filters and an approximate index don't mix by themselves.** An HNSW index (a graph that finds *almost* all nearest neighbours quickly) finds its neighbours first and filters afterwards. If 1% of the products pass the filter, few or none remain. pgvector 0.8 added iterative scans that keep looking, and 1.0 switches them on by default. For a very narrow filter, exact search over the few matching rows is both simpler and better.

### Deep dive 3: ranking and variety

#### More than similarity

Similarity says "fits the words". The shop also cares whether people buy it. So the final score mixes both, and the mix is small on purpose:

```python
def rank(session, scores: dict[int, float], boost: float = 0.15) -> list[Product]:
    rows = session.scalars(select(Product).where(Product.id.in_(scores))).all()
    top_sales = max((p.orders_30d for p in rows), default=0) or 1
    def score(p: Product) -> float:
        popular = math.log1p(p.orders_30d) / math.log1p(top_sales)
        return scores[p.id] * (1 + boost * popular)
    return sorted(rows, key=score, reverse=True)

with Session() as session:
    found = candidates(session, understand("cold drinks picnic"))
    for p in rank(session, found):
        print(p.title, p.price_cents)
```

```text
Cool box 40 l pro 14900
Cool box 24 l 3590
```

Relevance is multiplied, not added. A bestseller that doesn't fit stays at the bottom.

Later, a **learned ranker** replaces the hand-made formula. It is a small classic model, often boosted trees, trained on past searches: which product did people buy for this query? It runs in a few milliseconds. It isn't a language model, and saying so in the interview shows good judgement.

Clicks are a biased teacher, though. People click what is on top, because it's on top. This is **position bias**. Give a small share of traffic a slightly shuffled order, or weight clicks by position, or the ranker only learns to repeat itself.

#### Variety

Ten sizes of the same cool box are correct and useless. **MMR** (maximal marginal relevance) picks step by step: the next item should fit the query *and* differ from what was already picked.

```python
def mmr(items: dict[str, tuple[float, list[float]]], k: int, mix: float = 0.7):
    dot = lambda a, b: sum(x * y for x, y in zip(a, b))
    picked: list[str] = []
    while len(picked) < min(k, len(items)):
        def value(name: str) -> float:
            fit, vec = items[name]
            repeat = max((dot(vec, items[p][1]) for p in picked), default=0.0)
            return mix * fit - (1 - mix) * repeat
        picked.append(max((n for n in items if n not in picked), key=value))
    return picked

items = {"cool box 24 l": (0.95, embed("cool box chilled")),
         "cool box 25 l": (0.94, embed("cool box chilled")),
         "cool bag": (0.85, embed("cool bag soft")),
         "ice packs": (0.80, embed("ice packs reusable"))}
print(mmr(items, 3, mix=1.0))
print(mmr(items, 3))
```

```text
['cool box 24 l', 'cool box 25 l', 'cool bag']
['cool box 24 l', 'cool bag', 'ice packs']
```

With `mix=1.0` only relevance counts, and the first two are twins. Grouping variants of one product in the data model is even better where you have that information. MMR is for the rest.

### Deep dive 4: recommendations from the same vectors

Three places, three methods, from simple to personal:

| Place | Method | Weak spot |
| --- | --- | --- |
| Product page, "similar" | Nearest vectors to this product | Shows what they already have |
| Basket, "goes with it" | Bought together in past orders | New products have no orders |
| Home, "for you" | Vector from the last items viewed | New users have no history |

"Similar" and "goes with it" are different questions. Someone with a drill in the basket needs drill bits, not a second drill. Embeddings answer the first question. Only order data answers the second one.

For "for you", average the vectors of the last viewed products, newer ones with more weight, and search near that point:

```python
def taste(session, viewed: list[int], half_life: float = 3.0) -> list[float]:
    rows = session.scalars(select(ProductVector).where(
        ProductVector.product_id.in_(viewed), ProductVector.model == MODEL))
    vectors = {r.product_id: list(r.embedding) for r in rows}
    total = [0.0] * DIMS
    for age, pid in enumerate(reversed(viewed)):        # newest first
        weight = 0.5 ** (age / half_life)
        for i, x in enumerate(vectors.get(pid, [])):
            total[i] += weight * x
    return total

def for_you(session, viewed: list[int], k: int = 2) -> list[str]:
    point = taste(session, viewed)
    if not any(point):                                   # cold start
        stmt = select(Product.title).where(Product.stock > 0).order_by(
            Product.orders_30d.desc())
    else:
        distance = ProductVector.embedding.cosine_distance(point)
        stmt = select(Product.title).join(ProductVector).where(
            Product.stock > 0, Product.id.not_in(viewed)).order_by(distance)
    return list(session.scalars(stmt.limit(k)))

with Session() as session:
    print(for_you(session, viewed=[4]))
    print(for_you(session, viewed=[]))
```

```text
['Folding camping chair', 'Cool box 40 l pro']
['Cool box 40 l pro', 'Folding camping chair']
```

Someone who looked at a bar stool sees the chair first. A new user sees bestsellers. That is the answer to the **cold start** problem: with no history, popular in the region is a decent guess.

An average has a known weakness. A person who looks at lamps *and* fishing gear gets a point between the two, where nothing useful lives. The fix is several small groups per person instead of one average.

Compute the lists for the home screen in the background and store them for some hours. Remove bought and sold-out items when you read the list, not when you write it.

## Step 7: Evals

### Before the release

1. **Test set.** Take 500 real queries from the log: 200 very common, 200 rare, 100 that returned nothing. Group them: codes, brands, meaning, with limits, other languages.
2. **Labels.** For each query, collect the top 20 of *all* versions you compare and give each product a grade: 2 fits, 1 related, 0 wrong. A model can make the first labels if you checked its agreement with people on a few hundred of them.
3. **Compare per group.** An average can rise while product codes get worse.
4. **Hard checks in code:** no result breaks a filter, and exact codes are at position 1.

### After the release

Offline numbers choose the candidates. Real users decide. The main metric is orders per search session, with **guardrail metrics** beside it: speed, returns, zero-result rate.

A/B tests need more traffic than people think:

```python
base = 0.030                                 # 3% of searchers buy
for lift in (0.01, 0.03, 0.10):              # relative change to detect
    delta = base * lift
    users = 16 * base * (1 - base) / delta ** 2   # rule of thumb, 80% power
    print(f"+{lift:.0%}: {users:,.0f} users per group")
```

```text
+1%: 5,173,333 users per group
+3%: 574,815 users per group
+10%: 51,733 users per group
```

A 1% improvement needs millions of users per group. So test big changes first. For small ranking changes, use **interleaving**: mix the results of both versions in one list and count whose products get chosen. Each person compares both versions, so it needs far fewer users.

## Step 8: Failures, safety and privacy

| Failure | Fallback |
| --- | --- |
| Embedding provider slow or down | Keyword search alone, plus cached query vectors |
| Vector index being rebuilt | Old index stays until the new one is ready |
| Worker behind | New products found by keyword, vectors follow |
| Ranker fails | Order from the merge step |
| Whole search down | Cached bestsellers per category |

Because each step has an answer without the next one, search gets *worse* during an outage but doesn't stop. Mark such answers in the log (`ranker = "fallback-keyword"`). Otherwise a two-hour outage looks like a mysterious bad day in the statistics.

> [!SENIOR]
> A semantic search never says "I found nothing" by itself. There's always a nearest product. For "spare part for a 1987 washing machine" the honest page is "We don't have this" with a few related items, clearly separated. Test this with queries for things you don't sell.

### Safety and privacy

- **Sellers game the text.** If a description lists every popular word, the product appears everywhere. Embed limited fields, cap their length, and watch products that appear for very many different queries with few clicks.
- **Seller text is untrusted.** If a model reads descriptions, for example to extract attributes, it gets no tools and a strict schema. A sentence in a product text must not change anything except that product.
- **Search history is personal data.** Queries can reveal health, religion or money problems. Keep raw queries with a user id for a short time only, then remove the id.
- **Sensitive categories** stay out of personal suggestions. Nobody wants last week's searches about an illness, or the surprise gift, on the shared family tablet.
- Delete a user: remove the search log, the stored lists and the event rows. The product vectors hold nothing about people.

## Step 9: Operate, roll out, wrap up

**Watch per version:** p50 and p95 per step, zero-result rate, share of searches with a click in the first five, share of fallbacks, age of the oldest product without a vector, and embedding cache hit rate.

**Read** 50 random searches from each week. Sort them by "typed again within 30 seconds". A reformulated query is a free complaint.

**Rollout in four steps:**

1. **Zero-result pages first.** Show semantic results only where today's search finds nothing. It can't get worse, and you learn from real queries.
2. **Shadow mode.** Run the new search next to the old one for some traffic, compare, show nothing.
3. **A/B test** with 5%, then 50%.
4. **Recommendations** last, because they need the events from the first steps.

## Pitfalls and interview traps

> [!TRAP]
> **Vectors only.** Demo queries look wonderful, then a customer types an article number. Keep keyword search. In many shops, short and exact queries are a large part of the traffic.

> [!TRAP]
> **A chat model in the main path.** It adds cost and delay to five million searches a day so that a small share gets better. Send it only the queries that need it.

> [!TRAP]
> **Embedding price and stock.** The numbers are out of date after an hour, and a vector can't compare numbers anyway. Meaning goes into the vector, facts go into columns.

> [!TRAP]
> **"I tried ten queries, and it's better."** You chose them. Use the real log, with groups and labels, before you say better.

## Interview questions

### Q1. Why isn't keyword search enough for a shop?

Because people describe a need, and the shop describes a product. "Something to keep drinks cold" and "cool box 24 l" share no useful word, so keyword search returns nothing.

Embeddings put both texts close together, so they find the box. But I'd keep keyword search next to it. It is better for codes, brand names and very specific words, where a vector gives something "similar" that is simply wrong.

So my design is hybrid: both searches run in parallel with the same filters and are merged by rank. Before I build it, I'd look in the search log to see how many queries return nothing today. That number is the business case.

### Q2. Where would you use a language model in this system, and where not?

Not in the main path. Five million searches a day with a 300 ms limit is no place for a chat model, and the embedding model already handles meaning.

I'd use one in three places. For the small share of long, unclear queries, a small model turns the text into fields. It runs beside the plain search with a short timeout, so nobody waits for it. In the background, a model can clean the catalogue: extract colour, size and material from bad seller texts, checked against a schema. And for evals, it can label query and product pairs after I've compared it with human labels.

The rule is simple: background work and rare cases, yes. Every keystroke, no.

### Q3. How do you handle "red curtains under 50, 140 cm wide"?

I split it. "Red curtains" is meaning and goes into the search text. The price and the width are facts, so they become filters in SQL.

Simple patterns come from rules, which are fast and testable. For free wording, a small model fills a schema. The important instruction is not to invent a limit.

The colour is an interesting case. If my catalogue has a clean colour field, it's a filter. If the field is missing for half the products, a hard filter hides good results, so I'd use it as a boost.

The app shows the limits it understood as chips. So the user can remove a wrong one, and the removals tell me how often I guess badly.

### Q4. What is wrong with this query?

```python
stmt = (
    select(Product)
    .join(ProductVector)
    .order_by((1 - ProductVector.embedding.cosine_distance(q)).desc())
    .limit(200)
)
items = [p for p in session.scalars(stmt) if p.price_cents <= limit and p.stock]
```

There are three problems. First, it sorts by similarity, descending. The vector index only works for ordering by the distance itself, ascending. So Postgres reads all two million vectors for each search.

Second, the filters run in Python after the limit. If only 1% of the products are cheap enough, about two of the 200 survive. The user sees two results although hundreds exist.

Third, it doesn't filter on the embedding model. During a model change, it compares vectors from two different maps.

I'd order by the distance, put price and stock into `WHERE`, add the model name, and test with a narrow filter that enough rows come back.

### Q5. pgvector or a dedicated search engine?

I'd start with Postgres. Two million vectors with 512 dimensions are around 2 GB in half precision, which is comfortable. And price, stock and vector are in one place, so a filter always sees the live value. There is no second system to keep in sync.

Signs that I'd move are: search load hurts the order database even with read replicas, I need strong language analysis and fast counts per filter ("facets") for hundreds of attributes, or the vectors no longer fit in memory.

If the company already runs Elasticsearch or OpenSearch for search, the answer flips. Both store vectors, so I'd add them there and not introduce something new.

### Q6. The embedding provider is down for an hour. What happens?

Search continues. Query vectors for common queries are in the cache, so a big part of the traffic doesn't notice. For the rest, a short timeout fires, a circuit breaker opens, and those searches use keywords only. Results are weaker for descriptive queries but fine for names and codes.

Product updates wait in the queue. New products are still found by keyword.

I log each fallback, alert on its share, and mark the rows so nobody uses that hour for an A/B test.

What I would *not* do is switch to another embedding model on the fly. Its vectors live in a different space, so they can't be compared with my stored ones. If this risk matters, I'd host a small open model myself.

### Q7. How do you change the embedding model without downtime?

With two versions next to each other. The key contains the model name, so I can fill the new vectors in the background while the old ones serve traffic. For two million products that costs a few dollars and some hours, mostly limited by the provider's rate limit.

New and changed products are written with both models from the start of the migration. Then I build the index for the new vectors, run the test set on both versions, and compare per query group.

If it's better, a flag sends 5% of the traffic to the new one. Query and product vectors must always switch together. After two quiet weeks I delete the old rows.

The distance threshold must be measured again too, because every model has its own scale. People forget that one.

### Q8. Search quality complaints come from the marketing team. How do you react?

I ask for examples and thank them, because they know the products. Each example goes into a list with the query, what they saw and what they expected.

Then I look for groups. If eight of ten complaints are about brand names, it's one problem and not ten. I check how often such queries occur in the log. A strange result for a query that three people per month type isn't urgent.

I fix the group, run the whole test set, and check that nothing else got worse. The examples become permanent test cases.

What I avoid is a hand-made rule per complaint. A few pinned results for campaigns are fine. Three hundred of them are a second search engine that nobody understands.

### Q9. How do you measure recommendations?

Offline I hide the last item each user bought and check whether it appears in the top 20 suggestions made from the earlier history. It's cheap and good for comparing versions.

It has a trap: the user could only buy what the old system showed them. So offline numbers favour the system that made the data. The real answer comes from an A/B test on orders per user, not on clicks. Clicks reward curious pictures.

I also watch variety: how many different products are shown per week, and how much a single one dominates. A system that shows bestsellers to everybody can look good on clicks and still teach users to ignore that area.

### Q10. A new seller adds 200,000 products on Monday. What breaks?

First the embedding queue. At 150 tokens each it's 30 million tokens, so the cost is under a dollar. The rate limit is the real limit. I'd use a separate low-priority queue, so that normal product changes aren't stuck behind the import, and send texts in batches.

Second, the HNSW index. Many inserts are slower than inserts without an index and can press on memory. I'd write in small groups and watch query latency.

Third, quality. If all texts look alike, these products can fill whole result pages. So I limit how many items of one seller appear on the first page, and I check a sample before they go live.

They have no sales history either, so the popularity boost must not bury them forever. A small bonus for new items helps.

### Q11. The product owner wants a chat instead of the search box. Your view?

I'd ask which problem it solves. Search is fast, silent and easy to scan. A chat makes the user write more and read more to reach the same list.

There are cases where a dialogue helps: "I need everything for a small balcony, 200 euros in total". That needs questions and a combination of products. So I'd add it as an extra entry, built *on top of* the same search as a tool, with prices and stock always taken from the database and never from the model.

I'd measure completed orders and cost per order for both paths. And I'd first fix the zero-result pages, because that helps everybody next month and not only the people who like chatting.

### Q12. Which part would you build in the first two weeks?

The smallest thing that proves the value: semantic results on zero-result pages.

Week one: embed the catalogue with a small model, store it with pgvector, and collect 300 queries that found nothing. I look at the results by hand with someone who knows the products. That shows quickly if the seller texts are good enough.

Week two: put it behind a flag on zero-result pages, with price and stock as filters, event logging with a search id, and keyword search untouched.

I'd leave out the reranker, personalisation and the query model. Each of them needs data that this first step produces. Then I can say "18% of these pages now lead to a click", or whatever the number is, and the next step has a budget.

## Recap

- Semantic search matches meaning, keyword search matches codes and names. A shop needs both, merged by rank.
- Limits such as price, size and stock are filters in SQL, never part of the embedding.
- Work as a funnel: millions, then hundreds of cheap candidates, then a careful ranking.
- Embeddings cost almost nothing. A reranker or chat model on every search is the expensive part.
- The vector is a copy: store the model name and a source hash, and update it only when the text changes.
- "Similar" comes from vectors, "goes with it" from orders, and new users get bestsellers.
- Measure with labelled real queries per group, then with an A/B test on orders.
- Each step has a fallback, so an outage makes search worse but not empty.
- Start with zero-result pages: low risk, visible gain, and it produces the data for the next steps.
