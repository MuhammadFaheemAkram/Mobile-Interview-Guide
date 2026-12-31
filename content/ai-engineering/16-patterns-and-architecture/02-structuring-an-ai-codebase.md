---
title: Structuring an AI Codebase
summary: "Where prompts, model settings, provider code and evals live, how to keep your business rules free of SDKs, and how to get there from one long script in small steps."
level: senior
tags: [ai, architecture, project-structure, fastapi, evals]
checked: 2026-12-23
---

## Overview

A repair shop has an assistant that reads a customer's message and drafts a quote. It began as one script: 600 lines with the prompt in the middle, SDK calls, SQL and a web framework. It works.

Then normal things happen. The owner wants a friendlier tone. The model is retired. A quote is wrong, and nobody knows which prompt wrote it. Each of these tasks takes a day, because everything touches everything.

A good structure answers four questions without a meeting:

1. Where is the prompt, and who changed it last?
2. What changes if we take another model?
3. What can I test without a key and without the internet?
4. How do I know that the feature is still good after my change?

The Structuring a Large FastAPI Codebase topic in the Python track covers the general part: packages by feature, public modules, import rules. This topic adds what is **new** when a model is involved. Interviewers ask it as "How do you organise an LLM project?", or they hand you a script and say "make this ready for production".

## How to organise it

### Three new kinds of files

An AI project has everything a normal backend has, plus three things that are neither code nor data:

| File | Changes behaviour? | How you check a change |
| --- | --- | --- |
| Prompt | Yes, strongly | Review and evals |
| Model settings: name, effort, limits | Yes | Evals, cost and latency |
| Eval cases: inputs with expected results | No, they measure it | Review by someone who knows the business |

**Evals** are tests for quality: real inputs, run through the real model, with a score. If these files have no fixed home, they end up in chat messages and spreadsheets.

### A folder tree that works

```text
repairs/
  features/
    quotes/
      service.py            the use case, no SDK, no HTTP
      ports.py              what the use case needs from outside
      router.py             HTTP in, HTTP out
      prompts/draft.md      prompt text and model settings
      evals/cases.jsonl     inputs and expected results
      evals/run.py          runs the cases, prints a score
    reminders/
      ...
  ai/
    openai_quotes.py        adapters: the only files with an SDK
    prompts.py              loads and versions prompt files
  core/                     settings, database, logging
  main.py                   builds everything, starts the API
tests/                      fast tests with fakes
```

Two words from the tree: a **port** is an interface that your code owns, and an **adapter** is the class that fulfils it with a real SDK. A **fake** fulfils it without a network, for tests.

The most important decision: **prompt and evals stand next to the feature**, not in two central folders. A change to a quote is then one pull request with the prompt, the code, the test and the new eval case. A reviewer sees all four together.

A central `prompts/` folder looks tidy, but it groups files by type. You wouldn't put all SQL queries of a product into one folder either.

### Which way the imports point

```mermaid
flowchart TD
  M["main.py: builds the parts"] --> R["router"]
  M --> A["ai: adapters with an SDK"]
  R --> S["service: rules and steps"]
  A --> P["ports: interfaces"]
  S --> P
```

The service knows only the port. The adapter knows the port and the SDK. Nothing points from the service to the SDK. This is **ports and adapters**, also called hexagonal architecture. The Layered and Clean Architecture topic in the Python track explains it in general.

One question decides most discussions: **if the provider disappeared tomorrow, which files would you open?** The answer should be "the ones in `ai/`".

### Two sizes of port

| | A port per task | A port per model call |
| --- | --- | --- |
| Shape | `draft(report) -> Draft` | `complete(system, text) -> Reply` |
| The service knows | Only the task | Prompts and parsing |
| The fake returns | A `Draft` | Raw text or JSON |
| Good for | A few features, structured output | Many features, one gateway |

I prefer the task port for business code. It speaks the language of the shop. The fake is trivial, and a rule-based version, a workflow or another vendor can stand behind the same port.

The model port is useful **below** it: many task adapters can share one client with retry, cache and tracing. The Design Patterns for AI Applications topic builds that layer.

### Configuration: two kinds

- **What differs per environment** comes from environment variables: keys, database address, log level.
- **What changes the answers** belongs in git: model name, effort, output limit, prompt text. It needs review, an eval and a version.

The model name in an environment variable is a common mistake. Someone changes it on the server on Friday. Nothing in git shows it, no eval ran, and quality is different on Monday.

What if you need a quick switch in an emergency? Use a flag that chooses between two **tested** versions, not a free text field.

### Evals beside tests

They look similar, but they answer different questions. So they have different homes and different schedules.

| | `tests/` | `features/quotes/evals/` |
| --- | --- | --- |
| Question | Is the code correct? | Are the answers good? |
| Model | Fake | Real |
| Result | Pass or fail | A score with a limit |
| Runs | On every commit | When a prompt, model or setting changes, and at night |

Don't let `pytest` collect the evals by accident. A test run that spends money and fails randomly will be switched off by the team.

### One backend or a separate AI service?

Start with a module in your existing backend. A separate service has a price: one more deployment, network errors between the two, and business data that must be sent across.

Good reasons to split later:

- The rest of the product isn't written in Python, and you need Python libraries.
- The AI part needs other scaling, for example many long streams or a GPU.
- Several products use the same feature.
- Another team owns it and releases on its own schedule.

"AI is something special" is not a reason. If the structure above is in place, splitting later means giving the port a second adapter that calls HTTP.

> [!NOTE]
> **Coming from mobile or backend:** a prompt file is like a layout or a string resource. It isn't code, but it is part of the build, it has a version, and a small change can break the screen. The port is the repository `protocol` in Swift or the abstract class in Dart.

## Code examples

The examples build the quote feature. They belong together and run without a key.

### The use case, free of any SDK

```python
from typing import Protocol
from pydantic import BaseModel, Field

class Draft(BaseModel):                          # features/quotes/ports.py
    device: str
    parts: list[str]
    hours: float = Field(ge=0, le=40)

class QuoteDrafter(Protocol):
    version: str                                 # prompt + model + settings
    async def draft(self, report: str) -> Draft: ...

class NeedsPerson(Exception): ...

PRICES = {"screen": 90, "battery": 45}           # a database table in real life
HOURLY = 40

async def make_quote(report: str, drafter: QuoteDrafter) -> dict:   # service.py
    draft = await drafter.draft(report)
    unknown = [p for p in draft.parts if p not in PRICES]
    if unknown or not draft.parts:                # no parts: not a quote
        raise NeedsPerson(f"no parts, or unknown ones: {unknown}")
    total = sum(PRICES[p] for p in draft.parts) + draft.hours * HOURLY
    return {"device": draft.device, "total": total, "version": drafter.version}
```

The model reads the message and suggests parts and hours. The **price** comes from code. That rule is visible here, in a file without any AI in it, and a colleague who has never called a model can review it.

### Prompt and settings in one file

The prompt file carries its settings at the top. Changing the model is then a reviewed change, like changing the text.

```python
import hashlib, tempfile, tomllib
from dataclasses import dataclass
from pathlib import Path

folder = Path(tempfile.mkdtemp())
(folder / "draft.md").write_text('''+++
model = "gpt-6-luna"
effort = "low"
max_output_tokens = 2000
+++
You read messages for a repair shop. Name the device, the parts to replace
(only: screen, battery) and the hours of work. Never write a price.
''')

@dataclass(frozen=True)
class PromptSpec:                                # ai/prompts.py
    text: str
    settings: dict
    version: str

def load_prompt(path: Path) -> PromptSpec:
    raw = path.read_text(encoding="utf-8")
    _, head, text = raw.split("+++\n", 2)
    digest = hashlib.sha256(raw.encode()).hexdigest()[:8]
    return PromptSpec(text.strip(), tomllib.loads(head), f"{path.stem}-{digest}")

spec = load_prompt(folder / "draft.md")
print(spec.settings["model"], spec.version.startswith("draft-"))  # -> gpt-6-luna True
```

The version is a **hash** of the complete file: a short fingerprint that changes with every edit. Nobody can change the text or the model and forget to change the version. The output schema is code, so its version is the git commit. Log that too.

Load all prompt files when the app **starts**. A missing file or a typing mistake then stops the deployment and not the first customer.

### The adapter

This is the only file that imports the SDK.

```python
from openai import AsyncOpenAI

class OpenAIDrafter:                             # ai/openai_quotes.py
    def __init__(self, client: AsyncOpenAI, spec: PromptSpec):
        self.client, self.spec, self.version = client, spec, spec.version

    async def draft(self, report: str) -> Draft:
        s = self.spec.settings
        response = await self.client.responses.parse(
            model=s["model"], instructions=self.spec.text, input=report,
            text_format=Draft, reasoning={"effort": s["effort"]},
            max_output_tokens=s["max_output_tokens"], store=False)
        if response.output_parsed is None:       # refused or empty
            raise NeedsPerson(f"no draft, status {response.status}")
        return response.output_parsed
```

For Claude, the call inside is `messages.parse(output_format=Draft)`, and for Gemini `interactions.create` with a JSON schema. The service doesn't change. In real code, also translate the SDK's errors here, as in the One Interface, Several Providers topic.

### Wiring in FastAPI

`Depends` hands the drafter to the endpoint. The endpoint asks for the **port**, not for the class.

```python
from typing import Annotated
from fastapi import Body, Depends, FastAPI, Request

def get_drafter(request: Request) -> QuoteDrafter:       # router.py
    return request.app.state.drafter

app = FastAPI()                                          # main.py sets app.state

@app.post("/quotes")
async def create_quote(
    report: Annotated[str, Body(embed=True, max_length=4000)],
    drafter: Annotated[QuoteDrafter, Depends(get_drafter)],
) -> dict:
    try:
        return await make_quote(report, drafter)
    except NeedsPerson:
        return {"total": None, "note": "A colleague will send you the quote."}
```

In `main.py`, the lifespan function calls a small factory in `ai/`. It creates one `AsyncOpenAI` client, loads the prompts and returns the drafter for `app.state.drafter`. So `main.py` needs no SDK import. One client for the whole process, so connections are reused.

### The test

```python
from fastapi.testclient import TestClient

class FakeDrafter:
    version = "fake"

    def __init__(self, draft: Draft):
        self.result = draft

    async def draft(self, report: str) -> Draft:
        return self.result

def post(draft: Draft):
    app.dependency_overrides[get_drafter] = lambda: FakeDrafter(draft)
    return TestClient(app).post("/quotes", json={"report": "My phone fell."})

good = post(Draft(device="phone", parts=["screen"], hours=0.5))
strange = post(Draft(device="phone", parts=["flux coil"], hours=1))
print(good.json()["total"])      # -> 110.0
print(strange.json()["note"])    # -> A colleague will send you the quote.
```

No key, no network, a few milliseconds. The second case is the interesting one: what happens when the model invents a part? With a real model you would wait a long time to see that.

### The eval, next to the prompt

The eval uses the **same** adapter and the same prompt file as production. If it had its own copy of the prompt, it would measure something that no customer sees.

```python
import asyncio, json

CASES = [json.loads(line) for line in '''
{"report": "Screen is black after a fall", "parts": ["screen"]}
{"report": "Dies after one hour, screen is fine", "parts": ["battery"]}
{"report": "Just wants to know if you are open", "parts": []}
'''.strip().splitlines()]                        # evals/cases.jsonl

async def score(drafter: QuoteDrafter) -> float:  # evals/run.py
    hits = 0
    for case in CASES:
        draft = await drafter.draft(case["report"])
        hits += sorted(draft.parts) == sorted(case["parts"])
    return hits / len(CASES)

always_screen = FakeDrafter(Draft(device="phone", parts=["screen"], hours=1))
print(f"{asyncio.run(score(always_screen)):.0%}")  # -> 33%
```

A real run passes `OpenAIDrafter` and has 50 cases or more. The Why Evals and How to Start topic explains how to collect them.

### A rule that CI can check

Folders are only a wish until something enforces them. This small test finds SDK imports outside `ai/`:

```python
import ast, tempfile
from pathlib import Path

SDKS = {"openai", "anthropic", "google", "litellm"}

def sdk_imports(root: Path) -> list[str]:
    found = []
    for file in sorted(root.rglob("*.py")):
        if file.relative_to(root).parts[0] == "ai":
            continue
        for node in ast.walk(ast.parse(file.read_text())):
            names = [a.name for a in node.names] if isinstance(node, ast.Import) \
                else [node.module or ""] if isinstance(node, ast.ImportFrom) else []
            found += [f"{file.relative_to(root)}:{node.lineno} {n}"
                      for n in names if n.split(".")[0] in SDKS]
    return found

root = Path(tempfile.mkdtemp())
for name, code in {"ai/openai_quotes.py": "import openai",
                   "features/quotes/service.py": "from openai import OpenAI"}.items():
    (root / name).parent.mkdir(parents=True, exist_ok=True)
    (root / name).write_text(code)
print(sdk_imports(root))
```

```text
['features/quotes/service.py:1 openai']
```

In a larger project, use import-linter for this, as the Python track shows.

### From one script to this structure

Don't rewrite. Go in steps that you can merge one by one:

```mermaid
flowchart TD
  A["1. Save 20 real inputs and outputs"] --> B["2. Move the prompt to a file"]
  B --> C["3. Put the SDK call behind one function"]
  C --> D["4. Fake, tests, and evals from step 1"]
  D --> E["5. Move rules and prices from prompt to code"]
  E --> F["6. Only now: change prompt or model"]
```

Step 1 is the one people skip. Without saved examples, you can't tell whether your clean-up changed the answers. In steps 2 and 3, the request to the provider must stay **exactly the same**. Compare the request bodies before and after, not the answers, because answers differ anyway. Step 5 changes the prompt on purpose, so the evals must exist before it.

## Pitfalls and interview traps

> [!TRAP]
> **Prompt files missing in the Docker image.** If the image installs your app as a built package, the build tool may include only `.py` files. Then `.md` files need an extra line in its configuration, or an ignore rule removes them. It works on your laptop and fails after the deployment. Loading prompts at start-up plus a health check finds it in seconds.

> [!TRAP]
> **`llm_utils.py`.** One helper file that every feature imports soon has 40 parameters for all their special cases. A change for one feature breaks another. Share the client and the retry logic, not the prompts and the parsing.

> [!TRAP]
> **The provider's types in the database.** If you store raw SDK objects as your chat history, the provider's format becomes your data model. Store your own small format. Keep the raw items beside it only if a tool loop needs them.

> [!TRAP]
> **A framework as the architecture.** "We use LangGraph" doesn't say where your business rules live. A framework is a detail behind a port, like an SDK.

> [!SENIOR]
> The test for a good structure is a real change, not a diagram. Take the last three tickets and count the files each one touched. A tone change should touch one prompt and one eval case. A model change should touch one settings block. If a ticket touches eight files, the borders are in the wrong place.

## Interview questions

### Q1. How do you organise an LLM project?

By feature, like any backend. Each feature has its service, its router, its prompt files and its eval cases in one folder. Provider code lives in one `ai` package, behind small interfaces that belong to the features.

Three rules matter more than the folder names. The business logic imports no SDK. Prompts and model settings are files in git with a version that is logged with each answer. And evals run through the same code as production.

For a small tool I wouldn't create all of it. One module with a prompt file, one function for the call and 20 saved cases already give me most of the benefit.

### Q2. Where do you store prompts, and why not in the code?

In files next to the feature. A long text inside a Python string is hard to read and hard to review. As a file, the diff shows exactly which sentence changed, and a domain expert can propose a change.

They stay in the same repository, because prompt, code and output schema change together. If they live in different systems, a rollback of one breaks the other.

I move to a prompt registry when people outside the team change prompts daily. Then I need three things from it: history, a check before a version goes live, and a copy inside the app for the day the registry is down.

### Q3. Should the port be "complete this text" or "draft this quote"?

For business code, "draft this quote". The service then doesn't know that a model exists. The fake returns a ready object, and I can replace the model with rules or a vendor's API.

A generic `complete` interface has its place one level lower. There it carries retry, caching, tracing and cost for all features.

The mistake is to have only the generic one. Then prompts, JSON parsing and error handling move into every service, and the tests need fake JSON text. That's a sign that the border is too low.

### Q4. Is the model name configuration or code?

It behaves like code. A different model changes quality, cost and speed, so it needs a review and an eval run. I keep it in git, in the same file as the prompt.

Environment variables are for things that differ between environments but don't change behaviour: keys, addresses, log levels.

I do want a fast switch for emergencies. That is a flag with two or three tested choices, such as "normal" and "backup". What I avoid is a free text field where someone types a model name on a Friday evening.

### Q5. What is wrong with this structure?

```text
app/
  prompts/all_prompts.py      40 constants, PROMPT_V2_FINAL_NEW
  llm/client.py               call_llm(prompt, json=False, retries=3, user=None)
  llm/parsers.py              regular expressions for 12 features
  services/quotes.py          imports the three files above, plus openai
  notebooks/eval_quotes.ipynb last run in June
```

It is grouped by type, so each change to quotes touches four folders. `PROMPT_V2_FINAL_NEW` shows that versions live in names and not in git. Nobody can say which one is in use.

`call_llm` serves everyone with flags, and the parsers read free text with regular expressions, where a schema should be. The service imports `openai` directly, so it can't be tested without a network.

The eval is a notebook with its own copy of the prompt, so its last result says nothing about today's product. I'd move one feature completely into the new shape first, and let the others follow when they change.

### Q6. How does dependency injection help here?

It makes the model replaceable at the edge. The endpoint asks for a `QuoteDrafter`. In production, `Depends` gives it the OpenAI adapter. In tests, `dependency_overrides` gives it a fake.

This matters more for AI than for most dependencies, because the real thing is slow, paid and never answers the same way twice. With a fake I can test the unpleasant cases: an invented part, a refusal, a timeout.

It also controls lifetimes. The SDK client is created once at start-up and shared, so connections are reused. The endpoint can't create its own by accident.

### Q7. How do you share code between AI features without coupling them?

I share the technical layer: the client, retries, tracing, cost recording, the prompt loader. It's the same for everyone, and a fix there helps all features.

I don't share prompts, schemas and checks, even when two look similar. A quote and a reminder change for different reasons and different people. A shared prompt with an `if` for each feature is the fastest way to a file nobody dares to edit.

If the same sentence is really needed everywhere, for example the shop's tone of voice, it can be a small text file that the prompts include. Then each feature's evals must run when it changes.

### Q8. When do you put the AI part into its own service?

When I can name a problem that the split solves. The main product is written in another language and needs Python libraries. The AI part must scale differently. Or another team owns it.

Until then it's a module. A service adds a network between two parts that change together, and it needs its own deployment, monitoring and access rules. For a team of three, that is a lot of work without a visible benefit.

I prepare for it, though. If the feature talks to a port, a later split is one more adapter that calls HTTP. The rest doesn't notice.

### Q9. How do you keep evals from becoming outdated?

They live next to the prompt and use the production code path. If someone changes the output schema, the eval breaks in the same pull request.

CI checks a simple rule: if a file under `prompts/` changed, the eval for that feature must run, and its score is written into the pull request. Every customer complaint that we fix becomes a new case.

The cases also need an owner who knows the business. When prices or rules change, expected results change too. I put a review of the cases into the calendar once per quarter, because old cases punish correct answers.

### Q10. (Senior) You inherit a 2,000-line script that a client uses every day. What do you do first?

I don't touch the structure in the first days. I make it observable: log each request with its input, output, model, tokens and cost, with a rule for personal data. After a week I know what it really does, and I have real cases.

Then I protect it: keys out of the code, a spending limit, a timeout, a backup of the data.

After that I refactor along the next change the client wants. If the next wish is about quotes, quotes get the new structure. I compare the request bodies before and after to prove that nothing moved. A full rewrite would take weeks without any visible result, and I'd lose behaviour that nobody documented.

### Q11. (Senior) The data team wants notebooks, the backend team wants services. How do you make them work together?

Both are right for their phase. Notebooks are good for exploring: reading failures, trying a prompt on 30 cases. They are bad as a home, because nothing tests or reviews them.

So I give them a common border: the package. A notebook may import the production drafter, the prompt loader and the eval cases. It may not contain its own copy. When an experiment works, the result is a pull request that changes a prompt file and shows the score.

I also agree on who approves what. The data team owns the eval cases and the scores. The backend team owns timeouts, limits and errors. The prompt needs both.

### Q12. What would you *not* build for a solo project?

No prompt registry, no gateway, no separate service, no plugin system. I'd have one package with a feature folder, one adapter file, prompts as files and a script that runs 20 to 50 cases.

Three things I'd keep even in the smallest project: the version in each log line, a spending limit, and a fake for the tests. Each takes less than an hour, and each is painful to add after an incident.

The second provider can wait too. If the port is clean, adding it is a day of work, and most of that day is the evals.

## Problem solving

### Problem 1: Turn a script into the structure

This script answers questions about repair status. List what goes where, and in which order you would move it. What do you fix on the way, and what not?

```python
import openai, sqlite3
from fastapi import FastAPI
app = FastAPI()
db = sqlite3.connect("shop.db", check_same_thread=False)

@app.get("/ask")
def ask(q: str, customer: int):
    rows = db.execute(f"select * from repairs where customer={customer}").fetchall()
    r = openai.OpenAI().responses.create(
        model="gpt-6-luna",
        input=f"You are nice. Repairs: {rows}. If over 14 days, offer 10% off. Q: {q}")
    return r.output_text
```

#### Solution

| Piece | New home |
| --- | --- |
| Route, login, length limit | `status/router.py` |
| Load repairs of this customer | A repository, behind a port |
| "Over 14 days: 10% off" | `status/service.py`, as code |
| "You are nice", facts, format | `status/prompts/answer.md` |
| SDK call, timeout, output limit | `ai/` adapter |
| Client creation | A factory in `ai/`, called once by `main.py` |

**Before anything moves, two things are urgent.** `customer` comes from the URL, so anyone can read anyone's repairs. It must come from the login. And the SQL is built from text. Here the type `int` prevents an injection, but use a parameter anyway, because the next field will be a string.

Then the order: save 20 real questions with their answers, move the prompt to a file, put the call behind a function, add the fake, the tests and a small eval, and then move the discount into code.

What I don't change in the same step: the wording of the prompt, the model, the database. Each of these can change the answers. If I mix them with the clean-up and something gets worse, I can't tell why.

`select *` stays on my list too. The model needs the device, the status and the date, not the customer's phone number.

## Recap

- Prompts, model settings and eval cases are first-class files with a fixed home.
- Group by feature: service, prompt, evals and router together.
- Business rules import no SDK. Provider code lives in one package behind ports.
- Give business code a port for the task, not for "complete this text".
- What changes the answers lives in git. What differs per environment lives in variables.
- Log one version for prompt, model and settings with every answer.
- Evals run through the production code, or they measure something else.
- Start as a module. Split into a service only for a problem you can name.
- Refactor in small steps. While you only move code, compare requests, not answers.
