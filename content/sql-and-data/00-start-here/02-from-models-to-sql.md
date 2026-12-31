---
title: From Models to SQL
summary: "The SQL that ten everyday SQLAlchemy calls really send, how to read the log, one slow screen repaired in four steps with one wrong turn, and how to write your own SQL safely from Python."
level: core
tags: [sql, sqlalchemy, orm, postgres, performance]
checked: 2026-12-30
---

## Overview

A pull request adds a welcome banner for people who have never ordered. One line, approved in a minute:

```python
show_banner = not customer.orders
```

Weeks later, support forwards a complaint from a hotel that buys everything through one account. For them, the start page is slow. This is what the line sends:

```sql
select orders.id, orders.customer_id, orders.status, orders.placed_at
from orders
where orders.customer_id = 7;
-- 12,019 rows
```

The question was "is there at least one?". The database was asked for all of them, and Python built 12,019 objects to see that a list isn't empty. `select exists (...)` gives the same answer in one row. On a test database it took about a hundredth of the time.

Nothing here is a bug of the ORM. It did what the line says. But the line doesn't look like a query, so nobody read it as one.

If you write models, you already use SQL all day. This page makes it visible: ten calls and what they send, the log line by line, one slow screen, and the point at which you write the SQL yourself.

Interviewers use this bridge often: "What does this line do in the database?" It shows quickly whether somebody uses a tool or understands it.

> [!NOTE]
> The basics of joins, groups and nulls from the ORM's side are in The SQL Behind the ORM, in the Python track. This page looks at whole calls: how many statements, how many rows, and when.

## Ten everyday calls and their SQL

The models match the shop from How to Use This Guide. In this copy, `orders.id` is numbered by the database.

```python
class Order(Base):
    __tablename__ = "orders"
    id: Mapped[int] = mapped_column(BigInteger, primary_key=True)
    customer_id: Mapped[int] = mapped_column(ForeignKey("customers.id"))
    status: Mapped[str]
    placed_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))
    customer: Mapped[Customer] = relationship(back_populates="orders")
    items: Mapped[list["Item"]] = relationship(cascade="all, delete-orphan")
```

Two types are written out on purpose. Without them, `Mapped[int]` means a 4-byte integer and `Mapped[datetime]` a time without a zone, and the tables have neither.

I ran each call with `echo=True` on Postgres 18 and SQLAlchemy 2.1. Below, the values are filled in, `...` stands for the list of columns, and the keywords are in lower case as in the rest of the track.

### Reading

**1. One row by its key:** `session.get(Order, 101)`

```sql
select ... from orders where orders.id = 101;
```

Call it again in the same session, and nothing is sent. The session finds an object by its primary key as long as your code still holds it.

**2. A list:** `select(Order).where(Order.status == "paid").order_by(Order.placed_at.desc()).limit(2)`

```sql
select ... from orders
where orders.status = 'paid'
order by orders.placed_at desc
limit 2;
```

Part for part the same. But it always asks for **all** columns of the model, also for the long text that you don't show.

**3. Following a link:** `order.customer`

```sql
select ... from customers where customers.id = 1;
```

An attribute that sends a query. In a loop, it sends one each time, unless that customer is already in the session.

**4. Loading the link with the list:** `.options(selectinload(Order.items))`

```sql
select ... from orders where orders.customer_id = 1;
select ... from order_items where order_items.order_id in (101, 104, 109);
```

Two statements for any number of orders up to 500. How to choose between this and a join is in Relationships and Loading Strategies in the Python track.

### Writing

**5. A new object:** `session.add(order)`, then `session.commit()`

```sql
begin;
insert into orders (customer_id, status, placed_at)
values (7, 'new', '2026-05-02 09:00+00')
returning orders.id;
commit;
```

`add` sends nothing. The insert goes out at the flush, which `commit` does first. `returning` brings back the number that the database chose.

**6. Reading after the commit:** `order.id`

```sql
begin;
select ... from orders where orders.id = 111;
```

This one surprises people. After a commit, the session no longer trusts its copy, because others may have changed the row. The next read loads it again and opens a new transaction. `expire_on_commit=False` switches that off.

**7. Changing an attribute:** `order.status = "paid"`, then `commit`

```sql
update orders set status = 'paid' where orders.id = 111;
```

Only the changed column is sent. If the old value is loaded and you set the same one, no update is sent at all. Right after a commit it isn't loaded, so then even the same value goes out as an update.

**8. Changing many:** a loop over objects against one `update()`

```python
session.execute(
    update(Order).where(Order.customer_id == 8).values(status="cancelled")
)
```

```sql
update orders set status = 'cancelled' where orders.customer_id = 8;
```

The loop first loads every row, and then sends one update for each. For the hotel's 12,019 orders, the loop took several times as long as the single statement. The driver sends the updates in batches, but the database still runs each one.

**9. Deleting an object:** `session.delete(order)`

```sql
select ... from order_items where order_items.order_id = 111;
delete from order_items
where order_items.order_id = 111 and order_items.product_id = 2;
delete from orders where orders.id = 111;
```

Because of `cascade`, the ORM fetches the children to delete them itself. An order with 200 lines means 200 rows read first. With `on delete cascade` in the database and `passive_deletes=True` on the relationship, one delete is enough, unless the lines are already loaded in the session.

### Asking

**10. Is there one, and how many?**

```python
session.scalar(select(exists().where(Order.customer_id == 1)))
session.scalar(
    select(func.count()).select_from(Order).where(Order.customer_id == 1)
)
```

```sql
select exists (select * from orders where orders.customer_id = 1);
select count(*) from orders where orders.customer_id = 1;
```

One row comes back each time. `exists` may stop at the first match, `count` has to visit all of them. `not customer.orders` and `len(customer.orders)` bring every order into Python instead.

### What the call doesn't tell you

| You see | Hidden behind it |
| --- | --- |
| An attribute | A trip to the database |
| A list | How many rows, and all their columns |
| `add` | When it's sent: at the flush |
| A `for` loop | One statement per round |

For every line that touches a model, ask three questions: how many statements, how many rows, and is it inside a loop?

## Reading the log

`create_engine(url, echo=True)` prints each statement. This is a real entry. Only the time and the name of the logger at the start of the lines are cut:

```text
BEGIN (implicit)
SELECT orders.id, orders.customer_id, orders.status, orders.placed_at 
FROM orders 
WHERE orders.id = %(pk_1)s::BIGINT
[generated in 0.00028s] {'pk_1': 101}
...
[cached since 0.00724s ago] {'pk_1': 118}
ROLLBACK
```

- **`BEGIN (implicit)`:** the driver opens a transaction with the first statement. You never asked for it.
- **`%(pk_1)s`:** a placeholder. The value travels separately, which is why it can't become SQL.
- **`::BIGINT`:** the type that SQLAlchemy tells Postgres. It should be the type of the column.
- **`[generated in 0.00028s]`:** the text was new, and this is how old it was when it was sent. It isn't the time of the query.
- **`[cached since ...]`:** the text of the statement was reused. The query ran again, and the data came from the database.
- **`ROLLBACK`:** the session was closed without a commit. After reading that's normal.

Two things are missing: the time and the number of rows. This small hook adds them:

```python
import time
from sqlalchemy import event

@event.listens_for(engine, "before_cursor_execute")
def start(conn, cursor, statement, params, context, many):
    context.started = time.perf_counter()

@event.listens_for(engine, "after_cursor_execute")
def stop(conn, cursor, statement, params, context, many):
    ms = (time.perf_counter() - context.started) * 1000
    print(f"{ms:7.1f} ms {cursor.rowcount:6} rows  {statement[:60]!r}")
```

> [!WARNING]
> Echo prints the values too: addresses, names, tokens. Use it on your machine. In production, `hide_parameters=True` on the engine keeps bound values out of SQLAlchemy's logs and errors. Postgres's own detail line can still name one: `Key (email)=(...) already exists`.

## One slow screen, step by step

"My orders" in the app shows the newest 20 orders with status and total. The code reads well:

```python
def my_orders(session, customer_id):
    customer = session.get(Customer, customer_id)
    newest = sorted(customer.orders, key=lambda o: (o.placed_at, o.id), reverse=True)
    return [
        (o.id, o.status, sum(i.quantity * i.unit_price_cents for i in o.items))
        for o in newest[:20]
    ]
```

I measured it for the hotel, in a shop with 300,000 orders and 600,000 order lines. There is an index on `orders.customer_id`. The machine is a small container with the database next to the code, so compare the steps with each other, not with your server.

**Start:** 22 statements, 12,060 rows, about 98 ms. One statement for the customer, one for all orders, 20 for the lines.

### Step 1: let the database sort and stop

```python
stmt = (
    select(Order)
    .where(Order.customer_id == customer_id)
    .order_by(Order.placed_at.desc(), Order.id.desc())
    .limit(20)
)
```

21 statements, 60 rows, 20 ms. The sorting was never Python's job. The `id` at the end gives two orders of the same second a fixed place.

### Step 2: fetch the lines together

`stmt.options(selectinload(Order.items))`: 2 statements, 60 rows, 8.6 ms. With a network of 1 ms per trip, this step would save about 19 ms more than it does here.

### A wrong turn: "do it all in one statement"

A reviewer suggests one query with a join and a sum:

```sql
select o.id, o.status, sum(i.quantity * i.unit_price_cents) as total
from orders o
join order_items i on i.order_id = o.id
where o.customer_id = 7
group by o.id
order by o.placed_at desc, o.id desc
limit 20;
```

Every order has lines here, so the result is right. There's one statement and only 20 rows. It took 55 ms, six times as long as step 2. The plan says why. Here are the lines that matter, with less indentation:

```text
Limit (actual rows=20.00 loops=1)
  ->  Sort (actual rows=20.00 loops=1)
    ->  HashAggregate (actual rows=12019.00 loops=1)
      ->  Hash Join (actual rows=8012.67 loops=3)
        ->  Parallel Seq Scan on order_items i (actual rows=200000.00 loops=3)
```

`limit` comes last in the order of a query. So the database adds up all 12,019 orders and throws away 11,999 of them. For the join, it reads the whole table of lines (three processes with 200,000 rows each).

### Step 3: an index for this question

Back to step 2. Postgres still collects all orders of the hotel to find the newest 20. An index in the right order lets it walk to the first 20 and stop:

```sql
create index concurrently orders_customer_placed_idx
on orders (customer_id, placed_at desc, id desc);
```

Now the two statements need 2.6 ms. The old index on `customer_id` alone can usually go, because the new one starts with the same column.

### Step 4: only if you need it, one statement in the right order

Choose the 20 first, then look at their lines:

```sql
with newest as (
  select id, status, placed_at
  from orders
  where customer_id = 7
  order by placed_at desc, id desc
  limit 20
)
select
  n.id,
  n.status,
  coalesce((
    select sum(i.quantity * i.unit_price_cents)
    from order_items i
    where i.order_id = n.id
  ), 0) as total
from newest n
order by n.placed_at desc, n.id desc;
```

1.7 ms, one trip, 20 rows. Compared with step 3, that's little. I'd stop at step 3 for most screens and keep the code that everybody can read.

| Step | Statements | Rows sent | Time |
| --- | --- | --- | --- |
| Start | 22 | 12,060 | 98 ms |
| 1 Limit in SQL | 21 | 60 | 20 ms |
| 2 Lines together | 2 | 60 | 8.6 ms |
| Wrong turn | 1 | 20 | 55 ms |
| 3 With the index | 2 | 60 | 2.6 ms |
| 4 Limit first, one statement | 1 | 20 | 1.7 ms |

Counting statements is a good first check. It isn't the goal. What counts is how many rows the database has to touch.

## Writing the SQL yourself

### When

| Write it with `select()` | Write SQL |
| --- | --- |
| Filters that come and go with the request | A report with several steps |
| Rows that you'll change as objects | Something new in Postgres that has no helper yet |
| One or two joins | You'd need ten minutes to read the Python version |

`select()` can do nearly everything, windows and CTEs included. The question is which version your colleagues can read, and which one you can paste into `psql` to look at its plan.

### How

One module for each report. The text is a constant, the values are bound parameters, and the result has a type:

```python
SALES = text("""
    select
      c.country,
      count(distinct o.id) as orders,
      sum(i.quantity * i.unit_price_cents) as cents
    from orders o
    join customers c on c.id = o.customer_id
    join order_items i on i.order_id = o.id
    where o.status <> 'cancelled'
      and o.placed_at >= :start
      and o.placed_at < :stop
    group by c.country
    order by cents desc, c.country
""")

@dataclass(frozen=True)
class CountrySales:
    country: str
    orders: int
    cents: int

def sales_by_country(session, start, stop):
    session.execute(text("set local statement_timeout = '5s'"))
    rows = session.execute(SALES, {"start": start, "stop": stop}).mappings()
    return [CountrySales(**row) for row in rows]
```

For March 2026 in UTC, on the small shop:

```text
CountrySales(country='DE', orders=2, cents=54800)
CountrySales(country='PT', orders=2, cents=24300)
CountrySales(country='FR', orders=1, cents=5700)
```

`set local` holds until the end of the transaction. A report that goes wrong is stopped after five seconds and doesn't block a connection for an hour.

### Four small traps of `text()`

**A list.** `where id in :ids` with a Python list is a syntax error. In Postgres, `where id = any(:ids)` takes the list as one array, an empty one too.

**A cast with two colons.** `:day::date` isn't recognised as a parameter, and the statement fails. Write `cast(:day as date)`.

**A name instead of a value.** A parameter can only be a value. `order by :sort` runs without an error and sorts by a constant text, so not at all. Choose from a fixed list instead:

```python
ORDER = {"cheap": "price_cents, id", "name": "name, id"}
stmt = text(f"select name from products order by {ORDER[sort]} limit 3")
```

Only the two texts in the dictionary can get into the SQL. Anything else is a `KeyError`.

**A changed row.** If you `update` through `text()`, objects that are already in the session keep their old values. Refresh them.

## Pitfalls and interview traps

> [!TRAP]
> **`if customer.orders:` as a question.** It loads the whole list to find out whether it's empty. Use `exists`.

> [!TRAP]
> **"Cached" in the log.** `[cached since 8.2s ago]` means that SQLAlchemy reused the text. The query ran, and the database did the work.

> [!TRAP]
> **Fewer statements at any price.** A join with `group by` and `limit` can touch far more rows than two small queries. Limit first, then join.

> [!TRAP]
> **An f-string "only for the sort column".** The value comes from the URL, so a stranger writes a part of your SQL. A parameter doesn't help for names. A fixed list does.

> [!TRAP]
> **Testing with your own account.** You have three orders. Test list screens with the biggest customer you have.

> [!SENIOR]
> Put a budget into the tests: "this endpoint sends at most four statements", counted with an event hook and with data that has more than one row in each list. A later change that adds a query per row then fails in CI, before a customer with 12,000 orders finds it.

## Interview questions

### Q1. What does an ORM hide from you, and which part has cost you time?

It hides when it talks to the database, how much it brings back, and how long the transaction stays open.

An attribute like `order.customer` can be a query. `customer.orders` can be twelve thousand rows. `add()` sends nothing, and an attribute read after a commit does. None of it is visible in the line.

What costs time in practice is that it works well with small data. On a laptop, 22 fast statements feel like one. The page gets slow for the biggest customer first, and they often pay the most.

So I keep the log on while I write a new endpoint, and look at three things: the number of statements, the rows, and whether something repeats. I still use the ORM. It saves a lot of code and gives safe parameters. I only want to know what it says in my name.

### Q2. What is wrong with this code? It should let users sort products by the column they choose.

```python
stmt = text("select name from products order by :column limit 20")
rows = session.scalars(stmt, {"column": request_column}).all()
```

It runs, gives 20 names, and ignores the choice. A bound parameter is always a value. So the database sorts by the text `'price_cents'`, which is the same for every row. The order that comes out is accidental, and there's no error.

The tempting repair is an f-string, and that opens an injection hole, because the column comes from the user.

I map the choice to fixed pieces of SQL: `{"price": "price_cents, id", "name": "name, id"}`. An unknown key gives a 400. With `select()`, I'd map it to model columns in the same way.

I add `id` at the end so that products with the same price have a fixed order. And my test would check the order of three products with different prices, not only that the call answers.

### Q3. You have to set a new status on 50,000 orders. How do you do it with an ORM?

Not with a loop over objects. That loads 50,000 rows, builds objects, and sends an update for each. I'd write one statement: `update(Order).where(...).values(...)`.

Then I think about what the shortcut skips. Python hooks that listen for changes of single objects don't run. If one of them writes an audit row, I have to do that in SQL as well.

And one statement for 50,000 rows holds its row locks until the commit. If customers change these orders at the same time, they wait. So on a busy table I'd go in batches of a few thousand by id, with a commit after each, and a condition such as `status = 'new'`, so that a second run continues where the first one stopped.

Before all that, I run the same `where` with a `count(*)` and look at a few rows.

### Q4. The SQLAlchemy log shows "[cached since 12s ago]". Does that mean the result came from a cache?

No. It's about the text of the statement. SQLAlchemy turns a Python expression into SQL, which costs a little time, so it keeps the finished text and uses it again for the same kind of statement with other values. The query was sent to the database and ran.

The number in `[generated in 0.0003s]` is the same kind of thing: a new text, and its age when it was sent. The line is printed before the query runs. People read it as the query time and then believe that the database is fast.

To get real times, I'd hook into the engine's events before and after a statement, or look at a trace or at `pg_stat_statements` on the server.

There's one thing that does save a query: `session.get()` for an object that this session already holds. Then nothing appears in the log at all.

### Q5. How do you find out which SQL a slow endpoint sends in production?

I start with a trace, if we have tracing. Forty short bars of the same kind are a loop. One long bar is a bad plan. These two need different repairs.

Without tracing, `pg_stat_statements` on the server gives the sum per kind of statement: how often, how long in total, how many rows. A statement with a small average and a million calls an hour is a suspect. To know where it comes from, a comment with the route name in each statement helps. It shows in `pg_stat_activity` and in the server's log. `pg_stat_statements` keeps only the text of the first call of each kind.

I wouldn't switch on echo in production. It writes values into the log, and it's a lot of text.

Then I take the statement to a copy with realistic data and look at its plan. With my own three orders, each version looks good.

### Q6. When do you write SQL by hand in a project that uses an ORM?

For reports, mostly. When a query has four steps, a CTE for each and a window function, the SQL text is easier to read, and I can paste it into a console and look at the plan. The second case is a feature that the library doesn't support yet.

For everything that changes with the request, like optional filters, I stay with `select()`. Building SQL from pieces of text is where the mistakes and the security holes are.

I have rules for the handwritten part. It lives in one place, as a constant. Values are bound parameters. The result goes into a small typed class, so that the rest of the code doesn't know about column names. And each one has a test on a real Postgres, because a renamed column breaks a text silently until it runs.

### Q7. Is one SQL statement always better than two?

No. Fewer trips are good, and each costs a network round, often around a millisecond. But the work inside the statement counts more.

An example: the newest 20 orders of a customer with their totals. A single query with join, sum and `limit` has to add up all orders of that customer before it can cut to 20, because `limit` comes last. For a customer with 12,000 orders, that can be several times slower than two simple queries: fetch 20 orders, then their lines.

You can write a good single statement as well: choose the 20 in a CTE, then compute their sums. It saves one trip.

So I count trips first, because it's easy, and it finds the loops. Then I look at the plan and compare the rows touched with the rows returned. Twelve thousand to twenty is a bad sign.

### Q8. How do you send your own SQL from Python without opening an injection hole?

The text of the statement is fixed in the code, and the values go separately as bound parameters. With SQLAlchemy that's `text("... where country = :country")` and a dictionary. The driver sends both parts apart, so a value with quotes in it is only a strange value.

Parameters don't work for names of tables or columns. If the user chooses a sort column, I look it up in a fixed dictionary.

I'd search the code for f-strings, `+` and `.format` near `execute` and `text`. A linter such as Ruff has a rule for that.

Then there's the second line. The login of the app can only do what the app needs. A reporting job gets a role that can only read, and a time limit. If somebody does find a hole, they can't drop a table.

### Q9. A single session.delete(order) sends dozens of statements. Why, and what would you change?

The relationship has a cascade, and the ORM carries it out itself. It loads the order's lines to know which ones exist, deletes them, and then deletes the order. If a line has children of its own, it goes on like that.

The database can do it alone. With `on delete cascade` on the foreign key and `passive_deletes=True` on the relationship, SQLAlchemy sends one delete for the order and trusts the database with the lines that it hasn't loaded.

Two warnings. The foreign key column of the child table needs an index, or the database has to search the whole child table for each deleted order. And a cascade in the database is powerful: a wrong delete at the top takes everything below with it, without a trace in the application's log.

Before I tune it, I'd ask if we should delete orders at all.

### Q10. Since yesterday's release, the database is at 90% CPU. The release changed only Python code. What do you do?

A Python change can change SQL without a single line of SQL in it. So I'd look at what the database is doing now, not at the pull request first.

`pg_stat_activity` shows what's running. `pg_stat_statements` shows totals since its last reset, so I compare with a copy from before the release: which statement is new, or has ten times the calls? Often it's an attribute read in a list that now loads something per row, or a lost `limit`.

If customers are hurt and the release can go back, I roll back first and search later. Code without a migration is easy to roll back.

Then I repair the cause and ask why we didn't see it. The test data had one order per customer. So the repair comes with a test that counts statements with several rows, and with an alert on calls per request. Load tests with our largest customer's shape would have shown it as well.

### Q11. A colleague proposes to throw out the ORM and write all SQL by hand. What do you say?

I'd first ask what hurts. If it's slow pages, I'd take the three worst and look at them together. Usually they're loops and missing limits, and each is repaired in an hour with the ORM still in place.

If the pain is that nobody knows what's sent, visibility helps more than a new library: log in development, statement counts in tests, plans in reviews.

What we'd lose is real. Inserts and updates for forty tables, mapping rows to objects, optional filters, safe parameters by default. We'd write a small ORM of our own over the next year, with fewer tests.

There's a good middle: writes and simple reads through the ORM, reports and heavy lists as handwritten SQL with typed results.

I'd agree with them in one case: a service that only reads, with ten complex queries and hardly any writes. There, the ORM carries weight for nothing.

## Problem solving

### Problem 1: How many statements?

An admin page shows the last 50 orders with the customer's email and the number of lines. Nothing is loaded before. How many statements does this send at most, how many rows come back, and how would you write it?

```python
orders = session.scalars(select(Order).order_by(Order.id.desc()).limit(50)).all()
rows = [(o.id, o.customer.email, len(o.items)) for o in orders]
```

#### Solution

One statement for the orders. One per **different** customer, because a customer who's already in the session isn't loaded again: at most 50. One per order for its lines: 50. So up to **101** statements. The rows: 50 orders, up to 50 customers, and all their lines, although the page needs only a number.

With the ORM and two options it becomes two statements:

```python
stmt = (
    select(Order)
    .options(joinedload(Order.customer), selectinload(Order.items))
    .order_by(Order.id.desc())
    .limit(50)
)
```

The customer comes with a join, since there's exactly one per order. The lines come in the second statement. They're still loaded to be counted.

If the lines aren't needed otherwise, ask for exactly what the page shows:

```python
lines = (
    select(func.count())
    .where(Item.order_id == Order.id)
    .scalar_subquery()
)
stmt = (
    select(Order.id, Customer.email, lines.label("lines"))
    .join(Customer, Customer.id == Order.customer_id)
    .order_by(Order.id.desc())
    .limit(50)
)
```

One statement, 50 rows, three columns. The result is rows and not objects, which is right for a page that changes nothing. In my test, the plan walked the primary key backwards, stopped after 50 orders, and counted only their lines.

### Problem 2: Say the SQL before you look

Write the SQL that you expect for each line, then compare with the log:

1. `session.scalars(select(Customer).where(~Customer.orders.any())).all()`
2. `order.status = order.status`, then `session.commit()`
3. `session.add_all([...])` with 3,000 new orders, then `session.flush()`

#### Solution

**1.** Customers without an order, as an anti join:

```sql
select ... from customers
where not (exists (
  select 1 from orders where customers.id = orders.customer_id
));
```

One statement. No customer's orders are loaded.

**2.** No `update`. SQLAlchemy compares the new value with the loaded one and sees no change. If the object had been expired by an earlier commit, you'd see a `select` first, because the right side reads the attribute.

**3.** Three `insert` statements with 1,000 rows each, and `returning orders.id`, so that every object gets its number. It isn't 3,000 trips.

## Recap

- Every line that touches a model: how many statements, how many rows, is it in a loop?
- `add` sends nothing, a flush does. By default, a read after a commit loads again.
- `exists` for "is there one", `count` for "how many". A list is for rows that you show.
- Many rows to change: one `update()`, in batches if the table is busy.
- "Generated" and "cached" in the log speak about the text, not about the query.
- Repair in this order: filter and limit in SQL, load links together, then the index.
- One statement can be worse than two. `limit` comes last, so choose first and join later.
- Own SQL: fixed text, bound values, names from a fixed list, a typed result, a time limit, a test on Postgres.
