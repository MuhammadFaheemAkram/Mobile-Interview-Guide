---
title: Test Strategy, CI and Flaky Tests
summary: "What to test at which level in a backend service, what coverage really says, how to keep CI fast, and how a team finds, fixes and prevents flaky tests."
level: senior
tags: [testing, ci, coverage, flaky-tests, legacy-code]
checked: 2026-12-23
---

## Overview

Knowing pytest is one skill. Deciding **what** to test, at which level, and what happens when a test fails is another. That decision is the test strategy.

A test suite has one job: it tells you quickly and honestly if a change is safe to release. Two things destroy it:

- It is **slow**, so people stop running it and collect big changes.
- It **lies**. A test fails without a bug, people press "re-run", and one day they re-run a real failure.

Interviewers ask about this in senior rounds, because there is no single right answer. They want to hear how you choose, what you give up, and how you would improve a suite that is already bad.

> [!NOTE]
> **Coming from Swift, Kotlin or Dart:** On mobile, the middle level is weak: UI tests are slow, so teams write many unit tests with mocks. On a server the middle level is the strongest one. A test that sends an HTTP request to the app and uses a real Postgres takes some milliseconds.

## The strategy, level by level

### Three levels

| Level | What is real | Typical speed |
| --- | --- | --- |
| Unit | One function or class, no I/O | Under 1 ms |
| Integration | The app and its database, in one test process | 5 to 50 ms |
| End to end | Deployed services over the network | Seconds |

The speeds are typical orders of size, not a law.

The **test pyramid** says: many unit tests, fewer integration tests, very few end-to-end tests. The **trophy** (and the similar "honeycomb" for small services) says: put most of the effort into integration tests.

They don't really disagree. The pyramid fits code with a lot of logic: prices, schedules, permissions. The trophy fits code that mostly connects things: read the request, query, answer. A typical CRUD service has little logic, and its bugs are in the query, the constraint and the JSON. A unit test with a mocked session can't see any of them.

### What to test where

| Risk | Best level |
| --- | --- |
| Business rules, calculations, edge cases | Unit, many small cases |
| Query, constraint, transaction | Integration with real Postgres |
| Status codes, validation, who may see what | Integration through HTTP |
| A partner's API changes | Contract test, plus a small check at night |
| Configuration, network, login | 3 to 10 end-to-end tests |

A useful rule: test a behaviour at the **lowest level that can really fail for that reason**. If ten price rules need checking, write ten unit tests and **one** HTTP test that proves the endpoint calls the calculator. Don't send ten HTTP requests.

### What coverage says

**Coverage** measures which lines ran during the tests. It doesn't measure what was checked. So it works in one direction:

- Low coverage is a clear message: this code is never run by any test.
- High coverage says very little. The next section has an example with 100% and no check at all.

**Branch coverage** is better than line coverage. It also counts the path where an `if` is false.

A sensible target is a rule for the **changed lines** of a pull request, for example 85%. A rule for the whole project makes people write useless tests in old code.

### The path through CI

The order is by speed. The cheapest check that can fail comes first:

```mermaid
flowchart TD
  A["Lint, format, types: 30 s"] --> B["Unit tests: 1 min"]
  B --> C["Integration tests in parallel: 4 min"]
  C --> D["Merge to main"]
  D --> E["Deploy to staging"]
  E --> F["Few end-to-end tests, short load test"]
  F --> G["Production"]
```

Agree on a time limit for a pull request, for example ten minutes. When the suite passes the limit, someone works on it, like on any other bug.

### Why tests become flaky

A **flaky** test passes and fails on the same code. Almost every case has one of these causes:

| Cause | Typical fix |
| --- | --- |
| Shared state, order of tests | Fresh data per test, roll back |
| Real time, time zone, month end | Inject the clock |
| Fixed sleep, race | Wait for the event, with a limit |
| Order that isn't guaranteed | `ORDER BY`, or compare sorted |
| Random data, same unique value | Fixed seed, sequences |
| Real network | A fake or a contract test |

Small rates grow quickly with the size of the suite:

```python
def red_builds(tests: int, flake_rate: float) -> float:
    return 1 - (1 - flake_rate) ** tests


print(f"{red_builds(200, 0.0001):.0%}")    # -> 2%
print(f"{red_builds(3000, 0.0001):.0%}")   # -> 26%
```

If each test fails for no reason once in 10,000 runs, a suite of 3,000 tests is red in one of four builds. At that point nobody believes it.

## Code examples

### 100% coverage without a test

This function has a bug: a member should pay less, but it adds the discount.

```python
def final_price(price: int, is_member: bool) -> int:
    discount = 0
    if is_member:
        discount = price // 10
    return price + discount


def test_final_price():
    final_price(1000, is_member=True)
```

The test asserts nothing. `pytest --cov=pricing --cov-report=term-missing` is happy:

```text
Name         Stmts   Miss  Cover   Missing
------------------------------------------
pricing.py       5      0   100%
```

With `--cov-branch` at least the missing path is visible. `3->5` means that the jump from line 3 to line 5 never happened, so nobody tested a non-member:

```text
Name         Stmts   Miss Branch BrPart  Cover   Missing
--------------------------------------------------------
pricing.py       5      0      2      1    86%   3->5
```

The wrong sign is still invisible. **Mutation testing** answers the real question. A tool changes the code, for example `+` to `-`, and runs the tests. If they still pass, nothing checks this line. It is slow, so use it for the important modules only.

### A flaky test because of the date

This code calculates the next invoice date. The test is green on most days:

```python
from datetime import date


def next_invoice() -> date:
    today = date.today()
    return today.replace(month=today.month + 1)
```

It fails in December, because there is no month 13. It fails on 31 January too. Here the flaky test found a **real bug**. Many do, so never delete one without understanding it.

Make the date a parameter. Then the difficult days are normal examples:

```python
import calendar

import pytest


def next_invoice(today: date) -> date:
    year = today.year + today.month // 12
    month = today.month % 12 + 1
    last_day = calendar.monthrange(year, month)[1]
    return date(year, month, min(today.day, last_day))


@pytest.mark.parametrize(
    ("today", "expected"),
    [
        (date(2026, 5, 4), date(2026, 6, 4)),
        (date(2026, 12, 15), date(2027, 1, 15)),
        (date(2027, 1, 31), date(2027, 2, 28)),
        (date(2028, 1, 31), date(2028, 2, 29)),
    ],
)
def test_next_invoice(today: date, expected: date):
    assert next_invoice(today) == expected
```

### A flaky test because of row order

Without `order_by`, Postgres may return rows in any order. It often looks like the order of insertion, until someone updates a row:

```python
import os

from sqlalchemy import create_engine, select
from sqlalchemy.orm import DeclarativeBase, Mapped, Session, mapped_column


class Base(DeclarativeBase):
    pass


class Order(Base):
    __tablename__ = "orders"
    id: Mapped[int] = mapped_column(primary_key=True)
    status: Mapped[str] = mapped_column(default="new")


engine = create_engine(os.environ["DATABASE_URL_SYNC"])
Base.metadata.create_all(engine)

with Session(engine) as db:
    db.add_all([Order(), Order(), Order()])
    db.commit()
    print(db.scalars(select(Order.id)).all())  # -> [1, 2, 3]
    db.get(Order, 1).status = "paid"
    db.commit()
    print(db.scalars(select(Order.id)).all())  # -> [2, 3, 1]
    print(db.scalars(select(Order.id).order_by(Order.id)).all())  # -> [1, 2, 3]
```

Ask which side is wrong. If users see a list, the missing `order_by` is a bug in the **code**. If the order has no meaning, fix the **test** and compare sorted values.

### Run the suite in parallel

`pytest-xdist` starts several worker processes: `pytest -n auto`. The tests then need their own data, because two workers would write into one database.

Each worker knows its name from an environment variable, so each can have a database:

```python
import os

import pytest
from sqlalchemy import create_engine, make_url, text


def worker_url(base: str) -> str:
    worker = os.environ.get("PYTEST_XDIST_WORKER", "main")  # gw0, gw1, ...
    url = make_url(base).set(database=f"test_{worker}")
    return url.render_as_string(hide_password=False)


@pytest.fixture(scope="session")
def database_url():
    base = os.environ["DATABASE_URL_SYNC"]
    url = worker_url(base)
    name = make_url(url).database
    admin = create_engine(base, isolation_level="AUTOCOMMIT")
    with admin.connect() as conn:
        conn.execute(text(f'DROP DATABASE IF EXISTS "{name}"'))
        conn.execute(text(f'CREATE DATABASE "{name}"'))
    yield url
    with admin.connect() as conn:
        conn.execute(text(f'DROP DATABASE "{name}" WITH (FORCE)'))
    admin.dispose()
```

`CREATE DATABASE` can't run inside a transaction, so the engine uses autocommit. Migrations run once per worker, and each test rolls back its changes, as in the Testing FastAPI and the Database topic.

### Protect old code before you change it

**Legacy code** without tests has a circle: you need tests to change it, and you must change it to test it. A **characterisation test** breaks the circle. It writes down what the code does **today**, right or wrong.

```python
import pytest


def shipping(weight, country, express):  # old code, nobody knows the rules
    p = 500 if country == "PK" else 1500
    if weight > 5:
        p = p + (weight - 5) * 100
    if express and country == "PK":
        p = p * 2
    return p


@pytest.mark.parametrize(
    ("weight", "country", "express", "today"),
    [
        (1, "PK", False, 500),
        (5, "PK", False, 500),
        (7, "PK", True, 1400),
        (7, "DE", True, 1700),  # express is ignored abroad: ask the product owner
    ],
)
def test_shipping_as_it_is_today(weight, country, express, today):
    assert shipping(weight, country, express) == today
```

You get the numbers by running the code, not from a document. Now you can restructure it safely. The strange case is a question for the product owner, not a thing to "fix" quietly in the same pull request.

### A CI job

```yaml
jobs:
  test:
    runs-on: ubuntu-latest
    timeout-minutes: 15
    services:
      postgres:
        image: postgres:19
        env: { POSTGRES_PASSWORD: test }
        ports: ["5432:5432"]
        options: >-
          --health-cmd pg_isready --health-interval 2s --health-retries 20
    env:
      DATABASE_URL_SYNC: postgresql+psycopg://postgres:test@localhost/postgres
    steps:
      - uses: actions/checkout@v7
      - uses: astral-sh/setup-uv@v10.4.2
      - run: uv sync --locked
      - run: uv run ruff check . && uv run mypy src
      - run: uv run pytest tests/unit -q
      - run: uv run pytest tests/integration -n auto --junitxml=report.xml
      - uses: actions/upload-artifact@v7
        if: always()
        with: { name: junit, path: report.xml }
```

Use the same Postgres major version as production. The JUnit report is the raw data for finding flaky tests, so it is saved on failure too. The CI/CD Pipelines topic explains the rest.

### A small load test as a gate

A two-minute load test on staging finds a bad regression, such as a new N+1 query. With Locust, the script can decide if the job fails:

```python
from locust import HttpUser, between, events, task


class Shopper(HttpUser):
    wait_time = between(0.1, 0.5)

    @task
    def list_orders(self) -> None:
        self.client.get("/orders")


@events.quitting.add_listener
def check_limits(environment, **kwargs) -> None:
    total = environment.stats.total
    p95 = total.get_response_time_percentile(0.95)
    if total.fail_ratio > 0.01 or p95 > 300:
        environment.process_exit_code = 1
```

```bash
locust -f load_test.py --headless -u 50 -r 10 -t 2m --host https://staging.example.com
```

Choose a generous limit. Shared machines are noisy, and a strict performance gate is a new flaky test. It finds "three times slower", not "3% slower".

## Pitfalls and interview traps

> [!TRAP]
> **"We have 90% coverage, so we are safe."** Coverage counts lines that ran, not results that were checked. Name what it can prove: which code has no test at all.

> [!TRAP]
> **Automatic retries as the solution.** `--reruns 3` makes the build green and hides real race conditions. Retries are acceptable for a short time, if every retry is recorded and someone looks at the list.

> [!TRAP]
> **Mocking the database in service tests.** The test then proves that you called the mock. A wrong join, a broken constraint or a missing migration stays invisible.

> [!TRAP]
> **Tests that depend on the order.** Test B passes only because test A created a user. It breaks when you run B alone or in parallel. Run the suite in random order (`pytest-randomly`) to find these early.

> [!TRAP]
> **Asserting on everything.** A test that compares a whole response breaks for each new field. Assert what this test is about, and leave the shape to one contract test.

> [!SENIOR]
> Talk about tests as a cost too. Every test must be read, maintained and waited for. Deleting a test that never finds anything, or that repeats another one, is good work.

## Interview questions

### Q1. What is the test pyramid, and do you follow it?

It says: many fast unit tests at the bottom, fewer integration tests, and very few end-to-end tests at the top. The reason is cost. Higher tests are slower, break for more reasons, and say less about where the problem is.

I follow the reason, not the exact shape. For a module with many rules I write a lot of unit tests. For a normal FastAPI service most of my tests are integration tests: an HTTP request, the real app, a real Postgres. They are fast enough today, and they find the bugs that this kind of code really has.

What I avoid is the "ice cream cone": a few unit tests and hundreds of end-to-end tests. Such a suite takes an hour and is red every second day.

### Q2. What is the difference between a unit test and an integration test for you?

A unit test runs logic without I/O: no network, no database, no files. If it fails, the problem is in that code. An integration test checks that my code works together with something real, usually the database.

The unit is a behaviour, not a class. I don't mock every collaborator. If a price calculator uses a small tax class, I use the real one. A mock there only connects the test to the structure, and then every refactoring breaks tests.

Teams argue about the names, so I prefer a clear rule for the folders. `tests/unit` runs without any service and finishes in seconds. `tests/integration` may use Postgres and Redis. Then everybody knows what they can run without Docker.

### Q3. How much code coverage is enough?

There is no number that means "safe". A test without an assertion gives coverage too.

I use coverage to find holes. If the refund module has 20%, that is a risk I can show to the team. I turn on branch coverage, because it also shows the `else` path that nobody tried.

As a rule in CI, I check the changed lines of a pull request, about 85%, and allow an exception with a reason. The total then grows by itself. A hard rule like 95% for everything produces tests for getters, and pressure to cheat.

For money and permissions I want more than coverage: tests for each rule, reviewed like the code, and maybe mutation testing for this module.

### Q4. What is a flaky test, and what causes it?

A flaky test passes and fails with the same code. So its result depends on something the test doesn't control.

The most common causes in a backend are: data left by another test, real time or time zone, a fixed sleep instead of waiting for an event, rows without `ORDER BY`, the order of a set, random values that collide, and calls to a real external service.

The damage is not the lost minutes. It is trust. When people learn that red often means nothing, they re-run without reading, and a real bug goes through.

It is important that the test isn't always the guilty part. A race in the test is sometimes a race in production.

### Q5. Your suite fails randomly in one of five builds. What do you do?

First I measure. CI saves JUnit reports, so I can list the tests that failed and passed on the same commit. Usually a few tests cause most of the red builds.

Then I stop the bleeding. The worst tests go into quarantine: they still run, but they don't block. Each one gets an owner and a date. After two weeks it's fixed or deleted.

Then I fix by cause, not one by one. If ten tests share a database without a rollback, one fixture repairs all ten.

And I prevent new ones: random order in CI, no network in unit tests, no `sleep` in tests, and new tests run several times before the merge.

> [!SENIOR]
> Keep the quarantine small with a hard limit, for example ten tests. Without a limit it is a cemetery, and the coverage you think you have doesn't exist.

### Q6. What is wrong with this test?

```python
import time
import uuid


class Tokens:
    def __init__(self) -> None:
        self.expires: dict[str, float] = {}

    def create(self, ttl: float) -> str:
        token = uuid.uuid4().hex
        self.expires[token] = time.time() + ttl
        return token

    def is_valid(self, token: str) -> bool:
        return time.time() < self.expires[token]


tokens = Tokens()


def test_token_expires():
    token = tokens.create(ttl=0.05)
    assert tokens.is_valid(token)
    time.sleep(0.05)
    assert not tokens.is_valid(token)
```

It uses real time in both directions. On a busy CI machine more than 50 milliseconds can pass before the first assertion, and then it fails. It also makes the suite slower with every similar test.

The store is a global, so tests can influence each other.

I would pass the clock to the constructor: `Tokens(now=clock)`. The test sets the clock to 0, creates a token for 60 seconds, checks at 59 and at 60. It takes microseconds, and it checks the exact limit, which the sleeping version can't do. A library such as time-machine is the second choice, when I can't change the code.

### Q7. How do you make a slow test suite fast?

I measure first: `pytest --durations=20` shows the slowest tests and fixtures.

Usually the time is not in the tests. It is in the set-up: a new database per test, migrations again and again, password hashing with production cost, real sleeps. So I create the schema once per run, roll back a transaction per test, and use cheap hashing settings in tests.

Then I move tests down a level. Twenty HTTP tests for twenty price rules become twenty unit tests and one HTTP test.

Only then I add parallel runs with `pytest-xdist`. It needs isolated data per worker. If I start with it, I hide the waste and get flaky tests from shared state.

In CI I also split jobs and cache dependencies. The goal is an answer in under ten minutes.

### Q8. How do you handle test data?

Each test creates the data it needs, and I can see the important part inside the test. A factory fills the rest with valid defaults: `make_order(status="paid")`. When I read this, I know that only the status matters.

I avoid one big shared data set. In the beginning it is comfortable. Later nobody dares to change it, because 200 tests depend on "user 7".

Every test cleans up with a rollback, so the order doesn't matter. Values with a unique constraint come from a sequence and not from a random generator, because random values collide one day.

I never copy production data into tests. It contains personal data, and it isn't stable. For performance tests I generate a big, realistic data set with a script and a fixed seed.

### Q9. Do you use test-driven development?

For some work, not for everything. TDD means a short loop: write a test that fails, write the simplest code that passes, then clean up.

I use it for bugs and for clear rules. For a bug, the failing test proves that I understood the problem. For a price rule, the examples come from the product owner, so writing them first shows gaps early.

I don't start with a test when I explore, for example a new API or an unclear design. There I write a rough version first, and add tests before the review.

What matters to me is that each test was red once. When the test comes later, I break the code on purpose to see it fail.

### Q10. You join a project with 100,000 lines and no tests. Where do you start?

Not with "let's reach 80%". That costs months and gives little.

I look for the risk: code that changes often **and** has many bugs or handles money. The git history and the incident list show it. Usually it's a small part of the code.

There I start with a few broad tests through the HTTP interface with a real database. They don't need a clean structure. They record today's behaviour, including the strange parts.

Then two rules for the team. Every bug fix comes with a test that failed before the fix. Every change in an area without tests adds a characterisation test first.

After some months the active code is tested, and the old code that nobody touches is not. That is fine.

### Q11. Do you want end-to-end tests at all?

Yes, but few. They are the only tests that find problems between the parts: a wrong environment variable, a blocked port, an expired certificate, a login redirect that doesn't work.

I choose about five journeys that cost money when they break: sign up, log in, order, pay, cancel. They run on staging after a deploy, and a part of them also in production with a test account, as a permanent check.

They need care. They create their own data, they wait for conditions and not for seconds, and a failure stores the logs and the trace id.

I say no when somebody wants to test each validation rule this way. One such test costs as much as a hundred integration tests, and it says less when it fails.

### Q12. Should a flaky test block the merge?

A blocking test must be reliable. If I let a flaky test block, the team learns to re-run, and I lose more than that test gives me.

So a test that is known to be flaky moves out of the blocking set the same day. But it isn't switched off silently. It still runs, the result is recorded, and a ticket has an owner and a date.

There is one exception: a flaky test for something critical, for example a double payment. There I don't put it aside. I assume that it shows a real race until I know better, and somebody works on it now.

Automatic retries are a tool for the time until the fix. I accept them only if the report shows "passed on the second try", because otherwise the information is gone.

### Q13. Do you test in production?

In addition to CI, yes. Some things exist only there: real traffic, real data sizes, real partners.

It means controlled steps. A new version goes to 5% of the traffic first, and error rate and latency decide if it continues. A new feature is behind a flag, first for the team. Synthetic checks log in and place a test order every few minutes. For a risky rewrite I run the old and the new code side by side, return the old answer, and log the differences.

This needs good metrics and a rollback in minutes. Without them it is only "users find the bugs".

It also changes the strategy before the release. If I can detect and undo a problem in five minutes, I need fewer slow end-to-end tests.

### Q14. How do you convince a team or a manager to invest in tests?

I don't argue with principles. I use their numbers.

I look at the last quarter: how many incidents, how many hours for fixes, how many releases were rolled back, how long is it from merge to production. Then I pick one painful area and show a before and after in four weeks.

For the team, the argument is comfort. A suite that answers in five minutes means small pull requests and no fear on Friday. If tests are painful, people avoid them, so I repair the tools first: factories, fast database set-up, clear examples.

I also say what I will **not** test. A prototype that lives for a month gets a few smoke tests.

> [!SENIOR]
> Track the effect with numbers that a manager knows: change failure rate, time to restore, lead time. "Coverage went from 40 to 70%" convinces nobody outside the team.

## Problem solving

### Problem 1: Find the flaky tests from CI history

You have the results of many CI runs as `(commit, test, passed)`. Find the flaky tests and sort them by how much they hurt. A test that was broken by a commit and fixed by the next one must **not** be in the list.

#### Solution

The key idea: a test is flaky if it both passed and failed on the **same commit**. A real break fails on every run of a commit.

```python
from collections import defaultdict
from collections.abc import Iterable

Result = tuple[str, str, bool]


def flaky_tests(results: Iterable[Result]) -> list[tuple[str, int, int]]:
    """Return (test, failures on flaky commits, runs on those commits)."""
    by_commit: dict[tuple[str, str], list[bool]] = defaultdict(list)
    for commit, test, passed in results:
        by_commit[test, commit].append(passed)

    failed: dict[str, int] = defaultdict(int)
    runs: dict[str, int] = defaultdict(int)
    for (test, _), outcomes in by_commit.items():
        if len(set(outcomes)) == 2:  # both True and False
            failed[test] += outcomes.count(False)
            runs[test] += len(outcomes)
    return sorted(
        ((t, failed[t], runs[t]) for t in failed), key=lambda row: (-row[1], row[0])
    )


history = [
    ("c1", "test_pay", True), ("c1", "test_pay", False), ("c1", "test_pay", True),
    ("c2", "test_pay", False), ("c2", "test_pay", True),
    ("c1", "test_tax", False), ("c1", "test_tax", False),  # really broken
    ("c2", "test_tax", True),
    ("c2", "test_mail", True), ("c2", "test_mail", False),
]
for row in flaky_tests(history):
    print(row)
```

```text
('test_pay', 2, 5)
('test_mail', 1, 2)
```

It takes one pass over the data, so O(n) time, plus sorting the result.

The weak point is a commit with only one run: one failure there says nothing. So run the main branch several times at night on the same commit. That creates the data, and it costs no developer time.

### Problem 2: Green alone, red in the suite

`test_new_user_gets_welcome_mail` passes when you run it alone. In the full suite it fails sometimes, and more often since the team uses `-n auto`. Describe how you find the cause.

```python
SENT: list[str] = []


def send(address: str) -> None:
    SENT.append(address)


def test_new_user_gets_welcome_mail():
    register("sana@example.com")
    assert SENT == ["sana@example.com"]
```

#### Solution

"Alone green, together red" means shared state. The question is who else writes to it.

1. **Read the failure.** The assertion shows `SENT` with a second address. So another test in the same process also registers a user.
2. **Reproduce it.** Take the order from the CI log of that worker and run the same files with `pytest a.py b.py`. If the list is long, cut it in half again and again until two tests remain.
3. **Explain "sometimes".** `-n auto` gives tests to workers in a changing order. If the other test runs earlier on the same worker, the list isn't empty. Parallel runs didn't create the bug, they made it visible.
4. **Fix the cause.** The global list is the problem. Give each test its own fake:

```python
class FakeMailer:
    def __init__(self) -> None:
        self.sent: list[str] = []

    def send(self, address: str) -> None:
        self.sent.append(address)


def register(address: str, mailer: FakeMailer) -> None:
    mailer.send(address)


def test_new_user_gets_welcome_mail():
    mailer = FakeMailer()
    register("sana@example.com", mailer)
    assert mailer.sent == ["sana@example.com"]


test_new_user_gets_welcome_mail()
```

Weaker fixes are `SENT.clear()` at the start, which everybody must remember, and `assert "sana@example.com" in SENT`, which also hides a mail that is sent twice.

5. **Prevent it.** Run the suite in random order in CI, and look for module-level lists and dicts in review.

## Recap

- A suite must be fast and honest. Without trust, people ignore red builds.
- Test at the lowest level that can fail for the real reason. For a CRUD service that is often HTTP plus real Postgres.
- Keep end-to-end tests for a few journeys that cost money.
- Coverage finds untested code. It doesn't prove anything about tested code. Use branches and changed lines.
- Flaky means: the result depends on something the test doesn't control. Time, order, shared state, network, sleeps.
- Find flaky tests by comparing runs of the same commit. Quarantine with an owner, a date and a limit.
- A flaky test can show a real race. Understand it before you delete it.
- For speed: measure, make the set-up cheap, move tests down, then run in parallel with one database per worker.
- Legacy code: broad characterisation tests first, in the places with most change and most risk.
