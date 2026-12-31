---
title: Syntax, Numbers and Strings
summary: "How Python code is laid out, how int, float, Decimal, bool and None behave, and why text and bytes are two different things."
level: core
tags: [python, syntax, numbers, strings, unicode]
checked: 2026-12-23
---

## Overview

Python is a general-purpose language where **indentation is the syntax**, types belong to values and not to variables, and the basic types do more for you than in most languages. An `int` never overflows. A `str` holds Unicode text. A `bytes` object holds raw data, and the two never mix by accident.

Interviewers use these basics as a warm-up, but the warm-up is a filter. The same few questions come back all the time:

- Is Python strongly typed? (Yes, and also dynamically typed.)
- Why is `0.1 + 0.2 == 0.3` false, and what do you do about money?
- What is the difference between `is` and `==`?
- What is the difference between `str` and `bytes`?

Each one has a short answer and a deeper one. This topic gives you both.

## How it works under the hood

### Blocks are made by indentation

A colon opens a block and the indented lines belong to it. There are no braces and no semicolons. The standard is **4 spaces**, and mixing tabs and spaces is an error.

```python
def shipping_cost(weight_kg: float) -> int:
    if weight_kg <= 0:
        raise ValueError("weight must be positive")
    elif weight_kg < 2:
        return 5
    return 12


print(shipping_cost(1.5))  # -> 5
print(shipping_cost(8))    # -> 12
```

Three things to notice:

- `elif`, not `else if`.
- `pass` is the "do nothing" statement for an empty block.
- A statement can continue over several lines inside `()`, `[]` or `{}`. That is the normal way to break a long line.

An `if`, `for`, `while`, `with` or `try` block does **not** create a new scope. Only modules, functions, classes and comprehensions do. A variable set inside an `if` is still there after it.

### Dynamic and strong

These are two separate ideas, and many people mix them up.

- **Dynamic typing**: a name has no fixed type. The value carries the type, and it is checked when the code runs.
- **Strong typing**: Python does not silently convert unrelated types to make an operation work.

```python
value = 10
print(type(value).__name__)  # -> int
value = "ten"
print(type(value).__name__)  # -> str

try:
    "1" + 1
except TypeError as error:
    print(error)  # -> can only concatenate str (not "int") to str
```

Type hints such as `weight_kg: float` do not change this. The interpreter ignores them at run time. Tools like mypy, and libraries like Pydantic, are what give them meaning.

> [!NOTE]
> **Coming from Swift, Kotlin or Dart:** a type hint looks like your type annotation, but nothing enforces it when the program runs. `shipping_cost("heavy")` starts running and fails only at the `<=` line. The compiler you rely on is replaced by a separate checker in your editor and in CI.

### Numbers

| Type | What it is | Remember |
| --- | --- | --- |
| `int` | Whole number, any size | Never overflows |
| `float` | 64-bit IEEE 754 double | Same as `Double` or `double` |
| `Decimal` | Exact base-10 number | Use it for money |
| `bool` | `True` or `False` | A subclass of `int` |

**`int` is unbounded.** CPython stores a big integer as an array of 30-bit digits and adds digits when needed. There is no `Int32` or `Int64`. The price is speed: every integer is an object, and arithmetic on very large numbers gets slower as they grow. A fixed size returns at the edges: a Postgres `integer` column is still 32 bits.

**`float` is binary.** The value 0.1 has no exact binary form, just as 1/3 has no exact decimal form. What you store is the nearest double.

```python
from decimal import Decimal

print(0.1 + 0.2)           # -> 0.30000000000000004
print(0.1 + 0.2 == 0.3)    # -> False
print(f"{Decimal(0.1):.20f}")  # -> 0.10000000000000000555
print(Decimal("0.1") + Decimal("0.2"))  # -> 0.3
print(2 ** 100)            # -> 1267650600228229401496703205376
```

Look at the third line. `Decimal(0.1)` copies the error that is already inside the float. Always build a `Decimal` from a **string** or an `int`.

### Division, floor and remainder

Python has two division operators. `/` always gives a `float`. `//` is **floor division**: it rounds down, towards negative infinity. The `%` result takes the sign of the right-hand side, so that `(a // b) * b + a % b == a` always holds.

```python
print(7 / 2, 8 / 2)      # -> 3.5 4.0
print(7 // 2, -7 // 2)   # -> 3 -4
print(7 % 3, -7 % 3)     # -> 1 2
print(divmod(135, 60))   # -> (2, 15)
```

This is handy for wrap-around: `(index - 1) % length` is never negative when `length` is positive.

> [!NOTE]
> **Coming from Swift, Kotlin or Dart:** integer division there truncates towards zero, so `-7 / 2` is `-3` in Swift and Kotlin, and `-7 ~/ 2` is `-3` in Dart. Python gives `-4`. It only matters for negative numbers, which is exactly why the bug hides for so long.

### bool, None and truthiness

`None` is the single value that means "nothing here". There is exactly one `None` object in the process, so you test for it with `is`.

Any object can be used in a condition. Python asks the object whether it is "true enough". These are **falsy**:

- `None` and `False`
- zero of any number type: `0`, `0.0`, `Decimal("0")`
- anything empty: `""`, `b""`, `[]`, `()`, `{}`, `set()`, `range(0)`

Everything else is truthy by default. A class can change this with `__bool__` or `__len__`.

`and` and `or` return **one of the operands**, not a `bool`. They also stop early.

```python
print("" or "Guest")        # -> Guest
print("Ana" and "admin")    # -> admin
print(0 or None)            # -> None
print(bool("False"), bool([0]))  # -> True True
```

### `is` and `==`

`==` asks "do these have the same value?" and calls the object's `__eq__`. `is` asks "is this the very same object?" and cannot be customised.

Use `is` only for singletons: `None`, `True`, `False`, enum members and your own sentinel objects. The next topic, Names, Objects and Mutability, explains why `is` sometimes seems to work on small numbers.

Comparisons can be **chained**, and the middle part is evaluated once:

```python
age = 21
print(18 <= age < 65)   # -> True
print(1 < 3 > 2)        # -> True
print(1 == 1.0 == True) # -> True
```

### Text and bytes

This is the most useful idea in the topic for backend work.

- `str` is a sequence of **Unicode code points** (numbered characters). It has no encoding.
- `bytes` is a sequence of integers from 0 to 255. It is what files, sockets and hash functions really use.

You **encode** text to bytes and **decode** bytes to text. UTF-8 is the encoding to use unless something forces another one.

```mermaid
flowchart TD
  A["Bytes in: request body, file, socket"] -->|decode| B["str inside your program"]
  B -->|encode| C["Bytes out: response, file, hash"]
```

```python
word = "café"
data = word.encode("utf-8")
print(data)                  # -> b'caf\xc3\xa9'
print(len(word), len(data))  # -> 4 5
print(data[0])               # -> 99
print(data.decode("utf-8"))  # -> café
print(word == data)          # -> False
```

`len()` counts code points, not what a person sees. A family emoji or an accented letter can be several code points. The same visible text can even be stored in two ways:

```python
import unicodedata

single = "\u00e9"       # one code point
combined = "e\u0301"    # letter e plus a combining accent
print(single == combined)         # -> False
print(len(single), len(combined)) # -> 1 2
print(unicodedata.normalize("NFC", combined) == single)  # -> True
```

> [!NOTE]
> **Coming from Swift, Kotlin or Dart:** the three languages count differently. Swift's `count` gives grapheme clusters (what the user sees). Kotlin and Dart give UTF-16 code units. Python gives code points. A "maximum 20 characters" rule can therefore disagree between the app and the API.

## Code examples

### f-strings and format specs

An f-string evaluates the expression inside `{}`. After a colon you can add a **format spec**.

```python
price = 1234567.891
name = "Lamp"

print(f"{price:,.2f}")       # -> 1,234,567.89
print(f"{0.1834:.1%}")       # -> 18.3%
print(f"{42:05d} {255:#x}")  # -> 00042 0xff
print(f"[{name:<8}][{name:>8}][{name:^8}]")  # -> [Lamp    ][    Lamp][  Lamp  ]
print(f"{name=} {len(name)=}")  # -> name='Lamp' len(name)=4
print(f"{name!r}")           # -> 'Lamp'
```

`{name=}` is the quickest debug print in the language. `!r` uses the developer view (`repr`), which shows quotes and hidden whitespace.

Do not build SQL or shell commands with f-strings. That is how injection happens. In log calls, prefer `logger.info("paid %s", order_id)`, so the text is only built when the level is enabled.

### Slicing

`sequence[start:stop:step]` returns a new object. `start` is included and `stop` is not. Negative numbers count from the end. A slice never raises for positions out of range, but a single index does.

```python
code = "ORD-2041-PK"
print(code[:3])       # -> ORD
print(code[4:8])      # -> 2041
print(code[-2:])      # -> PK
print(code[::-1])     # -> KP-1402-DRO
print(repr(code[50:]))  # -> ''
```

### String methods worth knowing

Strings are immutable, so every method returns a new string.

```python
raw = "  Mobile, Backend ,AI  "
tags = [part.strip().lower() for part in raw.split(",")]
print(tags)                 # -> ['mobile', 'backend', 'ai']
print(" / ".join(tags))     # -> mobile / backend / ai
print("report.csv".removesuffix(".csv"))  # -> report
print("key=a=b".partition("="))  # -> ('key', '=', 'a=b')
print("STRASSE".casefold() == "straße".casefold())  # -> True
```

`casefold()` is the stronger `lower()` for comparing text without case. Note `removesuffix`: the older `strip(".csv")` removes any of those *characters* from both ends, which is a classic bug.

### Money with Decimal

Keep the value as `Decimal`, round **once** at a defined step, and say which rounding rule you use.

```python
from decimal import ROUND_HALF_UP, Decimal

CENT = Decimal("0.01")


def add_tax(net: Decimal, rate: Decimal) -> Decimal:
    return (net * (1 + rate)).quantize(CENT, rounding=ROUND_HALF_UP)


print(add_tax(Decimal("19.99"), Decimal("0.075")))  # -> 21.49
print(round(2.5), round(3.5))  # -> 2 4
print(round(2.675, 2))         # -> 2.67
```

The last two lines surprise people. `round()` uses **round half to even** ("banker's rounding"), so 2.5 becomes 2. And 2.675 is stored slightly below 2.675, so it rounds down.

In a service, this maps to a `Numeric(12, 2)` column in the SQLAlchemy model, which comes back as `Decimal`. The other common choice is an integer number of cents.

### The walrus operator

`:=` assigns and returns the value inside an expression. It is useful when you test a value and then need it.

```python
import re

line = "status=503 path=/orders"
if (match := re.search(r"status=(\d+)", line)) and int(match[1]) >= 500:
    print(f"server error {match[1]}")  # -> server error 503
```

Use it when it removes a repeated call. If the line becomes hard to read, use two lines.

## Pitfalls and interview traps

> [!TRAP]
> "Python is weakly typed because variables have no type." No. It is **dynamically** typed and **strongly** typed. `"1" + 1` raises `TypeError`, while a weakly typed language such as JavaScript returns `"11"`.

> [!TRAP]
> `if discount:` when `0` is a valid value. Zero is falsy, so "no discount given" and "a discount of 0" become the same case. When you mean "was it provided?", write `if discount is not None:`.

> [!TRAP]
> `limit = requested or 50` has the same problem. A caller who sends `0` gets 50. Python has no `??` operator, and `or` is **not** the same thing, because it reacts to every falsy value.

> [!TRAP]
> `if status == 200 or 201:` is always true. It reads as `(status == 200) or 201`, and 201 is truthy. Write `if status in (200, 201):`.

> [!TRAP]
> Comparing values with `is`. `x is 5` may work in a test and fail in production, because it depends on how CPython caches objects. Python even prints a `SyntaxWarning` for `is` with a literal.

> [!WARNING]
> `open(path)` without `encoding=` uses the machine's locale encoding up to Python 3.14. Code that works on a Mac or on Linux can fail on Windows. Python 3.15 makes UTF-8 the default, but write `encoding="utf-8"` while you support older versions.

## Interview questions

### Q1. Is Python statically or dynamically typed? Strongly or weakly?

Dynamically and strongly typed. Dynamic means the type belongs to the object, not to the name, and it is checked when the operation runs. So one name can point to an `int` now and a `str` later. Strong means Python does not convert unrelated types behind your back: `"1" + 1` raises `TypeError`.

Type hints do not change that. The interpreter stores them but doesn't check them. In a team I treat them as required anyway. A checker in CI finds many of the mistakes a compiler would, and FastAPI and Pydantic read the hints at run time to validate input.

### Q2. What is the difference between `==` and `is`?

`==` compares values by calling `__eq__`. `is` compares identity: are these two names pointing to the same object in memory? Two lists with the same content are equal but not identical.

I use `is` for `None` and for sentinel objects, and `==` for everything else. The reason to prefer `is None` over `== None` is that a class can override `__eq__`. SQLAlchemy columns do this: `User.deleted_at == None` builds an SQL expression and does not return a `bool`. In SQLAlchemy I write `User.deleted_at.is_(None)` to make that clear.

### Q3. Which values are falsy, and when does that cause bugs?

`None`, `False`, zero of any numeric type, and every empty container or string. Custom objects are truthy unless they define `__bool__` or `__len__`.

It is convenient for "is this list empty?", where `if not items:` is the normal style. It causes bugs when a falsy value is also a valid value. A typical one is a PATCH endpoint with `if payload.quantity:`. A client that sets the quantity to 0 gets a success response, and nothing changes. For optional input I always compare with `None`, or check whether the field was sent at all.

### Q4. Why is `0.1 + 0.2 != 0.3`, and how do you compare floats?

A `float` is a 64-bit binary number, and 0.1, 0.2 and 0.3 have no exact binary form. Each is rounded to the nearest double, and the small errors add up. This is IEEE 754, so Swift, Kotlin, Dart and JavaScript do the same.

To compare, use a tolerance: `math.isclose(a, b)`. It uses a relative tolerance by default, so when comparing with zero you must also pass `abs_tol`. For measurements such as distance or temperature, floats are the right type. For money I do not use them at all.

### Q5. How do you handle money in a Python backend?

I never use `float`. I use either `Decimal`, or an integer number of the smallest unit, such as cents.

With `Decimal`, I build values from strings, round once at a defined step with `quantize`, and write the rounding rule in code. The column is `Numeric`, so Postgres keeps it exact too. Pydantic writes a `Decimal` to JSON as a string by default, which protects the value from being parsed as a double in the client.

Integer cents are simpler and faster, and payment providers often use them. The trade-off is that currencies have different numbers of decimal places, so the amount must always travel with its currency code. The team should pick one form and use it everywhere.

### Q6. What does this print?

```python
print(-7 // 2, int(-7 / 2))
print(True + True, isinstance(True, int))
print("ab" * 2 + "c")
print(1 < 2 == 2)
```

```text
-4 -3
2 True
ababc
True
```

`//` rounds down, so -3.5 becomes -4. `int()` cuts off the fraction, so it gives -3. `bool` is a subclass of `int`, so `True + True` is 2. That is why `sum(flag for ...)` can count matches, and also why a JSON validator must check for `bool` before `int`.

`*` repeats a string. The last line is a chained comparison: `1 < 2 and 2 == 2`. It is not `(1 < 2) == 2`, which would be `False`.

### Q7. What is the difference between `str` and `bytes`?

A `str` is text: a sequence of Unicode code points with no encoding attached. `bytes` is raw data: integers from 0 to 255. You go from one to the other with `encode` and `decode`, and you must name the encoding.

The rule I follow is: decode at the edge when data comes in, work with `str` inside, encode at the edge when data goes out. Frameworks do most of this for you. You still meet bytes when you verify a webhook signature. There you must hash the **raw request bytes**, not JSON that you parsed and wrote again, because the spacing or key order may differ and the signature will not match.

### Q8. Can an `int` overflow in Python? What does that cost?

No. CPython adds more internal digits when a number grows, so the only limit is memory. Small numbers are still full objects, about 28 bytes each on a 64-bit build, and arithmetic goes through the interpreter. That is why number-heavy work uses NumPy, where values are fixed-size and stored side by side. NumPy integers **do** overflow, so the safety is lost there.

Two practical limits remain. A database column has a fixed size, so an `integer` primary key still ends at about 2.1 billion. And since a 2022 security fix, converting between `int` and a decimal string longer than 4300 digits raises `ValueError`, because that conversion was slow enough to be a denial-of-service attack.

### Q9. What is wrong with this code?

```python
def page_size(requested: int | None) -> int:
    return requested or 20


def is_success(status: int) -> bool:
    return status == 200 or 201 or 204


print(page_size(0), is_success(500))  # -> 20 201
```

Both functions use `or` wrongly. In the first, `0` is falsy, so an invalid page size of 0 silently becomes 20. The caller never learns about the mistake. I would write `20 if requested is None else requested` and validate the range separately.

In the second, `201` is an operand by itself, not a comparison. The expression is always truthy, so every error counts as a success. It also returns an `int` where the hint says `bool`. The fix is `status in {200, 201, 204}`, or `200 <= status < 300` if any 2xx is fine. A type checker flags the second function.

### Q10. How do f-strings work, and when should you not use them?

The compiler turns an f-string into code that evaluates each expression, formats it and joins the parts. It is not parsed at run time, so it is fast, and errors in the expressions are normal Python errors. Since 3.12 you can also reuse the same quotes and nest freely inside the braces.

I avoid them in three places. In **SQL**, because it opens an injection hole: use SQLAlchemy expressions or bound parameters. In **logging**, because the string is built even when the level is off, and tools such as Sentry group better on a constant message. And for **user-supplied templates**, where you need a real template engine. Python 3.14 added t-strings, which keep the parts separate so that a library can escape them safely.

### Q11. Strings are immutable. What does that mean for building a large string?

Every `+=` may create a new string and copy the old content, so building one in a loop can cost O(n²) in total. The idiomatic way is to collect the parts in a list and call `"".join(parts)`, which works out the final size and copies once. For writing piece by piece, `io.StringIO` is also fine.

CPython has an optimisation that can grow a string in place when nothing else refers to it, so `+=` often looks fast in a small test. I don't rely on it. It is an implementation detail, and it stops working as soon as the string is stored somewhere else, for example in an attribute.

### Q12. A user's name shows correctly but search does not find it. What do you check?

I suspect Unicode **normalisation**. The letter "é" can be one code point, or "e" plus a combining accent. They look the same and compare as different. File names from macOS, imported files and copied text can produce either form.

I would print `ascii(name)` or the code points for both values to confirm it. The fix is to normalise at the edge, usually to NFC, in the Pydantic validator, and to clean the existing rows once. For search I add `casefold()`, and I also check for invisible characters such as a non-breaking space.

For usernames and other identifiers I would go further and use NFKC, because two names that look the same are a security problem.

> [!SENIOR]
> Text bugs are boundary bugs. A strong answer names the boundary (request validation, file import, database), fixes it there once, and then plans a data migration for the rows that are already wrong.

### Q13. An API returned prices as JSON numbers and customers report totals that are wrong by one cent. How do you fix it?

First I find where the exactness is lost. The usual path is a `Numeric` column, which is fine, then a `float()` somewhere in the service, then a JSON number that the app parses as a double and sums.

The fix has two parts. On the server: keep `Decimal` from the database to the response, and calculate totals **on the server**, so there is one source of truth. In the contract: send the amount as a string or as integer cents, with the currency.

Mobile apps in use cannot be updated at once. So I add a new field next to the old one, such as `total_minor`, release the app, watch usage of the old field and remove it later. I also add a test that compares the sum of the lines with the total, and I check whether stored invoices need a correction.

> [!SENIOR]
> The code change is small. The senior part is the rollout: old clients, a compatible contract change, finding the affected records, and telling finance about them.

### Q14. When is dynamic typing a real problem for a team, and what do you do about it?

It hurts when the codebase or the team grows. You rename a field and nothing tells you which callers broke. Functions accept a dictionary and nobody knows its keys. Errors show up in production, on the path that no test covered.

I handle it with rules, not hope. Public functions have full type hints, and CI runs a type checker in strict mode for new modules, with old modules brought in one at a time. Data that crosses a boundary goes through a Pydantic model, so the inside of the code works with known types. The cost is some extra writing and an occasional fight with a badly typed library. For a small script I skip most of this. For a service with several developers, I think it pays back quickly.

## Problem solving

### Problem 1: Split a bill without losing a cent

Write `split_amount(total, people)`. It returns a list of `Decimal` shares with two decimal places. The shares must add up to exactly the total, and no two shares may differ by more than one cent. Splitting `100.00` between 3 people should give `33.34, 33.33, 33.33`.

#### Solution

Rounding each share separately loses a cent. Work in whole cents instead, and hand the remainder out one cent at a time.

```python
from decimal import Decimal


def split_amount(total: Decimal, people: int) -> list[Decimal]:
    if people < 1:
        raise ValueError("people must be at least 1")
    cents = int(total * 100)
    if cents != total * 100:
        raise ValueError("total has more than two decimal places")

    share, extra = divmod(cents, people)
    return [
        Decimal(share + (1 if i < extra else 0)) / 100
        for i in range(people)
    ]


parts = split_amount(Decimal("100.00"), 3)
print(", ".join(f"{p:.2f}" for p in parts))  # -> 33.34, 33.33, 33.33
print(sum(parts) == Decimal("100.00"))       # -> True
```

`divmod` gives the equal share and the number of cents left over. The function is O(n) in the number of people.

A follow-up question is refunds: what about a negative total? `divmod(-100, 3)` is `(-34, 2)`, so floor division still gives shares that add up correctly. Explaining why is a good way to show that you know how `//` behaves.

### Problem 2: Fit text into a byte limit

A push provider limits a message body to a number of **bytes**, not characters. Write `fit_bytes(text, limit)`. It returns the text unchanged if it fits in UTF-8. Otherwise it cuts it, adds `...`, and never leaves a broken character.

#### Solution

```python
def fit_bytes(text: str, limit: int, suffix: str = "...") -> str:
    data = text.encode("utf-8")
    if len(data) <= limit:
        return text
    room = limit - len(suffix.encode("utf-8"))
    if room < 0:
        raise ValueError("limit is smaller than the suffix")
    # Cutting bytes can split a character. "ignore" drops the broken end.
    return data[:room].decode("utf-8", errors="ignore").rstrip() + suffix


print(fit_bytes("Order ready", 20))   # -> Order ready
print(fit_bytes("Crème brûlée", 10))  # -> Crème...
short = fit_bytes("Crème brûlée", 13)
print(short, len(short.encode()))     # -> Crème br... 12
```

In the last call the cut at 10 bytes lands in the middle of `û`, which takes two bytes. The half character is dropped, so the result uses 12 bytes, not 13.

What it does not solve: a visible symbol built from several code points, such as a family emoji, can still be cut between code points. The result is valid UTF-8 but may show a different emoji. If that matters, cut on grapheme clusters with a library.

## Recap

- Indentation makes blocks. `if` and `for` do not create a scope; functions do.
- Python is dynamically **and** strongly typed. Type hints are not enforced at run time.
- `int` never overflows. `float` is a binary double. Money is `Decimal` from strings, or integer cents.
- `/` gives a float, `//` rounds down, and `%` takes the sign of the right-hand side.
- `None`, zero and empty things are falsy. Use `is not None` when 0 or an empty value is valid.
- `and` and `or` return an operand. `or` is not the null-coalescing operator.
- `is` compares identity: use it for `None` and sentinels only.
- `str` is code points, `bytes` is raw data. Decode on the way in, encode on the way out.
- Slices include the start, exclude the stop and never raise for a range that is too large.
- Build big strings with `join`. Never build SQL with f-strings.
