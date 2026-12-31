---
title: Evaluating and Debugging RAG
summary: "How to measure search and answers separately with recall@k, MRR, nDCG and faithfulness, build a question set that survives changes, and find the exact step that broke a wrong answer."
level: advanced
tags: [ai, rag, evaluation, metrics, debugging]
checked: 2026-12-23
---

## Overview

A library has an assistant on its website. It answers from the library's own rules and pages. One morning a member writes: "Your assistant says that Riverside is open on Saturday. I stood in front of a closed door."

Where is the mistake? Perhaps the page is old. Perhaps the search found the wrong branch. Perhaps the right text was found, and the model read the table wrongly. These are three different bugs with three different repairs.

**RAG** (retrieval-augmented generation) has two halves: a **search** that finds pieces of text, called chunks, and a **model** that writes an answer from them. The most important rule of this topic: **measure the two halves separately**.

Interviewers like this subject. "How do you know that it works?" is where many candidates have only "I tried some questions".

## How it works under the hood

### Two halves, two kinds of metric

| Half | Question | Metric |
| --- | --- | --- |
| Search | Was the right chunk found? | Recall@k |
| Search | How high was it? | MRR, nDCG |
| Answer | Is each claim in the chunks? | Faithfulness |
| Answer | Did it answer the question? | Answer relevance |
| Both | Is the answer right? | Correctness |

Search metrics are cheap. They need labels ("this chunk is the right one") but no judge, so you can run them on every change. Answer metrics usually need a person or a judge model.

If search fails, nothing after it can repair the answer. So start there.

### The search metrics in plain words

Suppose the search returns a list, best first, and you know which chunks are relevant.

- **Recall@k**: of all relevant chunks, how many are in the first *k*? For RAG this is the main number, because the model reads all *k* chunks.
- **Precision@k**: of the first *k*, how many are relevant? Low precision means that you pay for noise, and noise can confuse the model.
- **MRR** (mean reciprocal rank): 1 point if the first relevant result is in place 1, 1/2 for place 2, 1/3 for place 3. Take the average over all questions. Good when one right result is enough.
- **nDCG@k**: for relevance in grades, such as 2 = answers it, 1 = helps a little. Each place counts a bit less than the one before. The result is divided by the best possible order, so 1.0 is perfect.

Many RAG questions have exactly one right chunk. Then recall@k for one question is 1 or 0, and the average is also called **hit rate**.

### The answer metrics

**Faithfulness** asks: is the answer supported by the text that the model received? You split the answer into single claims and check each one.

```text
faithfulness = claims supported by the chunks / all claims in the answer
```

**Answer relevance** asks whether the answer deals with the question. "The library has five branches" may be faithful and still no answer to "When are you open?".

Neither of them says that the answer is **correct**. If the page is two years old, a perfectly faithful answer is wrong. For correctness you need a reference answer or a person who knows.

> [!NOTE]
> Tools such as Ragas offer these metrics ready to use, together with context precision and context recall. The names differ slightly between tools, so read how a number is calculated before you compare it or show it to a client.

### Label the evidence, not the chunk

A common first idea is to write down chunk ids: "Question 12 needs chunk 4711". Then you change the chunk size, all ids change, and the labels are worthless. That is exactly the change you wanted to measure.

So label the **evidence**: the document and a short text that a good chunk must contain. For "Is Riverside open on Saturday?" that is the page *Opening hours* and the words "Riverside", "Saturday" and "closed", all in one chunk. Such a label survives every new chunker and every new embedding model.

### Building the question set

Start with 50 questions. Take them from several sources:

1. **Real questions** from logs, mails and the front desk. They are the most valuable, with typing mistakes and all.
2. **Experts**: "Which questions do people get wrong?"
3. **Generated questions**: a model reads a chunk and writes a question for it. This gives many quickly, but they're too easy, because they repeat the words of the chunk. Ask for other wording, and check them by hand.
4. **Questions without an answer** in the documents, about 10 to 20%. The right reaction is "I don't know".

Give each question a **type**: normal text, table, code or name, several facts, no answer. Later you'll read the results per type, because the average hides the interesting part.

### A failure taxonomy

A taxonomy is a fixed list of causes. For a wrong answer, walk along the pipeline and stop at the first step that lost the evidence:

```mermaid
flowchart TD
  A{"Evidence in the documents?"} -->|no| A1["Missing or old content"]
  A -->|yes| B{"Whole in one chunk?"}
  B -->|no| B1["Loading or chunking"]
  B -->|yes| C{"In the top 50?"}
  C -->|no| C1["Search: words, meaning, filters"]
  C -->|yes| D{"In the top 5?"}
  D -->|no| D1["Ranking"]
  D -->|yes| E["Prompt or model"]
```

Now each cause has a repair:

| Lost at | Typical repair |
| --- | --- |
| Documents | Update the content, or answer "I don't know" |
| Chunking | Keep tables whole, add titles |
| Search | Hybrid search, query rewriting, check filters |
| Ranking | Reranker, or send more chunks |
| Model | Clearer prompt, fewer chunks, stronger model |

People often begin at the bottom and rewrite the prompt. In most young systems the evidence is lost much earlier.

> [!NOTE]
> **Coming from mobile or backend:** it's the same habit as debugging a wrong number on a screen. You don't start with the label's font. You check the database, the API answer, the parsing, then the view, and stop at the first place where the value is wrong.

## Code examples

### The four search metrics

```python
import math

def recall_at(k: int, found: list[str], relevant: set[str]) -> float:
    return len(set(found[:k]) & relevant) / len(relevant)

def precision_at(k: int, found: list[str], relevant: set[str]) -> float:
    return len(set(found[:k]) & relevant) / k

def reciprocal_rank(found: list[str], relevant: set[str]) -> float:
    return next((1 / place for place, c in enumerate(found, 1) if c in relevant), 0.0)

def ndcg_at(k: int, found: list[str], grades: dict[str, int]) -> float:
    def dcg(values: list[int]) -> float:
        return sum(v / math.log2(place + 1) for place, v in enumerate(values, 1))
    best = dcg(sorted(grades.values(), reverse=True)[:k])
    return dcg([grades.get(c, 0) for c in found[:k]]) / best
```

Two searches find the same chunks in a different order. `hours` answers the question (grade 2), `holidays` helps a little (grade 1).

```python
grades = {"hours": 2, "holidays": 1}
runs = {
    "A": ["fines", "hours", "rooms", "holidays", "events"],
    "B": ["hours", "holidays", "fines", "rooms", "events"],
}
for name, found in runs.items():
    print(name,
          f"recall@5={recall_at(5, found, set(grades)):.2f}",
          f"precision@5={precision_at(5, found, set(grades)):.2f}",
          f"rr={reciprocal_rank(found, set(grades)):.2f}",
          f"ndcg@5={ndcg_at(5, found, grades):.2f}")
```

```text
A recall@5=1.00 precision@5=0.40 rr=0.50 ndcg@5=0.64
B recall@5=1.00 precision@5=0.40 rr=1.00 ndcg@5=1.00
```

Recall and precision see no difference. The reciprocal rank and nDCG do. If the model reads all five chunks, A and B are nearly equal for you. If you show the list to people, B is clearly better. So the metric depends on who reads the results.

### A small library to test on

The search counts shared words, and rare words count more. It stands for your real search.

```python
import math, re
from collections import Counter

PAGE = """Loans. You can borrow 20 books at a time. A loan runs for 28 days.
You can renew a loan twice, unless another member has reserved the book.

Fines. A late book costs 20 cents per day. Children pay no fines.
A lost book costs its price plus 5 euros for handling.

Opening hours by branch
Branch | Monday to Friday | Saturday
Central | 9 to 20 | 10 to 16
Riverside | 12 to 18 | closed
Hillside | 10 to 18 | 10 to 14"""

SMALL = set("a an and at by do does for how i if in is it my of on or the to".split())

def words(text: str) -> set[str]:
    found = re.findall(r"[a-z0-9]+", text.lower())
    return {w.rstrip("s") for w in found if w not in SMALL}

def search(question: str, chunks: list[str], k: int) -> list[str]:
    seen = Counter(w for c in chunks for w in words(c))
    def score(chunk: str) -> float:
        shared = words(question) & words(chunk)
        points = sum(math.log(1 + len(chunks) / seen[w]) for w in shared)
        return points / math.sqrt(1 + len(words(chunk)))
    return sorted((c for c in chunks if score(c) > 0), key=score, reverse=True)[:k]
```

### Find the broken step automatically

With evidence labels, the walk from the diagram becomes a function.

```python
def has(text: str, evidence: list[str]) -> bool:
    return all(part in text for part in evidence)

def lost_at(question: str, evidence: list[str], chunks: list[str],
            answer: str = "", k: int = 2, pool: int = 50) -> str:
    if not has(PAGE, evidence):
        return "documents"
    if not any(has(c, evidence) for c in chunks):
        return "chunking"
    ranked = search(question, chunks, pool)
    if not any(has(c, evidence) for c in ranked):
        return "search"
    if not any(has(c, evidence) for c in ranked[:k]):
        return "ranking"
    return "ok" if evidence[-1] in answer else "model"

SECTIONS = PAGE.split("\n\n")
print(lost_at("can I bring my dog", ["dog"], SECTIONS))
print(lost_at("how to extend borrowing", ["renew a loan twice"], SECTIONS))
print(lost_at("is Riverside open on Saturday",
              ["Riverside", "Saturday", "closed"], SECTIONS, answer="Yes, 10 to 16"))
```

```text
documents
search
model
```

Three failed questions, three causes. The first needs content or an honest "I don't know". The second needs a search by meaning, since "extend" and "renew" are different words. Only the third is a case for the prompt or the model.

For a question with no answer, turn it round: the case passes when the assistant says that it doesn't know.

### A worked regression

A **regression** is something that worked before and fails after a change. A developer changes the chunker from sections to single lines. The reasons sound good: smaller chunks, fewer tokens, more precise search. Run the same questions before and after, and split by type.

```python
CASES = [
    ("text", "how many books can I borrow", ["20 books"]),
    ("text", "how long is a loan", ["28 days"]),
    ("text", "do children pay for a late book", ["Children pay no fines"]),
    ("text", "I lost a book, what does it cost", ["5 euros for handling"]),
    ("table", "is Riverside open on Saturday", ["Riverside", "Saturday", "closed"]),
    ("table", "Hillside hours on Saturday", ["Hillside", "Saturday", "10 to 14"]),
]

def report(name: str, chunks: list[str], k: int = 2) -> None:
    hits, causes = Counter(), Counter()
    for kind, question, evidence in CASES:
        if any(has(c, evidence) for c in search(question, chunks, k)):
            hits[kind] += 1
        else:
            causes[lost_at(question, evidence, chunks, k=k)] += 1
    total = Counter(kind for kind, _, _ in CASES)
    print(name, {t: f"{hits[t]}/{total[t]}" for t in total}, dict(causes))

LINES = [line for line in PAGE.split("\n") if line]
report("sections", SECTIONS)
report("lines   ", LINES)
```

```text
sections {'text': '4/4', 'table': '2/2'} {}
lines    {'text': '4/4', 'table': '0/2'} {'chunking': 2}
```

Text questions are as good as before. Table questions are all lost, and the cause is "chunking": a row without its header doesn't say which number belongs to Saturday.

In a set of 300 questions with 10 about tables, the total would fall by about 3 points. That looks like noise. The split by type makes it obvious.

The repair keeps the small chunks and writes the header into each row:

```python
def rows_with_header(section: str) -> list[str]:
    title, header, *rows = section.split("\n")
    names = [cell.strip() for cell in header.split("|")][1:]
    result = []
    for row in rows:
        first, *values = [cell.strip() for cell in row.split("|")]
        pairs = ", ".join(f"{n}: {v}" for n, v in zip(names, values))
        result.append(f"{title}. {first}. {pairs}")
    return result

FIXED = [piece for section in SECTIONS for piece in
         (rows_with_header(section) if "|" in section else section.split("\n"))]
print(FIXED[-1])
report("fixed   ", FIXED)
```

```text
Opening hours by branch. Hillside. Monday to Friday: 10 to 18, Saturday: 10 to 14
fixed    {'text': '4/4', 'table': '2/2'} {}
```

Then the two table questions stay in the set forever, so this bug can't return unnoticed.

### Faithfulness with a judge

A judge model lists the claims of an answer, and for each one it copies the sentence that supports it. Your code computes the score and checks that the copied sentence really exists.

```python
from google import genai
from pydantic import BaseModel, Field

class Claim(BaseModel):
    claim: str = Field(description="One fact from the answer, in a short sentence")
    quote: str = Field(description="Exact words from the sources, or empty")

class Claims(BaseModel):
    claims: list[Claim]

RULES = """Split the answer into single claims.
For each claim, copy the exact words from the sources that prove it.
If nothing in the sources proves it, leave the quote empty.
Use only the sources, not your own knowledge."""

client = genai.Client()

def faithfulness(answer: str, chunks: list[str]) -> float:
    sources = "\n\n".join(chunks)
    reply = client.interactions.create(
        model="gemini-helium", system_instruction=RULES,
        input=f"<sources>\n{sources}\n</sources>\n<answer>\n{answer}\n</answer>",
        response_format={"type": "text", "mime_type": "application/json",
                         "schema": Claims.model_json_schema()},
    )
    claims = Claims.model_validate_json(reply.output_text).claims
    good = [c for c in claims if c.quote.strip() and c.quote in sources]
    return len(good) / len(claims) if claims else 1.0

print(faithfulness("Riverside is closed.", ["Riverside. Saturday: closed"]) <= 1)
```

The quote check catches invented evidence. It doesn't catch a real quote that proves something else. So compare the judge with your own labels on about 100 answers before you trust its number. The LLM as a Judge topic shows how.

## Pitfalls and interview traps

> [!TRAP]
> **One score for everything.** "Our RAG has 87%" says nothing about what to repair. Report search and answers separately, and split both by question type.

> [!TRAP]
> **Faithful means correct.** Faithfulness compares the answer with the chunks. If the chunks are old or from the wrong branch, a perfect score goes together with a wrong answer.

> [!TRAP]
> **Testing with questions made from the chunks.** Generated questions repeat the words of the text, so every search looks great. Mix in real questions, and watch their numbers separately.

> [!WARNING]
> Asking a model "Rate this answer from 1 to 10" gives a number that looks like measuring. It moves with the wording of the prompt. Prefer small yes-or-no checks: is this claim supported, is the evidence in the list.

## Interview questions

### Q1. Why do you evaluate retrieval and generation separately?

Because they fail for different reasons and need different repairs. If the right chunk was never found, no prompt can save the answer. If it was found and the answer is still wrong, a better embedding model won't help.

With one total score, I'd be guessing which half to improve. With two, I know where to work this week.

There is also a practical reason. Search metrics need no written answers and no judge, so testing 300 questions is fast and cheap, on every pull request. Answer metrics cost money and time, so I run them on a smaller set or at night. At the end I still check the whole answer, because that is what the user sees.

### Q2. Recall@k or precision@k: which matters more for RAG?

Recall first. A missing chunk can't be repaired later, while an extra irrelevant chunk usually only costs tokens. So I choose *k* where recall stops growing.

But precision isn't free. Each useless chunk costs money on every question, and similar-looking wrong chunks are dangerous: the opening hours of another branch can end up in the answer.

My usual design uses both. The first search aims for recall with 50 or 100 candidates, and a reranker then picks the best few, which raises precision. I measure recall@50 for the first stage and recall@5 for the second. The difference tells me what the ranking loses.

### Q3. What is the difference between MRR and nDCG?

Both look at the order. MRR looks only at the **first** relevant result: place 1 gives 1, place 2 gives a half. It's easy to explain and fits questions with one right document.

nDCG looks at the **whole** list and allows grades, such as "answers it" and "helps a little". Results further down count less, and the score is divided by the best possible order.

For a RAG system where most questions have one right chunk, I use hit rate@k and MRR. For a search page that people read, with several useful results, I use nDCG. It needs graded labels, so it costs more to prepare.

### Q4. What is faithfulness, and what does it not tell you?

It's the share of claims in the answer that are supported by the retrieved text. I split the answer into claims, look for the evidence of each, and count. It finds invented details, which is the main risk in a RAG answer.

It doesn't tell me whether the answer is correct, because the text itself can be wrong or old. It doesn't tell me whether the question was answered. And an assistant that always says "I don't know" makes no unsupported claims, so its score looks excellent.

So I read it together with two others: correctness against a reference answer, and the share of answerable questions that got a real answer.

### Q5. How do you build a test set before the product has users?

I ask the people who answer these questions today: the front desk, support, the mail inbox. An hour with them gives 30 real questions and the ones that go wrong most often.

Then I let a model generate more from the documents, with the instruction to use everyday words and not the wording of the text. I throw away the bad ones by hand. I add questions with no answer in the documents, and I tag every question with a type.

For each I store the evidence and a short reference answer. About 50 are enough to start. After the launch, real questions replace the generated ones step by step, and every reported mistake becomes a new test case.

### Q6. A user reports a wrong answer. Walk me through your debugging.

I open the trace of that answer: the question, the rewritten query, the chunks with their places, the prompt and the output. If we don't store that, adding it is the first task.

Then I follow the evidence. Is the correct fact in our documents, and is it current? Is it complete inside one chunk? Was that chunk in the top 50? Was it among those sent to the model? The first "no" is the cause.

If every answer is "yes", I look at the prompt and the model: conflicting chunks, a table that is hard to read, or an instruction that pushes it to answer in any case.

After the repair I add the question to the test set and run all of it, because a fix for one question often hurts another.

### Q7. What is wrong with this evaluation?

```python
questions = [ask_model(f"Write a question about: {c}") for c in chunks]
score = 0
for question, chunk in zip(questions, chunks):
    if chunk.id in [c.id for c in search(question, k=20)]:
        score += 1
print("Retrieval quality:", score / len(questions))
```

The questions come from the chunks, so they share the words and are much easier than real ones. The number will be too good.

It measures the top 20, but does the product send 20 chunks to the model? If it sends 5, the test must use 5.

It counts an exact chunk id. If two chunks contain the same fact, finding the other one counts as a failure, and with a new chunk size all ids change. There are no questions without an answer, and no split by type.

I'd label evidence and not ids, use real questions, test the *k* of the product, and print results per type together with the failed questions.

### Q8. Recall@5 is 95%, but users complain about the answers. What do you check?

First, whether the test questions look like the real ones. A set of clean, generated questions can show 95% while real users write "sat open riverside??" and get nothing.

If the set is good, the problem is in the second half. I read about 50 real answers with their chunks. Typical findings: the right chunk is there, but a similar wrong one is above it. The answer is correct but misses the exception in the next section. Or it's right, but long and unclear, and people call that wrong too.

I also check what the metric can't see. Was the document itself up to date? Did the user expect an action, such as renewing a loan, and got a text about it?

### Q9. Faithfulness is 98%, and the client still finds wrong answers. Explain.

Faithfulness compares the answer with what the search returned. So the model reads well, and the wrong information comes from the sources or the search.

I'd sort the client's examples. Often the document is old: last year's opening hours are still in the index beside the new ones. Sometimes the text belongs to another branch. Sometimes two documents disagree, and the model silently picked one.

The repairs are in the data: remove old versions, show the date of the source, filter by branch, and tell the user when sources conflict. I'd also add a correctness check with reference answers from the client's staff, so that the report shows the number they care about.

> [!SENIOR]
> Say plainly to the client what a metric does **not** cover. "98% faithful" sounds like "98% correct" to everybody who isn't an engineer. If you don't correct that in the first meeting, you'll explain it in the worst one.

### Q10. How do you evaluate "I don't know"?

I need both kinds of question: answerable ones, and ones where the documents have no answer. Then there are two mistakes to count. The assistant answers although it can't know, or it refuses although the evidence was there.

I report them as two numbers, because they work against each other. A stricter prompt reduces invented answers and increases needless refusals.

Which one is worse depends on the product. For fines or medicine, a refusal with a contact address is much better than a guess. For book tips, a refusal is only annoying. So I agree on the limits with the product owner before I tune the prompt.

### Q11. A change makes answers 40% cheaper, and recall@5 falls from 88% to 86%. Do you ship it?

I don't decide from these two numbers. First, is the difference real? With 100 questions, two points are two questions, and that can be chance. I look at the paired list: which questions got worse and which got better. If five got worse and three better, I read all eight.

Then, what kind are they? If the losses are all in one type, such as tables or fines, the average hides a real problem for some users.

If they are scattered and unimportant, 40% can be worth it, and I'd ship with a flag to a small share of users and watch. If the type matters, I repair that type first and then ship. I also write the decision down, so that nobody rediscovers it in three months.

### Q12. You have two days and no labels. How do you improve an existing RAG system?

Day one is reading. I take 50 real questions with their chunks and answers from the logs, and write for each: fine or wrong, and at which step the evidence was lost. That is slow, but after 50 I know the two biggest causes. The notes are also my first labelled set.

Day two is one repair for the biggest cause, usually in loading, chunk titles or keyword search. I run the 50 questions before and after, and check that nothing broke.

Then I leave three things behind: the question set in the repository, a script that runs it, and a one-page list of the remaining causes with their share.

> [!SENIOR]
> Two days are not enough to make it good, and I'd say so. They are enough to replace opinions with a list of causes. That list is what makes the next two weeks worth paying for.

## Problem solving

### Problem 1: Read a results table

A RAG system was tested on 200 questions. Which repair comes first, and why?

| Type | Questions | Recall@50 | Recall@5 |
| --- | --- | --- | --- |
| Everyday questions | 120 | 97% | 93% |
| Codes and names | 40 | 60% | 55% |
| Several facts | 40 | 95% | 58% |

#### Solution

Look at where each type loses its evidence. Recall is an average, so the counts below are approximate.

```python
rows = {"everyday": (120, 97, 93), "codes": (40, 60, 55), "several": (40, 95, 58)}
for name, (n, at50, at5) in rows.items():
    never_found = n * (100 - at50) / 100
    ranked_low = n * (at50 - at5) / 100
    print(f"{name:9} not found: {never_found:4.1f}   ranked too low: {ranked_low:4.1f}")
```

```text
everyday  not found:  3.6   ranked too low:  4.8
codes     not found: 16.0   ranked too low:  2.0
several   not found:  2.0   ranked too low: 14.8
```

- **Codes: about 16 are never found.** No reranker can repair that, because it only sorts what the search found. Keyword search for codes and names is the repair.
- **Several facts: about 15 are found but ranked too low.** The chunks are in the top 50. A reranker, or sending more chunks for this type, is the repair.
- **Everyday questions** work. Leave them alone, and make sure that the changes don't break them.

Both big groups are nearly equal, so I'd start with the cheaper repair: keyword search needs no extra model call per question. Then I'd run the same table again before touching the ranking. Improving the prompt appears nowhere on this list.

## Recap

- Measure search and answers separately. A total score doesn't tell you what to repair.
- Recall@k is the main search number for RAG. MRR and nDCG measure the order.
- Faithfulness: supported claims divided by all claims. It doesn't mean correct.
- Label evidence (document and text), not chunk ids, so that labels survive changes.
- Mix real, expert and generated questions, add 10 to 20% without an answer, and tag the type.
- Debug along the pipeline: documents, chunking, search, ranking, model. Stop at the first step that lost the evidence.
- Compare before and after on the same questions, per type, and read what broke.
- Every reported mistake becomes a permanent test case.
