---
title: Injection
summary: "Why a value turns into a command in SQL, MongoDB, a shell or a program's options, why parameters stop it, where they can't help, and the tests that keep it out."
level: core
tags: [injection, sql, nosql, command-injection, orm]
checked: 2026-12-27
---

## Overview

A pull request called "remove `shell=True`" gets two approvals. The function shows the history of a branch, and the branch name comes from the client:

```python
def history(ref: str) -> str:
    cmd = ["git", "log", "--oneline", "-n", "20", ref]
    return subprocess.run(cmd, capture_output=True, text=True).stdout
```

Without a shell, a semicolon in `ref` does nothing. Then a tester sends `--output=notes.txt` as the branch name. The answer is empty, the exit code is 0, and the file `notes.txt` now holds the git history. What it held before is gone.

The shell was removed, but git is a parser too. It read the value as an **option**.

**Injection** means that a value you received is read as an instruction by another program: a database, a shell, a template engine, git. The program can't know which part of the text you wrote and which part a stranger typed.

So the cure is never "remove the bad characters". It is to send instructions and values through **separate channels**, and where no such channel exists, to choose from a list that you wrote.

Interviewers like this topic because the first answer ("we use parameters") is easy. The follow-up questions are about everything that parameters don't cover: column names, ORMs, options, stored values, and how you prove that the whole codebase is clean.

## How it works under the hood

### One value, two readings

A clinic app searches patients. Each clinic may see only its own, and here is the weak version:

```python
typed = "x' OR '1'='1"
db.execute(f"SELECT name FROM patients WHERE clinic = 7 AND name = '{typed}'")
# -> Mia O'Brien, Noor Haddad, Leo Marsh
```

Leo belongs to clinic 8. The quote in the value ended the text, and the rest became part of the condition. `AND` binds tighter than `OR`, so the database read "(clinic 7 and name x) or true". The tenant check was still in the query. It just didn't matter any more.

The same mistake also breaks for honest people. A search for `Mia O'Brien` fails with a syntax error in this version. A customer called O'Brien who gets a `500` is often the first sign of an injection hole.

### Why parameters work

This is Postgres's own log of the weak call and of the fixed one, on a local test database with `log_statement=all`:

```text
statement: SELECT name FROM patients WHERE clinic = 7 AND name = 'x' OR '1'='1'

execute <unnamed>: SELECT name FROM patients WHERE clinic = $1 AND name = $2
DETAIL: Parameters: $1 = '7', $2 = 'x'' OR ''1''=''1'
```

In the second case the text of the query arrived with holes in it. Postgres parsed it, and the structure was decided: two conditions joined by `AND`. The values came in a separate message, after parsing.

```mermaid
sequenceDiagram
  participant A as App
  participant P as Postgres
  A->>P: Parse: text with $1 and $2
  Note over P: Structure is fixed here
  A->>P: Bind: the two values
  A->>P: Execute
  P-->>A: Rows
```

A value that arrives after the parser has finished can't change what the parser understood. That sentence is the best answer to "why do parameters work?". Performance is a side effect.

> [!NOTE]
> Not every driver does this. psycopg 3 sends values separately. psycopg2 and many MySQL drivers put the quotes in on the **client** and send one string. That's still safe when the driver does it, because it knows the exact quoting rules. It's not safe when you do it.

### Where a parameter can't go

A parameter holds a **value**. It can't be a table, a column, `ASC` or `DESC`, because those are structure. Some databases refuse, but this one is worse:

```python
db.execute("SELECT name FROM patients WHERE clinic = 7 ORDER BY %s DESC", ("name",))
# -> Mia O'Brien, Noor Haddad      no error, and not sorted
```

Postgres sorts every row by the constant text `'name'`, so nothing happens. A developer sees that sorting "doesn't work with parameters" and goes back to an f-string. That's how the hole returns.

The answer is a fixed list. The client sends a word, your code looks it up, and only text that you wrote reaches the query.

`LIKE` has a small trap of its own. `%` and `_` are wildcards **inside** the value, so a parameter doesn't stop them. A search for `%` returns everybody. That isn't injection, but `%%%` passes a rule like "type at least three letters" and forces a slow scan.

### ORMs move the hole, they don't close it

An ORM such as SQLAlchemy, Django's or Prisma writes the parameters for you. Three doors stay open:

- **Raw fragments**: `text()`, `extra()`, `RawSQL`, `$queryRawUnsafe`. Someone needs one fast report and builds the string by hand.
- **Names from the request**: sort columns, field lists, JSON paths.
- **Keys from the request.** This is the one that people don't know.

```python
def search(params: dict):               # params come from the query string
    return [x.title for x in Listing.objects.filter(**params)]

search({"title": "Bike"})                      # -> ['Bike']
search({"owner__reset_code__startswith": "K"}) # -> ['Bike']
search({"owner__reset_code__startswith": "L"}) # -> []
```

Every value here is a bound parameter. But the client chose the **field**, and Django follows relations with `__`. Two answers, one full and one empty, tell a stranger the first letter of another user's reset code. Ask again for the second letter.

In November 2025 Django also fixed a real SQL injection in this pattern (CVE-2025-64459): the internal key `_connector` in such a dictionary was put into the SQL. The lesson is the same before and after the patch. Never unpack keys from a client into a query.

### The same mistake with other parsers

| Parser | What turns into an instruction | What stops it |
| --- | --- | --- |
| MongoDB | An object such as `{"$ne": ""}` | A schema: this field is text |
| Shell | `;`, `$( )`, a new line | No shell, a list of arguments |
| A program | A value that starts with `-` | An "end of options" mark |
| Template engine | `{{ }}` in user text | A fixed template, text as a variable |
| LDAP | `*`, `(`, `)` in a filter | The library's escape function |
| Log file | A new line | Structured logs (JSON) |
| Spreadsheet | A cell that starts with `=` | A leading `'` in the CSV export |

### Second order: safe on the way in, dangerous later

**Second-order injection** means that the value is stored correctly and does its harm when another piece of code reads it.

```python
db.execute("INSERT INTO clubs VALUES (%s, %s)", (9, "x' OR '1'='1"))  # correct

name = db.execute("SELECT name FROM clubs WHERE id = 9").fetchone()[0]
db.execute(f"SELECT name FROM members WHERE club = '{name}'")   # night report
# -> members of every club
```

The author of the report thought "this comes from our own database, so it's clean". A database keeps what it was given. Where a value was stored says nothing about who wrote it.

### When the attacker sees nothing

Hiding database errors is right, but it doesn't close the hole. If a page looks different for "true" and "false", or answers later in one case, a script can ask one yes-or-no question after another. This is **blind injection**. Slower, same result.

So a generic error page is good hygiene, and never the fix.

## Code examples

### SQL: one function done properly

```python
import psycopg
from psycopg import sql

COLUMNS = {"name", "clinic"}


def find_patients(db: psycopg.Connection, clinic: int, q: str, sort: str = "name"):
    if sort not in COLUMNS:
        raise ValueError(f"cannot sort by {sort!r}")
    pattern = q.replace("\\", r"\\").replace("%", r"\%").replace("_", r"\_")
    query = sql.SQL(
        "SELECT name FROM patients"
        " WHERE clinic = %s AND name ILIKE %s ORDER BY {}"
    ).format(sql.Identifier(sort))
    return [r[0] for r in db.execute(query, (clinic, f"%{pattern}%"))]
```

Values go in as parameters. The column passes the fixed list first, and `sql.Identifier` quotes it as a second layer. The wildcards are escaped, backslash first.

### The test that proves it

A good injection test doesn't only look for an error. It checks that strange text is treated as **text**:

```python
@pytest.mark.parametrize(
    ("typed", "expected"),
    [
        ("o'brien", ["Mia O'Brien"]),   # a real name must work
        ("x' OR '1'='1", []),           # and this is only a strange name
        ("%", []),                      # a wildcard is a letter here
        ("", ["Mia O'Brien", "Noor Haddad"]),  # never Leo from clinic 8
    ],
)
def test_search_treats_input_as_text(db, typed, expected):
    assert find_patients(db, clinic=7, q=typed) == expected


def test_unknown_sort_is_refused(db):
    with pytest.raises(ValueError):
        find_patients(db, clinic=7, q="", sort="name; SELECT 1")
```

Run it against the real database engine in a container. A mock accepts any string and proves nothing here.

### t-strings: the same comfort, without the hole

People use f-strings because they read well. Python 3.14 has **template strings**, which look the same but keep text and values apart until a library joins them:

```python
name = "x' OR '1'='1"
db.execute(f"SELECT id FROM patients WHERE name = '{name}'").fetchall()  # 3 rows
db.execute(t"SELECT id FROM patients WHERE name = {name}").fetchall()    # 0 rows
```

psycopg 3.3 turns each `{}` of a `t"..."` into a parameter. SQLAlchemy 2.1 has `tstring()` for the same purpose, and it raises an error if you hand it an ordinary string.

One letter decides between safe and unsafe, so let a machine look at it. psycopg's types accept only literal text or a template, so `pyright` reports the f-string as an error before the code runs.

### MongoDB: check the type, not the text

A library card login in Express. `req.body` can hold any JSON, also an object where you expect text:

```javascript
app.post('/weak', async (req, res) => {
  const { number, pin } = req.body;
  const card = await cards.findOne({ number, pin });
  res.status(card ? 200 : 401).json({ name: card?.name });
});
```

```text
{"number":"2001","pin":"0000"}      401
{"number":"2001","pin":{"$ne":""}}  200  {"name":"Ana"}
```

`$ne` means "not equal", so the query asked for card 2001 with a PIN that isn't empty. There is no quote and no odd character to filter. The **type** is the attack. A schema at the door ends it:

```javascript
const Login = z.object({ number: z.string().max(20), pin: z.string().max(12) });

app.post('/safe', async (req, res) => {
  const input = Login.safeParse(req.body);
  if (!input.success) return res.status(400).json({ error: 'bad request' });
  const { number, pin } = input.data;
  const card = await cards.findOne({ number, pin });
  res.status(card ? 200 : 401).json({ name: card?.name });
});
```

The object now gets a `400`. (A real login also stores the PIN as a slow hash. The database never compares it.)

The same trick exists in SQL drivers that format on the client. `sqlstring`, which the old `mysql` package for Node uses, turns the object `{pin: 1}` into `` `pin` = 1 ``, so the condition is `` pin = `pin` = 1 ``. MySQL reads that as "(pin equals itself) equals true", which holds for every row that has a PIN.

### Commands: no shell, and no options either

Back to the git function. The fix is one more argument, plus a check on what a branch name may look like:

```python
REF = re.compile(r"[A-Za-z0-9][A-Za-z0-9._/-]{0,199}")


def history(ref: str) -> str:
    if not REF.fullmatch(ref):
        raise ValueError("not a branch name")
    cmd = ["git", "log", "--oneline", "-n", "20", "--end-of-options", ref, "--"]
    return subprocess.run(
        cmd, capture_output=True, text=True, check=True, timeout=10
    ).stdout
```

With `--end-of-options`, git answers `fatal: bad revision '--output=notes.txt'`, exit code 128, and the file is untouched. Most other tools use a plain `--` for this. Some don't have it, and then the pattern check is your only wall.

Better still: don't start a program. A library call such as `shutil.copy` or an image library has typed arguments and no option parser.

### Limit what a hole is worth

The app's database user should be able to do what the app does, and no more:

```sql
CREATE ROLE clinic_app LOGIN PASSWORD 'local-only';
GRANT SELECT (id, clinic, name), INSERT, UPDATE ON patients TO clinic_app;
ALTER ROLE clinic_app SET statement_timeout = '3s';
```

```text
=> SELECT * FROM staff;
ERROR:  permission denied for table staff
=> DROP TABLE patients;
ERROR:  must be owner of table patients
```

Migrations run as another user, who owns the tables. Reports get a third one that can only read. This doesn't prevent injection. It decides whether the incident is "some names" or "everything".

> [!SENIOR]
> Two controls for the whole codebase beat fifty reviews. A rule in CI fails the build when a query is built from an f-string, `+` or `%`. And raw SQL is allowed in one folder only, which has named owners for review. Then "is there injection anywhere?" is a question that a search can answer.

## Pitfalls and interview traps

> [!TRAP]
> **"We escape the quotes."** Numbers need no quotes, column names use other quotes, and each database has its own rules. Hand-made escaping also breaks real names. Say: parameters for values, a fixed list for names.

> [!TRAP]
> **"There's no shell, so there's no command injection."** The program still reads its options. A value that begins with `-` can write files or start other programs. Use the end-of-options mark and check the shape.

> [!TRAP]
> **"Stored procedures are safe."** Only if they use their arguments as values. A procedure that joins strings and calls `EXECUTE` has the same hole, inside the database. In Postgres, use `EXECUTE ... USING` for values and `format('%I', name)` for names.

> [!TRAP]
> **"Input validation prevents injection."** It helps, and for types and options it's necessary. But `O'Brien` is valid input. The safety of SQL must come from how the query is sent, not from what the text looks like.

> [!TRAP]
> **"The firewall blocks it."** A web application firewall compares requests with known patterns. It buys hours while you fix the code. It doesn't see second-order cases, and it can't know that `owner__reset_code` is a field of yours.

> [!WARNING]
> Don't switch on `log_statement=all` in production to look at parameters. The log then holds every name, phone number and token that your users send.

## Interview questions

### Q1. What is injection, in one minute?

It's when data is read as an instruction by another program. I build a text from my own words and a value from outside, and the receiver can't see where one ends and the other begins.

SQL is the famous case, but the receiver can be MongoDB, a shell, a template engine, an LDAP server or a command line tool.

The fix is always the same idea: send the instructions and the values separately. Bound parameters for SQL, a list of arguments instead of a shell, a fixed template with variables. When something can't be a parameter, such as a column name, I choose it from a list in my code.

Filtering characters isn't the fix. I would forget one, and I would block real people such as O'Brien.

### Q2. Why do bound parameters stop SQL injection?

Because the database parses the query before it looks at the values. The text arrives with placeholders, for example `WHERE name = $1`. The database works out the structure: one table, one condition. Then the value arrives in a separate message and is only compared.

A quote inside the value can't end anything, because nobody is parsing any more.

Some drivers don't send two messages. They quote the value on the client and send one string. That's fine when a maintained driver does it, since it knows the rules of that database and its character set. I wouldn't write that code myself.

Two limits: a parameter can't be a column or a table name, and it doesn't switch off wildcards inside a `LIKE` pattern.

### Q3. Users can sort a table by any column. How do you build that query safely?

A column name is structure, so a parameter doesn't work. In Postgres, `ORDER BY $1` doesn't even fail. It sorts by a constant and returns the rows in any order, so I'd also want a test for sorting.

I keep a map in the code from public words to columns, for example `newest` to `created_at DESC, id DESC`. If the word isn't in the map, the answer is a `400`.

The map has more benefits than safety. The database names stay private, I can rename a column without breaking the app, and I decide which sorts have an index. Letting a client sort by any column of a large table is a performance problem even when it isn't a security one.

If I must build the name dynamically, I use the driver's identifier function, after the check and not in place of it.

### Q4. Your team uses an ORM everywhere. Where would you still look for injection?

In three places. First, raw fragments: I search for `text(`, `raw(`, `extra(`, `$queryRawUnsafe` and look for string building near them. Reports and admin pages are the usual homes.

Second, names from the request: sort, field selection, JSON paths.

Third, and most often missed, **keys** from the request. In Django, `filter(**request.GET.dict())` lets the client pick the field. With `owner__reset_code__startswith` someone can read a secret letter by letter, although each value is a proper parameter. MongoDB libraries have the same problem with whole filter objects.

I'd replace it with an explicit list of filters. Then I'd add a rule in CI for the raw functions, so that the search doesn't depend on me.

### Q5. What is wrong with this function?

```python
def convert(upload_name: str, size: str):
    subprocess.run(["convert", upload_name, "-resize", size, "out.png"])
```

There's no shell, which is good, but the program still reads its arguments. A file name that starts with `-` is an option. For ImageMagick, a name can also carry a prefix that selects a format or reads another source, so the "file name" is a small language of its own.

The name should not come from the user. I store the upload under a name that I create, in a fresh folder, and pass that full path. `size` must match a pattern such as `\d{1,4}x\d{1,4}`, or better, be one of three sizes that we offer.

There is also no timeout, no memory limit and no `check=True`, so a strange picture can hang the worker, and a failure goes unnoticed. I'd use an image library or run the tool in a container without network.

### Q6. How can there be injection in MongoDB, when there's no query language to break out of?

Because the query is an object, and JSON from the client can be an object too. If my code passes `req.body.pin` straight into the filter, the client can send `{"$ne": ""}` in place of text. The query then means "PIN is not empty", and it matches.

No quote is involved, so filters for bad characters find nothing. The attack is a wrong **type**.

I validate each body against a schema that says "this is a string of at most 12 characters". In Express, query strings could do the same in version 4 with `pin[$ne]=1`. Version 5 uses a simpler parser by default, but a JSON body still brings any type.

And for a login the database shouldn't compare the secret at all. I load the record by number, then verify a slow hash in the code.

### Q7. What is second-order injection, and how do you find it?

The value enters correctly, with a parameter, and is stored. Later another piece of code reads it and builds a query, a command or a page from it. The hole is at the second place.

It's typical for night jobs, exports and admin tools. Their authors think "this comes from our own database". But a club name in the database was typed by a stranger.

Scanners that send a request and look at the answer rarely find it, because the effect comes hours later in another system. So I look from the other side. I search for every place where text is built and handed to a parser, and I ignore where the text came from.

As a test, I keep a user in the test data whose name contains a quote, an angle bracket and a `{{`. Then I run all the jobs over that data.

### Q8. The API shows only "something went wrong". Is a SQL injection hole then still dangerous?

Yes. Without error text or data in the answer, a condition can still change something visible: the page has results or it hasn't, the status is 200 or 404, the answer takes 50 ms or three seconds. Each request gives one yes or no, and a script can send thousands. That's called blind injection.

So hiding errors is right for other reasons, because errors show table names and versions. It isn't a fix.

Two things limit the damage. The database user has few rights, so there's less to ask about. And a statement timeout plus rate limits make such a script slow and loud. An alert on many database syntax errors is cheap too: in a healthy system there are almost none.

### Q9. How do you prevent injection across 40 services and not only in one?

I make the safe way the easy one, and the unsafe way visible.

The shared database helper accepts only queries with parameters. Where the language can help, I use types: in Python the type checker can refuse a query that isn't literal text or a template string. Raw SQL is allowed in one folder, and CODEOWNERS sends changes there to people who know what to look for.

In CI one small rule fails the build for a query from an f-string or `+`. I start it on changed code only, so that old findings don't block everyone, and we work through the old ones by exposure.

Each service has its own database user with narrow rights. So when one service has a hole, the others' data isn't in reach.

I'd measure the number of raw queries outside the folder. It should fall to zero and stay there.

### Q10. You find a SQL injection hole that has been in production for two years. What happens next?

First I close it. The fix is usually one line, so I deploy it today, with a test. If it can't be fixed at once, I turn the endpoint off.

At the same time someone saves the evidence: access logs, database logs, slow query logs, before they expire. We treat it as an incident until we know more.

Then the question is whether anybody used it. I look for requests to that endpoint with quotes or odd lengths, for bursts of syntax errors, and for one client with thousands of similar calls. I also list what this database user **could** read. If the logs are missing, we have to say "we can't rule it out", and legal decides what that means for reporting.

Any secret in reach, such as tokens or keys in tables, gets replaced.

Last, I search for the same pattern everywhere and add the CI rule.

### Q11. Would you put a web application firewall in front of a legacy app with known injection holes?

As a temporary layer, yes. It's quick, it stops the automated scans that hit every site, and one custom rule can block a known bad endpoint while the team repairs it. It also gives logs that a legacy app often lacks.

But I'd say clearly what it doesn't do. It matches patterns, so a determined person can find a form it doesn't know. It also has false alarms: a support message that explains SQL gets blocked. And it can't see second-order cases at all.

So I'd attach it to a plan with dates: the holes listed by exposure, two or three fixed each sprint, and database rights reduced in week one, because that needs no change in the code. If the firewall becomes the reason to cancel the repair work, it has made us less safe.

## Problem solving

### Problem 1: Repair a report

This job runs every night and mails each club its members. Find the problems and rewrite the query part.

```python
for club in db.execute("SELECT id, name, sort FROM clubs"):
    rows = db.execute(
        f"SELECT name, email FROM members WHERE club = '{club[1]}' ORDER BY {club[2]}"
    )
    write_csv(f"/srv/export/{club[1]}.csv", rows)
```

#### Solution

The club name and the sort column were typed by club admins. So there are three holes:

1. **SQL**, second order, through the name. It could mail one club the members of all clubs.
2. **SQL structure**, through the sort column.
3. **A path** made from a name. `../` in it writes outside the folder.

There may be a fourth: a member called `=1+1` becomes a formula when the club opens the CSV in a spreadsheet.

```python
SORTS = {
    "name": "SELECT name, email FROM members WHERE club_id = %s ORDER BY name",
    "newest": "SELECT name, email FROM members WHERE club_id = %s ORDER BY id DESC",
}

for club_id, sort in db.execute("SELECT id, sort FROM clubs"):
    rows = db.execute(SORTS.get(sort, SORTS["name"]), (club_id,))
    write_csv(EXPORT_DIR / f"club-{club_id}.csv", rows)
```

The join is by id, which also repairs a bug: two clubs with the same name shared their members. The file name uses our number. `write_csv` puts a `'` before cells that start with `=`, `+`, `-` or `@`.

For the test, add a club named `x' OR '1'='1` to the test data and check that its file has only its own members.

### Problem 2: The filter that everyone likes

Your mobile team loves `GET /listings?owner__city=Porto&price__lt=100`, because the server passes all query parameters to the ORM and they never wait for a backend change. You have to close it. How do you do that without a fight?

#### Solution

Show the problem with your own test data: `?owner__email__startswith=a` answers with listings, `...=q` doesn't. In five minutes everybody sees that any field of any related table can be guessed letter by letter.

Then keep what they like, a flexible filter, with an explicit list:

```python
FILTERS = {
    "city": "owner__city",
    "price_below": "price__lt",
    "category": "category",
}


def filters_from(query: dict[str, str]) -> dict[str, str]:
    unknown = query.keys() - FILTERS.keys()
    if unknown:
        raise ValueError(f"unknown filter: {sorted(unknown)}")
    return {FILTERS[name]: value for name, value in query.items()}
```

Old app versions still send the old names. So read two weeks of access logs, list the names that are really used, and add those as aliases. Everything else gets a `400` from the release day.

Adding a filter is now one line in a map, and any developer can open that pull request. The delay they feared is a review of one line.

## Recap

- Injection: a value is read as an instruction by a parser that isn't yours.
- Parameters work because the query is parsed before the values arrive.
- Names, sort order and wildcards aren't covered. Use a fixed map, and escape `%` and `_`.
- ORMs leave raw fragments, names and keys. Never unpack a client's keys into a query.
- In MongoDB the attack is a wrong type. Validate each body with a schema.
- No shell isn't enough: a value that starts with `-` is an option. Mark the end of options.
- A value from your own database is still a stranger's value.
- Narrow database rights decide how bad the day gets.
- Test with `O'Brien` and with `x' OR '1'='1` on the real engine, and let CI refuse string-built queries.
