---
title: pytest Fundamentals
summary: "How pytest finds and runs tests: assert rewriting, fixtures and their scopes, conftest, parametrize, markers, the built-in fixtures and a strict configuration."
level: core
tags: [testing, pytest, fixtures, parametrize]
checked: 2026-12-23
---

## Overview

**pytest** is the standard test tool for Python. You write a function whose name starts with `test_`, you use the normal `assert` statement, and you run the command `pytest`. There is no base class and no `assertEqual`.

Three ideas do most of the work:

- **Discovery**: pytest finds tests by name.
- **Fixtures**: a test asks for what it needs by naming a parameter, and pytest creates it and cleans it up.
- **Parametrize**: one test function runs with many inputs.

Interviewers ask about fixtures more than anything else. A fixture with the wrong scope is the usual reason for tests that pass alone and fail together. So the good answers are about lifetime, isolation and speed, not about syntax.

> [!NOTE]
> **Coming from Swift, Kotlin or Dart:** A fixture replaces `setUp` and `tearDown`. The difference is that it isn't tied to a class or a `group`. Each test lists the fixtures it wants, and one fixture can use another. It is closer to dependency injection than to `setUp`. `parametrize` is like `@Test(arguments:)` in Swift Testing.

## How it works under the hood

### A run has two parts

First pytest **collects**: it imports the test files and builds the full list of tests. Then it **runs** each test in three phases: set-up, call and teardown.

```mermaid
flowchart TD
  A["Read config and conftest.py"] --> B["Collect: import test files"]
  B --> C["Set up fixtures"]
  C --> D["Call the test"]
  D --> E["Tear down fixtures"]
  E -->|next test| C
```

This explains two words in the report. **FAILED** means that the test itself failed. **ERROR** means that a fixture failed, in set-up or in teardown, or that a file couldn't be imported.

### Discovery

With the default settings pytest collects:

- files named `test_*.py` or `*_test.py`
- functions in them that start with `test`
- methods that start with `test`, in classes that start with `Test` and have no `__init__`

A test class is only a way to group tests. pytest creates **a new instance for every test**, so a value you store on `self` in one test isn't there in the next one.

### Why a plain assert is enough

In normal Python a failing `assert a == b` raises an `AssertionError` with no details. pytest changes this when it imports a test file. It reads the source, rewrites each `assert` in the syntax tree so that it remembers the values in between, and compiles the result. This is called **assertion rewriting**.

```text
>       assert order == {"id": 1, "status": "paid"}
E       AssertionError: assert {'id': 1, 'status': 'new'} == {'id': 1, 'status': 'paid'}
E         
E         Omitting 1 identical items, use -vv to show
E         Differing items:
E         {'status': 'new'} != {'status': 'paid'}
```

Only test files, `conftest.py` files and plugins are rewritten. If you put asserts in a helper module, call `pytest.register_assert_rewrite("tests.helpers")` before it is imported. Otherwise its failures show no values.

### Fixtures: a graph, solved by name

A fixture is a function with `@pytest.fixture`. When a test has a parameter called `cart`, pytest looks for a fixture called `cart`. It searches from the inside out: the class, the test file, then each `conftest.py` up the folders, then plugins.

A fixture can have parameters too, so the result is a graph. For each test pytest works like this:

1. Fixtures with a wider scope first (session before function).
2. Inside one scope, `autouse` fixtures first. They run without being named.
3. Then the order in which they are requested, with dependencies before dependents.
4. Teardown in exactly the reverse order.

### Scopes

The **scope** says how long one fixture value lives. During that time every test gets **the same object**.

| Scope | Created once per | Good for |
| --- | --- | --- |
| `function` (default) | Test | Anything a test can change |
| `class` | Test class | Rarely needed |
| `module` | File | Costly read-only data |
| `package` | Folder | Rarely needed |
| `session` | Whole run | Docker container, engine, compiled schema |

A fixture may only use fixtures with the same or a wider scope. A session fixture that asks for a function fixture stops with `ScopeMismatch`, because the inner value would be gone while the outer one still uses it.

### conftest.py

`conftest.py` holds fixtures for all tests in its folder and below. You **don't import it**: pytest loads it by itself. A fixture closer to the test wins, so a folder can replace a fixture with its own version.

## Code examples

### The code and the first tests

```python
# shop/pricing.py
from decimal import Decimal

COUPONS = {"TEN": 10, "HALF": 50}


class InvalidCoupon(Exception):
    pass


def total(prices: list[Decimal], coupon: str | None = None) -> Decimal:
    amount = sum(prices, Decimal(0))
    if coupon is not None:
        if coupon not in COUPONS:
            raise InvalidCoupon(f"unknown coupon: {coupon}")
        amount -= amount * COUPONS[coupon] / 100
    return amount.quantize(Decimal("0.01"))
```

A good test has three steps: arrange, act, assert. An empty line between them is enough.

```python
# tests/test_pricing.py
from decimal import Decimal

import pytest

from shop.pricing import InvalidCoupon, total


def test_coupon_reduces_the_total():
    prices = [Decimal("10.00"), Decimal("5.00")]

    result = total(prices, coupon="TEN")

    assert result == Decimal("13.50")


def test_unknown_coupon_is_rejected():
    with pytest.raises(InvalidCoupon, match="unknown coupon: FREE"):
        total([Decimal("10.00")], coupon="FREE")
```

`match` is a regular expression, searched anywhere in the message. Use `re.escape()` when your text has dots or brackets.

For floats, compare with a tolerance: `assert 0.1 + 0.2 == pytest.approx(0.3)`. `approx` also works for lists, dicts and, with an explicit tolerance, for datetimes.

### parametrize: one test, many cases

```python
# tests/test_pricing.py
@pytest.mark.parametrize(
    ("prices", "coupon", "expected"),
    [
        pytest.param([], None, "0.00", id="empty cart"),
        pytest.param(["10.00"], None, "10.00", id="no coupon"),
        pytest.param(["10.00"], "HALF", "5.00", id="half price"),
        pytest.param(["0.01"], "HALF", "0.00", id="rounds half to even"),
    ],
)
def test_total(prices, coupon, expected):
    result = total([Decimal(p) for p in prices], coupon)

    assert result == Decimal(expected)
```

Each row is a separate test with its own name and its own result. If one row fails, the others still run. With `-v` you see the ids:

```text
tests/test_pricing.py::test_total[empty cart] PASSED
tests/test_pricing.py::test_total[no coupon] PASSED
```

### A fixture with clean-up

Code before `yield` is the set-up. The yielded value goes to the test. Code after `yield` is the teardown, and it runs even if the test fails.

```python
# tests/conftest.py
import sqlite3

import pytest


@pytest.fixture
def db():
    conn = sqlite3.connect(":memory:")
    conn.execute("CREATE TABLE orders (id INTEGER PRIMARY KEY, status TEXT)")
    yield conn
    conn.close()


@pytest.fixture
def paid_order(db) -> int:
    cursor = db.execute("INSERT INTO orders (status) VALUES ('paid')")
    return cursor.lastrowid
```

The test names what it needs. `db` runs once for this test, so the test and `paid_order` share one connection:

```python
# tests/test_orders.py
def test_paid_order_is_stored(db, paid_order):
    row = db.execute("SELECT status FROM orders WHERE id = ?", (paid_order,))

    assert row.fetchone() == ("paid",)
```

SQLite keeps this sample short. The Testing FastAPI and the Database topic does it with Postgres and SQLAlchemy.

### A fixture that returns a function

One test needs one user, another needs three with different roles. Instead of many fixtures, return a **factory**:

```python
# tests/conftest.py
from dataclasses import dataclass
from itertools import count


@dataclass
class User:
    id: int
    email: str
    role: str = "customer"


@pytest.fixture
def make_user():
    ids = count(1)

    def _make(**changes) -> User:
        user_id = next(ids)
        defaults = {"id": user_id, "email": f"user{user_id}@example.com"}
        return User(**(defaults | changes))

    return _make
```

```python
# tests/test_users.py
def test_only_the_role_matters_here(make_user):
    admin, customer = make_user(role="admin"), make_user()

    assert admin.role == "admin"
    assert customer.role == "customer"
    assert admin.email != customer.email
```

The test shows only the values that matter for it. The factory fills in the rest.

### Built-in fixtures you will use every week

| Fixture | What it gives you |
| --- | --- |
| `tmp_path` | An empty folder for this test, as a `Path` |
| `monkeypatch` | Change an attribute, dict or environment variable, undone after the test |
| `caplog` | The log records written during the test |
| `capsys` | Text printed to stdout and stderr |
| `request` | Facts about the running test, and `request.param` |

```python
# tests/test_builtin_fixtures.py
import json
import logging
import os


def save_report(folder, rows):
    limit = int(os.environ.get("REPORT_LIMIT", "100"))
    if len(rows) > limit:
        logging.getLogger("reports").warning("report cut to %d rows", limit)
    (folder / "report.json").write_text(json.dumps(rows[:limit]))


def test_long_report_is_cut(tmp_path, monkeypatch, caplog):
    monkeypatch.setenv("REPORT_LIMIT", "2")

    save_report(tmp_path, [1, 2, 3])

    assert json.loads((tmp_path / "report.json").read_text()) == [1, 2]
    assert caplog.messages == ["report cut to 2 rows"]
```

### One test for two implementations

A fixture can have parameters. Every test that uses it then runs once per value. This is a neat way to prove that two classes follow the same rules:

```python
# tests/test_stores.py
import pytest


class DictStore:
    def __init__(self):
        self._data = {}

    def put(self, key, value):
        self._data[key] = value

    def get(self, key):
        return self._data.get(key)


class FileStore:
    def __init__(self, folder):
        self._folder = folder

    def put(self, key, value):
        (self._folder / key).write_text(value)

    def get(self, key):
        path = self._folder / key
        return path.read_text() if path.exists() else None
```

```python
# tests/test_stores.py
@pytest.fixture(params=["dict", "file"])
def store(request, tmp_path):
    return DictStore() if request.param == "dict" else FileStore(tmp_path)


def test_value_can_be_read_back(store):
    store.put("theme", "dark")

    assert store.get("theme") == "dark"


def test_missing_key_gives_none(store):
    assert store.get("nothing") is None
```

Two tests and two stores give four results.

### Markers

A **marker** is a label on a test. Some are built in:

```python
# tests/test_markers.py
import sys

import pytest


@pytest.mark.skipif(sys.platform == "win32", reason="uses Unix signals")
def test_reload_on_signal(): ...


@pytest.mark.xfail(reason="bug 412: total is wrong for refunds", strict=True)
def test_refund_total():
    assert -5 + 5 == 1


@pytest.mark.slow
def test_full_import(): ...
```

`slow` is our own marker. `pytest -m "not slow"` leaves those tests out.

### A strict configuration

Since pytest 9 the table is `[tool.pytest]` with real TOML types. Older projects have `[tool.pytest.ini_options]`, which still works. You can't use both.

```toml
# pyproject.toml
[tool.pytest]
minversion = "9.0"
testpaths = ["tests"]
pythonpath = ["."]
addopts = ["-ra"]
strict = true
filterwarnings = ["error"]
markers = [
    "slow: takes more than a second",
    "db: needs a running Postgres",
]
```

- `strict = true` turns on all strict options. A misspelled marker or setting becomes an error, and so do two parametrize rows with the same id. An `xfail` test that passes is a failure.
- `filterwarnings = ["error"]` makes every warning fail the test. You find deprecations early, one library at a time.
- pytest-asyncio 1.x warns if you don't choose a loop scope. With warnings as errors this stops the run at once, so add `asyncio_default_fixture_loop_scope = "function"` when you use it.
- `-ra` prints a short reason for each test that didn't simply pass.

### Commands for daily work

| Command | What it does |
| --- | --- |
| `pytest tests/test_pricing.py::test_total` | One test |
| `pytest -k "coupon and not unknown"` | Tests whose name matches |
| `pytest -x --lf` | Only the last failures, stop at the first |
| `pytest --pdb` | Open the debugger at the failure |
| `pytest --durations=10` | The ten slowest phases |
| `pytest --setup-show` | Show when each fixture starts and ends |

## Pitfalls and interview traps

> [!TRAP]
> **A wide scope for something that changes.** A session-scoped list, dict or fake is shared by all tests. One test adds to it and another one fails, depending on the order. Keep state in function scope.

> [!TRAP]
> **Too much inside `pytest.raises`.** The block passes when **any** line in it raises the exception. If the set-up line fails first with the same type, the code you wanted to test never ran. Keep one call in the block, and name the exact exception.

> [!TRAP]
> **`assert (total == 5, "wrong total")`.** With the brackets this is a tuple with two items, and a tuple that isn't empty is always true. Python only prints a warning. Write `assert total == 5, "wrong total"`.

> [!TRAP]
> **Calling a fixture like a function.** `db()` inside a test stops with "Fixture called directly". Ask for it as a parameter. If you need to call it with arguments, make it a factory fixture.

> [!TRAP]
> **A generator as the parametrize list.** It is used up after one pass, so a second use can silently give no cases. pytest 9.1 warns about it. Pass a list.

> [!WARNING]
> An `async def test_...` needs a plugin. Without one, current pytest marks it as failed: "async def functions are not natively supported". The Async, Property-Based and Contract Tests topic covers the plugins.

## Interview questions

### Q1. Why do most Python teams use pytest and not unittest?

`unittest` is in the standard library and it works, but it follows the old xUnit style. Every test lives in a class, set-up is shared through `setUp` and inheritance, and there is a special assert method for each comparison.

pytest needs less code. A test is a function with a normal `assert`, and the failure message still shows both values. Fixtures are the real advantage: a test asks only for what it needs, fixtures can use other fixtures, and the clean-up is next to the set-up.

Moving is easy: pytest runs existing `unittest.TestCase` classes, so only new tests need the new style.

### Q2. How does pytest find tests?

By name. It looks in the folders from `testpaths` or from the command line. It takes files called `test_*.py` or `*_test.py`, functions that start with `test`, and methods in classes that start with `Test`.

It has to import each file for this. So an import error in one file stops the whole run, and slow code at module level makes even `pytest -k one_test` slow.

A test that is never collected is a quiet problem. For example, a file called `pricing_tests.py` doesn't match, and nobody notices. `pytest --collect-only -q` shows the list.

### Q3. How can a plain assert give such a detailed message?

pytest rewrites the assert statements. When it imports a test file, an import hook parses the source into a syntax tree. Each `assert` is replaced with code that stores the parts of the expression and builds a message from them if the result is false. The new byte code is cached, so it costs little.

The practical side is where it applies: test files, `conftest.py` and plugins, but not my own helper modules. For a shared helper with asserts I call `pytest.register_assert_rewrite` before the import.

### Q4. What is a fixture, and how is it different from setUp?

A fixture is a function that provides something a test needs. The test asks for it by parameter name. With `yield` it also cleans up.

`setUp` runs for every test in the class, whether the test needs it or not. To share it I need inheritance, and that gets messy with two or three concerns. A fixture is requested one by one, it can depend on other fixtures, and each one has its own lifetime. So one test can combine a session-wide engine with a per-test transaction.

The teardown is also safer. pytest cleans up only the fixtures whose set-up was completed. If the third fixture fails, the first two are still closed.

The weak side is that names come from nowhere: a new reader must search for them. `pytest --fixtures-per-test` helps.

### Q5. How do you choose the scope of a fixture?

I start with the function scope, because isolation is worth more than speed. I go wider only when the set-up is slow **and** the tests can't change the object, or when I can reset it cheaply.

A typical API suite has both. The Postgres container and the engine have the session scope, since they take seconds. The transaction and the client have the function scope, since they carry state.

The rule in pytest helps here. A wide fixture can't use a narrow one, and it stops with `ScopeMismatch`.

One detail for parallel runs: with pytest-xdist each worker process has its own session. So "once per session" becomes "once per worker", and every worker needs its own database.

### Q6. What does this print?

```python
# tests/test_order_of_fixtures.py
import pytest


@pytest.fixture(scope="module")
def engine():
    print("engine up")
    yield
    print("engine down")


@pytest.fixture
def session(engine):
    print("session up")
    yield
    print("session down")


def test_one(session):
    print("one")


def test_two(session, engine):
    print("two")
```

With `pytest -s -q`, without the progress dots:

```text
engine up
session up
one
session down
session up
two
session down
engine down
```

`engine` has the module scope, so it starts once and ends after the last test in the file. `session` has the function scope, so it starts and ends for each test. In `test_two` the parameters are in the other order, and it changes nothing: the wider scope always comes first.

### Q7. What is conftest.py for, and what should not be in it?

It holds fixtures and hooks for its folder and everything below, and pytest loads it without an import.

I use one at the top for things that all tests need, such as settings and the database, and one per area, for example `tests/api/conftest.py` with the client. A closer file can replace a fixture with the same name.

I keep plain helper functions and constants out. They belong in a normal module with a clear import, such as `tests/factories.py`. I also avoid a file with 80 fixtures. If a fixture is used in one test file, it lives in that file.

An `autouse` fixture in the top `conftest.py` changes every test in the project, so it needs a strong reason. "Block real network calls" is a good one.

### Q8. When do you use parametrize, a parametrised fixture or a loop?

`parametrize` is for the same behaviour with different inputs. Every case has a name, can fail alone and can be run alone.

A parametrised fixture is for the same tests with a different **environment**: two storage back ends, two API versions. The tests don't know about it.

A loop inside a test stops at the first failure, and the message doesn't say which case it was. If the cases are known only while the test runs, pytest 9 has the `subtests` fixture, which reports each one separately.

I also have a limit. When a row contains flags such as `should_fail` and the test has an `if`, these are two behaviours. I write two tests.

### Q9. What is wrong with this test?

```python
def test_cannot_pay_twice(service):
    with pytest.raises(Exception):
        order = service.create_order(amount=0)
        service.pay(order)
        service.pay(order)
```

It can pass for many wrong reasons.

`Exception` accepts nearly everything, including a `TypeError` from a typing mistake. And three calls are inside the block. If `create_order` refuses the amount 0, the test is green and `pay` never ran.

I would move the set-up and the first payment outside, keep only the second `pay` in the block, and name the exact type:

```python
def test_cannot_pay_twice(service):
    order = service.create_order(amount=10)
    service.pay(order)

    with pytest.raises(AlreadyPaid):
        service.pay(order)
```

Then I break the code once on purpose. A test that I never saw red proves little.

### Q10. What is the difference between skip, skipif and xfail?

`skip` never runs the test. `skipif` skips it when a condition is true, such as the platform. `xfail` runs the test and **expects** a failure, for example because of a known bug.

If an `xfail` test passes, the default result is `XPASS`, and the run stays green. So people forget it. With `strict=True`, or with the strict setting for the project, an unexpected pass is a failure. Then the person who fixes the bug has to remove the marker.

I treat all three as debt with a reason and a ticket number. A skipped test looks like coverage and protects nothing. In CI I print them with `-ra`, and I would be careful with "skip if the database is missing": in CI that must be an error, or one wrong setting switches off half of the suite.

### Q11. monkeypatch or unittest.mock.patch?

Both replace something for a while and restore it.

`monkeypatch` is the simple one. I use it for environment variables, a value in a dict, the current folder, or to put my own function in place of another. It is undone at the end of the test.

`mock.patch` also creates the replacement, a `Mock` that records its calls. I use it when I want to check **how** something was called, and then with `autospec=True`.

`monkeypatch` has the function scope. A session fixture can't request it, but it can use `with pytest.MonkeyPatch.context() as mp`.

If I need either of them often, the code has a hidden dependency. Passing the object in as a parameter is better than patching.

### Q12. When is an autouse fixture a good idea?

When forgetting it would be dangerous or would make tests unreliable, and when it has no visible effect on a normal test. Examples: block real network access, set the time zone to UTC, clear a cache that lives in a module.

It is a bad idea for data. If each test silently gets three users in the database, a reader can't see why `count() == 3`. A new test that needs an empty table has no way out.

It also costs time. An `autouse` database fixture at the top makes every pure unit test connect to Postgres. So I put it in the folder that needs it, or I write `pytestmark = pytest.mark.usefixtures("clean_tables")` in the file. That says the same thing, but visibly.

### Q13. The suite takes 14 minutes and people stop running it. What do you do?

I measure first. `--durations=25` shows the slowest phases, and it lists set-up separately from the call. Often the tests are fast and the set-up is slow.

Then I look for the usual causes. A fixture creates the schema for every test: I make it once per session and roll back per test. Password hashing with production settings in each user factory: I use cheap settings in tests. Real `sleep` calls: I inject the clock. Slow imports: `python -X importtime` shows them.

After that I run in parallel with pytest-xdist, which needs isolated tests and one database per worker.

I do it in this order because parallel runs hide waste, and they show every shared state as a random failure.

> [!SENIOR]
> Give the team a number and keep it: for example, unit tests under 30 seconds on a laptop and the pull request job under 5 minutes. Put `--durations` in the CI log, so a slow fixture is seen in the week it arrives.

### Q14. Your repository has 400 fixtures and nobody understands them. How do you clean up?

The usual story is that fixtures were used as test data: `user`, `user_with_order`, `user_with_paid_order_and_coupon`. Each one depends on others, and a small change breaks 60 tests.

I'd set a direction, not rewrite everything. Infrastructure stays in fixtures: engine, session, client, clock. Data moves to factory functions that tests call with the values that matter. Then a reader sees the whole story in the test.

Unused fixtures go first, since that is safe. Then I take the files that change most. New code follows the rule from the first day, and the review checks it.

> [!SENIOR]
> Name the trade-off: tests should repeat themselves a little. A test you can read from top to bottom is worth more than one with no duplicate line, because people read it when something is broken and time is short.

## Problem solving

### Problem 1: Green alone, red together

Each of these tests passes when you run it alone. Together the second one fails. Find the cause, and give a fix that keeps the slow part fast.

```python
import pytest


@pytest.fixture(scope="session")
def catalogue():
    return load_products_from_csv()  # takes 2 seconds, returns a dict


def test_price_can_be_changed(catalogue):
    catalogue["tea"] = 9
    assert catalogue["tea"] == 9


def test_default_price(catalogue):
    assert catalogue["tea"] == 3
```

#### Solution

The dict is created once and shared by the whole run. The first test changes it, and the second one sees the change. The order of the tests decides the result.

Changing the scope to `function` is correct, but it costs two seconds per test. So split the fixture. Load once, and give each test its own copy:

```python
# tests/test_catalogue.py
import copy

import pytest


def load_products_from_csv():
    return {"tea": 3, "coffee": 5}  # imagine 2 seconds here


@pytest.fixture(scope="session")
def _loaded_catalogue():
    return load_products_from_csv()


@pytest.fixture
def catalogue(_loaded_catalogue):
    return copy.deepcopy(_loaded_catalogue)


def test_price_can_be_changed(catalogue):
    catalogue["tea"] = 9
    assert catalogue["tea"] == 9


def test_default_price(catalogue):
    assert catalogue["tea"] == 3
```

This is a pattern to remember: **a wide fixture for the cost, a narrow one for the isolation**. The database version is the same idea, with an engine per session and a transaction per test.

To find such a pair in a big suite, run the failing test together with half of the others, and halve again. A plugin that shuffles the order, such as pytest-randomly, finds them before your users do.

### Problem 2: Choose the cases

Write tests for `parse_duration("1h30m")`, which returns seconds. Hours and minutes are optional, but at least one must be there. Anything else is a `ValueError`. Which cases do you choose, and why?

```python
# shop/duration.py
import re


def parse_duration(text: str) -> int:
    match = re.fullmatch(r"(?:(\d+)h)?(?:(\d+)m)?", text, re.ASCII)
    if match is None or not text:
        raise ValueError(f"bad duration: {text!r}")
    hours, minutes = (int(part or 0) for part in match.groups())
    return hours * 3600 + minutes * 60
```

#### Solution

Don't list random values. List the **groups** of inputs and take one from each, plus the edges. Valid and invalid inputs are two behaviours, so they are two tests:

```python
# tests/test_duration.py
import pytest

from shop.duration import parse_duration


@pytest.mark.parametrize(
    ("text", "seconds"),
    [
        pytest.param("1h30m", 5400, id="both"),
        pytest.param("2h", 7200, id="hours only"),
        pytest.param("45m", 2700, id="minutes only"),
        pytest.param("0m", 0, id="zero"),
        pytest.param("90m", 5400, id="more than 59 minutes"),
    ],
)
def test_valid_duration(text, seconds):
    assert parse_duration(text) == seconds


@pytest.mark.parametrize(
    "text", ["", "h", "30m1h", "1h 30m", "-1h", "1.5h", "1h30", "1h\n"]
)
def test_invalid_duration(text):
    with pytest.raises(ValueError, match="bad duration"):
        parse_duration(text)
```

The interesting rows are `""` and `"1h\n"`. Both parts of the pattern are optional, so the empty string matches, and the code needs the extra check. The newline would pass with `re.match` and a `$` at the end, which is why the code uses `fullmatch`.

In an interview, say why each row is there. Then mention Hypothesis for the inputs you didn't think of.

## Recap

- pytest imports the test files first, then runs set-up, call and teardown for each test. FAILED is the test, ERROR is a fixture or an import.
- Plain `assert` works because pytest rewrites it in test files, `conftest.py` and plugins.
- A fixture is requested by name, can use other fixtures, and cleans up after `yield`.
- Scope is lifetime: wide for slow things that don't change, function scope for everything with state.
- `conftest.py` shares fixtures with its folder and below, without an import.
- `parametrize` gives each case a name and its own result. Different behaviour gets a different test.
- Use `tmp_path`, `monkeypatch` and `caplog` before you write your own helpers.
- Keep one call inside `pytest.raises`, and name the exact exception.
- Turn on `strict = true` and make warnings errors.
- Fixtures for infrastructure, factory functions for data.
