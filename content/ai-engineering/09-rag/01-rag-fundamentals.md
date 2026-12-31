---
title: RAG Fundamentals
summary: "What retrieval-augmented generation is, the smallest working version in Python, how it compares with putting everything in the prompt, and how to find the step that failed."
level: core
tags: [ai, rag, retrieval, embeddings, prompts]
checked: 2026-12-23
---

## Overview

A student asks the assistant of a language school: "My teacher was ill on Tuesday. Do I get anything back?" The assistant answers that the rules say nothing about this. They do, on page 12. A developer spends an afternoon on the instructions to the model, and the answer stays the same. Then somebody logs what the model received:

```text
sent:      Missed lessons, Illness and certificates, Change of teacher
not sent:  Lessons cancelled by the school   (place 5, we send 3)
```

The right rule was never in front of the model, and no instruction can repair that.

A chat model has never seen the forty pages of rules of this school. Asked without them, it describes the rules of a typical school, politely and wrongly. **Retrieval-augmented generation**, or **RAG**, fixes that with a simple idea:

1. **Retrieve:** search your documents for the few passages that fit the question.
2. **Augment:** put those passages into the prompt.
3. **Generate:** let the model write an answer from them.

It is an open-book exam. The student doesn't learn the book by heart. They find the right page and answer from it.

The name comes from a research paper of 2020. Today people use it for any system that searches first and answers second, whatever the search is.

RAG is one of the most common topics in AI interviews, because so many products need it. A beginner says "chunks, embeddings, vector database, model". A stronger candidate explains where it fails and how they would find out.

## How it works under the hood

### Two paths, at two different times

RAG is two programs that share one table.

```mermaid
flowchart TD
  A["Documents"] --> B["Split into passages"]
  B --> C["Make embeddings"]
  C --> D["Index: text, vector, source"]
  Q["Question"] --> E["Search the index"]
  D --> E
  E --> F["Prompt: rules, passages, question"]
  F --> G["Model writes an answer with sources"]
```

**The indexing path** runs before anyone asks, and again when a document changes:

- **Load** the documents and clean the text.
- **Split** them into passages, usually called **chunks**. A chunk is a piece that is small enough to be about one thing, for example the paragraph about refunds.
- **Embed** each chunk: a model turns it into a **vector**, a list of numbers that stands for its meaning. The Embeddings Explained topic covers this.
- **Store** the text, the vector and where it came from.

**The query path** runs for each question, while the user waits:

- **Search** for the best few chunks, by meaning, by keywords, or both.
- **Build the prompt** from rules, chunks and question.
- **Generate** the answer and show it with its sources.

> [!NOTE]
> **Coming from mobile or backend:** the index is a read model. Your documents are the source of truth, and the chunks are derived data in the shape that the query needs. So you know the hard parts already: keeping it fresh, deleting properly, and rebuilding it when the format changes.

### What the model really gets

There is no hidden connection between the model and your database. The model sees text, and this is all of it:

```text
You answer questions from students of a language school.
Use only the passages. If they don't contain the answer, say that you don't know
and give the office e-mail address.
Name the passage you used, like [2].

<passages>
[1] Refunds: You get a full refund if you cancel at least 14 days before ...
[2] Missed lessons: A missed lesson is not refunded, but you can join ...
</passages>

<question>Can I get my money back if I cancel ten days before the start?</question>
```

Four things are doing work here:

- **"Use only the passages"** makes the documents the source, not the model's memory.
- **A way out.** Without it, the model fills the gap with a guess.
- **Numbers on the passages**, so the answer can point to its source.
- **Clear borders** between rules, documents and question.

The model learns nothing from this. Its weights don't change, and the next request starts from zero. That is a strength: change a document, and the next answer uses the new version.

### Where it goes wrong

A RAG answer is a chain, and it is as good as its weakest link:

| Step | Typical failure | Result for the user |
| --- | --- | --- |
| Documents | The rule isn't written anywhere, or is out of date | No answer, or an old one |
| Loading | A table became a row of loose numbers | Wrong amount |
| Splitting | The rule and its exception are in different chunks | Half of the truth |
| Search | Other words than the document | "I don't know", or a wrong passage |
| Prompt | Right passage found, but cut off | Same as not found |
| Generation | The model misreads or adds something | Wrong, with a real source |

Look at the last column: from outside, the different failures look the same. So the first question about a bad answer is always: **was the right passage in the prompt?** If not, no change of prompt or model will help. If yes, search is innocent.

Here is one question whose passage is found and then lost:

```play
rag-question
```

### Do you need it at all?

Models now read very long inputs. If your documents are small, you can send all of them with every question. No splitting, no index, and nothing can be missed by a search.

How small is small? In 2024 Anthropic suggested this for knowledge bases below about 200,000 tokens, roughly 500 pages. That is one vendor's rule of thumb. Three things decide:

- **Cost per question.** You pay for the whole text each time. Prompt caching makes repeated text much cheaper, but not free.
- **Quality.** Tests on models of 2023 and 2025 showed that accuracy falls when the input gets long. Measure it with your own questions.
- **Permissions.** If users may see different documents, you must choose per user anyway.

| | Everything in the prompt | RAG |
| --- | --- | --- |
| Good for | Small, stable, the same for everyone | Large, changing, private per user |
| Can miss a passage | Hardly | Yes, search can fail |
| Work to build | An afternoon | A pipeline to maintain |
| Cost per question | Grows with the documents | Nearly constant |

Fine-tuning is a third idea that people mention here. It changes how a model behaves, and it is a poor way to teach facts. The RAG, Long Context or Fine-Tuning topic compares all three.

### Who decides to search?

In the basic form, your code searches once for every question. In the other form, search is a **tool**: the model decides whether to search, with which words, and whether to try again. This is called **agentic retrieval**. It handles questions with several parts better, but it is slower, costs more and is harder to predict. Start with the fixed form.

## Code examples

### The smallest working RAG

Six passages, one search function, one prompt. The `embed` function is a stand-in that only sees shared words. A real embedding model also captures meaning.

```python
import hashlib, re
import numpy as np

PASSAGES = [
    ("Refunds", "You get a full refund if you cancel at least 14 days before the "
                "course starts. After that we refund half of the fee."),
    ("Missed lessons", "A missed lesson is not refunded, but you can join another "
                       "group in the same week."),
    ("Certificate", "You receive a certificate if you attend 80% of the lessons."),
    ("Level test", "New students take a free level test online before they book."),
    ("Payment", "You can pay the fee in three parts, by card or bank transfer."),
    ("Holidays", "The school is closed in the last two weeks of December."),
]

def embed(text: str, dim: int = 256) -> np.ndarray:
    vector = np.zeros(dim)
    for word in re.findall(r"\w+", text.lower()):
        h = int(hashlib.sha256(word.encode()).hexdigest(), 16)
        vector[h % dim] += 1 if (h >> 200) % 2 else -1
    return vector / (np.linalg.norm(vector) or 1)
```

**Indexing** is one line here. In a real system it is a background job:

```python
index = np.array([embed(f"{title} {body}") for title, body in PASSAGES])

def retrieve(question: str, k: int = 2) -> list[tuple[int, float]]:
    scores = index @ embed(question)
    best = np.argsort(-scores)[:k]
    return [(int(i), round(float(scores[i]), 2)) for i in best]

QUESTION = "Can I get a refund if I cancel ten days before the course starts?"
for i, score in retrieve(QUESTION):
    print(score, PASSAGES[i][0])
```

```text
0.51 Refunds
0.31 Certificate
```

The right passage comes first. The second one is only a little related, and that is normal: a search returns the best it has, not only what is relevant.

### Build the prompt

```python
RULES = """You answer questions from students of a language school.
Use only the passages. If they don't contain the answer, say that you don't know
and give the office e-mail address: office@example.com.
Name the passage you used, like [2]."""

def build_input(question: str, found: list[int]) -> str:
    lines = [f"[{n}] {PASSAGES[i][0]}: {PASSAGES[i][1]}"
             for n, i in enumerate(found, start=1)]
    passages = "\n".join(lines)
    return (f"<passages>\n{passages}\n</passages>\n\n"
            f"<question>{question}</question>")

found = [i for i, _ in retrieve(QUESTION)]
for line in build_input(QUESTION, found).splitlines():
    print(line[:66])
```

```text
<passages>
[1] Refunds: You get a full refund if you cancel at least 14 days
[2] Certificate: You receive a certificate if you attend 80% of th
</passages>

<question>Can I get a refund if I cancel ten days before the cours
```

Print this text while you develop. Most RAG bugs become obvious when you read what the model received.

### Ask the model

```python
from google import genai

client = genai.Client()               # reads GEMINI_API_KEY

def answer(question: str) -> str:
    found = [i for i, _ in retrieve(question)]
    reply = client.interactions.create(
        model="gemini-helium",
        system_instruction=RULES,
        input=build_input(question, found),
    )
    return reply.output_text

print(answer(QUESTION))
```

A typical answer: "Ten days before the start you get half of the fee back. The full refund needs at least 14 days [1]."

That is the whole idea. With OpenAI the rules go into `instructions`, with Claude into `system`. Nothing else changes, because RAG is a way to build a prompt and not a feature of a model.

### See it fail

Now the same rule, asked in other words:

```python
for question in ("I want my money back", "Do you teach Italian?"):
    print(question)
    for i, score in retrieve(question):
        print("  ", score, PASSAGES[i][0])
```

```text
I want my money back
   0.11 Level test
   0.1 Missed lessons
Do you teach Italian?
   0.25 Certificate
   0.22 Missed lessons
```

Two different failures:

- **"Money back"** has an answer in the documents, but the search missed it because no word matches. A real embedding model would probably connect "money back" with "refund". But the same thing happens to real models with product codes, names and internal words.
- **"Italian"** has no answer in the documents. The search still returned two passages, because it always does.

Look at the scores: the question **without** an answer scored higher. So a simple score limit can't separate the two cases. In the second one, only the rule "say that you don't know" protects the user. The Grounding topic builds stronger protection.

### Find the step that failed

This small function encodes the way of thinking. For a bad answer, you name the passage that **should** have been used, and the code tells you which step lost it.

```python
def diagnose(question: str, expected: str, k: int = 2) -> str:
    titles = [title for title, _ in PASSAGES]
    if expected not in titles:
        return "content: no passage says this"
    ranking = [titles[i] for i, _ in retrieve(question, k=len(titles))]
    place = ranking.index(expected) + 1
    if place > k:
        return f"search: right passage is at place {place}, we send {k}"
    return "generation: the model had the passage, check prompt and answer"

print(diagnose("I want my money back", "Refunds"))
print(diagnose("Do you teach Italian?", "Languages"))
print(diagnose(QUESTION, "Refunds"))
```

```text
search: right passage is at place 3, we send 2
content: no passage says this
generation: the model had the passage, check prompt and answer
```

```mermaid
flowchart TD
  A["Bad answer"] --> B{"Is it in the documents?"}
  B -->|no| C["Fix the content, or abstain"]
  B -->|yes| D{"Is it whole in one chunk?"}
  D -->|no| E["Fix loading and splitting"]
  D -->|yes| F{"Was it in the prompt?"}
  F -->|no| G["Fix the search"]
  F -->|yes| H["Fix prompt, model or checks"]
```

Do this by hand for thirty bad answers and count the results. The count tells you what to work on next. It is often not what the team expected.

### Compare the cost with sending everything

Suppose input costs $1 per million tokens, and cached input costs a tenth of that. The school's documents have 60,000 tokens, and students ask 10,000 questions per month. With RAG, each question sends 2,000 tokens.

```python
QUESTIONS, PRICE = 10_000, 1.00          # dollars per million input tokens

def month(tokens: int, price: float) -> float:
    return QUESTIONS * tokens / 1_000_000 * price

print(f"everything, no cache: ${month(60_000, PRICE):.0f}")
print(f"everything, cached:   ${month(60_000, PRICE * 0.1):.0f}")
print(f"RAG:                  ${month(2_000, PRICE):.0f}")
```

```text
everything, no cache: $600
everything, cached:   $60
RAG:                  $20
```

The cached line is the best case: every question hits the cache, and writing to it is ignored. A difference of $40 per month doesn't pay for building and maintaining a search pipeline. With 600,000 tokens of documents, or many more questions, the picture turns. Calculate before you build.

## Pitfalls and interview traps

> [!TRAP]
> **"RAG means a vector database."** RAG means searching first. The search can be keywords, SQL, an API or vectors. If users ask by order number, a normal query is the better retriever.

> [!TRAP]
> **Changing the prompt first.** If the right passage never reached the model, a better prompt can only make it say "I don't know" more politely. Look at the retrieved text before you touch anything else.

> [!TRAP]
> **Sending more chunks to be safe.** Twenty chunks cost more, take longer and bring passages that contradict each other. Find the smallest number that keeps the quality, with test questions.

> [!TRAP]
> **Testing only questions that have an answer.** Such a test never punishes a bot that always answers. Include questions that the documents don't cover.

> [!WARNING]
> Retrieved text is input that you don't control. A document can contain sentences that look like orders to the model. Mark passages as data, and never let their content decide about permissions or actions. The Prompt Injection topic covers this.

## Interview questions

### Q1. What is RAG, and which problem does it solve?

RAG means retrieval-augmented generation. For each question, the system searches a document collection, puts the best passages into the prompt, and the model answers from them.

It solves two problems. The model doesn't know private or recent information, such as a company's own rules. And when it doesn't know something, it tends to write something plausible. With the text in front of it, it has something real to work from, and the answer can name its source.

It doesn't remove errors. The search can miss the right passage, and the model can misread a good one. So I always plan two measurements: did we find the passage, and did the answer follow it?

### Q2. Walk me through what happens from a question to an answer.

Before any question, the indexing path has run: documents were loaded, cleaned, split into chunks, embedded and stored with their source.

When a question arrives, I first apply the user's permissions as a filter. Then I search, usually by vector and by keyword, and merge the results. The best few chunks go into a prompt with the rules and the question. The model writes an answer with passage numbers. My code checks that these numbers exist, and the app shows the answer with links to the sources.

I log every step: the question, the ids and scores of the chunks, the prompt version and the answer. Without that log, I can't explain a bad answer later.

### Q3. Why split documents into chunks?

For search, for cost and for the reader. One vector for a 40-page document is an average of everything in it, so it matches no question well. A chunk about one subject gives a clear vector.

It also keeps the prompt small. I send the paragraph about refunds and not the whole handbook. And a source link that opens the right paragraph helps the user more than a link to a PDF.

The risk is losing context. If "this doesn't apply to intensive courses" lands in the next chunk, the answer is confidently incomplete. So I split at headings and paragraphs, keep the heading with every chunk, and test the size with real questions.

### Q4. Context windows hold a million tokens. Is RAG dead?

No, but the point where I need it has moved. For a small, stable set of documents I now start by sending everything with prompt caching. It is simpler, and no search can miss anything.

RAG stays necessary in four cases: the collection is larger than the window, it changes all the time, users have different permissions, or the volume makes long prompts too expensive. Also, a long input takes more time to read, and studies found that accuracy drops as the input grows.

So I'd calculate the cost for both and test both on the same questions. If the simple one wins, I'm glad that I don't have to run a pipeline.

### Q5. When would you choose RAG over fine-tuning?

When the problem is missing knowledge. RAG changes what the model can see. Fine-tuning changes how it behaves.

Prices, rules and product details change. With RAG I update a row, and the next answer is right. With a tuned model I would need a new training run, I couldn't show a source, and I couldn't delete one fact when a customer asks.

Fine-tuning makes sense for behaviour: a fixed format, a special tone, or teaching a small model one narrow task. The two can work together. But I'd try prompt, examples and retrieval first, because they can be changed in minutes.

### Q6. A user reports a wrong answer. How do you debug it?

I go through the chain in order. Is the correct information in our documents at all? If not, it is a content problem. Is it complete in one chunk, or did splitting destroy it? Then I look at the log: was this chunk in the prompt?

If it was missing, I run the search alone and look at its place in the ranking. At place 7 with 5 sent, a better query can help, or a reranker, which is a second model that sorts the results again. At place 200, the wording is too different, or a filter removed it.

If the chunk was there, the generation step is the problem: an unclear prompt, contradicting passages, or a model that is too weak. Afterwards the question goes into the test set.

### Q7. What is wrong with this prompt?

```text
You are a helpful assistant with deep knowledge of our school.
Here is some information that may help: {chunks}
Answer the question of the student in a friendly way: {question}
```

It invites guessing. "Deep knowledge of our school" is false, and "may help" tells the model that using the text is optional. When the chunks don't contain the answer, the model will write a friendly invention.

It has no way out, no request for sources, and no borders between the documents and the instructions. A sentence inside a chunk could be read as an instruction.

I'd write: answer only from the passages, say that you don't know if they don't contain the answer and offer the office address, and name the passage number. The passages go into marked tags with numbers. Then I'd test it with questions that have no answer.

### Q8. How many chunks do you send?

I start with about five and measure. I take real questions with a known correct chunk and look at how often it is in the first 3, 5, 10 and 20 results. That curve usually rises fast and then becomes flat.

Then I test the answer quality for the sizes on the flat part, because more chunks can also hurt: they add cost, waiting time and contradictions. I choose the smallest number that keeps the quality.

If the correct chunk is often between places 5 and 30, I don't send 30. I fetch 30 and use a reranker to pick the best five. The Reranking and Query Rewriting topic explains that step.

### Q9. What do you store for each chunk, besides the text and the vector?

The document id and position, so I can link to the source and load the neighbours. The heading path, such as "Fees, Refunds". The tenant or access group, because permissions are filtered in the search itself. The version or the valid-from date of the document.

Then the technical fields: the name of the embedding model, because vectors of different models can't be compared, and a hash of the content, so that an import only embeds what changed.

I decide on these early. Adding a page number later means loading every document again.

### Q10. (Senior) A client wants "a chatbot that knows all our documents". How do you start?

Not with code. I ask for thirty real questions from their inbox and the correct answers. Then we look for the answers in the documents together. Some answers are usually nowhere, or two documents disagree. That is a content job, and the client should know it before they pay for a bot.

Next I ask who may see what, how often things change, and what a wrong answer costs. That decides about permissions, updates and human handover.

Then I build the simplest version that could work, perhaps with everything in the prompt, and show results on their thirty questions. This gives us a shared number, and it makes the next step easy to justify.

> [!SENIOR]
> Put the content owner into the project plan. A RAG system makes gaps and contradictions in the documents visible to customers. Somebody must have the job of fixing them, or the quality will fall after launch whatever you build.

### Q11. (Senior) Your RAG demo impressed everyone, but users are unhappy after launch. Why does that happen so often?

The demo used questions that the builders knew, on clean documents. Real users write three words with a typing mistake, ask follow-ups like "and for children?", and ask things that no document covers.

I'd sample 50 real conversations and sort the bad ones by cause: missing content, search, generation, or something the bot shouldn't handle at all. I expect the biggest group to be search or content, and I let the count decide.

For the future I'd launch to a small group first, log the retrieved passages, and set a target such as "correct passage in the first five for 90% of answerable questions". A demo proves that it can work. Only a test set shows how often.

### Q12. (Senior) What does a RAG answer cost, and where does the time go?

The model call is most of both. Suppose input costs $1 and output $5 per million tokens. A question with 3,000 input and 300 output tokens costs $0.0045. Embedding the question of 20 tokens costs practically nothing, and the search is a database query.

For time I'd expect some tens of milliseconds for the search, often 100 or more for the embedding call, and a second or several for the answer. So I stream the answer and show the sources early.

If I must save, I first cut the chunks to what is needed, then the length of the answer, then I try a smaller model. Each step is checked with the test set, since a cheaper wrong answer isn't a saving.

## Problem solving

### Problem 1: Which step failed?

A clinic's assistant gave three bad answers. Name the failing step and the first fix for each.

1. *"How long must I fast before the blood test?"* The answer was "12 hours". The leaflet in the prompt says 8 hours.
2. *"Can I bring my son?"* The answer was "I don't know". A page "Accompanying persons" exists. The search returned it in place 14, and five chunks are sent.
3. *"What does the check-up cost?"* The answer was "120". The price list has 120 for the short check-up and 190 for the full one. In the stored chunk the names and the prices are in two separate lists.

#### Solution

1. **Generation.** The right passage was there. Ask for a quote of the sentence that was used, and check in code that the quote exists. If it happens often, test a stronger model.
2. **Search.** The user's words differ from the document's. Look at how the vector and the keyword search rank it separately. Then try query rewriting or a reranker over the first 30 results. Sending 15 chunks would hide this one case and make all others more expensive.
3. **Loading.** The table was destroyed before it was indexed. No search or prompt can repair it. Load the price list so that each row keeps its name and price together, and index it again.

One extra point for the interview: the first answer is a medical instruction. For such questions, show the leaflet's own sentence and not only the generated text.

### Problem 2: RAG or everything?

A delivery company has a driver handbook of 90 pages, about 45,000 tokens. It changes twice per year. 200 drivers ask about 4,000 questions per month in total, and everyone may read everything. What do you build?

#### Solution

Everything in the prompt, with caching. The handbook is small, stable and equal for all.

Suppose input costs $1 per million tokens and cached input $0.10. Without cache: 4,000 x 45,000 = 180 million tokens, so $180 per month. With perfect caching, $18. Real use lies between them, because a cache expires after some minutes without traffic. Give the client the range and not the best number.

What would change my mind:

- Different handbooks per country or per contract, because then I must choose per user.
- Ten times the pages or the questions.
- A test that shows missed details in the long prompt.
- Answers that come too slowly, since the model has to read more.

Even without RAG, keep the rest: section numbers in the text so that answers can cite them, a way to say "I don't know", and thirty test questions.

## Recap

- RAG: search your documents, put the best passages into the prompt, let the model answer from them.
- Two paths: indexing runs when documents change, the query path runs while the user waits.
- The model only sees the text of the prompt. It learns nothing.
- The prompt needs a rule to use only the passages, a way to say "I don't know", numbered passages and clear borders.
- A search always returns something, also when nothing fits.
- For a bad answer, first ask whether the right passage was in the prompt. That splits search problems from generation problems.
- Small, stable, shared documents: send everything and cache it. Large, changing or private documents: RAG.
- Collect real questions with known answers before you build, including some without an answer.
