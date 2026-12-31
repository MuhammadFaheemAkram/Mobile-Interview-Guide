---
title: Code-Based Graders
summary: "Scoring model output with plain Python: tolerant comparison, set and field F1, format rules, executing SQL, tool-call checks, and a small async runner with cost and latency."
level: advanced
tags: [ai, evals, python, metrics, pydantic-evals]
checked: 2026-12-23
---

## Overview

A delivery company uses a model to read messages such as "2 boxes, 14,5 kg, to the harbour office before noon" and to fill in a form. Is the answer right? You don't need another model to decide that. You know the right weight, so you compare two numbers.

A **grader** is a function that turns an output into a score. A **code-based grader** is written in plain code, without a model. It is free, takes milliseconds and always gives the same verdict for the same output.

So the order in practice is: first code, then a model as a judge for what code can't see, and people to check both. Interviewers want to see that you don't reach for a judge model when `==` would do, and that you know why `==` alone is often unfair.

## How it works under the hood

### Make the output gradable first

The best trick comes before the grader. Free text is hard to check, and structured output is easy. Compare these two answers:

```text
The parcel weighs about fourteen and a half kilos and should arrive by noon.
{"weight_kg": 14.5, "deadline": "12:00", "place": "harbour office"}
```

If the product needs text for the customer, ask for both: the fields and the message. Code checks the fields, and only the message needs a judge or a person.

### The ladder of graders

| Grader | Use it for | Weak point |
| --- | --- | --- |
| Exact match | Labels, ids, yes or no | Harmless differences |
| Normalised match | Names, dates, codes | Rules must be written |
| Number with tolerance | Weights, amounts | Choosing the tolerance |
| Set or field F1 | Lists, records | One number hides which part |
| Rules on text | Must or must not appear | Synonyms, negation |
| Format check | JSON, length, language | Says nothing about truth |
| Run it | SQL, code, formulas | Needs a safe sandbox |
| State check | Tools and agents | Needs a test system |

Take the first one that is fair for your case. Fair means that a good answer passes in every form that you would accept from a colleague.

### Two ways to be wrong

A grader can make two mistakes, and they have different effects:

- **Too strict:** it fails good answers. You waste time on problems that don't exist, and an improvement can look like a loss.
- **Too loose:** it passes bad answers. This is worse, because nobody reads the passes.

"Contains `14.5`" is too strict for "14,5 kg" and too loose for "14.5 kg is **not** possible". So graders need tests as well: a few known good answers in strange forms and a few known bad ones.

### Pass, score and reason

A useful grader returns three things: a verdict (pass or fail), sometimes a number between 0 and 1, and a **reason**. The reason saves hours. "expected 14.5, got 145" shows a decimal comma problem at once.

Keep one grader per question. If format, weight and tone are mixed into one score, a value of 0.67 tells you nothing.

### What code can't see

Code doesn't notice a rude tone, a correct but useless answer, or a claim that isn't supported by the source. Don't fight this with fifty regular expressions. When the third exception to a rule appears, it is time for a judge model (next topic) or a structured field.

### Latency and cost are graders too

Each run can also record the duration, the tokens and the number of model calls. Give them limits like any other check: "95% of the cases under 4 seconds", "under $0.002 per case". Without them, a prompt that is three times longer wins each comparison by a small margin, and the bill arrives later.

```mermaid
flowchart LR
  A["Cases"] --> B["Runner"]
  B --> C["System under test"]
  C --> D["Output, time, tokens"]
  D --> E["Graders"]
  E --> F["Report by group"]
```

## Code examples

### Normalise, then compare

**Normalising** means bringing both sides into one form before the comparison.

```python
import unicodedata
from decimal import Decimal, InvalidOperation

def norm(text: str) -> str:
    text = unicodedata.normalize("NFKC", text).casefold()
    return " ".join(text.replace("-", " ").strip(" .!").split())

def number(text: str) -> Decimal | None:
    raw = text.lower().removesuffix("kg").strip().replace(",", ".")
    try:
        return Decimal(raw)
    except InvalidOperation:
        return None                        # "1.250,00" lands here: ask, don't guess

def close(got: str, want: str, tolerance: str = "0.05") -> bool:
    a, b = number(got), number(want)
    return a is not None and b is not None and abs(a - b) <= Decimal(tolerance)

print(norm("  Harbour-Office. ") == norm("harbour office"))
print(close("14,5 kg", "14.5"), close("145", "14.5"), close("heavy", "14.5"))
```

```text
True
True False False
```

One form still slips through: "1,250" with a thousands comma becomes 1.25. So ask the model for one number format.

Normalise only what really doesn't matter. Removing spaces from phone numbers is fine. Removing the minus sign from amounts makes a refund equal to a charge.

### Lists: precision, recall and F1

The model lists the services in an order: `express`, `fragile`, `insurance`. Order doesn't matter, and an answer can be partly right. **Precision** asks how many of the listed items are right. **Recall** asks how many of the right items were found. **F1** combines them, and it is low if either one is low.

```python
def set_scores(got: set[str], want: set[str]) -> dict[str, float]:
    if not got and not want:
        return {"precision": 1.0, "recall": 1.0, "f1": 1.0}
    hits = len(got & want)
    precision = hits / len(got) if got else 0.0
    recall = hits / len(want) if want else 0.0
    f1 = 2 * hits / (len(got) + len(want))
    return {"precision": round(precision, 2), "recall": round(recall, 2),
            "f1": round(f1, 2)}

print(set_scores({"express", "fragile"}, {"express", "fragile", "insurance"}))
print(set_scores(set(), set()))
```

```text
{'precision': 1.0, 'recall': 0.67, 'f1': 0.8}
{'precision': 1.0, 'recall': 1.0, 'f1': 1.0}
```

The empty case needs a decision. If the message names no service and the model lists none, that is a perfect answer. Many homemade graders give 0 here.

### Records: one result per field

For a record, use a small table of rules: each field gets its own comparison.

```python
FIELDS = {
    "place": lambda got, want: norm(got) == norm(want),
    "weight": close,
    "services": lambda got, want: set(got) == set(want),
}

def grade_record(got: dict, want: dict) -> dict[str, str]:
    """Return only the wrong fields, each with a reason."""
    wrong = {}
    for name, same in FIELDS.items():
        a, b = got.get(name), want.get(name)
        if a is None or b is None:
            ok = a is b                    # both empty is right
        else:
            ok = same(a, b)
        if not ok:
            wrong[name] = f"expected {b!r}, got {a!r}"
    return wrong

want = {"place": "Harbour office", "weight": "14.5", "services": ["express"]}
print(grade_record({"place": "harbour office", "weight": "145",
                    "services": ["express"]}, want))
```

```text
{'weight': "expected '14.5', got '145'"}
```

Count each field over all cases. The Extraction Pipelines topic shows why "all fields right" is much lower than the average field.

### Rules on text

For free text, keep the rules few and close to the harm:

```python
import re

PRICES = {Decimal("6.90"), Decimal("12.50")}        # the only real prices
NUM = r"(\d+(?:[.,]\d{1,2})?)"
PRICE = re.compile(rf"€ ?{NUM}|{NUM} ?(?:€|euros?\b)")  # "€11" and "11 euros"

def text_problems(answer: str, max_words: int = 60) -> list[str]:
    problems = []
    if len(answer.split()) > max_words:
        problems.append("too long")
    for match in PRICE.finditer(answer):
        amount = match[1] or match[2]
        if number(amount) not in PRICES:
            problems.append(f"price not in list: {amount}")
    if re.search(r"\{\w+\}|\bNone\b|\[\w+ name\]", answer):
        problems.append("unfilled placeholder")
    return problems

print(text_problems("Express costs 12,50 euros, standard 6.90 €."))
print(text_problems("Dear {name}, express is €11."))
```

```text
[]
['price not in list: 11', 'unfilled placeholder']
```

The price rule is strong because it compares with **data** and not with wording. These rules also need no expected answer, so they can run on live traffic.

### SQL: compare results, not text

If the model writes SQL, two different queries can both be right. So run both on a small test database and compare the rows.

```python
import sqlite3
from collections import Counter

db = sqlite3.connect(":memory:")
db.executescript("""
create table parcels (id integer, city text, days integer);
insert into parcels values (1,'Turin',2),(2,'Turin',5),(3,'Bergen',1),(4,'Bergen',1);
""")
db.execute("pragma query_only = on")                # writing now fails

def rows(sql: str):
    return db.execute(sql).fetchmany(1000)

def grade_sql(got: str, want: str, ordered: bool = False) -> str:
    try:
        a = rows(got)
    except sqlite3.Error as error:
        return f"fail: {error}"
    b = rows(want)
    return "pass" if (a == b if ordered else Counter(a) == Counter(b)) else "fail: rows"

GOLD = "select city, avg(days) from parcels group by city"
print(grade_sql("SELECT city, SUM(days)*1.0/COUNT(*) FROM parcels GROUP BY 1", GOLD))
print(grade_sql("select city, max(days) from parcels group by city", GOLD))
print(grade_sql("delete from parcels", GOLD))
```

```text
pass
fail: rows
fail: attempt to write a readonly database
```

The `Counter` compares rows without order but keeps duplicates, which a `set` would lose. Only ask for the order if the question does ("the slowest first").

A wrong query can still return the right rows by accident, for example when the test data has no `NULL` and no ties. So the test database needs awkward rows. The `pragma` is enough for a demo only, because a query could switch it off. For real systems, use a separate database with a read-only user, a timeout and a row limit.

Generated **program code** is the same idea: run it against unit tests, but always in a sandbox (a container without network, secrets or your files).

### Tool calls

For an assistant with tools, check the call and its arguments. Compare only the arguments that matter, because free text such as a note may vary.

```python
def grade_calls(calls: list[tuple[str, dict]], must: list[tuple[str, dict]],
                never: set[str] = frozenset()) -> list[str]:
    problems = [f"forbidden tool: {name}" for name, _ in calls if name in never]
    left = list(calls)
    for name, wanted in must:
        match = next((c for c in left if c[0] == name
                      and wanted.items() <= c[1].items()), None)
        if match:
            left.remove(match)
        else:
            problems.append(f"missing: {name} with {wanted}")
    return problems

calls = [("find_parcel", {"id": 311}),
         ("change_address", {"id": 311, "city": "Bergen", "note": "called us"})]
print(grade_calls(calls, must=[("change_address", {"id": 311, "city": "Bergen"})]))
print(grade_calls(calls, must=[], never={"change_address"}))
```

```text
[]
['forbidden tool: change_address']
```

The first check doesn't care that the model looked up the parcel before. A test that demands an exact list of steps fails good runs that took another way. For agents, the final state in the database is the better check: see the Evaluating Agents topic.

### A small async runner

Model calls spend their time waiting, so run several at once with a limit. One broken case must not stop the run. The Python track covers `TaskGroup` and semaphores.

```python
import asyncio, time
from dataclasses import dataclass

@dataclass
class Result:
    case: str
    group: str
    problems: list[str]
    seconds: float
    dollars: float
    error: str = ""                        # no verdict: the call itself failed

async def run_case(case: dict, system, grade, gate: asyncio.Semaphore) -> Result:
    async with gate:
        start = time.perf_counter()
        result = Result(case["id"], case["group"], [], 0.0, 0.0)
        try:
            async with asyncio.timeout(30):
                output, tokens_in, tokens_out = await system(case["input"])
            # example prices: $1 input, $5 output per million tokens
            result.dollars = (tokens_in * 1 + tokens_out * 5) / 1_000_000
            result.problems = grade(output, case["want"])
        except Exception as error:         # timeout, API error, broken grader
            result.error = type(error).__name__
        result.seconds = time.perf_counter() - start
        return result
```

Errors get their own field, so that "the provider was down" is not counted as "the model was wrong".

```python
async def run_all(cases, system, grade, parallel: int = 8) -> list[Result]:
    gate = asyncio.Semaphore(parallel)
    async with asyncio.TaskGroup() as group:
        tasks = [group.create_task(run_case(c, system, grade, gate)) for c in cases]
    return [task.result() for task in tasks]

def report(results: list[Result]) -> None:
    graded = [r for r in results if not r.error]
    for name in sorted({r.group for r in graded}):
        part = [r for r in graded if r.group == name]
        print(f"{name:9}{sum(not r.problems for r in part)}/{len(part)}")
    for r in results:
        if r.error or r.problems:
            print(f"{r.case}: {r.error or ', '.join(r.problems)}")
    print(f"no verdict: {len(results) - len(graded)} of {len(results)}")
    slowest = sorted(r.seconds for r in results)
    p95 = slowest[max(0, round(0.95 * len(slowest)) - 1)]
    print(f"cost ${sum(r.dollars for r in results):.4f}, p95 under 1 s: {p95 < 1}")
```

**p95** is the time that 95% of the cases stay under. Now a scripted system instead of a model:

```python
CASES = [{"id": f"w{i}", "group": "weight", "input": f"{i} kg", "want": str(i)}
         for i in range(1, 6)] + [
         {"id": "odd", "group": "unusual", "input": "half a kilo", "want": "0.5"},
         {"id": "down", "group": "unusual", "input": "CRASH", "want": "1"}]

async def fake_system(text: str):
    await asyncio.sleep(0.01)
    if text == "CRASH":
        raise ConnectionError
    return text.split()[0], 800, 40        # output, input tokens, output tokens

def exact(got: str, want: str) -> list[str]:
    return [] if got == want else [f"expected {want}, got {got}"]

report(asyncio.run(run_all(CASES, fake_system, exact)))
```

```text
unusual  0/1
weight   5/5
odd: expected 0.5, got half
down: ConnectionError
no verdict: 1 of 7
cost $0.0060, p95 under 1 s: True
```

Save the results as JSON with the commit, the prompt version and the model id. Then two runs can be compared case by case.

### pytest or a runner?

| | pytest | Eval runner |
| --- | --- | --- |
| Good for | Checks that must always pass | Rates, comparisons |
| One failing case | Build is red | One point less |
| Repeats, cost, groups | You build them | Usual features |

A good compromise is one pytest test per suite, not per case: it runs the suite and asserts `pass_rate >= 0.9` and `forbidden == 0`. Keep these tests behind a marker, so the normal test run stays fast and free.

### The same with pydantic-evals

You don't have to write the runner yourself. `pydantic-evals` is an open-source library that works on any function, not only on Pydantic AI agents.

```python
from dataclasses import dataclass
from pydantic_evals import Case, Dataset
from pydantic_evals.evaluators import (
    EqualsExpected, EvaluationReason, Evaluator, EvaluatorContext, MaxDuration)

@dataclass
class MaxWords(Evaluator[str, str]):
    limit: int
    def evaluate(self, ctx: EvaluatorContext[str, str]) -> EvaluationReason:
        count = len(ctx.output.split())
        return EvaluationReason(count <= self.limit, f"{count} words")

async def sort_message(text: str) -> str:            # call your model here
    return "delay" if "late" in text else "other"

dataset = Dataset(name="messages", cases=[
    Case(name="late", inputs="My parcel is late", expected_output="delay"),
    Case(name="lost", inputs="The box never came", expected_output="lost"),
], evaluators=[EqualsExpected(), MaxWords(limit=1), MaxDuration(seconds=2)])

report = dataset.evaluate_sync(sort_message, progress=False, max_concurrency=5)
for case in report.cases:
    print(case.name, {name: a.value for name, a in case.assertions.items()})
print(round(report.averages().assertions, 2))
```

```text
late {'EqualsExpected': True, 'MaxWords': True, 'MaxDuration': True}
lost {'EqualsExpected': False, 'MaxWords': True, 'MaxDuration': True}
0.83
```

Look at the last number: 0.83 looks good, and half of the messages were sorted wrongly. The average mixes three questions. Always report the important check alone.

## Pitfalls and interview traps

> [!TRAP]
> **One average over different checks.** Easy checks (valid JSON, short enough) nearly always pass and hide the failing one. Report each grader separately.

> [!TRAP]
> **Checking for a word and forgetting negation.** "We can **not** offer a refund" contains "refund". If the meaning matters, use a structured field or a judge.

> [!TRAP]
> **Counting API errors as wrong answers.** A provider outage then looks like a quality drop. Keep a separate status, retry, and declare the run invalid if too many cases had errors.

> [!TRAP]
> **Never testing the grader.** Feed it known good and known bad outputs. If a deliberately wrong answer passes, the 95% on the dashboard is worth nothing.

> [!WARNING]
> Don't run generated SQL or code with the rights of your own account. A read-only user, a test database, a timeout and a sandbox are part of the grader.

## Interview questions

### Q1. When do you use a code-based grader and when a judge model?

I use code whenever the right answer can be written as a rule: labels, numbers, dates, valid JSON, a forbidden price, a database state. Code is free, instant and gives the same verdict each time, so I can run it on every commit and even on live traffic.

A judge model comes in where meaning matters: is the statement supported by the source, does the reply answer the question, is the tone right? It costs money, it makes mistakes, and it must be compared with human labels first.

Often I can move work from the second group to the first. If the assistant returns `refund_allowed: false` next to its text, I check the field in code. The judge then has one small question left: does the text say the same?

### Q2. Exact match says 70%, but your colleague says the answers are fine. What happened?

Probably the grader is too strict. Typical reasons are capital letters, "14,5" against "14.5", another date format, an extra full stop, or a synonym. I read the failures and sort them into real errors and harmless differences.

Then I normalise both sides before comparing: Unicode form, case, spaces, number and date parsing. For amounts I use `Decimal` and a tolerance that makes sense for the business, often zero for invoices.

Each rule makes the grader looser, so I also test it with wrong answers that must still fail, such as "145" for "14.5". And I report that the jump from 70% to 88% came from the grader and not from a better model.

### Q3. Explain precision, recall and F1 for a list that a model extracts.

Say a message mentions three services and the model lists four, of which two are right. Precision is 2 of 4: how much of the output is right. Recall is 2 of 3: how much of the truth was found. F1 is their harmonic mean, here 0.57, and it is low when either one is low.

I look at both parts and not only at F1, because the errors have different costs. If the list creates paid extras on an invoice, wrong items are worse, so precision matters more. If it lists allergies, a missing item is dangerous, so I watch recall.

I also define the edge case: nothing expected and nothing found counts as correct. Otherwise empty messages pull the score down for no reason.

### Q4. How do you grade SQL that a model wrote?

I run it and compare the result with that of a trusted query. The text of the SQL is no good measure, since many different queries are right.

The details matter. I compare rows as a multiset, so order is ignored but duplicates count, unless the question asks for an order. I allow small differences for floats. The test database is small and nasty: NULLs, ties, empty groups, two people with the same name. Otherwise a wrong query passes by luck.

For safety it runs with a read-only user on a separate database, with a timeout and a row limit. I count "query failed" separately from "wrong rows". The first can often be fixed with a retry that shows the error, and the second means that the question or the schema was misunderstood.

### Q5. What is wrong with this grader?

```python
def grade(answer: str, expected: str) -> float:
    if expected.lower() in answer.lower():
        return 1.0
    return difflib.SequenceMatcher(None, answer, expected).ratio()
```

The first rule accepts "It is not 12 euros" when "12" is expected, and "112 euros" as well. It also accepts an answer that lists every possible value. So it passes bad answers.

The second part measures how similar the letters are and not the meaning. "Delivery is possible on Sunday" and "Delivery is impossible on Sunday" get a very high value. And the function mixes a clear yes or no with a vague number, so an average of 0.8 can't be explained to anybody.

I would ask for a structured value and compare that, with parsing for numbers. For the text I would use a few explicit rules or a judge with a yes or no question. Each check returns a reason, and I would write tests with exactly these tricky sentences.

### Q6. How do you design an eval runner?

The core is simple: load cases, call the system with limited parallelism, grade, write a report. The quality is in the details. Each case has a timeout and its own error handling, so that one failure doesn't stop the run. API errors are a separate status.

It stores everything needed to understand a result later: commit, prompt version, model id, output, verdict with reason, duration, tokens. It prints groups and failures first, and the average last. It can repeat a case several times and run only selected groups.

I add a cost limit and a cache for unchanged inputs, because developers run it often. I start with about 80 lines of my own or a small library, and move to a platform when several people need to look at the results.

### Q7. Do you put evals into pytest?

Partly. For behaviour that must always hold, pytest is a good place: no forbidden tool, valid schema, no price outside the list. One failure should stop the build.

For quality rates, one pytest test per case is a bad fit. With 100 cases at 92%, the build is red every day, and people start to ignore it. So I use one test for the suite that asserts a minimum rate and zero critical failures, or a separate runner with a comparison to the last version.

In both cases the tests that call a real model are marked and don't run by default, because they cost money and need a network. The normal unit tests use a fake model and stay fast.

### Q8. How do you check the tool calls of an assistant?

I check three things. The right tool was called with the arguments that matter, for example the correct parcel id and city. No forbidden tool was called, such as a refund without a confirmation. And the number of calls stays under a limit.

I don't demand an exact sequence. If the model first searches for the parcel and then changes the address, that is as good as the direct way. Strict sequences break with every new model, although the results are right. Optional text arguments are ignored or checked loosely.

For calls that change something, I prefer to check the effect: after the run, does the test database have the new address, and is everything else unchanged? This also catches a correct call whose execution failed, while the assistant told the customer that everything is done.

### Q9. Which checks can run on live traffic?

All checks that need no expected answer. The output is valid against the schema, prices and dates in the text exist in the data that was sent, cited document ids are real, no placeholder is left, the length and language are right, and there is no personal data of another customer.

They are cheap, so I can run them on every answer. Some of them can even block: a wrong price is replaced by a safe message before the customer sees it. Then the check is a **guardrail**. The same function in an offline run is an eval grader.

The numbers over time matter too. If "price not in list" goes from 0.1% to 2% on a Tuesday, something changed: a model, a document or a data feed. I get an alert before the first complaint.

### Q10. (Senior) Your eval suite takes 40 minutes and costs $30 per run. The team stops using it. What do you do?

A suite that nobody runs has no value, so speed is a requirement. First I measure where time and money go. Often it is one part: a large judge model on all cases, five repeats for everything, or no parallelism.

Then I split it. A **fast set** of 30 to 50 cases with code graders runs on each pull request in two or three minutes. The full suite runs at night and before a release. Repeats only for cases that are known to vary.

I cache results by a hash of input, prompt, model and settings, so an unchanged case costs nothing. The judge runs only on cases that passed the code checks, since a wrong price needs no opinion about tone. For nightly runs, a provider's batch API is usually cheaper. After that I would expect a few dollars per day, and I'd show the team the time it takes now.

> [!SENIOR]
> Give a target for the eval system itself, such as "feedback in under three minutes for a prompt change". It is a developer tool, and developers judge it by waiting time.

### Q11. (Senior) A new model version scores 4 points lower. How do you find out if the model or the grader is the reason?

I compare the failures side by side: cases that the old version passed and the new one fails. I read all of them, or at least 30, before I look at any more numbers.

If the answers are right but look different, for example "3 November 2026" where the old model wrote "2026-11-03", then the grader was fitted to the old model's habits. I make the grader fairer and run **both** versions again. Changing it and running only the new one would be cheating.

If the answers are really worse, I group them by cause. Sometimes one group explains everything, such as a tool argument that is now left out, and a small prompt change fixes it. I also check errors and cut-off outputs, because a lower output limit looks like bad quality. The report to the team says which part of the 4 points was which.

### Q12. How do you choose the tolerance for a numeric check?

I ask what a small error costs. For an invoice total the tolerance is zero, compared as `Decimal`. For a parcel weight, 50 grams don't matter. For an estimated delivery time, ten minutes may be fine. So it comes from the business and not from a default like 1%.

I decide between absolute and relative tolerance. 5% of a 40 ton truck is two tons, and 0.05 kg is a lot for a letter.

I also watch for errors that look small but aren't, like a wrong unit or currency with a similar number, so I compare the unit as its own field. And I record the size of the errors: many in the same direction point to a forgotten rounding rule.

## Problem solving

### Problem 1: Test the grader

Write a grader for dates that accepts "3 November 2026", "2026-11-03" and "03.11.2026", but not a missing year. Prove with a table of known good and bad outputs that it works. What should it do with "03/11/2026"?

#### Solution

```python
from datetime import date, datetime

FORMATS = ("%Y-%m-%d", "%d %B %Y", "%d.%m.%Y")

def parse_date(text: str) -> date | None:
    for pattern in FORMATS:
        try:
            return datetime.strptime(text.strip().rstrip("."), pattern).date()
        except ValueError:
            continue
    return None

def same_date(got: str, want: date) -> bool:
    return parse_date(got) == want

WANT = date(2026, 11, 3)
GOOD = ["3 November 2026", "2026-11-03", " 03.11.2026. "]
BAD = ["3 November", "2026-03-11", "03/11/2026", "", "4 November 2026"]

assert all(same_date(text, WANT) for text in GOOD)
assert not any(same_date(text, WANT) for text in BAD)
print("grader ok on", len(GOOD) + len(BAD), "known outputs")
```

```text
grader ok on 8 known outputs
```

"03/11/2026" is refused on purpose. It means 3 November in one country and 11 March in another. A grader that guesses would hide a real problem of the product, because the customer has to guess as well. The better fix is to tell the model which format to use.

The table belongs in the normal unit tests.

## Recap

- Use code wherever a rule can decide. It is free, fast and always gives the same verdict.
- Ask for structured output, so that the important part can be compared.
- Normalise harmless differences, and test the grader with known good and bad answers.
- Use precision and recall for lists, and one result per field for records.
- Run SQL and code in a safe place and compare results, not text.
- Check tool arguments that matter, forbidden tools and the final state, not an exact path.
- Record time and cost in every run, and keep API errors apart from wrong answers.
- Report each grader and group alone. An average of easy and hard checks hides the problem.
