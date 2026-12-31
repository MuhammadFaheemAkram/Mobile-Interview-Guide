---
title: Linting, Formatting and Code Quality
summary: "What Ruff, type checkers and pre-commit each catch, how to introduce them in a real team, what to look for in Python code review, and how to decide about technical debt."
level: core
tags: [python, ruff, code-quality, code-review, pre-commit]
checked: 2026-12-23
---

## Overview

Python has no compiler that refuses bad code before it runs. A typo in a variable name, a missing `await` or an unused import only shows up when that line executes, maybe in production. A set of tools fills the gap:

- A **formatter** rewrites the layout of your code: spaces, quotes, line breaks.
- A **linter** reads the code and reports patterns that are probably wrong or unwise.
- A **type checker** verifies that values are used according to their type hints.
- **Tests** check that the behaviour is right.

Interviewers rarely ask you to list rules. They ask how you keep a codebase healthy with ten people in it: what you automate, what you leave to review, and when you accept technical debt.

> [!TIP]
> **Coming from Swift, Kotlin or Dart:** think of `dart format`, `dart analyze` and `flutter_lints`, or SwiftFormat and SwiftLint. The difference is the starting point. The Swift compiler already guarantees types and optionals. In Python nothing is checked unless your team turns it on in CI.

## How it works under the hood

### What each tool can see

| Tool | How it works | Example it catches |
| --- | --- | --- |
| Formatter | Parses, then prints the code again | Nothing: layout only |
| Linter | Matches patterns in one file at a time | A mutable default argument |
| Type checker | Follows types across files | Passing `str \| None` where `str` is needed |
| Tests | Run the code | A wrong discount |

**Ruff** is a linter and a formatter in one fast binary. It replaced a group of older tools: Flake8 and its plugins, isort, pyupgrade and Black. It parses each file into a tree (an **AST**, abstract syntax tree) and lets each rule look at the tree. It does not run your code.

Because Ruff mostly looks at one file at a time, it can't know that a function in another module returns `None` sometimes. This is why it does not replace mypy, pyright or ty. Those tools are covered in the Advanced Typing and Static Checkers topic.

### Rules, codes and the default set

Each rule has a code. The letters say which family it comes from.

| Prefix | Family | Example |
| --- | --- | --- |
| `F` | Real mistakes (pyflakes) | `F821` undefined name |
| `E`, `W` | Style (pycodestyle) | `E722` bare `except` |
| `B` | Likely bugs (bugbear) | `B006` mutable default |
| `ASYNC` | Async mistakes | `ASYNC251` `time.sleep` in async code |
| `I` | Import order (isort) | `I001` unsorted imports |
| `UP` | Old syntax (pyupgrade) | `UP006` `List` instead of `list` |
| `S` | Security (bandit) | `S608` SQL built from strings |
| `DTZ` | Time zones | `DTZ005` `now()` without a zone |

Since version 0.16 (July 2026), Ruff enables about 400 rules with no configuration. Before that it was 59. So on a new project the sensible step is to **add** to the defaults, not to write a long list.

`ruff rule B006` prints the explanation of any rule in the terminal. Use it before you disable something.

### Safe and unsafe fixes

`ruff check --fix` repairs what it can. A **safe** fix keeps the meaning of the code, such as removing an unused import. An **unsafe** fix might change behaviour or drop a comment, so Ruff applies it only with `--unsafe-fixes`. Read that diff like any other change.

### Where checks run

```mermaid
flowchart TD
  A["Editor: while you type"] --> B["Pre-commit hook: changed files"]
  B --> C["CI: everything, required"]
  C --> D["Human review: design and intent"]
```

The same rules run in each place. The earlier ones exist for speed, and CI is the one that counts. A developer can skip a local hook with `git commit --no-verify`, so a rule that is not in CI is only a suggestion.

### PEP 8 in one minute

PEP 8 is the official style guide. A formatter handles most of it. The parts that a formatter can't do for you are names and habits:

| Thing | Convention |
| --- | --- |
| Functions, variables, modules | `snake_case` |
| Classes, exceptions | `PascalCase`, `PaymentError` |
| Constants | `MAX_RETRIES` |
| Internal names | `_leading_underscore` |
| Comparing with `None` | `is None`, never `== None` |
| Checking for an empty list | `if not items:` |
| Imports | Standard library, third party, own code |

PEP 8 says 79 characters per line. Ruff and Black use 88, and many teams choose 100. The number does not matter. Having one number, set in one file, does.

## Code examples

### What Ruff finds with no configuration

This code runs, and a quick review might let it pass.

```python
import os
from typing import List

import requests


async def refresh_prices(ids: List[int], seen=[]):
    for product_id in ids:
        try:
            url = f"https://api.example.com/prices/{product_id}"
            seen.append(requests.get(url).json())
        except:
            pass
    return seen
```

`ruff check` with the default rules reports, among others:

- `F401`: `os` is imported and never used.
- `B006`: the default list `seen=[]` is created once and shared by every call.
- `ASYNC210`: a blocking HTTP call inside `async def` stops the whole event loop.
- `E722` and `S110`: a bare `except` with `pass` hides every failure, even a cancelled task.
- `UP006`: `List[int]` should be `list[int]`.

Three of those are production incidents, not style.

### A configuration to start from

```toml
[tool.ruff]
line-length = 100

[tool.ruff.lint]
extend-select = [
    "S",       # security checks
    "DTZ",     # datetimes without a time zone
    "T20",     # print() left in the code
    "FAST",    # FastAPI style
    "RUF006",  # asyncio task that nobody keeps
    "B904",    # raise without "from" inside except
    "E711",    # comparison to None with ==
    "C90",     # functions with too many branches
    "TID251",  # imports the team has banned
]

[tool.ruff.lint.mccabe]
max-complexity = 10

[tool.ruff.lint.per-file-ignores]
"tests/**" = ["S101"]  # assert is how pytest works

[tool.ruff.lint.flake8-tidy-imports.banned-api]
"requests".msg = "It blocks the event loop. Use httpx."
```

- Ruff reads the lowest supported Python version from `requires-python`, so `UP` rules don't suggest syntax you can't use.
- The banned import with a message is the useful part for a team: the rule teaches at the moment of the mistake.

### Run it by hand, before commit and in CI

```bash
uv run ruff check --fix .      # lint and repair
uv run ruff format .           # then format
uv run mypy src                # types
```

Lint first, because a fix can leave code that needs formatting. The formatter does not sort imports. That is the `I` rule in the linter.

```yaml
# .pre-commit-config.yaml
repos:
  - repo: https://github.com/astral-sh/ruff-pre-commit
    rev: v0.17.8
    hooks:
      - id: ruff-check
        args: [--fix]
      - id: ruff-format
  - repo: https://github.com/astral-sh/uv-pre-commit
    rev: 0.14.0
    hooks:
      - id: uv-lock
```

```yaml
# CI steps: check only, never change files
- run: uv sync --locked
- run: uv run ruff check --output-format github .
- run: uv run ruff format --check .
- run: uv run mypy src
- run: uv run lint-imports
- run: uv run pytest
```

`pre-commit install` connects the hooks to git. `prek` is a newer, faster tool that reads the same file.

### Import boundaries

A linter that looks at one file can't see architecture: "the domain layer must not import FastAPI", or "orders must not import payments". **import-linter** builds a graph of all imports and checks it against rules called contracts.

```toml
[tool.importlinter]
root_package = "shop"

[[tool.importlinter.contracts]]
name = "API, then services, then domain"
type = "layers"
layers = ["shop.api", "shop.services", "shop.domain"]

[[tool.importlinter.contracts]]
name = "Orders and payments stay separate"
type = "independence"
modules = ["shop.orders", "shop.payments"]
```

A higher layer may import a lower one, never the reverse. When somebody breaks the rule, `lint-imports` names the exact line:

```text
API, then services, then domain BROKEN

shop.domain is not allowed to import shop.api:
- shop.domain.order -> shop.api.routes (l.1)
```

### Silence one line, with a reason

```python
import subprocess

subprocess.run(["git", "status"], check=True)  # noqa: S607 (path set by the image)
```

Always name the code. A bare `# noqa` hides future problems on that line as well. Ruff's `RUF100` rule, on by default, reports a `noqa` that is no longer needed.

## Pitfalls and interview traps

> [!TRAP]
> Writing `select = ["S"]` to "add security rules". `select` **replaces** the default set, so you just switched off hundreds of checks. Use `extend-select` to add.

> [!TRAP]
> "Ruff passes, so the types are fine." Ruff does not check types. A call with a wrong argument type or a missing `None` check passes the linter.

> [!TRAP]
> Running mypy as a normal pre-commit hook. pre-commit gives each hook its own environment, which does not contain your dependencies. mypy then sees `Any` for FastAPI and SQLAlchemy, and finds much less. Use a local hook that calls `uv run mypy`, or run types only in CI.

> [!WARNING]
> Mixing a formatting change of 300 files with a bug fix. Nobody can review it, and `git blame` now points to the wrong person. Make one commit that only formats, and list its hash in `.git-blame-ignore-revs`.

> [!TRAP]
> "100% coverage means good quality." Coverage shows which lines ran, not whether anything was checked. A test with no assertions gives coverage too.

## Interview questions

### Q1. What is the difference between a formatter, a linter and a type checker?

A formatter changes only the layout, so there is nothing to discuss in review. A linter looks for patterns that are likely mistakes: an unused variable, a mutable default argument, a blocking call in async code. A type checker follows values through the program and across files, and tells me that this function can return `None` and the caller ignores it.

They overlap very little, so I use all three. In Python they matter more than in Swift, because there's no compiler step before the code runs. Together they are the cheap part of quality. They take seconds and catch simple mistakes, so that tests and people can concentrate on behaviour and design.

### Q2. What are the most important rules of PEP 8?

Names first: `snake_case` for functions and variables, `PascalCase` for classes, capital letters for constants, and one leading underscore for internal things. Four spaces for indentation. Imports at the top in three groups: standard library, third party, our own code. Compare with `None` using `is`, because `==` can be redefined by a class. Use the truth value of a container, `if not items`, instead of checking its length.

I would add that PEP 8 itself says consistency inside a project is more important than the guide. In practice Ruff takes care of layout, so in review I only talk about names. Good names are the part no tool can do.

### Q3. Why did many teams replace Flake8, Black and isort with Ruff?

Speed and simplicity. Ruff is written in Rust and is much faster than the tools it replaced. That changes behaviour: people run it on every save, not once before a push. It's also one dependency and one block of configuration instead of five tools with different settings that sometimes disagree with each other.

There are limits. Custom Flake8 plugins can't be loaded into Ruff, so a team with its own rules may keep a small extra tool. And Ruff is still below version 1.0. New minor versions can change the default rules, as 0.16 did when the set grew from 59 to about 400. So I pin the version in the lock file, and upgrade it in its own pull request.

### Q4. What is wrong with this configuration?

```toml
[tool.ruff.lint]
select = ["S", "ASYNC"]
ignore = ["B"]

[tool.ruff.lint.per-file-ignores]
"src/legacy/**" = ["ALL"]
```

`select` replaces the default rules, so this project checks only security and async patterns. Undefined names and unused imports are no longer reported. The author probably wanted `extend-select`. The line `ignore = ["B"]` turns off a whole family that finds real bugs, such as mutable defaults and closures over loop variables. If one rule was noisy, that one code should be ignored, with a comment that says why.

The legacy exception is too wide as well. Even in old code I want `F821`, undefined name, because it is always a bug. I would list the few noisy rules for that folder and keep the rest. As a check, `ruff check --show-settings` prints the rules that are really active.

### Q5. What does this print, and would a linter find it?

```python
rates = [lambda price: price * r for r in (1.05, 1.10, 1.20)]
print([rate(100) for rate in rates])  # -> [120.0, 120.0, 120.0]
```

All three functions use the last rate. A lambda does not copy `r`. It looks the name up when it is called, and by then the loop has finished with 1.20. This is late binding, and it's a real bug in code that registers callbacks in a loop.

Yes, Ruff reports it as `B023`, "function definition does not bind loop variable", and the rule is on by default. The fix is to bind the value at definition time: `lambda price, r=r: price * r`, or `functools.partial`. A type checker would not complain, because the types are all correct. It's a good example of why a linter and a type checker are both useful.

### Q6. When is it acceptable to disable a rule?

For one line, when the rule is right in general but wrong here. For example, Ruff warns about `subprocess`, but this command has no user input. Then I write `# noqa` with the code and a short reason. For a folder, when the context differs: `assert` is fine in tests. For the whole project, when the team agrees that a rule costs more than it gives. That is a pull request to the configuration, so it is visible and people can object.

What I don't accept is a bare `# noqa`, or disabling a rule in the middle of a feature because it's in the way. If I see the same suppression ten times, that's information: either the rule is wrong for us, or we have a pattern that needs a helper function.

### Q7. Should checks run in pre-commit hooks or in CI?

Both, with different jobs. The hook is for speed: it formats and lints only the changed files in a second or two, so nobody waits ten minutes to learn about a missing comma. CI is the authority. It runs everything on a clean machine and is required for merging, because a local hook can be skipped or never installed.

I keep hooks fast. If they take ten seconds, people use `--no-verify`, and then we have nothing. So no tests and no full type check there. The versions must match too. If the hook uses Ruff 0.17 and CI has 0.15, they disagree and everybody loses trust. I update both in the same pull request.

### Q8. What do you look for when you review Python code?

I read the tests and the description first, to learn what it should do. Then in this order:

1. **Correctness**: edge cases, `None`, empty lists, money as `float`, dates without a time zone.
2. **Failure**: broad `except`, missing timeouts, a retry on something that isn't idempotent.
3. **Concurrency**: blocking calls in async code, tasks that nobody keeps, shared mutable state.
4. **Data**: queries in a loop, a missing transaction, a migration that locks a big table.
5. **Security**: ownership checks, user input in SQL or paths, secrets in logs.
6. **Design**: does it belong here, and is it simpler than the problem needs?

I don't comment on formatting. If I repeat a comment three times in a month, I look for a rule that can do it for me. I also mark comments as "must fix" or "suggestion", so the author knows what blocks the merge.

### Q9. How do you stop a codebase from becoming a big ball of mud?

I write the allowed dependencies down and let CI check them. For example: routers can use services, services can use the domain, never the other way. Features talk through a small public module, not through each other's internals. Python itself does not help here, since any module can import any other, and an underscore is only a polite request. So I use import-linter with two or three contracts.

In an existing codebase the rule fails on the first day. I list the current violations as exceptions, so no new ones can appear, and reduce that list over time. I keep the number of rules small. A diagram that a new colleague understands in five minutes, enforced by a tool, is worth more than a perfect architecture in a document.

### Q10. You join a team with 200,000 lines of Python and no linter. How do you introduce one?

In steps that don't stop feature work. First, formatting: one commit that touches everything, merged at a quiet moment, listed in `.git-blame-ignore-revs`. It's safe because layout does not change behaviour.

Then the linter with only the rules that find real bugs. Safe fixes go in with one pull request per rule family. For what remains, `ruff check --add-noqa` writes a suppression on every existing violation. CI is green on day one and **new** code must be clean. The old ones are a list that we burn down when we touch a file.

Types come last, module by module, starting with the code that everybody imports. I would show results early: "these eleven `F821` and `B006` findings were real bugs" convinces a team better than any argument about style.

> [!SENIOR]
> The idea behind this is a **ratchet**: the state may only get better, never worse. It works for lint, types, coverage and architecture rules, and it avoids the big clean-up project that is cancelled halfway.

### Q11. A team member says linting rules slow them down. How do you respond?

I'd take it seriously first, because sometimes it's true. I ask which rule, and look at the last few cases together. If a rule produces noise and never found a bug here, I remove it. A rule must earn its place. If the problem is speed, I fix the tooling: editor integration, fix on save, faster hooks.

If the rule did prevent real problems, I show the incident or the bug. Then we decide as a team and write it in the config, and after that it's not a personal discussion in every review. The one thing I would avoid is different rules for different people. What usually helps most is automation: people rarely mind a rule that repairs the code by itself.

### Q12. How do you decide which technical debt to pay back?

I ask what it costs us, not how ugly it is. Ugly code that nobody touches is cheap. Average code in the file that everyone changes weekly is expensive. So I look at how often a file changes, how many bugs come from it and how long changes take there. The change history in git gives a good first list.

Then I choose between three answers. **Now**, if it blocks planned work or is a security risk. **With the next feature**, if we're going there anyway: small improvements inside normal work. **Not at all**, and I write that down with the reason. For the business I describe it in their terms: "each new payment method takes three weeks, after this work it takes one". I also ask for a small, visible first step rather than a three-month rewrite, because rewrites often deliver nothing until the end.

> [!SENIOR]
> Say that some debt is a good decision. Shipping a simple version to learn whether anybody wants the feature is debt taken on purpose. The mistake is not recording it, with a trigger such as "replace this when we pass 100 requests per second".

### Q13. Which metrics would you use to follow code quality?

Few, and as signals, not targets. I like outcome numbers: how often a deploy causes an incident, how long a change takes from commit to production, and how fast we recover. Close to the code, I look at the number of suppressions, the share of typed modules, and files with both high complexity and many changes.

I would not set targets such as "90% coverage" for each person. People will reach the number with tests that check nothing. For coverage I prefer a rule on new lines, as a prompt for a conversation in review. A trend over months is useful, and a single value says little. And I never use such numbers to compare engineers, because after that nobody reports the truth.

### Q14. Pull requests wait two days for review. As the lead, what do you do?

I'd find the cause before adding a rule. Often it's size: a 1,200-line change waits because nobody has an hour. So we agree on small pull requests, with refactoring separate from behaviour, and feature flags for unfinished work. Sometimes it's knowledge: only one person can review the payment code. Then I pair people there for some weeks. Sometimes it's noise: humans discuss style that a tool should decide.

Then I'd make a simple agreement: a first response within half a working day, and review comes before starting new work. I'd measure the waiting time, not the number of comments. Low-risk changes, such as text or a dependency patch with green tests, can have a lighter path. For the risky parts, like authentication and migrations, I keep two reviewers even if it's slower.

## Problem solving

### Problem 1: Review this function

This passed the tests. List what you would write in the review, with the most serious points first. Then rewrite it.

```python
async def charge(client, order, tries=3):
    for i in range(tries):
        try:
            r = await client.post("/charges", json={"amount": float(order["total"])})
            print("charged", order["card_token"])
            return r.json()
        except Exception:
            pass
```

#### Solution

1. **Customers can be charged twice.** A timeout does not mean that the payment failed. A retry needs an idempotency key, so the provider can recognise it.
2. **Failure is silent.** After three errors the function returns `None`, and the caller may treat the order as paid. It must raise.
3. **Error answers count as success.** Nothing checks the HTTP status, so a 402 "declined" is returned like a normal result.
4. **A secret in the logs.** The card token is printed.
5. **Money as `float`.** Send whole cents.
6. **It retries at once and for every exception**, including programming errors such as a `KeyError`.

A linter can report the `print` (with `T20`) and the `except` with `pass`. The first three points need a person who understands payments.

```python
import asyncio
import httpx


class ChargeError(Exception):
    """The payment could not be confirmed."""


async def charge(
    client: httpx.AsyncClient, order_id: str, cents: int, tries: int = 3
) -> dict:
    headers = {"Idempotency-Key": f"order-{order_id}"}
    last_error: Exception | None = None
    for attempt in range(tries):
        try:
            response = await client.post(
                "/charges", json={"amount": cents}, headers=headers
            )
            response.raise_for_status()
            return response.json()
        except httpx.TransportError as error:  # timeout or lost connection
            last_error = error
            await asyncio.sleep(0.01 * 2**attempt)
        except httpx.HTTPStatusError as error:  # any 4xx or 5xx answer
            raise ChargeError(f"order {order_id}: refused") from error
    raise ChargeError(f"order {order_id}: no answer") from last_error


async def main() -> None:
    seen: list[str] = []

    def provider(request: httpx.Request) -> httpx.Response:
        seen.append(request.headers["Idempotency-Key"])
        if len(seen) == 1:
            raise httpx.ReadTimeout("slow", request=request)
        return httpx.Response(200, json={"status": "paid"})

    transport = httpx.MockTransport(provider)
    async with httpx.AsyncClient(
        transport=transport, base_url="https://pay.example.com"
    ) as client:
        print(await charge(client, "42", 1999))  # -> {'status': 'paid'}
    print(seen)  # -> ['order-42', 'order-42']


asyncio.run(main())
```

The same key is sent both times, so the provider charges once. Real code would treat a 5xx answer as "unknown", not "refused", and retry it with the same key. It would also wait longer with some random variation, and log the order id but never the token.

### Problem 2: Write a small import checker

Without extra libraries, check that files in the `domain` folder import neither `fastapi` nor `sqlalchemy`. Print the file, line and module of each violation.

#### Solution

Parse each file with `ast`. Nothing is imported or executed, so this is safe and fast. It is also how a linter rule works inside.

```python
import ast
import tempfile
from pathlib import Path

BANNED = {"fastapi", "sqlalchemy"}


def violations(folder: Path) -> list[str]:
    found = []
    for path in sorted(folder.rglob("*.py")):
        for node in ast.walk(ast.parse(path.read_text(encoding="utf-8"))):
            if isinstance(node, ast.Import):
                modules = [alias.name for alias in node.names]
            elif isinstance(node, ast.ImportFrom) and node.level == 0:
                modules = [node.module or ""]
            else:
                continue
            for module in modules:
                if module.split(".")[0] in BANNED:
                    found.append(f"{path.name}:{node.lineno} {module}")
    return found


with tempfile.TemporaryDirectory() as temp:
    domain = Path(temp)
    (domain / "order.py").write_text(
        "import decimal\n\n\ndef load():\n    from sqlalchemy.orm import Session\n"
    )
    (domain / "price.py").write_text("from .order import load\n")
    print(violations(domain))  # -> ['order.py:5 sqlalchemy.orm']
```

- `ast.walk` visits every node, so an import hidden inside a function is found too.
- `node.level == 0` skips relative imports such as `from .order import load`.
- The check on the first part of the name avoids a false alarm for a module called `fastapi_utils`.

It sees only **direct** imports. If `domain` imports a helper that imports SQLAlchemy, this script misses it. import-linter follows the whole chain, which is a good reason to use it for real.

## Recap

- Formatter for layout, linter for suspicious patterns, type checker for types, tests for behaviour. You need all four.
- Ruff lints and formats. It does not check types and mostly sees one file at a time.
- `extend-select` adds rules. `select` replaces the defaults.
- Run `ruff check --fix` first, then `ruff format`. In CI only check.
- Local hooks are for speed, CI is the authority.
- Suppress one line with one code and a reason.
- Introduce tools as a ratchet: old problems are listed, new ones are blocked.
- Let tools handle style, so that people review correctness, failure, security and design.
- Protect architecture with import contracts, because Python does not enforce boundaries.
- Pay the debt that slows real work, and write down the debt you decide to keep.
