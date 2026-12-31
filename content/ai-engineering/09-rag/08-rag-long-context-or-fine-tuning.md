---
title: "RAG, Long Context or Fine-Tuning"
summary: "Four ways to make a model work with your own knowledge, a decision guide with real sums, prompt caching for whole documents, text-to-SQL, combinations and the myths that interviewers test."
level: senior
tags: [ai, rag, long-context, fine-tuning, text-to-sql, cost]
checked: 2026-12-23
---

## Overview

A delivery company wants an assistant for its drivers and its office. The manager says: "Train the AI on our data." But "our data" is four different things:

- a driver handbook with 60 pages, changed twice a year
- 40,000 help articles and reports, changed every day
- a database with parcels, routes and times
- a special way of writing: short, polite, with fixed codes

Each one needs a different solution. Think of a new employee. You can lay the handbook on the desk, show them the archive, give them access to the computer system, or send them to a training course. Nobody sends an employee to a course so that they know where parcel 5512 is.

In interviews, "RAG or fine-tuning?" is a classic question, and "Why do we still need RAG when models read a million tokens?" is the modern version. A good answer begins with the kind of knowledge, and then shows a calculation.

## How it works under the hood

### Four ways, one line each

- **Long context**: put the whole text into the prompt. The model reads everything, every time.
- **RAG** (retrieval-augmented generation): search first, and put only the best pieces into the prompt.
- **Tools and SQL**: the model asks your system for exact data, such as one parcel or a sum.
- **Fine-tuning**: continue the training of a model with your examples, so that its **behaviour** changes.

The first three change what the model **sees**. The last one changes how it **behaves**. That sentence answers half of the interview question.

| | Good for | Weak at |
| --- | --- | --- |
| Long context | Small, stable text; questions about the whole | Cost and speed when it grows |
| RAG | Large, changing text; sources; permissions | "All" and "how many" questions |
| Tools, SQL | Exact, live data; sums | Free text |
| Fine-tuning | Style, format, one narrow task | Facts, especially changing ones |

### A decision path

```mermaid
flowchart TD
  A{"Exact data or sums?"} -->|yes| T["Tool or SQL"]
  A -->|no| B{"Knowledge or behaviour?"}
  B -->|behaviour| P["Prompt and examples first"]
  P --> F["Fine-tune only if tests demand it"]
  B -->|knowledge| C{"Small, stable, same for all?"}
  C -->|yes| L["Whole text plus caching"]
  C -->|no| R["RAG"]
```

"Same for all" is about permissions. If staff and customers may see different parts, the whole text can't be in everybody's prompt.

### Long context: simple, with three limits

A **token** is a small piece of text, about three quarters of an English word. In December 2026 many models accept around a million tokens, which is a shelf of books. So for a 60-page handbook, about 30,000 tokens, you don't need a search system at all. One vendor's advice from 2024 was: below about 200,000 tokens, try the whole text first.

The advantages are real. There's no chunking, no index and no search that can miss something. The model sees the exception on page 48 together with the rule on page 3.

Three limits remain:

1. **Money.** You pay for the whole text on every question. Caching reduces it a lot, but not to zero.
2. **Time.** The model must read everything before the first word. A cached beginning is much faster, a cold one isn't.
3. **Attention.** Models find a fact less reliably as the text around it grows. A 2023 paper called an early form of this "lost in the middle". A study in 2025 measured 18 models, and all of them became less reliable with longer input. Newer models are better, but test yours.

Look at the price list for very long prompts too. Some models charge a higher rate for the **whole** request above a limit, for example above 272,000 tokens at OpenAI in December 2026.

### Prompt caching changes the sum

Providers can keep the processed beginning of a prompt for some minutes. If the next request starts with exactly the same tokens, that part costs a tenth of the normal price or less. So the order matters: rules, then the handbook, then the question at the end.

| December 2026 | How | Kept for |
| --- | --- | --- |
| OpenAI | Automatic | 30 minutes, or 12 hours |
| Claude | You set a marker | 5 minutes, or 1 hour |
| Gemini 4 | Automatic | Not guaranteed |

OpenAI's newer models and Claude charge a bit more than the normal input price for **writing** the cache, 1.25 times for the shorter period. So caching helps when questions come close together. With the short period and one question per hour, you pay the higher price each time and never read from the cache. The Caching topic has the details.

### Fine-tuning: a course, not a library

Fine-tuning shows a model many pairs of input and good output, and adjusts its weights. It learns patterns: tone, format, your categories.

It's a poor way to add facts, for four reasons:

- You can't update one fact. The new price list needs a new training run.
- You can't show a source.
- You can't remove a fact for one user, so permissions are impossible.
- A half-learned fact comes out with full confidence.

It also ties you to one base model, and models are retired. OpenAI closed its self-serve fine-tuning in December 2026. Tuned models keep working only until their base model is switched off. Other routes exist, mainly cloud platforms and open models. The When to Fine-Tune topic covers when it pays.

### Data in tables: let the database calculate

"How many parcels were late last week?" Searching text pieces can't answer this. The top 5 reports don't contain a count of all parcels.

There are two ways to connect the model with the database:

- **Fixed tools**, such as `late_parcels(from_date, to_date)`. You write the query, the model only chooses the values. Safe and testable. Use this for the 20 questions that people really ask.
- **Text-to-SQL**: the model writes the query itself. Flexible, and riskier. It can produce a valid query with the wrong meaning, such as counting cancelled parcels as late.

> [!NOTE]
> **Coming from mobile or backend:** a fixed tool is an API endpoint, and text-to-SQL is giving somebody a database console. You would build endpoints for the app and allow the console only for a few people, with read rights on a copy. The same rule works here.

### Combinations are normal

| Combination | Example |
| --- | --- |
| Search finds the document, whole document in the prompt | A contract with 20 pages |
| Core rules in the prompt, the rest by search | Handbook plus 40,000 articles |
| SQL for the numbers, RAG for the reasons | "How many were late, and why?" |
| RAG with a tuned small model | High volume, fixed answer format |

The first one is underrated. Searching for the right **document** is easier than searching for the right paragraph, and the model then sees everything around it.

## Code examples

### Whole handbook or search: what does a question cost?

Suppose input costs $1 per million tokens, a cached read $0.10, a cache write $1.25 and output $5. An answer has 300 tokens. RAG sends 2,500 tokens per question. `per_write` says how many questions share one cache write before the cache expires.

```python
def usd(tokens: float, price: float) -> float:
    return tokens * price / 1_000_000

ANSWER = usd(300, 5)

def whole(text: int, per_write: int = 0) -> float:
    if not per_write:                                   # no caching
        return usd(text, 1) + ANSWER
    write, reads = usd(text, 1.25), usd(text, 0.10) * (per_write - 1)
    return (write + reads) / per_write + ANSWER

def rag(context: int = 2_500) -> float:
    return usd(context, 1) + ANSWER

print("dollars per 1,000 questions")
print(f"{'text tokens':>11} {'no cache':>8} {'20/write':>8} {'2/write':>8} {'rag':>8}")
for text in (5_000, 30_000, 200_000, 1_000_000):
    row = [whole(text), whole(text, 20), whole(text, 2), rag()]
    print(f"{text:>11,}", *(f"{1000 * x:>8.2f}" for x in row))
```

```text
dollars per 1,000 questions
text tokens no cache 20/write  2/write      rag
      5,000     6.50     2.29     4.88     4.00
     30,000    31.50     6.22    21.75     4.00
    200,000   201.50    33.00   136.50     4.00
  1,000,000  1001.50   159.00   676.50     4.00
```

Read it slowly, because it contains most of the interview answer:

- A text of 5,000 tokens is cheaper with a busy cache than with RAG, and only a little dearer when traffic is low. Searching it would be work for nothing.
- For the 30,000-token handbook, caching brings the cost from about $32 down to $6. RAG costs $4. That difference is too small to justify building a search system.
- With little traffic, the cache helps much less. With two questions per write, the handbook still costs $22.
- For a million tokens, RAG is about 40 times cheaper, even against a busy cache.

### Where is the break-even?

RAG also has a fixed cost: building it, running it and repairing it. Put it into the sum.

```python
def questions_until_rag_pays(text: int, per_write: int, fixed_per_month: float) -> int:
    saving = whole(text, per_write) - rag()
    return round(fixed_per_month / saving) if saving > 0 else -1

for text in (30_000, 200_000):
    n = questions_until_rag_pays(text, per_write=20, fixed_per_month=300)
    print(f"{text:,} tokens: from {n:,} questions per month")
```

```text
30,000 tokens: from 134,831 questions per month
200,000 tokens: from 10,345 questions per month
```

Suppose maintenance costs $300 per month, a few hours of work. For the handbook, RAG saves money only above that very high number of questions. For 200,000 tokens it pays much earlier.

Cost isn't the only reason for RAG. Permissions, sources and daily changes can decide it before any calculation.

### The whole document with caching

OpenAI finds the repeated beginning by itself. You only keep the order, and check that it works.

```python
from openai import OpenAI

client = OpenAI()
HANDBOOK = "# Driver handbook\n" + "Rule: scan each parcel before loading.\n" * 400

RULES = """Answer drivers' questions from the handbook below.
Name the section you used. If the handbook doesn't answer it, say so.

<handbook>
""" + HANDBOOK + "</handbook>"

def ask(question: str) -> str:
    response = client.responses.create(
        model="gpt-6-luna", instructions=RULES, input=question)
    used = response.usage
    cached = used.input_tokens_details.cached_tokens
    print(f"input {used.input_tokens}, from cache {cached}")
    return response.output_text

ask("When do I scan a parcel?")
ask("Who do I call after an accident?")
```

If the second call shows zero cached tokens, something in front of the question changed: a date, a user name, a different order of tools. Move it behind the handbook.

With Claude you add `cache_control` to the system block. With Gemini the order is enough, and `usage.total_cached_tokens` shows the result.

### Text-to-SQL with real limits

The model's SQL is untrusted input. The database must enforce the limits, because checking the text of a query is easy to fool. First a small table, and a **view** that shows only what the assistant may know.

```python
import os
import psycopg
from sqlalchemy import create_engine, text

engine = create_engine(os.environ["DATABASE_URL_SYNC"])
with engine.begin() as conn:
    conn.execute(text("DROP TABLE IF EXISTS parcels CASCADE"))
    conn.execute(text("""
        CREATE TABLE parcels (id int, city text, status text, minutes_late int,
                              customer_phone text)"""))
    conn.execute(text("""
        INSERT INTO parcels VALUES (1, 'Leeds', 'delivered', 0, 'x'),
          (2, 'Leeds', 'delivered', 45, 'x'), (3, 'York', 'cancelled', 90, 'x'),
          (4, 'York', 'delivered', 30, 'x')"""))
    conn.execute(text("""
        CREATE VIEW parcel_facts AS
        SELECT id, city, status, minutes_late FROM parcels"""))
```

```python
def run_query(sql: str, max_rows: int = 50) -> list[tuple] | str:
    with engine.connect() as conn, conn.begin():
        conn.execute(text("SET TRANSACTION READ ONLY"))
        conn.execute(text("SET LOCAL statement_timeout = '2s'"))
        cursor = conn.connection.cursor()
        try:                                       # prepare=True: one statement only
            return cursor.execute(sql, prepare=True).fetchmany(max_rows)
        except psycopg.Error as error:
            return f"error: {str(error).splitlines()[0]}"

print(run_query("SELECT count(*) FROM parcel_facts WHERE minutes_late > 0"))
print(run_query("SELECT count(*) FROM parcel_facts "
                "WHERE minutes_late > 0 AND status = 'delivered'"))
print(run_query("DELETE FROM parcels"))
print(run_query("COMMIT; DELETE FROM parcels"))
print(run_query("SELECT pg_sleep(5)"))
```

```text
[(3,)]
[(2,)]
error: cannot execute DELETE in a read-only transaction
error: cannot insert multiple commands into a prepared statement
error: canceling statement due to statement timeout
```

The last three show the limits at work: no writing, no second statement, and no query that runs for minutes. The second statement matters. Without `prepare=True`, the driver would accept both, and the `COMMIT` would end the read-only transaction before the `DELETE`.

So these limits are only a fence. The real lock is a separate database user that may read **only the views**, on a replica if possible.

Now compare the first two results. Both queries are valid SQL. Only one matches what the manager means by "late": cancelled parcels don't count. No limit in the database can catch that. So write such definitions into the prompt:

```python
import anthropic
from pydantic import BaseModel, Field

class Query(BaseModel):
    meaning: str = Field(description="How you understood the question, in one sentence")
    sql: str = Field(description="One SELECT on parcel_facts, or empty if impossible")

RULES = """Write one PostgreSQL SELECT for the user's question.
View: parcel_facts(id int, city text, status text, minutes_late int)
status is 'delivered', 'cancelled' or 'open'.
"Late" means: status = 'delivered' and minutes_late > 15.
If the view can't answer the question, leave sql empty."""

client = anthropic.Anthropic()

def write_sql(question: str) -> Query:
    response = client.messages.parse(
        model="claude-haiku-5-5", max_tokens=4000, system=RULES,
        messages=[{"role": "user", "content": question}], output_format=Query)
    return response.parsed_output

print(type(write_sql("How many parcels were late in York?")).__name__)
```

Show the `meaning` to the user beside the number: "Delivered more than 15 minutes late, in York". It is the cheapest protection against a right answer to the wrong question.

## Pitfalls and interview traps

> [!TRAP]
> **"We fine-tune the model on our documents."** Training on documents teaches style and vocabulary much better than facts. The result sounds like the handbook and still invents the rule.

> [!TRAP]
> **"Long context has killed RAG."** It removed the need for RAG on **small** collections. It didn't solve permissions, sources, daily changes, or the price of a million tokens per question.

> [!TRAP]
> **"RAG needs a vector database."** RAG needs a good search. That can be keyword search, SQL, or an API call to a system that you already have.

> [!TRAP]
> **"RAG stops hallucination."** It reduces it, because the facts are in front of the model. The model can still misread a chunk, or answer when nothing was found.

## Interview questions

### Q1. RAG or fine-tuning: what is the difference?

RAG changes what the model can see. Fine-tuning changes how it behaves.

With RAG, I search my documents at question time and put the best pieces into the prompt. I can change a document and the next answer is right. I can show the source and respect permissions.

With fine-tuning, I train the model further with examples. It learns a format, a tone or a narrow task such as sorting messages into our categories. It's a bad place for facts, because I can't update or cite a single one.

So knowledge goes to RAG, behaviour goes first to the prompt with examples, and to tuning only when tests show that the prompt isn't enough. They can be combined, but I rarely start there.

### Q2. Models accept a million tokens. Why would you still use RAG?

If the collection is small, I often wouldn't. A 60-page handbook goes into the prompt, with caching, and I have no index to maintain.

RAG comes back for four reasons. Size: many companies have far more than a million tokens. Cost and speed: reading everything for each question is expensive and slow, even with a cache. Permissions: different users may see different documents. And quality: models find facts less reliably in very long input than in a few good paragraphs.

So for me it's a question of size and rules, not of fashion. I do the sum first. And long context makes RAG itself better: I can send whole sections or a complete document, not five tiny pieces.

### Q3. When is "everything in the prompt" the right design?

When the text is small, stable and the same for all users, and when questions come often enough to keep the cache warm. A driver handbook, a product manual or the rules of a club are good examples.

It's also right when questions need the whole text: "Do these terms contradict each other?" or "Summarise the duties of the driver". A search would tear that apart.

The benefits are speed of building and fewer failure points. There's no search that can miss a chunk. I'd still build the test set, because it shows when the text has grown too long. And I'd keep an eye on the size, because a handbook tends to get appendices.

### Q4. A client says: "Train the AI on our company data." What do you do?

I don't correct the word first. I ask what the assistant should be able to do, and collect 20 real questions.

Then I sort them together with the client. Questions about rules need the documents. Questions about orders or sums need the database. Complaints about the style need a better prompt with examples. Usually it becomes clear that nothing needs training.

I explain it with the new employee: the archive, the computer system and the training course are different things. And I name the practical advantage: when a document changes, the answer changes the same day, and every answer shows its source. With training, both would be impossible. Most clients are relieved, because it's also cheaper and faster.

### Q5. What is wrong with this prompt?

```python
prompt = f"""Time: {datetime.now()}  User: {user.name}

{HANDBOOK}

Recent questions of all drivers: {recent_questions}

Question: {question}"""
```

The time and the name are at the top, so the beginning is different for each request. Prompt caching compares from the first token, so it never works, and we pay the full price for the handbook every time.

The recent questions of other drivers don't belong here. They can contain personal data, and they add text that has nothing to do with the question.

There's also no separation between instructions and data, and no instruction for the case that the handbook has no answer.

I'd put the rules and the handbook first, unchanged. After that the date, but only the day and only if it's needed, and the question at the end. Then I check in the usage numbers that cached tokens appear.

### Q6. How does prompt caching change the decision?

It makes the whole-document design affordable for medium sizes. With example prices, a 30,000-token handbook costs about $32 per 1,000 questions without the cache and about $6 with a busy one. RAG would be around $4, so building it for the money makes no sense.

But the discount depends on traffic. If the cache lives for five minutes and a question comes once an hour, we pay the write price each time, which is even higher than normal input.

And it doesn't change everything. A million cached tokens per question are still far more expensive than a few chunks. The limits on attention remain, and so do permissions. So I calculate with a realistic number of questions per cache period, not with the best case.

### Q7. When do you use text-to-SQL, and how do you make it safe?

For questions about numbers in our own database, asked by internal users, when there are too many variants for fixed tools. For customers I prefer fixed tools with parameters, because I can test each one.

For safety, the database enforces the rules. A separate user can read only certain views, without personal columns. The transaction is read-only, accepts one statement, and has a time and a row limit. For several customers, row-level security limits the rows.

The harder problem is meaning. A query can run without an error and count the wrong thing. So I put definitions into the prompt, show the user how the question was understood, and keep a test set of questions with known results. I compare the **results**, not the SQL text, because many queries can be right.

### Q8. How would you decide between two designs with evidence?

I build the cheapest version of both, in a day or two. For a middle-sized collection that means: everything in the prompt with caching, against a simple hybrid search with five chunks.

Then I use the same 50 to 100 questions, split by type: single facts, several facts, questions about the whole text, and questions without an answer. I measure correctness, cost per answer and time to the first word.

Usually the types disagree. Search wins on cost, the whole text wins on questions that need an overview. Then I look at how often each type really occurs.

I also write down what isn't in the numbers: who maintains the index, how often the documents change, and whether permissions are coming next year.

### Q9. Can you combine these approaches? Give an example.

Yes, most real assistants do. For the delivery company, the core driver rules are always in the prompt, cached. The 40,000 articles are searched. Parcel status and counts come from tools that query the database. The model chooses, because each source is described as a tool.

A question such as "Why were so many parcels late in York yesterday, and what do I tell the customers?" uses all of them: a count from the database, reports from the search, and the rules for customer messages from the prompt.

The danger is complexity. Each source can fail and needs its own tests. So I add them one by one, starting with the one that answers the most real questions.

### Q10. How do you find out whether a long prompt hurts quality in your case?

I test with my own text and questions. I take questions whose answer is in one known paragraph, and ask them in three settings: only that paragraph, the paragraph inside a medium text, and inside the full text. The first setting shows what the model can do at best.

I place the paragraph at the beginning, in the middle and near the end, because position can matter. And I use hard cases: similar rules in several sections, such as normal and express parcels, since a unique sentence is too easy to find.

If accuracy falls from the short to the long version, I know what the length costs. Then I can choose: shorten the text, select sections with a search, or use a stronger model.

### Q11. The assistant started with 50 pages in the prompt. Now there are 5,000. How do you migrate?

The signs appear earlier: cost per answer grows, the first word takes longer, and the test set shows wrong answers for text in the middle.

I don't replace everything at once. The core rules that most questions need stay in the prompt. For the rest I add a search and offer it as a source. The interface of the service stays the same, so the app notices nothing.

I run both designs on the same questions and compare per type. Questions about the whole text will probably get worse. For them I prepare summaries, or let the search return complete documents.

Then I move users over in steps with a flag. I'd have prepared one thing from the first day: documents stored cleanly with title, date and permissions, and not one big text in the code.

> [!SENIOR]
> Agree on the trigger for the change in advance: "When the text passes 150,000 tokens or an answer costs more than two cents, we build the search." Then the simple start is a plan, and nobody calls it technical debt later.

### Q12. Your team has a fine-tuned model in production, and the provider retires its base model. What now?

The tuned weights can't move to another model, so I need a replacement. What I can keep is the training data and the test set, and these are the real value.

I look at the deadline, then test in this order. First a current model with a good prompt and a few examples. New small models are often good enough, and then the tuning isn't needed any more. If it fails the tests, I use the old data to tune a new base model, and this time I prefer one with open weights, so nobody can switch it off.

I run old and new side by side on live traffic before the change. And for the next decision I count retirement as a normal cost: each tuned model means repeating this work every year or two.

> [!SENIOR]
> When somebody proposes fine-tuning, ask who will own the training data, the tests and the next migration. If the answer is "the freelancer who leaves in March", choose the prompt.

## Problem solving

### Problem 1: Sort the requests

The delivery company sends six wishes. Choose the approach for each and give the reason in one sentence.

1. "Drivers ask about the rules in the 60-page handbook."
2. "How many parcels did each depot deliver last month?"
3. "Search 40,000 reports, but office reports only for office staff."
4. "Every reply must have our three-line format with a code."
5. "Sort 200,000 messages per day into 12 categories, as cheaply as possible."
6. "Compare this 25-page contract with last year's version."

#### Solution

| Request | Approach | Reason |
| --- | --- | --- |
| 1 | Whole text, cached | Small, stable, same for all drivers |
| 2 | Fixed tool or SQL | A sum over all rows |
| 3 | RAG with a permission filter | Large, changing, different rights |
| 4 | Prompt with examples | Behaviour, and simple enough |
| 5 | Small model, maybe tuned | Narrow task, huge volume, clear labels |
| 6 | Both contracts in the prompt | The question needs the whole text |

Number 5 is the only candidate for training. Even there, start with a small model and a good prompt, and measure. A classic classifier on embeddings may win on price, as the Classification and Routing topic shows. With 200,000 messages per day, you'll soon have the labelled examples to compare all three.

Number 4 is a favourite trap. It sounds like fine-tuning, but a structured output schema and two examples usually solve it in an hour.

In an interview, say which answer would change with one new fact. If drivers of partner companies may see only parts of the handbook, number 1 becomes RAG or separate texts per group.

## Recap

- Ask first what kind of knowledge it is: text, live data or behaviour.
- RAG, long context and tools change what the model sees. Fine-tuning changes how it behaves.
- Small, stable text that all may read: put it into the prompt, with caching and stable text first.
- Large, changing, permissioned or cited text: RAG.
- Counts and live status: fixed tools first, text-to-SQL for internal flexibility.
- For text-to-SQL, the database enforces the limits, and definitions in the prompt protect the meaning.
- Caching depends on traffic. Calculate with realistic questions per cache period.
- Long input costs money, time and some accuracy. Test it with your own questions.
- Fine-tuning needs data, tests and an owner, and the base model will be retired one day.
- Combinations are normal. Add them one by one.
