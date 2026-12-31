---
title: Build the Building Blocks
summary: "Ten small pieces behind every AI feature, built by hand and tested: sampling, vector search, BPE, chunking, BM25, rank fusion, attention, trimming, nDCG and a bootstrap interval."
level: advanced
tags: [ai, live-coding, numpy, retrieval, evals, interview-practice]
checked: 2026-12-23
---

## Overview

You can drive a car for years without knowing how the brakes work. But when they make a strange noise, you want someone who does. AI interviews look for that person. "You used a vector search. Write one." "You report nDCG. How is it calculated?"

The pieces are small. Each one fits in 10 to 30 lines, and none needs a model or a key. They appear in the coding round, and as a short test inside a design round: "Show me what happens inside that box."

This page has ten of them. The ideas are explained in the earlier topics, named at each problem. Here you build a version with **one extra requirement**, because interviewers like to change the task after the first version works.

| Problem | What it trains | Time |
| --- | --- | --- |
| 1. Pick the next token | Softmax, random choice | 15 min |
| 2. Nearest vectors | Cosine, top-k, filters | 15 min |
| 3. A BPE tokeniser | Loops over pairs, ranks | 30 min |
| 4. A chunker with positions | Windows, no lost text | 20 min |
| 5. BM25 with an index | Dictionaries, one formula | 30 min |
| 6. Merge ranked lists | Ranks instead of scores | 10 min |
| 7. Attention for a batch | Shapes and masks | 25 min |
| 8. Trim a chat | Rules that must hold | 20 min |
| 9. nDCG | A metric, honest edge cases | 15 min |
| 10. Bootstrap interval | Uncertainty | 20 min |

## How to run this round

```mermaid
flowchart TD
  A["Say what the piece is for"] --> B["Write one example call"]
  B --> C["Plain Python version"]
  C --> D["Check with a case you can do by hand"]
  D --> E["Add numpy or the new rule"]
  E --> F["Say what you would use in production"]
```

1. **Purpose first.** One sentence: "BM25 scores how well a document fits the words of a query." It shows that you know why you build it.
2. **A tiny example.** Three documents, four numbers. Work out the result on paper before you run the code.
3. **Plain Python, then numpy.** Loops are easier to get right. Offer the fast version when the slow one works, and use the slow one to test it.
4. **Edge cases:** empty input, a zero vector, ties, one item, more results asked for than exist.
5. **The production sentence.** "In a project I'd use Postgres for this."

### Four tricks that come back

| Trick | Where |
| --- | --- |
| Subtract the largest score before `exp` | Softmax, attention |
| Set forbidden scores to minus infinity, then softmax | Masks, top-k |
| Divide vectors by their length once, then only multiply | Cosine search |
| Pass the random generator in, with a seed | Sampling, bootstrap |

> [!NOTE]
> **Coming from mobile or backend:** the last trick is the injected clock you know from testing timers. A function that takes `rng` as a parameter gives the same result in every test run.

## Pitfalls and interview traps

> [!TRAP]
> **`exp` of a large number.** `math.exp(1000)` raises `OverflowError`, and numpy returns `inf` and then `nan`. Subtract the maximum first. The probabilities stay the same.

> [!TRAP]
> **Sorting in the wrong direction.** `np.argsort` puts the smallest first. For similarity you want the largest, for distance the smallest. Always look at one result by eye: the best hit for a text is the text itself.

> [!TRAP]
> **Softmax over the wrong axis.** In attention, each **row** must sum to 1. With `axis=0` the shapes still fit, no error appears, and the result is nonsense. Check `weights.sum(axis=-1)`.

> [!TRAP]
> **Testing a random function with one draw.** One result proves nothing. Fix the seed, draw many times and compare shares, or test the probabilities before the draw.

> [!SENIOR]
> Test a property, not only an example. "Changing a later token doesn't change an earlier output." "Every chunk is an exact slice of the source." "The perfect order scores 1." Such checks need no magic numbers, and they catch the errors that an example misses.

## Interview questions

### Q1. Why would a company ask you to write something that a library does?

It's a check of understanding with little room to hide. If I can write cosine search, then I also know why vectors are normalised, why a wrong operator returns nonsense and why the cost grows with the number of rows. These are the things I need when a search is slow or gives strange results.

I say early that I wouldn't ship my version: "In production this is pgvector or `scikit-learn`." Then I build the simple version and explain each line. If I forget part of a formula, I say what each term must do and rebuild it from there. The interviewer usually helps with a constant. They don't help someone who can't say what the number means.

### Q2. Why do you subtract the maximum in softmax?

Softmax calculates `exp(score)` for each option and divides by the sum. The exponential grows extremely fast: a score of 1,000 is too large for a 64-bit float. Python then raises an error, and numpy gives `inf`, and `inf / inf` is `nan`.

If I subtract the same number from all scores, the result doesn't change, because the common factor cancels in the division. With the maximum subtracted, the largest exponent is 0, so nothing can overflow. Very low scores may become 0, and that is fine.

It is one line, and it's the most common follow-up question on this task. The same trick is inside every attention implementation.

### Q3. How do you test code that contains randomness?

I split it. The part that calculates probabilities is deterministic, so I test it with exact numbers. The draw itself is one small line.

For the draw I pass in a random generator with a fixed seed. Then a test always sees the same sequence. I also make a rough check over many draws: with 10,000 samples, an option with probability 0.7 should appear about 70% of the time, within one or two points.

What I avoid is a test that sometimes fails. People learn to ignore it, and then it protects nothing. The same idea helps with models: I make everything around the model deterministic, and measure the model itself with an eval, not with an assert.

### Q4. When is a simple loop over all vectors good enough?

More often than people think. Comparing a query with 10,000 vectors in numpy is one matrix multiplication and takes a few milliseconds or less. An exact search is also always right, while an index such as HNSW sometimes misses a neighbour.

So I start exact. I move to an index when I measure that the search is a relevant part of the waiting time, typically from some tens of thousands of rows, depending on dimensions and load. Often a filter solves it first: if each customer has 2,000 documents, I search only those.

The cost is linear: twice the rows, twice the time. That makes the limit easy to predict.

### Q5. What is wrong with this search?

```python
def search(query, vectors, texts, k=3):
    scores = vectors @ query
    best = np.argsort(scores)[:k]
    return [texts[i] for i in best]
```

`argsort` sorts from small to large, so this returns the three **worst** matches. It needs `np.argsort(-scores)[:k]`.

There is a second, hidden problem. The dot product only equals cosine similarity when all vectors have length 1. Otherwise long vectors win because they are long. Many embedding APIs return normalised vectors, but not all, and not after you shorten them. I'd normalise once when I store them, and check it in a test.

The dangerous part is that nothing crashes. A model then writes a fluent answer from the wrong texts. A test with a known best match finds both faults.

### Q6. How do you know that your metric or ranking code is right?

Three checks, cheapest first.

1. **A case by hand.** Three documents, calculated on paper. It must be small enough that I trust the paper.
2. **Properties.** A perfect ranking gives nDCG 1. Swapping two results in the wrong direction lowers it. A document without any query word gets a BM25 score of 0.
3. **A second implementation.** I compare with a library, or with a slow and obvious version on random small inputs.

This matters more than it seems. A bug in a feature breaks one feature. A bug in a metric sends the team in the wrong direction for weeks, because every decision uses that number.

### Q7. Your version works for 1,000 documents. Now there are 5 million. What changes?

I go piece by piece. **Memory:** 5 million vectors with 1,536 numbers of 4 bytes are about 31 GB, before any index. So shorter vectors or half precision become interesting. **Search:** an exact scan is too slow, so I need an approximate index and I must measure its recall. **Keyword search:** the inverted index stays, but on disk and in a real engine.

**Building** changes most. Embedding everything takes hours and money, so I need a queue, resumable batches and a stored model version. And updates arrive while I build.

The formulas don't change at all. That's a good sign for the interview version: the logic is the same, and the storage around it is different.

### Q8. You have forgotten the formula. What do you do?

I say so, and I rebuild it from what it must do. For BM25: "A rare word should count more, so I need a weight that falls with the number of documents containing it. The tenth mention of a word shouldn't count ten times, so the count must level off. Long documents contain more words by chance, so I correct for length."

With these three sentences I can write something close, and I ask for the exact constants: "I remember 1.5 and 0.75 as common values."

Interviewers normally accept that. The formula is on the internet. Knowing which part to change when long documents win too often isn't.

## Problem solving

### Problem 1: Pick the next token

You get the scores (logits) of the possible next tokens as a dictionary. Write `next_token(scores, temperature, top_p, rng)`. Temperature 0 returns the best token. `top_p` keeps the smallest group of best tokens whose probabilities reach `p`. No numpy. (Idea: the What a Language Model Does topic.)

#### Solution

**Idea.** Three steps, three functions: scores to probabilities, cut the tail, draw. To draw, take a random number between 0 and 1 and walk along the probabilities until their sum passes it.

```python
import math
import random


def softmax(scores: dict[str, float], temperature: float = 1.0) -> dict[str, float]:
    top = max(scores.values())                 # avoids overflow in exp
    powers = {t: math.exp((s - top) / temperature) for t, s in scores.items()}
    total = sum(powers.values())
    return {t: p / total for t, p in powers.items()}


def keep_top_p(probs: dict[str, float], p: float) -> dict[str, float]:
    kept, reached = {}, 0.0
    for token, prob in sorted(probs.items(), key=lambda x: -x[1]):
        kept[token] = prob
        reached += prob
        if reached >= p:
            break
    return {t: q / reached for t, q in kept.items()}


def next_token(scores, temperature=1.0, top_p=1.0, rng=random) -> str:
    if temperature < 0 or not 0 < top_p <= 1:
        raise ValueError("temperature >= 0 and 0 < top_p <= 1")
    if temperature == 0:
        return max(scores, key=scores.get)
    probs = keep_top_p(softmax(scores, temperature), top_p)
    point, reached = rng.random(), 0.0
    for token, prob in probs.items():
        reached += prob
        if point < reached:
            return token
    return token                               # rounding: the sum was 0.9999...
```

```python
from collections import Counter

scores = {"tomorrow": 1002.0, "today": 1001.0, "soon": 1000.0, "purple": 990.0}
print({t: round(p, 3) for t, p in softmax(scores).items()})
# -> {'tomorrow': 0.665, 'today': 0.245, 'soon': 0.09, 'purple': 0.0}

rng = random.Random(4)
draws = Counter(next_token(scores, top_p=0.9, rng=rng) for _ in range(10_000))
print(sorted(draws))                                      # -> ['today', 'tomorrow']
assert abs(draws["tomorrow"] / 10_000 - 0.73) < 0.02
assert next_token(scores, temperature=0) == "tomorrow"
```

**What to say.** The scores are around 1,000 on purpose: without the subtraction, `exp` fails. The last line of the function matters too. Floating point sums can end at 0.9999999, and then the loop finishes without a result once in a very long time.

**Follow-up: why not `random.choices`?** In a project, yes. It does the same walk.

**Follow-up: can you control this in current APIs?** Often not. Many large models reject or ignore temperature today and offer an effort level instead.

### Problem 2: Nearest vectors with a filter

Write `search(query, k, owner)` over documents that have a vector and an owner. Return the `k` most similar documents **of that owner** with their cosine similarity. Then make it fast. (Idea: the Embeddings Explained topic.)

#### Solution

**Idea.** Cosine similarity is the dot product divided by both lengths. A heap keeps the best `k` without sorting everything.

```python
import heapq
import math


def cosine(a: list[float], b: list[float]) -> float:
    dot = sum(x * y for x, y in zip(a, b, strict=True))
    size = math.hypot(*a) * math.hypot(*b)
    return dot / size if size else 0.0         # a zero vector matches nothing


def search_slow(docs, query, k, owner):
    allowed = (d for d in docs if d["owner"] == owner)
    scored = ((cosine(d["vector"], query), d["id"]) for d in allowed)
    return heapq.nlargest(k, scored)
```

The fast version normalises once when it is built. After that a search is one matrix multiplication.

```python
import numpy as np


class VectorIndex:
    def __init__(self, docs):
        self.ids = np.array([d["id"] for d in docs])
        self.owners = np.array([d["owner"] for d in docs])
        m = np.array([d["vector"] for d in docs], dtype=np.float32)
        lengths = np.linalg.norm(m, axis=1, keepdims=True)
        self.matrix = m / np.where(lengths == 0, 1, lengths)

    def search(self, query, k, owner):
        rows = np.flatnonzero(self.owners == owner)     # filter first
        q = np.asarray(query, dtype=np.float32)
        scores = self.matrix[rows] @ (q / (np.linalg.norm(q) or 1))
        k = min(k, len(rows))
        if k == 0:
            return []
        best = np.argpartition(-scores, k - 1)[:k]      # the best k, unsorted
        best = best[np.argsort(-scores[best])]          # now sorted
        return [(float(scores[i]), int(self.ids[rows[i]])) for i in best]
```

```python
rng = np.random.default_rng(0)
docs = [{"id": i, "owner": ("north", "south")[i % 2],
         "vector": rng.normal(size=32).tolist()} for i in range(2_000)]
index = VectorIndex(docs)
query = docs[8]["vector"]

fast = index.search(query, 5, "north")
slow = search_slow(docs, query, 5, "north")
print([i for _, i in fast] == [i for _, i in slow])      # -> True
print(fast[0][1], round(fast[0][0], 3))                  # -> 8 1.0
assert all(i % 2 == 0 for _, i in fast)
assert index.search(query, 5, "west") == []
```

**What to say.** Filter **before** you take the top `k`. The other order can return two results instead of five, or none, because the best five belonged to someone else. And the owner comes from the login, never from the model or the request text.

**Cost.** O(rows × dimensions) for the scores. `argpartition` is O(n), a full sort O(n log n).

**Follow-up: the best score is 0.31. Is that a match?** Nobody can say without data. The scale differs for each embedding model, so a threshold has to be measured on your own examples.

### Problem 3: A BPE tokeniser that can go back

Learn merge rules from word counts. Then write `encode(word)`, and show that you can get the word back. New rule: `encode` must apply the merge that was **learned first**, not the first one from the left. (Idea: the Tokens and Context Windows topic.)

#### Solution

**Idea.** Start with single characters. Count neighbouring pairs, weighted by how often the word occurs, and join the most frequent pair. Its position in the list of rules is its **rank**. To encode, look for the pair with the lowest rank, join it, and repeat until no known pair is left.

```python
from collections import Counter
from itertools import pairwise

Pair = tuple[str, str]


def join(symbols: list[str], pair: Pair) -> list[str]:
    out: list[str] = []
    i = 0
    while i < len(symbols):
        if tuple(symbols[i:i + 2]) == pair:
            out.append(symbols[i] + symbols[i + 1])
            i += 2
        else:
            out.append(symbols[i])
            i += 1
    return out


def learn(counts: dict[str, int], merges: int) -> dict[Pair, int]:
    words = {word: list(word) for word in counts}
    ranks: dict[Pair, int] = {}
    for rank in range(merges):
        pairs: Counter[Pair] = Counter()
        for word, symbols in words.items():
            for pair in pairwise(symbols):
                pairs[pair] += counts[word]
        if not pairs:
            break
        best = min(pairs, key=lambda p: (-pairs[p], p))   # stable on ties
        ranks[best] = rank
        words = {w: join(s, best) for w, s in words.items()}
    return ranks
```

```python
def encode(word: str, ranks: dict[Pair, int]) -> list[str]:
    symbols = list(word)
    while True:
        known = [p for p in pairwise(symbols) if p in ranks]
        if not known:
            return symbols
        symbols = join(symbols, min(known, key=ranks.__getitem__))


counts = {"parking": 8, "park": 6, "marking": 3, "king": 4, "ink": 2}
ranks = learn(counts, merges=6)
print(["".join(pair) for pair in ranks])
print(encode("parking", ranks), encode("barking", ranks))
assert all("".join(encode(w, ranks)) == w for w in [*counts, "tram", ""])
```

```text
['ar', 'ark', 'in', 'ing', 'park', 'parking']
['parking'] ['b', 'ark', 'ing']
```

**What to say.** Decoding is only joining, so nothing is ever lost: that is the property in the last line. An unknown word such as "barking" still gets tokens, just smaller ones. This is why BPE needs no "unknown word" token.

Real tokenisers start from **bytes** instead of characters, so they can encode any language and any emoji with 256 starting symbols.

**Follow-up: training is slow. Why?** Each round counts all pairs again. Real implementations keep the counts and update only the words that contained the merged pair.

### Problem 4: A chunker that keeps positions

Split a long text into chunks of at most `limit` words with an overlap of whole sentences. New rule: each chunk must know its start and end in the original, so that the app can highlight the source. (Idea: the Loading and Chunking Documents topic.)

#### Solution

**Idea.** First find the sentences with their positions. Then fill a chunk sentence by sentence. When the next sentence doesn't fit, close the chunk and start again a few sentences earlier.

Never rebuild the text with `" ".join(...)`. Line breaks and double spaces would change, and the positions would point to the wrong place. Slice the original.

```python
import re
from dataclasses import dataclass


@dataclass(frozen=True)
class Chunk:
    start: int
    end: int
    text: str


def sentences(text: str) -> list[tuple[int, int]]:
    return [m.span() for m in re.finditer(r"\S.*?(?:[.!?](?=\s|$)|$)", text, re.S)]


def chunk(text: str, limit: int, overlap: int = 1) -> list[Chunk]:
    spans = sentences(text)
    size = [len(text[a:b].split()) for a, b in spans]
    chunks, first = [], 0
    while first < len(spans):
        last, words = first, size[first]       # one sentence always fits
        while last + 1 < len(spans) and words + size[last + 1] <= limit:
            last += 1
            words += size[last]
        a, b = spans[first][0], spans[last][1]
        if not chunks or b > chunks[-1].end:   # skip a pure repeat
            chunks.append(Chunk(a, b, text[a:b]))
        if last + 1 == len(spans):
            break
        first = max(first + 1, last + 1 - overlap)     # always move forward
    return chunks


rules = """Bring the bike back before 18:00. Late returns cost 5 euros.
A lost key costs 40 euros.  Helmets are free! Children need a small helmet.
Is it raining? You can cancel until 9:00."""

parts = chunk(rules, limit=16, overlap=1)
for part in parts:
    print(part.start, part.end, repr(part.text[:30]))

assert all(rules[p.start:p.end] == p.text for p in parts)
assert parts[0].start == 0 and parts[-1].end == len(rules)
assert all(b.start <= a.end + 2 for a, b in zip(parts, parts[1:]))  # no gaps
assert chunk("", 10) == []
```

```text
0 60 'Bring the bike back before 18:'
34 106 'Late returns cost 5 euros.\nA l'
89 178 'Helmets are free! Children nee'
```

**What to say.** The `max(first + 1, ...)` is the important part. Without it, a long sentence plus an overlap can start the next chunk at the same place forever. An endless loop in the chunker is a classic.

The `if` above it handles a quieter case. When the overlap sentence and the next one don't fit together, the new chunk would hold only the overlap, which is already stored.

The pattern also splits after "Dr." in "Dr. Lind". For real documents, use a proper sentence splitter. One sentence longer than the limit becomes a chunk that is too large. That's a decision, so say it. The alternative is to cut inside the sentence.

**Follow-up: words or tokens?** The model's limit counts tokens. Words are fine for a first version with some reserve. Pass the counting function in, and you can swap it later.

### Problem 5: BM25 with an inverted index

Write a keyword search over many documents. New rule: a query must only look at documents that contain at least one of its words. (Idea: the Keyword and Hybrid Search topic.)

#### Solution

**Idea.** An **inverted index** is like the index at the end of a book. For each word it lists the documents that contain it, and how often. A query reads only the lists of its own words.

The BM25 score of a word has three parts: a weight for rare words (`idf`), the count, which levels off (`k1`), and a correction for long documents (`b`).

```python
import heapq
import math
import re
from collections import Counter, defaultdict


def words(text: str) -> list[str]:
    return re.findall(r"\w+", text.lower())


class KeywordIndex:
    def __init__(self, k1: float = 1.5, b: float = 0.75):
        self.k1, self.b = k1, b
        self.postings: dict[str, dict[str, int]] = defaultdict(dict)
        self.length: dict[str, int] = {}
        self.total = 0                              # words in all documents

    def add(self, doc_id: str, text: str) -> None:
        if doc_id in self.length:
            raise ValueError(f"{doc_id} is already in the index")
        counts = Counter(words(text))
        self.length[doc_id] = counts.total()
        self.total += counts.total()
        for word, count in counts.items():
            self.postings[word][doc_id] = count

    def search(self, query: str, k: int = 3) -> list[tuple[str, float]]:
        n = len(self.length)
        if n == 0:
            return []
        average = self.total / n
        scores: dict[str, float] = defaultdict(float)
        for word in set(words(query)):
            found = self.postings.get(word, {})     # .get adds no empty entry
            idf = math.log(1 + (n - len(found) + 0.5) / (len(found) + 0.5))
            for doc_id, count in found.items():
                norm = 1 - self.b + self.b * self.length[doc_id] / average
                scores[doc_id] += idf * count * (self.k1 + 1) / (
                    count + self.k1 * norm)
        return heapq.nlargest(k, scores.items(), key=lambda x: x[1])


index = KeywordIndex()
index.add("fees", "School fees are paid each month. Late fees cost 10 euros.")
index.add("trips", "The school trip costs 45 euros and lunch is included.")
index.add("lunch", "Lunch is served at noon. Lunch can be ordered by the month.")
for doc_id, score in index.search("late school fees"):
    print(doc_id, round(score, 2))
assert index.search("swimming") == []
assert "swimming" not in index.postings
```

```text
fees 2.85
trips 0.49
```

**What to say.** "fees" and "late" appear in one document only, so they weigh more than "school". A word that is in every document gives almost nothing.

`self.postings[word]` instead of `.get` would be a quiet memory leak: a `defaultdict` creates an entry for every misspelled query.

**Follow-up: delete a document.** You need the words of that document. Store them, or mark the id as deleted, skip it in the search and clean up later. Search engines do the second.

### Problem 6: Merge two ranked lists

A keyword search and a vector search return ids, best first. Merge them with **reciprocal rank fusion**: each list gives `weight / (60 + rank)` points. New rules: a list may contain the same document twice (two chunks), and ties must always come out in the same order.

#### Solution

**Idea.** The scores of the two searches can't be compared, but the **places** can. For duplicates, only the first, best place counts.

```python
from collections import defaultdict


def fuse(lists: list[list[str]], weights: list[float] | None = None,
         constant: int = 60) -> list[tuple[str, float]]:
    weights = weights or [1.0] * len(lists)
    points: dict[str, float] = defaultdict(float)
    for ids, weight in zip(lists, weights, strict=True):
        unique = list(dict.fromkeys(ids))          # keeps the first place
        for rank, doc in enumerate(unique, start=1):
            points[doc] += weight / (constant + rank)
    return sorted(points.items(), key=lambda x: (-x[1], x[0]))


keyword = ["visa", "visa", "baggage", "refund"]
vector = ["refund", "insurance", "visa"]
for doc, value in fuse([keyword, vector]):
    print(doc, round(value, 5))
assert fuse([[], []]) == []
assert fuse([keyword, vector], [3, 1])[0][0] == "visa"
```

```text
refund 0.03227
visa 0.03227
baggage 0.01613
insurance 0.01613
```

**What to say.** "refund" and "visa" have one first and one third place each, so they tie, and the name decides. Without the duplicate rule, "visa" would collect points twice from one list, only because it was cut into more chunks. "baggage" and "insurance" show the character of the method: a document in both lists beats one that is second in a single list. The constant 60 makes the first places less dominant.

**Follow-up: when does this lose?** When one of the lists is much worse. Then it pulls bad documents up. Measure each search alone, and give the weaker one less weight or remove it.

### Problem 7: Attention for a batch

Write self-attention with numpy for several sequences of **different lengths** in one array. A position may look only at itself and earlier positions, and never at padding (the empty fill at the end of short sequences). (Idea: the Inside a Transformer topic.)

#### Solution

**Idea.** For each token, compare its query with all keys, turn the scores into shares with softmax, and mix the values with these shares. Forbidden positions get minus infinity before softmax, so their share becomes 0.

Two masks are combined: "not later than me" and "not padding".

```python
import numpy as np


def softmax(x):
    x = x - x.max(axis=-1, keepdims=True)
    e = np.exp(x)
    return e / e.sum(axis=-1, keepdims=True)


def attention(q, k, v, lengths):
    """q, k, v: (batch, tokens, size). lengths: real tokens per sequence."""
    batch, tokens, size = q.shape
    scores = q @ k.transpose(0, 2, 1) / np.sqrt(size)      # (batch, tokens, tokens)
    earlier = np.tril(np.ones((tokens, tokens), dtype=bool))
    real = np.arange(tokens) < np.asarray(lengths)[:, None]        # (batch, tokens)
    allowed = earlier & real[:, None, :]                   # hide padded keys
    allowed |= np.eye(tokens, dtype=bool)                  # never an empty row
    weights = softmax(np.where(allowed, scores, -np.inf))
    return weights @ v, weights


rng = np.random.default_rng(0)
x = rng.normal(size=(2, 4, 8))
out, weights = attention(x, x, x, lengths=[4, 2])
print(out.shape)                                           # -> (2, 4, 8)
print(weights[1, 1].round(2).tolist())                     # -> [0.08, 0.92, 0.0, 0.0]
```

The tests check the promises, not the numbers:

```python
assert np.allclose(weights.sum(axis=-1), 1)              # shares sum to 1
alone, _ = attention(x[1:, :2], x[1:, :2], x[1:, :2], [2])
assert np.allclose(out[1, :2], alone[0])                 # padding has no effect
later = x.copy()
later[0, 3] += 5
changed, _ = attention(later, later, later, [4, 2])
assert np.allclose(out[0, :3], changed[0, :3])           # no look into the future
```

**What to say.** Say the shapes aloud at every step. Most errors in this task are shape errors. The line with `np.eye` protects against a row without any allowed position, because softmax would turn it into `nan`. Here only an empty sequence has such a row. With padding at the **start** instead of the end, it happens at once. The output of padded positions is ignored later.

**Follow-up: what does it cost?** The score matrix has tokens × tokens entries. Twice the length means four times the work for a full pass. This is one reason why long inputs are expensive.

**Follow-up: why divide by the square root of the size?** Without it, scores grow with the vector size, softmax gives nearly everything to one position, and training gets stuck.

### Problem 8: Trim a chat to a budget

A chat history contains user messages, answers, tool calls and tool results. Keep the newest part that fits into `budget` tokens. New rules: a tool result must never lose its call, the result must start with a user message, and the system message always stays. (Idea: the Messages, Roles and Conversation State topic.)

#### Solution

**Idea.** Don't cut messages, cut **turns**. A turn starts with a user message and contains everything until the next one. If you drop whole turns, calls and results stay together by themselves. Go from the newest turn backwards and stop at the first one that doesn't fit.

```python
Message = dict


def turns(messages: list[Message]) -> list[list[Message]]:
    groups: list[list[Message]] = []
    for message in messages:
        if message["role"] == "user":
            groups.append([])
        if groups:                             # ignore anything before it
            groups[-1].append(message)
    return groups


def trim(messages: list[Message], budget: int) -> list[Message]:
    def size(part):
        return sum(m["tokens"] for m in part)

    system = [m for m in messages if m["role"] == "system"]
    groups = turns([m for m in messages if m["role"] != "system"])
    left = budget - size(system)
    kept: list[list[Message]] = []
    for group in reversed(groups):
        if size(group) > left:
            break                              # no holes in the middle
        kept.append(group)
        left -= size(group)
    if groups and not kept:
        raise ValueError(f"the newest turn needs {size(groups[-1])} tokens")
    return system + [m for group in reversed(kept) for m in group]


def msg(role, tokens):
    return {"role": role, "tokens": tokens}


chat = [msg("system", 50), msg("user", 20), msg("assistant", 80),
        msg("user", 10), msg("call", 15), msg("result", 300), msg("assistant", 40),
        msg("user", 12), msg("call", 15), msg("result", 60)]
print([m["role"] for m in trim(chat, 200)])
# -> ['system', 'user', 'call', 'result']
assert trim(chat, 1_000) == chat
assert len(trim(chat, 510)) == 8               # the last two turns
assert trim(chat, 150)[1]["role"] == "user"
```

**What to say.** Providers reject a history in which a tool result has no matching call. So the simple version, "remove the oldest messages until it fits", works in every demo and breaks in production, on the first long chat with a tool.

`break` and not `continue`: skipping one large turn and keeping older ones leaves a hole. The model would read answers to questions it can't see.

The error is a decision as well. If one tool result is too large, trimming is the wrong tool. Shorten the result.

**Follow-up: the user mentions something from the start of the chat.** Trimming has lost it. Keep a short summary of the dropped turns, or store important facts separately.

### Problem 9: nDCG with honest edge cases

You have a ranking and grades for some documents (3 perfect, 0 useless). Return nDCG@k. New rules: a document that nobody graded must be **counted and reported**, and a query without any relevant document must not crash. (Idea: the Evaluating and Debugging RAG topic.)

#### Solution

**Idea.** Add up the grades, but divide each one by the logarithm of its place, because a good result far down helps less. That sum is the DCG. Divide it by the DCG of the best possible order, and the result lies between 0 and 1.

```python
import math


def dcg(grades: list[int]) -> float:
    return sum(g / math.log2(place + 1) for place, g in enumerate(grades, start=1))


def ndcg(ranking: list[str], grades: dict[str, int], k: int):
    """Return (score or None, number of ungraded documents in the top k)."""
    if len(set(ranking)) != len(ranking):
        raise ValueError("a document appears twice")
    top = ranking[:k]
    ungraded = sum(doc not in grades for doc in top)
    best = dcg(sorted(grades.values(), reverse=True)[:k])
    if best == 0:
        return None, ungraded                  # nothing to find: no score
    return dcg([grades.get(doc, 0) for doc in top]) / best, ungraded


grades = {"price-list": 3, "opening-hours": 1, "jobs": 0}
print(ndcg(["price-list", "opening-hours", "jobs"], grades, 3))     # -> (1.0, 0)
score, unknown = ndcg(["jobs", "new-page", "price-list"], grades, 3)
print(round(score, 2), unknown)                                     # -> 0.41 1
print(ndcg(["jobs"], {"jobs": 0}, 3))                               # -> (None, 0)
```

By hand for the second line: `3 / log2(4)` is 1.5. The best order gives `3 / log2(2) + 1 / log2(3)`, about 3.63. And 1.5 / 3.63 is 0.41.

**What to say.** The ideal order comes from **all** graded documents, not only from the ones that were found. With the found ones only, a search that misses the best document could still score 1.0. That is the most common bug here.

An ungraded document counts as 0, although it may be excellent. So a new search method that finds other documents is punished for it. When the second number is high, grade those documents before you compare.

`None` keeps empty queries out of the average. Counting them as 0 or 1 would move the average for no reason.

**Follow-up: there are two formulas.** Some tools use `2 ** grade - 1` instead of the grade, which rewards perfect results more. Both are called nDCG. Compare only numbers from the same tool.

### Problem 10: A bootstrap interval for grouped cases

An assistant was graded on 24 answers: 1 is good, 0 is bad. The average is 0.75. How sure is that? New rule: the answers come from only 8 customers, three from each. (Idea: the Metrics and Statistics for Evals topic.)

#### Solution

**Idea.** The bootstrap draws a new sample from the data, with replacement, thousands of times, and looks at how much the average moves. Answers from the same customer are similar, so draw whole **customers**, not single answers.

```python
import random


def interval(groups: list[list[int]], rounds: int = 10_000, seed: int = 0):
    rng = random.Random(seed)
    means = []
    for _ in range(rounds):
        sample = [v for g in rng.choices(groups, k=len(groups)) for v in g]
        means.append(sum(sample) / len(sample))
    means.sort()
    return means[int(rounds * 0.025)], means[int(rounds * 0.975) - 1]


customers = [[1, 1, 1], [1, 1, 1], [0, 0, 0], [1, 1, 1],
             [1, 1, 1], [0, 0, 1], [1, 1, 1], [1, 1, 0]]
answers = [[v] for group in customers for v in group]     # ignores the groups

for name, data in [("single answers", answers), ("whole customers", customers)]:
    low, high = interval(data)
    print(f"{name}: {low:.2f} to {high:.2f}")
```

```text
single answers: 0.58 to 0.92
whole customers: 0.46 to 0.96
```

**What to say.** Both lines use the same 24 grades. The first treats them as 24 independent facts and looks more certain than it should. One unhappy customer with an unusual contract gives three bad answers at once, and that is closer to **one** fact.

So "we tested 24 answers" is a weak statement. "We tested 8 customers" is the honest one, and the cure is more customers, not more answers per customer. With so few of them, even the second interval is probably a little too narrow.

**Cost.** Rounds × cases. 10,000 rounds are plenty for two digits.

**Follow-up: compare two versions.** Run both on the same cases, calculate the difference for each customer, and bootstrap the differences. If the interval includes 0, you haven't shown that one is better.

## Recap

- Say what the piece is for, write one example call, then code the plain version.
- Softmax: subtract the maximum first. Masks: minus infinity before softmax.
- Vector search: normalise once, filter before the top `k`, largest first.
- BPE: apply the earliest learned merge first. Joining the tokens must return the word.
- Chunker: slice the original, keep positions, and always move forward.
- BM25: an inverted index, a weight for rare words, a count that levels off, a length correction.
- Rank fusion compares places, not scores. Count each document once per list.
- Trim whole turns, so that no tool result loses its call.
- nDCG: the ideal order uses all grades, and ungraded documents are reported.
- Intervals: resample the unit that is independent, usually the customer or document.
