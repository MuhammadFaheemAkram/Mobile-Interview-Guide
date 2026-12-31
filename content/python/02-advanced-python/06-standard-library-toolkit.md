---
title: The Standard Library You Use Every Day
summary: "Paths, JSON, time zones, logging, regular expressions, subprocesses, secrets, UUIDs, Decimal and TOML: the safe way to use each one in a backend."
level: core
tags: [python, stdlib, datetime, logging, json, security]
checked: 2026-12-23
---

## Overview

Python comes with a large standard library: modules you can import without installing anything. A backend uses about ten of them all the time. This topic covers those ten, with the rule that keeps each one safe in production.

| Need | Module |
| --- | --- |
| Files and folders | `pathlib` |
| JSON text | `json` |
| Dates, times, zones | `datetime`, `zoneinfo` |
| Logs | `logging` |
| Text patterns | `re` |
| Run another program | `subprocess` |
| Tokens, hashes, signatures | `secrets`, `hashlib`, `hmac` |
| Unique ids | `uuid` |
| Exact money | `decimal` |
| Read TOML config | `tomllib` |

Interviewers rarely ask you to recite functions. They ask about the **mistakes**: a date without a time zone, a shell command built from user input, a token made with `random`, a log line that disappears. These cause real incidents, so they show experience quickly.

> [!NOTE]
> **Coming from Swift, Kotlin or Dart:** `pathlib` is close to `URL` and `FileManager` in one object. A Python `datetime` is not like Swift's `Date`, which is always one exact moment. A `datetime` can have no time zone at all, and then it is only a clock reading.

## How it works under the hood

### Naive and aware datetimes

A `datetime` has year to microsecond, plus an optional `tzinfo` field.

- **Naive**: no `tzinfo`. "10:00 on 1 March", but nobody knows where. It is not a moment in time.
- **Aware**: has `tzinfo`. "10:00 on 1 March in Rome". It is one exact moment.

Python refuses to compare the two with `<`: you get a `TypeError`. That is good, because a guess would be worse.

A time zone is more than an offset. **UTC** is the world reference and has no summer time. `+02:00` is an offset. `Europe/Rome` is a zone: a set of rules that says which offset is valid on which date, including **daylight saving time** (clocks moved forward in summer). `zoneinfo` reads these rules from the system, or from the `tzdata` package when the system has none.

The rule for a backend: **store and compute in UTC, convert to a zone only for people**.

```mermaid
flowchart LR
  A["Client sends time with offset"] --> B["Convert to UTC"]
  B --> C["Store and compare in UTC"]
  C --> D["Convert to the user zone for display"]
```

There is one exception: a future event chosen by a person, such as "every Monday at 09:00 in Rome". Store the local time **and** the zone name, because governments change the rules.

### How a log record travels

`logging` has three main parts:

- **Logger**: the object you call. Loggers have dotted names and form a tree: `shop.orders` is a child of `shop`, and all are children of the **root** logger.
- **Handler**: sends the record somewhere, such as standard output or a file.
- **Formatter**: turns the record into text.

A record first passes the level of the logger you called. Then it goes to that logger's handlers, then to the handlers of each parent, up to the root. This climb is called **propagation**.

```mermaid
flowchart TD
  A["log.info in shop.orders"] --> B{"Level enabled?"}
  B -->|no| X["Dropped, almost free"]
  B -->|yes| C["Handlers of shop.orders"]
  C --> D["Handlers of shop"]
  D --> E["Handlers of root"]
  E --> F["Formatter writes the text"]
```

So libraries only create loggers and never add handlers. The **application** configures handlers once, at start-up, usually on the root.

## Code examples

### `pathlib`: paths as objects

```python
import tempfile
from pathlib import Path

with tempfile.TemporaryDirectory() as tmp:
    folder = Path(tmp) / "reports" / "2026"
    folder.mkdir(parents=True, exist_ok=True)
    file = folder / "sales.csv"
    file.write_text("city,total\nRome,10\n", encoding="utf-8")

    print(file.name, file.stem, file.suffix)
    print(file.relative_to(tmp))
    print([p.name for p in Path(tmp).rglob("*.csv")])
    with file.open(encoding="utf-8") as lines:   # large files: read line by line
        print(next(lines).strip())
```

```text
sales.csv sales .csv
reports/2026/sales.csv
['sales.csv']
city,total
```

Always pass `encoding="utf-8"`. Before Python 3.15 the default depended on the machine, so code could work on a laptop and fail in a minimal container.

If part of a path comes from a user, check where it really points:

```python
from pathlib import Path

BASE = Path("/srv/uploads")

def safe_path(name: str) -> Path:
    path = (BASE / name).resolve()        # removes every ".."
    if not path.is_relative_to(BASE.resolve()):
        raise ValueError("path outside the upload folder")
    return path

print(safe_path("a/photo.png"))  # -> /srv/uploads/a/photo.png
try:
    safe_path("../../etc/passwd")
except ValueError as error:
    print(error)  # -> path outside the upload folder
```

Joining with an absolute path is also dangerous: `BASE / "/etc/passwd"` is just `/etc/passwd`. The check above catches that too.

### `json`: what survives the round trip

```python
import json
from datetime import UTC, datetime

def encode(value: object) -> str:
    if isinstance(value, datetime):
        return value.isoformat()
    raise TypeError(f"Cannot serialise {type(value).__name__}")

data = {1: ("a", "b"), "at": datetime(2026, 12, 1, tzinfo=UTC), "name": "Zoë"}
text = json.dumps(data, default=encode, ensure_ascii=False)
print(text)
print(json.loads(text))
```

```text
{"1": ["a", "b"], "at": "2026-12-01T00:00:00+00:00", "name": "Zoë"}
{'1': ['a', 'b'], 'at': '2026-12-01T00:00:00+00:00', 'name': 'Zoë'}
```

Three things changed: the key `1` became `"1"`, the tuple became a list, and the date became text. JSON has fewer types than Python. In an API, Pydantic does this work and gives you back real types.

For money, use `json.loads(text, parse_float=Decimal)` so that a number never becomes a `float`.

### `datetime` and `zoneinfo`

```python
from datetime import UTC, datetime
from zoneinfo import ZoneInfo

start = datetime.fromisoformat("2026-07-01T09:30:00+02:00")
utc = start.astimezone(UTC)
print(utc.isoformat())                                    # what you store
print(utc.astimezone(ZoneInfo("Asia/Karachi")).strftime("%H:%M"))
print(start == utc)                                       # the same moment

try:
    print(datetime(2026, 7, 1) < utc)
except TypeError as error:
    print(error)
```

```text
2026-07-01T07:30:00+00:00
12:30
True
can't compare offset-naive and offset-aware datetimes
```

For the current moment use `datetime.now(UTC)`. In SQLAlchemy, declare the column as aware, or Postgres will use a type that ignores the zone:

```python
from datetime import UTC, datetime
from sqlalchemy import DateTime
from sqlalchemy.dialects import postgresql
from sqlalchemy.orm import DeclarativeBase, Mapped, mapped_column
from sqlalchemy.schema import CreateTable

class Base(DeclarativeBase):
    pass

class Order(Base):
    __tablename__ = "orders"
    id: Mapped[int] = mapped_column(primary_key=True)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), default=lambda: datetime.now(UTC)
    )

ddl = str(CreateTable(Order.__table__).compile(dialect=postgresql.dialect()))
print("TIMESTAMP WITH TIME ZONE" in ddl)  # -> True
```

### `logging`: configure once, use everywhere

```python
import logging
import logging.config

logging.config.dictConfig({
    "version": 1,
    "disable_existing_loggers": False,
    "formatters": {"plain": {"format": "%(levelname)s %(name)s: %(message)s"}},
    "handlers": {
        "out": {
            "class": "logging.StreamHandler",
            "formatter": "plain",
            "stream": "ext://sys.stdout",
        }
    },
    "root": {"level": "INFO", "handlers": ["out"]},
    "loggers": {"shop.payments": {"level": "DEBUG"}},
})

logging.getLogger("shop.orders").debug("hidden")
logging.getLogger("shop.orders").info("order %s created", 42)
logging.getLogger("shop.payments").debug("calling the bank")
```

```text
INFO shop.orders: order 42 created
DEBUG shop.payments: calling the bank
```

In each module write `log = logging.getLogger(__name__)`. In an `except` block use `log.exception("...")`, which adds the traceback. Pass values as arguments, not in an f-string: the text is then built only if the record is really written, and error tools can group the same message.

### `subprocess`: no shell

```python
import subprocess
import sys

name = "report.txt; echo hacked"
result = subprocess.run(
    [sys.executable, "-c", "import sys; print(sys.argv[1])", name],
    capture_output=True, text=True, check=True, timeout=10,
)
print(result.stdout.strip())  # -> report.txt; echo hacked
```

Each list item reaches the program as **one argument**, so the `;` has no meaning. Remember the three options: `check=True` raises an error when the program fails, `timeout` stops it from hanging forever, and `capture_output=True` keeps its output for your logs.

### `secrets`, `hashlib` and `hmac`

Webhooks are a common use. The sender signs the body with a shared secret, and you calculate the same signature and compare.

```python
import hashlib
import hmac
import secrets

def sign(secret: bytes, body: bytes) -> str:
    return hmac.new(secret, body, hashlib.sha256).hexdigest()

def is_valid(secret: bytes, body: bytes, signature: str) -> bool:
    return hmac.compare_digest(sign(secret, body), signature)

secret = secrets.token_bytes(32)
body = b'{"event":"paid"}'
signature = sign(secret, body)
print(is_valid(secret, body, signature))         # -> True
print(is_valid(secret, body + b" ", signature))  # -> False
print(len(secrets.token_urlsafe(32)))            # -> 43
```

Sign the **raw bytes** of the request. If you parse the JSON and write it again, spaces or key order may change and the signature will not match.

### `Decimal`: decide how to round

```python
from decimal import ROUND_HALF_UP, Decimal, localcontext

CENT = Decimal("0.01")
price = Decimal("2.665")
print(price.quantize(CENT))                          # -> 2.66
print(price.quantize(CENT, rounding=ROUND_HALF_UP))  # -> 2.67

with localcontext(prec=6):
    print(Decimal(1) / 3)  # -> 0.333333
print(Decimal(1) / 3)      # -> 0.3333333333333333333333333333
```

A **context** holds the precision (28 digits by default) and the rounding rule. The default rule is `ROUND_HALF_EVEN`: an exact half goes to the even digit. Money rules often say half up, so write the rule in the code. Precision counts all significant digits, not decimal places. For decimal places use `quantize`.

### `re` and `tomllib`

```python
import re
import tomllib

ORDER = re.compile(r"(?P<shop>[A-Z]{2})-(?P<number>\d+)")
match = ORDER.fullmatch("PK-1042")
print(match["shop"], int(match["number"]))   # -> PK 1042
print(ORDER.fullmatch("PK-1042; DROP"))      # -> None

config = tomllib.loads('[server]\nport = 8000\nhosts = ["a", "b"]')
print(config["server"]["port"] + 1)          # -> 8001
```

Write patterns as raw strings (`r"..."`) so that Python leaves the backslashes alone. `search` looks anywhere, `match` only at the start, and `fullmatch` needs the whole text. For validation use `fullmatch`.

`tomllib` only reads. To read a file, open it in binary mode with `path.open("rb")` and pass the file object to `tomllib.load`.

## Pitfalls and interview traps

> [!TRAP]
> **`datetime.utcnow()` returns a naive value.** The numbers are UTC but the object does not say so, and `.timestamp()` then treats it as local time. It is deprecated since 3.12. Use `datetime.now(UTC)`.

> [!TRAP]
> **Adding a `timedelta` in a local zone moves the clock, not real time.** On the day the clocks change, "plus 24 hours" can be 23 or 25 real hours. Do the arithmetic in UTC when you mean real time.

> [!TRAP]
> **`random` is not for security.** Its output can be predicted. Use `secrets` for tokens, reset links and codes.

> [!TRAP]
> **SHA-256 is not a password hash.** It is fast, so an attacker can try huge numbers of guesses. Passwords need a slow, memory-hungry algorithm such as Argon2.

> [!WARNING]
> **`shell=True` with user input is command injection.** So is a path or option that a user controls: a file name that begins with `-` may be read as an option. Put `--` before file names where the program supports it.

> [!TRAP]
> **`logging.basicConfig` does nothing if the root logger already has handlers.** If a library or test runner configured logging first, your call is silently ignored, unless you pass `force=True`.

## Interview questions

### Q1. Why use `pathlib` instead of strings and `os.path`?

A `Path` is an object with the operations you need: join with `/`, read, write, list, and ask for the name or suffix. With strings, you pass text through several functions from `os`, `os.path` and `glob`, and it is easy to forget a separator.

It also makes function signatures clearer: a `Path` parameter can't be confused with file content. Almost every library accepts it. `os.scandir` can still be faster when you walk through millions of files, so I would measure in that case.

### Q2. What is the difference between a naive and an aware datetime?

An aware datetime has a `tzinfo`, so it is one exact moment. A naive one is only a clock reading with no place.

Python raises `TypeError` if you order or subtract one of each. The worse case is two naive values from different places: that works and gives a wrong answer.

My rule is that no naive value enters the system. I reject or convert at the API boundary (Pydantic has an `AwareDatetime` type), use `datetime.now(UTC)` in code, and declare columns with `DateTime(timezone=True)`.

### Q3. Should you always store UTC?

For things that **happened**, yes: orders, logins, log lines. UTC sorts correctly and has no clock changes.

For **future** events chosen by a person, UTC alone is not enough. Suppose a user books 09:00 in Rome next year, and the government changes the clock rules. The stored UTC value now shows 08:00 or 10:00. So I store the local date and time plus the zone name, such as `Europe/Rome`. I may also store a calculated UTC column for "what is due now" queries, and recalculate it when zone data changes.

### Q4. What does this print?

```python
from datetime import UTC, datetime, timedelta
from zoneinfo import ZoneInfo

rome = ZoneInfo("Europe/Rome")
before = datetime(2026, 3, 28, 12, tzinfo=rome)
after = before + timedelta(days=1)
print(after.hour)                                      # -> 12
print(after - before)                                  # -> 1 day, 0:00:00
print(after.astimezone(UTC) - before.astimezone(UTC))  # -> 23:00:00
```

It prints 12, then one full day, then 23 hours. Clocks in Rome moved forward on 29 March 2026, so that day had only 23 real hours.

Arithmetic with a `timedelta` changes the wall clock and ignores the offset. Subtracting two values with the **same** `tzinfo` object also ignores it. That is right for "same time tomorrow" and wrong for "in 24 hours". For real elapsed time, convert both values to UTC first.

### Q5. How should a service configure logging?

The application configures it once, at start-up, with `dictConfig`. Modules only call `logging.getLogger(__name__)`. A library never adds handlers, because it would force its choice on the application.

In containers I write to standard output and let the platform collect the lines. Rotating files inside a container are lost with it. In production I use one JSON object per line, so fields such as request id and user id can be searched. I set the root to `INFO` and raise single noisy loggers to `WARNING`. The server's own loggers must use the same format, or half of the lines can't be parsed.

### Q6. Your log lines appear twice. Why?

One record reached two handlers. The usual cause is a handler on a named logger and another on the root. The record is written by the first, propagates up, and is written again by the root.

The second common cause is set-up code that runs twice and calls `addHandler` each time.

I fix the first by keeping handlers only on the root, or by setting `propagate` to `False` on the named logger. I fix the second by using `dictConfig` in one place. To find it quickly, I print `logger.handlers` for the logger and each parent.

### Q7. How do you run an external program safely from a web request?

I pass a list of arguments, never a string with `shell=True`. Then the operating system gets each value as one argument and no shell reads special characters. I add `check=True` and a `timeout`, and I validate user values against a list of allowed ones.

In an async application `subprocess.run` blocks the event loop, so I use `asyncio.create_subprocess_exec` or run it in a thread.

For heavy work, such as video conversion, I would not do it in the request at all. A job queue limits how many run at once, so ten users can't take all the CPU.

### Q8. Why use `hmac.compare_digest` instead of `==`?

`==` can stop at the first different character. So a guess with more correct characters at the start takes slightly longer. By measuring many attempts, an attacker may learn a secret piece by piece. This is a **timing attack**. `compare_digest` takes the same time wherever the difference is.

I use it for signatures, API keys and reset tokens. In practice network noise makes the attack hard, but the safe function costs nothing, so there is no reason to argue about it. For stored API keys, I save only a hash and look the key up by that hash.

### Q9. UUID version 4 or 7 for primary keys?

Version 4 is random. Version 7 starts with a timestamp in milliseconds, so new ids are roughly in time order. Python has `uuid.uuid7()` since 3.14.

Order matters because a primary key index is a sorted B-tree. Random keys are inserted all over the index, so many different pages must be in memory and are written. Time-ordered keys go to the right-hand end, which is kinder to the cache.

The trade-off is that version 7 shows when the row was created. For a public id where that is sensitive, I keep version 4, or use an internal key and a separate public one. An id is never a permission: the server must still check who is asking.

### Q10. What is wrong with this validation?

```python
import re

def is_username(text: str) -> bool:
    return re.match(r"[a-z]+", text) is not None

print(is_username("sam<script>"))              # -> True
print(bool(re.match(r"^[a-z]+$", "sam\n")))    # -> True
print(re.fullmatch(r"[a-z]+", "sam\n"))        # -> None
```

`re.match` checks only the **start** of the text, so everything after `sam` is ignored. Many people add `^` and `$`, but `$` also matches just before a final newline, so `"sam\n"` still passes. `re.fullmatch` means what we want: the whole text.

The name `match` confuses people so often that 3.15 added `re.prefixmatch`, a clearer name for the same function. `match` stays available.

### Q11. Can a regular expression take a server down?

Yes. Python's engine tries alternatives and goes back when they fail. A pattern with nested repetition, such as `(a+)+$`, can have an exponential number of ways to match a text that almost fits. A short input can then use one CPU core for minutes. This is called **ReDoS**, a denial of service with a regular expression.

It is worse than it looks, because `re` holds the GIL while it works, so other threads in that process wait too, and an async server stops answering.

I limit the input length first. Then I rewrite the pattern so that there is only one way to match, or use the possessive quantifiers and atomic groups added in 3.11. For user-supplied patterns, I use an engine without backtracking, such as RE2.

### Q12. When would you replace the standard `json` module?

When a profile shows that JSON is a real part of the time, not before. Libraries such as `orjson` are written in native code, are faster on large payloads and support `datetime` and `UUID` directly.

In FastAPI, a declared response model is already serialised by Pydantic's Rust core, so changing the JSON library there often gives nothing. The first question is why the payload is so large: pagination, fewer fields or compression may help more.

The cost of a change is behaviour: how it treats `NaN`, very large integers and unknown types. I would compare old and new output on real payloads before the switch.

### Q13. A report is wrong by one day for some users. How do you investigate?

> [!SENIOR]
> A senior answer fixes the whole class of error, not only this report: find where the zone is lost, repair the stored data, then stop naive values at the boundary.

I suspect a "day" calculated in the wrong zone. I take one affected user and one row near midnight and follow the value: what the client sent, what is stored, the column type, and how the report groups by date.

Typical causes are a naive datetime from `utcnow`, a column without a time zone, or grouping by the UTC date when the business means the user's date.

I fix the query so that it converts to the right zone before taking the date. Then I check if stored values are damaged. If one source wrote local time as UTC, I can repair exactly those rows, with a backup and a dry run. Finally I add a test at 23:30 local time and turn on Ruff's rules for naive datetimes.

### Q14. How do you decide between the standard library and a third-party package?

I start with the standard library when it does the job well: no supply-chain risk, no version conflicts, and it will still work in five years.

I add a package when it removes real work or risk. `httpx` instead of `urllib`, Pydantic instead of manual checks, and a real Argon2 library instead of my own hashing are easy decisions.

For a new dependency I ask who maintains it, how often it is released, how many packages it brings, whether it supports our Python version, and how hard it is to remove. For a small helper of twenty lines, I usually write it. For cryptography, time zones or parsers, I never do.

## Problem solving

### Problem 1: Write a configuration file safely

Another process reads `config.json` at any moment. Write a function that replaces it, so that a reader never sees half a file.

#### Solution

Write to a temporary file in the **same folder**, then rename it. On one file system, a rename is atomic: a reader sees the old file or the new one.

```python
import json
import os
import tempfile
from pathlib import Path

def write_json(path: Path, data: object) -> None:
    fd, tmp = tempfile.mkstemp(dir=path.parent, suffix=".tmp")
    try:
        with os.fdopen(fd, "w", encoding="utf-8") as file:
            json.dump(data, file)
            file.flush()
            os.fsync(file.fileno())     # really on disk
        os.replace(tmp, path)           # atomic swap
    except BaseException:
        Path(tmp).unlink(missing_ok=True)
        raise

with tempfile.TemporaryDirectory() as folder:
    target = Path(folder) / "config.json"
    write_json(target, {"limit": 10})
    try:
        write_json(target, {"limit": object()})   # fails halfway
    except TypeError:
        pass
    print(target.read_text(encoding="utf-8"))     # -> {"limit": 10}
    print(len(list(Path(folder).iterdir())))      # -> 1
```

The failed write leaves the old content and no rubbish behind. Say the limits: `mkstemp` creates the file readable only by its owner, so set permissions if another user must read it. Two writers don't damage the file, but the last one wins.

### Problem 2: Split a bill without losing a cent

Split a `Decimal` total between `n` people. Each share has two decimal places and the shares add up exactly.

#### Solution

Work in whole cents. Division gives a base share and a remainder, and the first people pay one extra cent.

```python
from decimal import Decimal

def split(total: Decimal, people: int) -> list[Decimal]:
    if people < 1:
        raise ValueError("people must be at least 1")
    cents = int(total.scaleb(2).to_integral_exact())
    if Decimal(cents).scaleb(-2) != total:
        raise ValueError("total has more than two decimal places")
    base, extra = divmod(cents, people)
    shares = [base + 1 if i < extra else base for i in range(people)]
    return [Decimal(share).scaleb(-2) for share in shares]

shares = split(Decimal("10.00"), 3)
print(*shares)                         # -> 3.34 3.33 3.33
print(sum(shares) == Decimal("10.00")) # -> True
```

Rounding 10 / 3 for each person gives 9.99, and accountants notice. Say who gets the extra cent, because it is a business rule. Currencies differ too: the yen has no decimal places, so a real function takes that number as a parameter.

## Recap

- Use `Path` for files, always give `encoding="utf-8"`, and check user paths with `resolve` and `is_relative_to`.
- JSON turns keys into strings, tuples into lists and dates into text. Convert at the boundary.
- Only aware datetimes: `datetime.now(UTC)` in code, `DateTime(timezone=True)` in models.
- Store UTC for the past. Store local time plus zone name for future events chosen by people.
- Configure logging once in the application. Libraries only create loggers.
- `subprocess.run` gets a list, `check=True` and a `timeout`. Never `shell=True` with user input.
- `secrets` for tokens, `hmac.compare_digest` for signatures, Argon2 for passwords.
- UUID 7 is kinder to indexes, but shows the creation time.
- With `Decimal`, choose the rounding rule yourself and use `quantize` for decimal places.
- Validate with `re.fullmatch`, limit input length and avoid nested repetition.
