---
title: Embeddings Explained
summary: "How text becomes a list of numbers that captures meaning, how to compare those lists, and how to choose, pay for, cache and replace an embedding model."
level: core
tags: [ai, embeddings, similarity, search]
checked: 2026-12-23
---

## Overview

After a small release, a library's search box answers every question with the wrong pages. Someone types "how do I renew my card" and gets this:

```text
1  Story time for small children   0.09
2  Parking behind the town hall    0.09
3  Concerts in June                0.08
```

The release brought a new embedding model for the questions, while the 4,000 pages in the database still had the numbers of the old model. Both models return 1,536 numbers per text, so the database compared them without complaint. Why do two lists of the same length have nothing to do with each other?

An **embedding** is a list of numbers that a model returns for a piece of text. The list is a position on a very large map. Texts with a similar meaning get positions that are close together, as cookbooks stand near other cookbooks on a library shelf. Each model draws its own map, so a position on one map means nothing on another.

That gives software a new ability. A reader types "how do I keep my tomatoes alive in winter", and you can find the page called "Protecting plants from frost", although the two share no important word.

Embeddings are the base of semantic search and of RAG (answering questions from your own documents). So interviewers ask what the numbers mean, how to compare them, how to choose a model, and what happens when that model changes. You need no heavy maths for any of it.

## How it works under the hood

### A list of numbers as a position

Start with a map so small that we can fill it by hand. Each text gets three numbers: how much it is about plants, about money, and about travel.

```python
import numpy as np

texts = {
    "Protecting plants from frost": np.array([0.9, 0.0, 0.1]),
    "Saving for a house":           np.array([0.0, 0.9, 0.1]),
    "Cheap train trips in Europe":  np.array([0.0, 0.4, 0.8]),
}
query = np.array([0.8, 0.1, 0.0])     # "keep my tomatoes alive in winter"

for title, vector in texts.items():
    print(round(float(vector @ query), 2), title)
```

```text
0.72 Protecting plants from frost
0.09 Saving for a house
0.04 Cheap train trips in Europe
```

A list of numbers used like this is called a **vector**. Its length is its number of **dimensions**: here 3, in real models usually 256 to 3,072.

The `@` operator multiplies the lists position by position and adds the results. A high score means "strong in the same places".

In a real model **no dimension has a name**. You can't say that number 412 means "travel". The meaning is spread over all of them, and only the comparison between two vectors is useful.

### Where the numbers come from

An embedding model is usually a transformer, like a chat model, but it doesn't write text. It cuts the text into tokens and produces one vector per token, each influenced by the words around it. Then it combines them into **one** vector for the whole text. This last step is called **pooling**, often a simple average.

The model learned from many pairs of texts that belong together, such as a question and its answer. Training pulls the vectors of a pair closer and pushes unrelated texts apart. This is **contrastive training**.

So the model learned "these two belong together". It did not learn "this one is true" or "this one answers the question correctly".

> [!NOTE]
> Don't mix this up with the token embeddings inside a chat model, which are its first layer. In this topic, an embedding is the finished vector for a whole piece of text, returned by a separate and much cheaper model.

### Three ways to compare two vectors

| Measure | Idea | Close means |
| --- | --- | --- |
| Cosine similarity | The angle between the vectors, length ignored | Near 1 |
| Dot product (inner product) | Angle and length together | Larger |
| L2 (Euclidean) distance | Straight line between the two points | Near 0 |

Cosine similarity is the dot product divided by both lengths. The result is between -1 and 1. **Cosine distance** is `1 - similarity`, and databases use it because they sort from small to large.

Most embedding APIs return **normalised** vectors: each has length 1. Then dividing by the length changes nothing, and all three measures give the same order.

```python
import numpy as np

def normalise(v):
    return v / np.linalg.norm(v)

rng = np.random.default_rng(7)
docs = np.array([normalise(v) for v in rng.normal(size=(1000, 64))])
query = normalise(rng.normal(size=64))

dot = docs @ query
l2 = np.linalg.norm(docs - query, axis=1)

print(np.argsort(-dot)[:5].tolist())
print(np.argsort(l2)[:5].tolist())
print(np.allclose(l2 ** 2, 2 - 2 * dot))   # the exact relation
```

```text
[430, 758, 998, 316, 741]
[430, 758, 998, 316, 741]
True
```

So for normalised vectors, "cosine or dot product?" is a question about speed, not quality. The dot product skips the division and is slightly faster. If you don't know whether the vectors are normalised, choose cosine: it is always safe.

### What similarity does and doesn't tell you

A high score means "these texts talk about the same thing in a similar way". It does **not** mean any of these:

- **"They agree."** "The library is open on Sunday" and "The library is not open on Sunday" are nearly the same topic, so they score high.
- **"This answers the question."** A page that repeats the question can score higher than the page with the answer.
- **"This is 80% correct."** The score is no percentage and no probability.
- **"It is current."** The opening hours from 2019 match as well as today's.

Embeddings are also weak where meaning is not the point: order numbers, error codes, product names the model never saw, exact dates and amounts. The Keyword and Hybrid Search topic covers the fix.

Absolute scores can't be compared between models. In one model unrelated texts score near 0.1, in another near 0.7. So trust the **order** of the results first. If you need a threshold, find it with your own labelled examples, and again after every model change.

### Query and document are not the same kind of text

A question is short. A document is long and phrased as a statement. Many models are trained for this difference and want to know which side they are embedding.

How you tell them depends on the model: a parameter such as `input_type`, or a short prefix in the text. For example, Gemini's `gemini-embedding-2` expects `task: search result | query: ...` for questions and `title: ... | text: ...` for documents. OpenAI's models need nothing.

If you forget it, nothing fails, and search is a little worse. Hide it behind two functions with obvious names: `embed_query` and `embed_documents`.

### Fewer dimensions: Matryoshka embeddings

Each dimension costs 4 bytes, and every comparison must read it. Many current models are trained so that the **first** numbers carry the most information. You can cut a vector of 1,536 numbers to 512 and keep most of the quality. The name is **Matryoshka** representation learning, after the Russian dolls: a smaller usable vector sits inside the large one.

One published example is the model card of Google's open EmbeddingGemma 2. On a multilingual benchmark it reports 61.36 with 768 dimensions, 60.41 with 256 and 57.89 with 128. Your data may differ, so measure it.

Two rules:

1. It works only with models trained for it. Cutting any other vector destroys information.
2. After cutting, **normalise again**. The API's `dimensions` parameter usually does it for you. If you cut the list yourself, you must.

Forget the second step, and dot product scores also depend on how much length each vector happened to lose. The ranking gets worse, and no error tells you.

### Choosing a model

These are common options in December 2026. Rows like these age quickly, so check the provider's page.

| Model | Default dimensions | Longest input | Notes |
| --- | --- | --- | --- |
| OpenAI `text-embedding-3-small` | 1,536 | 8,192 tokens | Cheap, simple default |
| OpenAI `text-embedding-3-large` | 3,072 | 8,192 tokens | Higher quality and price |
| Gemini `gemini-embedding-2` | 3,072 | 8,192 tokens | Text, images, audio, PDF in one space |
| Voyage `voyage-4` family | 1,024 | 32,000 tokens | Sizes share one vector space |
| Open: Qwen3-Embedding, EmbeddingGemma 2 | 768 to 4,096 | 8,192 or 32K tokens | Run it yourself |

Claude has no embedding model of its own. Its documentation points to other providers, and mixing is normal: one company's embeddings with another company's chat model.

Ask these questions, in this order:

1. **Language.** Do your users write in the languages the model handles well?
2. **Privacy.** May the text leave your servers? If not, choose an open model.
3. **Dimensions.** Will your database index them? pgvector indexes its normal `vector` type only up to 2,000.
4. **Quality on your data.** Take 50 real questions with the correct page for each. Count how often it is in the top 5.
5. **Lifetime and price.** How long is the model supported? Changing it is work. Price comes last, because embedding is cheap.

Public leaderboards such as **MTEB** help you make a shortlist. Look at the retrieval scores there, not the overall average. They don't decide, since their texts are not your texts.

### What it costs

You pay per input token, and there is no output price. In December 2026 `text-embedding-3-small` costs $0.02 per million tokens. A library with 10,000 descriptions of 200 tokens has 2 million tokens, so embedding everything costs **$0.04**.

### Multilingual text

A multilingual model puts "frost protection for plants" and its Spanish or Urdu translation near each other. A user can ask in one language and find a document in another, with no translation step. Quality is not equal, though: languages with less training text usually work worse, so test each one.

### When the model changes

Two models create two different maps. Position 0.13, 0.52 on one has nothing to do with the same numbers on the other. Even if both have 1,536 dimensions, comparing them gives **nonsense without an error**.

So a new model means embedding the whole collection again, and the queries too.

```mermaid
flowchart TD
  A["Add new column for model B"] --> B["Write both A and B for new text"]
  B --> C["Fill old rows in the background"]
  C --> D["Compare A and B on test questions"]
  D --> E["Switch queries to B"]
  E --> F["Delete A after a safe period"]
```

This is the expand and contract pattern from database migrations. Store the model name with every vector from the first day, or you can't do it safely.

A few families are designed to share one space. Voyage's 4 series is one: you can index with the large model and embed queries with the cheap one. Rely on that only where the provider documents it.

## Code examples

### A small stand-in model

To run examples without a key, we need a fake. This one turns each word into a position and a sign with a hash. Texts that **share words** get close vectors. A real model captures meaning, not only shared words, but everything around it (storing, comparing, caching) works the same.

```python
import hashlib
import re
import numpy as np

def embed(text: str, dim: int = 256) -> np.ndarray:
    vector = np.zeros(dim)
    for word in re.findall(r"\w+", text.lower()):
        h = int(hashlib.sha256(word.encode()).hexdigest(), 16)
        vector[h % dim] += 1 if (h >> 200) % 2 else -1
    length = np.linalg.norm(vector)
    return vector / length if length else vector

shelf = [
    "Protecting garden plants from frost",
    "Growing tomatoes in a small garden",
    "Repairing an old bicycle",
    "A short history of the bicycle",
]
matrix = np.array([embed(title) for title in shelf])

def search(question: str, k: int = 2) -> list[tuple[float, str]]:
    scores = matrix @ embed(question)            # one dot product per row
    best = np.argsort(-scores)[:k]
    return [(round(float(scores[i]), 2), shelf[i]) for i in best]

for hit in search("tomatoes and garden plants"):
    print(hit)
```

```text
(0.45, 'Protecting garden plants from frost')
(0.41, 'Growing tomatoes in a small garden')
```

This is a complete vector search. For a few thousand texts, a numpy matrix in memory answers in about a millisecond, and you need no database for it.

### Calling a real model

```python
from openai import OpenAI

client = OpenAI()
MODEL, DIMENSIONS = "text-embedding-3-small", 512

def embed_batch(texts: list[str]) -> list[list[float]]:
    response = client.embeddings.create(
        model=MODEL, input=texts, dimensions=DIMENSIONS
    )
    ordered = sorted(response.data, key=lambda item: item.index)
    return [item.embedding for item in ordered]

vectors = embed_batch(["Protecting plants from frost", "Saving for a house"])
print(len(vectors), len(vectors[0]))
```

Differences with the others:

- **Gemini**: `client.models.embed_content(...)`. With `gemini-embedding-2`, a plain list of strings returns **one combined vector** for all of them. To get one per text, wrap each text in its own `types.Content`.
- **Voyage, Cohere**: their own SDKs, with an `input_type` for query or document.

So always check that you received as many vectors as you sent texts. If not, texts and vectors are matched wrongly from then on, and nothing else tells you.

### Batches that respect the limits

One request per text is slow, since most of the time is network. Send many texts per request, within the provider's limits. For OpenAI these are 2,048 texts and 300,000 tokens per request. Batches of about 100 texts, closed early when a token estimate gets high, keep you far below both.

Also check single texts. A text over the model's maximum gives an error with some providers. Others **cut it silently**, and the end of the document can never be found. The Loading and Chunking Documents topic covers splitting.

### Cache by content hash

Most texts don't change between two runs. So pay only for new ones. The key must contain everything that changes the result: the model, the dimensions and the exact text.

```python
def cache_key(text: str, model: str, dim: int) -> str:
    return hashlib.sha256(f"{model}|{dim}|{text}".encode()).hexdigest()

class CachedEmbedder:
    def __init__(self, embed_many, model: str, dim: int):
        self.embed_many, self.model, self.dim = embed_many, model, dim
        self.store: dict[str, np.ndarray] = {}      # a table in real life
        self.paid_for = 0

    def __call__(self, texts: list[str]) -> list[np.ndarray]:
        keys = [cache_key(t, self.model, self.dim) for t in texts]
        missing = {k: t for k, t in zip(keys, texts) if k not in self.store}
        if missing:
            new = self.embed_many(list(missing.values()))
            self.store.update(zip(missing.keys(), new, strict=True))
            self.paid_for += len(missing)
        return [self.store[k] for k in keys]

cached = CachedEmbedder(lambda ts: [embed(t) for t in ts], "demo-v1", 256)
cached(["opening hours", "lost card", "opening hours"])
cached(["opening hours", "new address"])
print(cached.paid_for)   # -> 3
```

Five texts were requested and three were paid for. `missing` is a dictionary, so duplicates inside one call count once.

If your model treats questions and documents differently, put that into the key too: the same text then has two vectors.

In a database, store the hash beside the vector, and on the next import embed only the rows whose hash differs. If you change the cleaning or splitting rules, put a version number into the key, so that a rebuild happens on purpose.

### Beyond search: sorting messages by example

Embeddings are useful wherever "similar" is the question. Here three example messages per desk are averaged into one centre point, and a new message goes to the nearest one.

```python
examples = {
    "loans": ["extend my loan", "renew the book I borrowed", "when is my loan due"],
    "events": ["is there a reading for children", "book a seat for the reading",
               "when does the event start"],
}
centres = {}
for desk, messages in examples.items():
    mean = np.mean([embed(m) for m in messages], axis=0)
    centres[desk] = mean / np.linalg.norm(mean)

def route(message: str) -> str:
    return max(centres, key=lambda desk: float(centres[desk] @ embed(message)))

print(route("please renew my loan"))              # -> loans
print(route("what time does the reading start"))  # -> events
```

No training run, no chat model, a tiny cost per message. More uses of the same idea:

| Use | How |
| --- | --- |
| Find duplicates | Pairs with a very high score, then check them |
| Recommendations | Neighbours of what the user liked |
| Clustering | k-means over the vectors, then name the groups |
| Semantic cache | Reuse the answer to a nearly equal question, with care |

## Pitfalls and interview traps

> [!TRAP]
> **Mixing vectors from two models in one column.** If the dimensions match, no error appears and the results are random. Store the model name in the row and filter on it.

> [!TRAP]
> **Embedding raw pages with their menus and footers.** If every page carries the same 200 words, all pages look alike to the model. Clean the text first, and embed only what makes the page different.

> [!TRAP]
> **Embedding a whole 40-page document as one vector.** One position must stand for forty topics, so it is near none of them. Split it into pieces first.

> [!WARNING]
> An embedding is not anonymous data. Researchers have rebuilt much of the original text from the vector alone. Treat vectors of private text like the text itself: same access rules, same deletion.

## Interview questions

### Q1. What is an embedding?

It is a list of numbers that represents a piece of text, or an image, as a position in a space where similar meanings are close together. A model trained on pairs of related texts produces it, for example 1,536 numbers per text.

The benefit is that "similar in meaning" becomes a calculation. I embed my documents once, embed the user's question when it arrives, and take the nearest documents.

The single numbers have no meaning that I can read. Only comparison between vectors of the same model is useful. And an embedding captures topic more than truth, so I add filters, keyword search or reranking when precision matters.

### Q2. Cosine similarity, dot product or Euclidean distance: which one do you use?

First I check whether the vectors are normalised to length 1. With most hosted models they are, and then all three give the same ranking, because the squared L2 distance is `2 - 2 * dot`. In that case I take the dot product for speed or cosine for clarity.

If they are not normalised, the choice matters. Cosine ignores length, while the dot product favours longer vectors. Some models are trained to use that length, so I follow the model's documentation.

When in doubt I use cosine. The important rule is to use the same measure in the query and in the index.

### Q3. Two sentences have a similarity of 0.82. What does that tell you?

On its own, very little. It isn't a probability and not "82% the same". Each model has its own range: in one model unrelated texts sit near 0.1, in another near 0.7.

What I can use is the comparison. If this pair scores 0.82 and random pairs from my data score around 0.3, it is a strong match. If random pairs score 0.75, it is nearly noise.

So when I need a yes or no, I label a few hundred pairs, look at the scores of both groups, and pick the threshold that gives the precision I need. I store that threshold with the model name, because it is invalid after a model change.

### Q4. Why can vector search return a text that says the opposite of what the user asked?

Because the model places text by topic and wording, and a negation changes little of that. "Refunds are possible after 30 days" and "Refunds are not possible after 30 days" appear in the same contexts in the training data, so their vectors are close.

For search this is often fine: both pages are about the refund rule, and the reader decides. It becomes dangerous when the score is used as a decision, for example "this review matches the positive examples".

So I use embeddings to **find candidates**, and something that reads the text to **judge** them: a reranker, a language model with the passage in front of it, or a rule on structured data.

### Q5. How do you choose an embedding model?

I start with the limits: languages, whether the text may leave our servers, the length of the texts, and the dimensions my database can index. That usually leaves three or four candidates.

Then I test them on our data. I collect about 50 to 100 real questions, mark the correct document for each, and measure how often it appears in the top 5 or 10. This takes an afternoon and says more than a leaderboard, because public benchmarks use other texts.

Price rarely decides. If two models are close, I take the one with smaller vectors.

### Q6. What are Matryoshka embeddings, and when would you shorten vectors?

They come from models trained so that the first dimensions hold most of the information. I can keep the first 512 of 1,536 numbers, normalise again, and lose only a little quality.

I would shorten when memory or index size is the problem. A million vectors with 1,536 dimensions need about 6 GB as 4-byte numbers, and with 512 dimensions about 2 GB. It also helps when a 3,072 dimension model is over the database's index limit.

I don't do it blindly. I measure recall on my own questions with the full and the short version. The forgotten second normalisation is the classic bug.

### Q7. What is wrong with this code?

```python
def index_documents(docs):
    for doc in docs:
        vector = client.embeddings.create(
            model="text-embedding-3-large", input=doc.text
        ).data[0].embedding
        db.save(doc.id, vector)

def search(question):
    vector = client.embeddings.create(
        model="text-embedding-3-small", input=question, dimensions=1536
    ).data[0].embedding
    return db.nearest(vector)
```

The main bug: documents use the large model and questions use the small one. Those are different spaces. Here the sizes differ too, 3,072 and 1,536, so the database raises an error, which is lucky. With equal sizes we would get random results and no error.

Also, one request per document is slow, nothing stores the model name or a content hash, and a long document is sent whole, which fails above the input limit.

I would move the model and the dimensions into one shared object that both functions use.

### Q8. Your provider retires the embedding model. How do you move without downtime?

Like a database migration in several steps. I add a second column or table for the new model. From then on, each new or changed document gets both vectors. A background job fills the old rows in batches, with a rate limit, and it can restart because it only takes rows where the new vector is missing.

When it is complete, I build the index and compare both versions on our test questions. If the new one is as good or better, I switch the queries with a flag. I keep the old column for one or two weeks for rollback, then delete it.

The API cost is normally small: 100 million tokens at $0.10 per million are $10. With a limit of 2 million tokens per minute they take 50 minutes, or 100 if I leave half the quota for live search. The real work is testing again, since thresholds and result order change.

> [!SENIOR]
> Say that you keep the source text, and not only the vectors. Teams that stored only vectors can't re-embed at all and must collect every document again. The vector is a derived value, like a thumbnail, and must always be possible to rebuild.

### Q9. What do embeddings cost, and where is the real expense in a search system?

The embedding itself is cheap. Suppose it costs $0.02 per million tokens. A collection of 100,000 passages with 300 tokens each is 30 million tokens: 60 cents, once. Each question costs a small fraction of a cent.

The larger costs come after it. Fast search needs the vectors in memory: 100,000 at 1,536 dimensions are about 0.6 GB before the index. And if a chat model reads ten passages per question, those input tokens cost far more than the embedding did.

So I don't choose a weaker embedding model to save money. Better retrieval lets me send five passages instead of ten, and that is where I save.

### Q10. When would you use embeddings and not a chat model for classification?

When volume is high, the categories are fairly clear and speed matters. It takes one cheap call per message, I can add a category by adding examples, and the same input gives nearly the same result every time.

I would use a chat model when the decision needs reasoning or rules: "urgent only if the customer has waited more than two days and mentions a child". Embeddings can't apply a rule, and they are weak with negation.

A good combination: embeddings decide the clear cases, where the best category is far ahead of the second, and a chat model or a person takes the rest.

### Q11. Search quality is fine in English and poor in another language. What do you do?

I first confirm it with numbers: 50 questions per language with known correct documents, and the hit rate for each. A feeling from one complaint isn't enough.

Then I look for the cause. Is the embedding model weak in this language? Do users write it in another script, such as Urdu in Latin letters? Or do the documents simply not exist in that language?

The cheapest fixes come first: a model that is stronger for this language, and keyword search with the correct language setting beside the vectors. Translating the question into English at query time also works, but it adds a model call and errors of its own. I'd compare these on the same questions, and I'd report results per language from then on, never only the average.

> [!SENIOR]
> An average hides this. If 90% of the traffic is English, the total can go up while one customer group gets worse. Senior answers split every quality number by language, customer and question type.

### Q12. A client wants to delete a user's data. Do the embeddings matter?

Yes. A vector made from personal text is derived personal data. There is research that rebuilds a good part of the original text from a vector, so "it's only numbers" is no defence.

In practice I make deletion automatic. The vector row has a foreign key to the source row with `ON DELETE CASCADE`, in the same database, so one delete removes both. Caches keyed by content hash need the same care, and so do logs of the texts that were sent. Backups expire on a schedule that I tell the client.

With a separate vector store, deletion becomes a second system that can fail quietly, and then I need a regular job that compares the two.

## Problem solving

### Problem 1: Find duplicate questions

A library's help page has 3,000 questions, and many are the same with other words. Produce pairs of likely duplicates for a person to check. Write the core, and explain how you choose the threshold.

#### Solution

Compute all similarities at once with a matrix product, and look only above the diagonal, so that each pair appears once.

```python
def duplicate_pairs(texts: list[str], threshold: float):
    m = np.array([embed(t) for t in texts])
    scores = m @ m.T
    rows, cols = np.where(np.triu(scores, k=1) >= threshold)
    pairs = [(float(scores[r, c]), texts[r], texts[c]) for r, c in zip(rows, cols)]
    return sorted(pairs, reverse=True)

questions = [
    "How do I renew my library card?",
    "How can I renew my library card?",
    "What are the opening hours on Sunday?",
    "How do I return a book by post?",
]
for score, a, b in duplicate_pairs(questions, threshold=0.6):
    print(f"{score:.2f} | {a} | {b}")
```

```text
0.86 | How do I renew my library card? | How can I renew my library card?
```

Points to say out loud:

- 3,000 texts give a matrix of 72 MB, which is fine. For 300,000 texts it isn't: ask an index for the nearest 5 of each row.
- **Threshold:** take 200 pairs from different score ranges, let a person mark them, and pick the lowest score where most pairs are real duplicates.
- Don't merge automatically. "Renew my card" and "Cancel my card" can score high too. A person confirms, or a language model reads the pair first.

## Recap

- An embedding is a position on a map of meaning. Close means similar in topic, not true, not agreed, not current.
- Vectors from different models can't be compared, and the mistake gives no error. Store the model name with every vector.
- For normalised vectors, cosine, dot product and L2 give the same order. If unsure, use cosine.
- Scores have no fixed scale. Trust the order, and find thresholds with your own labelled pairs.
- Matryoshka models let you cut dimensions to save memory. Normalise again after cutting.
- Embedding is cheap. Memory, testing and the chat model that reads the results cost more.
- Batch requests, cache by a hash of model, dimensions and text, and keep the source text so you can rebuild.
- Choose a model with 50 to 100 of your own questions, reported per language.
