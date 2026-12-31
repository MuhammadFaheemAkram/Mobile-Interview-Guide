---
title: Find the Bug
summary: "Twenty short pieces of AI code, each with one real fault: broken prompts, lost tool results, wrong search order, misleading evals and limits that limit nothing."
level: advanced
tags: [ai, debugging, code-review, puzzles, interview-practice]
checked: 2026-12-23
---

## Overview

You get a short piece of code and one sentence: "Users say it sometimes goes wrong." You have three minutes. This is a popular interview round, because it looks like the real job.

AI code has a special difficulty: **most of its bugs raise no error.** The search returns results, only the wrong ones. The eval prints a number, only too high. The model answers politely with an order number that doesn't exist. So you can't wait for a stack trace. You have to ask what the code does with a case that the author didn't think of.

Each question below shows the **symptom** first, then the code. There is **one** real fault. The snippets are shortened, so missing logging, limits or error handling is *not* the answer, unless the symptom points to it.

> [!TIP]
> Say your guess aloud before you open the answer: what is wrong, which input shows it, and how you would fix it. If you find something else that worries you, mention it in one sentence and go on. Interviewers like that.

## How to look

### Five questions that find most AI bugs

| Ask | It finds |
| --- | --- |
| What does the model see, **exactly**? | Broken templates, missing facts, lost history |
| Which outcomes does this code not expect? | Refusals, two tool calls, cut answers |
| Do these two things really belong together? | Mixed order, wrong ids, other models |
| What happens on the second call, or with ten at once? | Shared state, keys, limits |
| Who isn't counted? | Evals and cost reports that look too good |

### Three minutes, used well

```mermaid
flowchart TD
  A["Read the symptom twice"] --> B["Follow one real input through the code"]
  B --> C["Follow a second, unpleasant input"]
  C --> D["Name the fault and the input that shows it"]
  D --> E["Fix it, then say which test would catch it"]
```

The last step separates senior candidates. "I'd fix the line" is good. "And I'd add a test with two tool calls in one answer, because our fake always sends one" is better.

> [!NOTE]
> **Coming from mobile or backend:** the closest thing you know is a race condition or a time zone bug. Everything works on your desk, nothing crashes, and the data is quietly wrong for some users. The same habit helps: don't stare at the line, construct the input.

### Where to start

| Area | Questions |
| --- | --- |
| Calling the model | Q1 to Q6 |
| Tools and agents | Q7 to Q10 |
| Search and RAG | Q11 to Q15 |
| Evals | Q16 to Q17 |
| Running it | Q18 to Q20 |

## Interview questions

### Q1. It crashes before the first request

A shop extracts orders from messages. The new prompt has an example of the output. Now every call fails with a `KeyError`.

```python
PROMPT = """Extract the order as JSON, like this:
{"order": "A-17", "items": 2}

Message: {message}"""

def build(message: str) -> str:
    return PROMPT.format(message=message)

build("Two lamps, order B-20, please.")
```

#### Answer

`str.format` treats **every** pair of braces as a placeholder. It reads `{"order": ...}` as a field with the name `"order"` and doesn't find it.

You could double the braces in the example, but the next person will forget it. Better: don't use `format` for texts that contain JSON. Replace one clear marker, or build the message in a function:

```python
RULES = 'Extract the order as JSON, like this:\n{"order": "A-17", "items": 2}'

def build(message: str) -> str:
    return f"{RULES}\n\n<message>\n{message}\n</message>"

print(build("Two lamps, order B-20, please.").count("{"))    # -> 1
```

The better fix goes further: use structured output with a schema, and the example isn't needed at all. A unit test that builds each prompt once would have caught this without a model.

### Q2. Order numbers that don't exist

A delivery company reads complaints. For about one message in ten, the extracted order number isn't in the database, and it isn't in the message either.

```python
from pydantic import BaseModel, Field

class Complaint(BaseModel):
    order_number: str = Field(description="Order number, for example A-1234")
    summary: str = Field(description="The problem in one sentence")
```

#### Answer

The schema **demands** an order number. Many customers don't write one. The model must fill the field, so it invents something that fits the example, such as `A-1234`.

Give it an honest way out, and describe when to use it:

```python
class Complaint(BaseModel):
    order_number: str | None = Field(
        description="Copied exactly from the message. null if it isn't there.")
    summary: str = Field(description="The problem in one sentence")
```

Then check in code: is this text really part of the message, and does the order belong to this customer? A schema guarantees the form of a value, never that it is true.

The test set needs messages **without** an order number. If all examples are complete, this bug is invisible.

### Q3. One message in a thousand

The classifier for a school's inbox runs well for days. Then: `AttributeError: 'NoneType' object has no attribute 'label'`.

```python
def classify(client, message: str) -> str:
    response = client.responses.parse(
        model="gpt-6-luna",
        instructions="Choose the label for a message to the school office.",
        input=message,
        text_format=Label,
        max_output_tokens=2000,
    )
    return response.output_parsed.label
```

#### Answer

`output_parsed` is `None` when the model **refuses** or returns no text. There is no exception at the call. The type hint even says `Label | None`, so a type checker would have warned.

A school gets messages about injuries or bullying. Some of them can trigger a refusal, and these are the messages that must **not** get lost.

```diff
+    if response.output_parsed is None:
+        return "needs_person"
     return response.output_parsed.label
```

Don't return `"other"` here. That would hide the message among the harmless ones. Other providers show the same thing in another way: with Claude, look at `stop_reason == "refusal"`.

### Q4. Every call times out

A developer adds a timeout of 30 seconds to the Gemini client. From then on, every request fails with a timeout, although the model answers in about three seconds.

```python
from google import genai
from google.genai import types

client = genai.Client(http_options=types.HttpOptions(timeout=30))
answer = client.models.generate_content(
    model="gemini-helium", contents="When is the library open?")
```

#### Answer

`HttpOptions.timeout` is in **milliseconds**. The client waits 0.03 seconds.

It should be `timeout=30_000`. The trap is that the OpenAI and Claude SDKs use seconds, and even in the same Google SDK, `interactions.create(timeout=...)` takes seconds.

I'd give the setting a name with a unit, such as `timeout_ms`, in our own configuration. And I'd test it once: a local server that waits two seconds must not cause a timeout, one that waits forever must. A timeout that nobody has ever seen working is only a hope.

### Q5. Strange signs in some answers

A travel app streams text from its backend. English looks fine. In French, Arabic or with emoji, some letters appear as `�`, always in different places.

```python
def read_stream(chunks: list[bytes]) -> str:
    text = ""
    for chunk in chunks:
        text += chunk.decode("utf-8", errors="replace")
    return text

data = "Café ouvert à 9 h".encode()
print(read_stream([data[:4], data[4:]]))         # -> Caf�� ouvert à 9 h
```

#### Answer

Network pieces end anywhere, also in the **middle of a character**. In UTF-8, "é" has two bytes. Here one byte is in the first piece and one in the second, and each half alone is invalid.

An incremental decoder keeps the incomplete rest until the next piece arrives:

```python
import codecs

def read_stream(chunks: list[bytes]) -> str:
    return "".join(codecs.iterdecode(chunks, "utf-8"))    # raises if the end is cut

data = "Café ouvert à 9 h".encode()
print(read_stream([data[:4], data[4:]]))         # -> Café ouvert à 9 h
```

`errors="replace"` made it worse, because it hid the error. The same bug exists in mobile clients: in Dart, use `utf8.decoder` on the stream and not `utf8.decode` on each piece. The test: send the text **one byte at a time**.

### Q6. Someone else's question in my chat

In a clinic's chat, the model sometimes mentions things that the patient never wrote. After each restart of the server it is fine for a while.

```python
def build_messages(question: str, history: list[dict] = []) -> list[dict]:
    history.append({"role": "user", "content": question})
    return history

first = build_messages("I have a rash on my arm.")
second = build_messages("When are you open?")
print(len(second), "|", second[0]["content"])    # -> 2 | I have a rash on my arm.
```

#### Answer

The default `[]` is created **once**, when the function is defined. All callers without a history share the same list. So the second patient's request contains the first patient's text. "Fine after a restart" is the typical hint: state that lives in the process.

```python
def build_messages(question: str, history: list[dict] | None = None) -> list[dict]:
    return [*(history or []), {"role": "user", "content": question}]
```

This version also doesn't change the caller's list.

It is a well-known Python trap, but here it is a data protection incident, not a cosmetic bug. After the fix, find out from the logs which requests were affected. The Ruff rule `B006` finds this pattern.

### Q7. It fails when the model wants two things

A repair shop's assistant uses Claude with tools. "Is my bike ready?" works. "Is my bike ready, and are you open on Saturday?" ends in a 400 error at the next request.

```python
call = next(b for b in message.content if b.type == "tool_use")
result = run_tool(call.name, call.input)
messages.append({"role": "assistant", "content": message.content})
messages.append({"role": "user", "content": [
    {"type": "tool_result", "tool_use_id": call.id, "content": result}]})
```

#### Answer

A model can ask for **several tools in one answer**. The code takes only the first one. But the complete answer goes into the history, so the second call has no result, and the API rejects that.

```python
calls = [b for b in message.content if b.type == "tool_use"]
messages.append({"role": "assistant", "content": message.content})
messages.append({"role": "user", "content": [
    {"type": "tool_result", "tool_use_id": c.id, "content": run_tool(c.name, c.input)}
    for c in calls]})
```

All results go into **one** user message, each with its own id. A failed tool also gets a result, with `is_error: True`.

Why did no test find it? The fake model in the tests always asked for one tool. Add a scripted answer with two.

### Q8. The customer got two refunds

The payment service supports idempotency keys: a second request with the same key has no second effect. The code uses them. Still, some customers get their money twice.

```python
async def refund(order_id: str, cents: int) -> None:
    for attempt in range(3):
        try:
            await payments.refund(order_id, cents, key=str(uuid.uuid4()))
            return
        except TimeoutError:
            await asyncio.sleep(2 ** attempt)
    raise RefundFailed(order_id)
```

#### Answer

The key is created **inside** the loop, so each attempt has a new one. After a timeout nobody knows whether the first request arrived. If it did, the second attempt looks like a new refund.

The key must describe the **action**, not the attempt. Create it before the loop, and store it before the first try, so that a restarted process also uses it:

```python
key = f"refund:{run_id}:{order_id}"      # the same for every attempt
```

With an agent there is a second way to double it: the model can ask for the same refund again in the next step, because the tool reported a timeout. With a key from the run and the order, that repeat is harmless too. If two refunds for one order can be legitimate, the key needs one more part, such as the id of the approval.

### Q9. The tool that only reads our pages

An agent has a tool for reading the company's help pages. A security review says it can be sent to any server.

```python
def allowed(url: str) -> bool:
    return url.startswith("https://docs.example.com")

print(allowed("https://docs.example.com/returns"))          # -> True
print(allowed("https://docs.example.com.other.example/x"))  # -> True
```

#### Answer

A prefix of a **text** is not a check of a **host**. The second address belongs to `other.example`. If a hidden instruction in some document makes the agent open such an address, data can leave in the URL.

Take the address apart and compare the host exactly:

```python
from urllib.parse import urlsplit

def allowed(url: str) -> bool:
    parts = urlsplit(url)
    return parts.scheme == "https" and parts.hostname == "docs.example.com"

print(allowed("https://docs.example.com/returns"))          # -> True
print(allowed("https://docs.example.com.other.example/x"))  # -> False
print(allowed("https://docs.example.com@other.example/x"))  # -> False
```

Redirects need the same check, because an allowed page can send you elsewhere: switch off automatic redirects in the HTTP client, or check each new address. A better tool takes no URL at all, but a page id from a list.

### Q10. Long chats fail now and then

A chat with tools works well at first. When the history has more than 20 entries, some messages fail with a 400 error. A few messages later it works again.

```python
def trim(items: list[dict], keep: int = 20) -> list[dict]:
    return items[-keep:]
```

#### Answer

The cut can fall **between a tool call and its result**. Then the history begins with a result whose call is gone, and the API refuses it. Whether it happens depends on the exact position, so it comes and goes while the chat grows.

Cut only where a new turn begins, at a message from the user:

```python
def trim(items: list[dict], keep: int = 20) -> list[dict]:
    start = max(0, len(items) - keep)
    while start > 0 and items[start].get("role") != "user":
        start -= 1                               # go back to the start of a turn
    return items[start:]

chat = [{"role": "user"}, {"type": "function_call"}, {"type": "function_call_output"},
        {"role": "assistant"}, {"role": "user"}]
print(len(trim(chat, keep=3)), len(trim(chat, keep=1)))      # -> 5 1
```

It keeps a little more than asked, never half a turn. In real code, count tokens and not entries. With Claude, tool results are also user messages, so there you must check for a `tool_result` block too.

### Q11. The last lines are never found

A library indexes its rules. Questions about the short final section, "Lost cards", always get "I don't know", although the text is there.

```python
def chunks(words: list[str], size: int = 4, overlap: int = 1) -> list[list[str]]:
    step = size - overlap
    return [words[i:i + size] for i in range(0, len(words) - size, step)]

text = "loans last four weeks renew it online lost cards fee".split()
print(chunks(text)[-1])        # -> ['weeks', 'renew', 'it', 'online']
```

#### Answer

`range` stops at `len(words) - size`, and `range` never includes its end. So the last piece is **dropped**. A document that fits into one chunk disappears completely, because `range(0, 0)` and `range(0, -2)` are empty.

```python
def chunks(words: list[str], size: int = 4, overlap: int = 1) -> list[list[str]]:
    if not words:
        return []
    step = size - overlap
    last = max(len(words) - overlap, 1)
    return [words[i:i + size] for i in range(0, last, step)]

text = "loans last four weeks renew it online lost cards fee".split()
print(chunks(text)[-1])        # -> ['online', 'lost', 'cards', 'fee']
print(chunks(["closed"]))      # -> [['closed']]
```

The best test checks a **property**, not an example: every word of the document must appear in at least one chunk, for all lengths from 1 to 50. That finds this whole family of mistakes.

### Q12. Search returns the worst matches

A shop uses pgvector. The results have nothing to do with the question. The developer says: "But I only take matches above 0.75!"

```python
distance = Product.embedding.cosine_distance(question_vector)
statement = (
    select(Product)
    .where(distance > 0.75)
    .order_by(distance.desc())
    .limit(5)
)
```

#### Answer

pgvector returns a **distance**, not a similarity. Zero means the same direction, and larger means less related. The code asks for the five products that are furthest away.

```python
statement = (
    select(Product)
    .where(distance < 0.6)           # a limit measured on your own data
    .order_by(distance)
    .limit(5)
)
```

Similarity is `1 - distance`. I'd pick one of the two words for the whole codebase and use it in every variable name.

There is a hint in performance too: an index can only help with ascending order, so the wrong version also scans the full table. A test with three products and one obvious match would have failed at once.

### Q13. Search became random after an "upgrade"

The team reads that a larger embedding model is better, and changes the search function. No error appears. The results are now nearly random.

```python
def index(texts: list[str]) -> list[list[float]]:            # ran in March
    r = client.embeddings.create(model="text-embedding-3-small", input=texts)
    return [d.embedding for d in r.data]

def embed_question(text: str) -> list[float]:                # changed today
    r = client.embeddings.create(
        model="text-embedding-3-large", input=text, dimensions=1536)
    return r.data[0].embedding
```

#### Answer

Documents and questions now live in **two different spaces**. Each model has its own meaning for "dimension 17", so a distance between the two says nothing.

It stays silent because both vectors have 1,536 numbers. The parameter `dimensions=1536` was probably added to make the error message go away. That error was the last protection.

The fix: calculate all documents again with the new model, in a second column or table, then switch both sides together. And put the model name into **one** constant, store it with each row, and filter by it in the query. Then a mix returns no results, which is a much better failure than wrong ones.

### Q14. Small customers get no results

A help desk product searches documents for many companies. Large customers are happy. Small ones often get an empty list, although their documents fit perfectly.

```python
async def search(session, vector, company_id: int):
    rows = await session.scalars(
        select(Doc).order_by(Doc.embedding.cosine_distance(vector)).limit(20))
    return [doc for doc in rows if doc.company_id == company_id][:5]
```

#### Answer

The filter comes **after** the limit. The query takes the 20 nearest documents of *all* companies, and then the code removes the others. A small company rarely has a document among the first 20.

```python
async def search(session, vector, company_id: int):
    rows = await session.scalars(
        select(Doc).where(Doc.company_id == company_id)
        .order_by(Doc.embedding.cosine_distance(vector)).limit(5))
    return rows.all()
```

It's also safer: other companies' data never reaches the Python process.

One follow-up question is likely. With an approximate index, Postgres can apply the `WHERE` after the index scan, and the same symptom returns inside the database. The cure is an iterative scan, which keeps looking until enough rows fit (pgvector 0.8 or newer), partitions, or no vector index for small tenants. The Vector Indexes topic explains it.

### Q15. The right text with the wrong vector

An import job was made faster with parallel calls. Since then, a search for "refund" finds the article about opening hours.

```python
import asyncio

async def embed(text: str) -> str:               # a fake: longer text, slower
    await asyncio.sleep(len(text) / 1000)
    return f"vector of {text}"

async def index(texts: list[str]) -> dict[str, str]:
    tasks = [embed(t) for t in texts]
    vectors = [await done for done in asyncio.as_completed(tasks)]
    return dict(zip(texts, vectors))

print(asyncio.run(index(["opening hours in summer", "refund"]))["refund"])
# -> vector of opening hours in summer
```

#### Answer

`as_completed` returns results in the order in which they **finish**. `zip` then pairs them with the original order. With one slow call, texts and vectors no longer match.

`asyncio.gather` keeps the order of its arguments:

```diff
-    tasks = [embed(t) for t in texts]
-    vectors = [await done for done in asyncio.as_completed(tasks)]
+    vectors = await asyncio.gather(*(embed(t) for t in texts))
```

Batch files have the same trap: providers return results in **any order**, so match them by your own `custom_id` and never by position.

The damage stays after the fix, because the wrong pairs are in the database. All rows from this import must be calculated again. A cheap check for the future: after an import, search for ten texts by themselves. Each one must find itself first.

### Q16. The eval says 100%

The nightly eval shows 100%. On the same day, support reports many failed answers.

```python
def run_eval(cases: list[dict], answer) -> float:
    results = []
    for case in cases:
        try:
            results.append(answer(case["question"]) == case["expected"])
        except Exception as error:
            print("skipped:", error)
    return sum(results) / len(results)

def answer(question: str) -> str:
    if len(question) > 20:
        raise TimeoutError("model too slow")
    return "yes"

cases = [{"question": "Open today?", "expected": "yes"},
         {"question": "Can I return a used lamp?", "expected": "no"}]
print(f"score {run_eval(cases, answer):.0%}")
```

```text
skipped: model too slow
score 100%
```

#### Answer

Cases with an error are **left out of the total**. The score is "correct of those that answered". If half of the calls time out, the number can even go up, because hard questions take longer.

For the user, a timeout is a wrong answer. Count it as one, and report it separately:

```diff
-    results = []
+    results, errors = [], []
...
         except Exception as error:
-            print("skipped:", error)
+            errors.append((case["question"], error))
+            results.append(False)
```

Then print three numbers: score, errors and number of cases. A pipeline should also stop when more than a few percent are errors, because then the run measured the network and not the prompt.

The general rule for any rate: **ask who is missing from the bottom of the fraction.**

### Q17. The new version always wins

A judge model, a model that grades answers, compares two texts. The new prompt wins 68% of the comparisons. Then someone compares the old prompt with itself, and "the second one" still wins 64%.

```python
JUDGE = """Which answer helps the customer more? Reply with A or B.
Question: {question}
Answer A: {a}
Answer B: {b}"""

def new_wins(case: dict) -> bool:
    prompt = JUDGE.format(question=case["q"], a=case["old"], b=case["new"])
    return ask_judge(prompt) == "B"
```

#### Answer

The new answer is always in **position B**, and this judge prefers the second position. So the eval measures the place, not the quality. Judges can also prefer the first position. What matters is that the position has an influence at all.

Ask twice with swapped places, and count only what survives:

```python
def compare(case: dict) -> str:
    first = ask_judge(fill(case, a=case["old"], b=case["new"]))
    second = ask_judge(fill(case, a=case["new"], b=case["old"]))
    if (first, second) == ("B", "A"):
        return "new"
    return "old" if (first, second) == ("A", "B") else "tie"
```

The test that found the problem is worth keeping: compare a version **with itself** regularly. If the result isn't close to a tie, don't trust the judge. The LLM as a Judge topic covers the other biases.

### Q18. The limit that limits nothing

The provider allows few parallel calls, so the code uses a semaphore, a counter that lets only a few tasks in at once. The 429 errors (too many requests) stay.

```python
import asyncio

running = peak = 0

async def call_model(text: str) -> None:
    global running, peak
    running += 1
    peak = max(peak, running)
    await asyncio.sleep(0.01)
    running -= 1

async def translate(text: str) -> None:
    limit = asyncio.Semaphore(3)
    async with limit:
        await call_model(text)

async def main() -> None:
    await asyncio.gather(*(translate(f"text {i}") for i in range(40)))

asyncio.run(main())
print("at the same time:", peak)                 # -> at the same time: 40
```

#### Answer

Each call creates **its own** semaphore. Every one has three free places and one guest. They must share one:

```python
class Translator:
    def __init__(self, parallel: int = 3):
        self.limit = asyncio.Semaphore(parallel)

    async def translate(self, text: str) -> None:
        async with self.limit:
            await call_model(text)
```

Now the peak is 3. The test is the counter above, and it takes five lines.

A follow-up that interviewers like: this works for one process. With four workers, the real limit is 12, and a second service with the same key isn't counted at all. For an exact limit, keep the counter in Redis or let one process do all the calls.

### Q19. The cache works on my laptop

Answers to public questions are cached in Redis. On the laptop, the hit rate is 60%. In production, with several workers and a few restarts per day, it stays far below that.

```python
def cache_key(prompt_version: str, question: str) -> str:
    text = f"{prompt_version}|{question.strip().lower()}"
    return f"answer:{hash(text)}"
```

#### Answer

Python's `hash()` for text is **different each time Python starts**. It gets a random start value, as a protection against attacks on dictionaries. So worker 1 writes a key that a separately started worker 2 never finds, and after a restart all old keys are useless. On a laptop, one process runs all day, and it works.

Use a hash that is the same everywhere:

```python
import hashlib

def cache_key(prompt_version: str, question: str) -> str:
    text = f"{prompt_version}|{question.strip().lower()}"
    return f"answer:{hashlib.sha256(text.encode()).hexdigest()[:32]}"

print(cache_key("v3", " Open today? ") == cache_key("v3", "open today?"))   # -> True
```

The same mistake breaks A/B tests: with a text id, `hash(user_id) % 100` puts the same person into another group after each restart. The test must start **two processes** and compare their keys.

### Q20. The invoice is higher than our report

The dashboard adds up the tokens of all streamed answers. The provider's invoice is always a few percent higher. The difference grows in weeks with long answers.

```python
async def stream_answer(client, question: str):
    stream = await client.responses.create(
        model="gpt-6-luna", input=question, max_output_tokens=1500, stream=True)
    async for event in stream:
        if event.type == "response.output_text.delta":
            yield event.delta
        elif event.type == "response.completed":
            await save_usage(event.response.usage)
```

#### Answer

A stream can end in more than one way. If the answer reaches the output limit, the last event is `response.incomplete`, not `response.completed`. These answers are paid for, and they are the **most expensive** ones, but nobody saves them.

```diff
-        elif event.type == "response.completed":
-            await save_usage(event.response.usage)
+        elif event.type in ("response.completed", "response.incomplete",
+                            "response.failed"):
+            if event.response.usage:
+                await save_usage(event.response.usage)
```

There is a second gap: if the user closes the app, the generator stops early and no final event arrives. Save a row when the request **starts**, and fill it in at the end. Rows that stay open are then visible.

The user should also see that an answer was cut. Reconcile your own report with the invoice once per month. A constant difference always has a reason.

## Recap

- Most AI bugs raise no error. Start from the symptom and build an unpleasant input.
- Look at the exact request: templates, required fields, shared history.
- Expect refusals, two tool calls, cut answers and more than one end of a stream.
- A key belongs to the action, not to the attempt.
- Keep pairs together: text and vector, call and result, question and model.
- Filter before you limit. Small distance means near.
- In evals, ask who isn't counted and what the position does.
- State per call limits nothing, state per process isn't shared.
- Finish with the test that would have caught it.
