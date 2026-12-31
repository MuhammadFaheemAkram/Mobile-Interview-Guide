---
title: Relationships and Loading Strategies
summary: "How SQLAlchemy loads related objects, why N+1 happens, and how to choose between lazy, selectin, joined and raise for each shape of relationship."
level: advanced
tags: [sqlalchemy, relationships, n-plus-one, performance, asyncio]
checked: 2026-12-23
---

## Overview

The course list answered in 40 ms until somebody asked for the number of lessons next to each title. One line was added, and now the same request needs 600 ms.

```python
for course in session.scalars(select(Course).limit(200)):
    rows.append({"title": course.title, "lessons": len(course.lessons)})
```

```text
SELECT ... FROM courses LIMIT 200
SELECT ... FROM lessons WHERE course_id = 1
SELECT ... FROM lessons WHERE course_id = 2
... 198 more
```

No single query is slow, so the slow query log is empty. The time goes into 201 trips to the database, and nothing in the Python line shows them. This is the **N+1 problem**.

`course.lessons` looks like a normal attribute, but the lessons are in another table and somebody must fetch them. **When** and **how** this happens is called the loading strategy.

There are two basic choices:

- **Lazy loading**: fetch the lessons when the code first reads `course.lessons`. This is the default.
- **Eager loading**: fetch them together with the courses, because you know that you will need them.

Interviewers ask about this more than about any other ORM topic, because N+1 is the most common performance bug in ORM code. It works perfectly with 5 rows on your laptop and makes a page slow with 500 in production.

> [!NOTE]
> **Coming from Swift, Kotlin or Dart:** Core Data calls a lazy relationship a **fault**, and it has the same N+1 trap. On the phone the database is in the same process, so a hidden query costs microseconds. On a server each query is a network trip, often 0.5 to 2 ms. That is why the same habit hurts much more here.

## How it works under the hood

### What a lazy load does

The first time you read `course.lessons`, SQLAlchemy sees that the value isn't loaded. It asks the session to run a `SELECT` for this one course, and stores the result on the object. The second read is free.

This needs a living session. Without one you get `DetachedInstanceError`. In async code you get `MissingGreenlet`, because a plain attribute read can't be awaited.

### The N+1 problem

You run **1** query for a list of N courses. Then a loop reads `course.lessons`, and each read runs another query. The total is N+1.

```mermaid
sequenceDiagram
  participant App
  participant DB as Postgres
  App->>DB: SELECT courses (1 query)
  DB-->>App: 50 rows
  App->>DB: SELECT lessons of course 1
  App->>DB: SELECT lessons of course 2
  App->>DB: and so on, 50 more trips
```

Each query is fast, so the slow query log shows nothing. The time is lost in the number of trips.

### The strategies

| Strategy | What the ORM sends | Best for |
| --- | --- | --- |
| `lazyload` (default) | One query per object, on access | One object, rarely needed |
| `selectinload` | One extra query: `WHERE course_id IN (...)` | Collections |
| `joinedload` | The same query with a `LEFT OUTER JOIN` | A single object |
| `raiseload` | Nothing: raises an error on access | Protection |

There is also `subqueryload`. It is older, repeats your original query inside a second one, and you will rarely need it now.

### How selectinload works

First the courses are loaded. SQLAlchemy collects their ids and sends one query for all lessons of these courses. Then it puts each lesson into the right list. For more than 500 parents, it sends one query per 500 ids.

So the number of queries depends on the **number of relationships**, not on the number of rows. The columns of the course are not repeated for each lesson.

### How joinedload works, and its price

A join returns one row per pair. A course with 20 lessons comes back as 20 rows, and the columns of the course are repeated 20 times.

For one collection, this is only wasteful. For **two** collections it is dangerous, because the rows multiply. 20 lessons and 30 students give 600 rows for one course, instead of 50.

For a many-to-one link there is no such problem. Each course has one teacher, so the join adds columns but no rows.

### Choose by the shape

| Relationship | First choice | Why |
| --- | --- | --- |
| Many-to-one (`course.teacher`) | `joinedload` | No extra rows, one trip |
| One-to-many (`course.lessons`) | `selectinload` | No repeated data |
| Many-to-many (`course.students`) | `selectinload` | No multiplied rows |
| Very large collection | A separate, paged query | It must not be in memory |

If you must remember one rule: **`selectinload` for lists, `joinedload` for single objects.**

For a huge collection, `WriteOnlyMapped` is an option: the attribute never loads by itself, and gives you a `select()` that you can filter and page.

If many courses share a few teachers, `selectinload` is good for the many-to-one side too: it loads each teacher once.

### Put the choice on the query

You can set a strategy in two places:

- On the model: `relationship(lazy="selectin")`. It applies to **every** query.
- On the query: `select(Course).options(selectinload(Course.lessons))`.

Prefer the query. A list page and a detail page need different data. If the model always loads everything, a simple "does this course exist?" also loads all lessons and students.

A useful default for the model is `lazy="raise"`. Then a forgotten option fails in the first test, and doesn't become a slow page.

## Code examples

### Models with all three shapes

The link between courses and students has its own data: the grade. So it gets its own model, called an **association object**:

```python
import os

from sqlalchemy import ForeignKey, create_engine, event, select
from sqlalchemy.orm import (DeclarativeBase, Mapped, Session, contains_eager,
                            joinedload, mapped_column, raiseload, relationship,
                            selectinload)


class Base(DeclarativeBase):
    pass


class Teacher(Base):
    __tablename__ = "teachers"
    id: Mapped[int] = mapped_column(primary_key=True)
    name: Mapped[str]


class Student(Base):
    __tablename__ = "students"
    id: Mapped[int] = mapped_column(primary_key=True)
    name: Mapped[str]


class Lesson(Base):
    __tablename__ = "lessons"
    id: Mapped[int] = mapped_column(primary_key=True)
    course_id: Mapped[int] = mapped_column(ForeignKey("courses.id"), index=True)
    minutes: Mapped[int]
```

```python
class Enrolment(Base):
    __tablename__ = "enrolments"
    course_id: Mapped[int] = mapped_column(
        ForeignKey("courses.id"), primary_key=True
    )
    student_id: Mapped[int] = mapped_column(
        ForeignKey("students.id"), primary_key=True, index=True
    )
    grade: Mapped[int | None]
    student: Mapped[Student] = relationship()


class Course(Base):
    __tablename__ = "courses"
    id: Mapped[int] = mapped_column(primary_key=True)
    title: Mapped[str]
    teacher_id: Mapped[int] = mapped_column(ForeignKey("teachers.id"), index=True)
    teacher: Mapped[Teacher] = relationship()
    lessons: Mapped[list[Lesson]] = relationship(order_by=Lesson.id)
    enrolments: Mapped[list[Enrolment]] = relationship()
```

The primary key of `Enrolment` is the pair of ids, so a student can't join the same course twice. It starts with `course_id`. For the question "which courses has this student?", `student_id` needs its own index.

### Data and a query counter

The counter is a small tool that you can copy into your tests:

```python
from contextlib import contextmanager

engine = create_engine(os.environ["DATABASE_URL_SYNC"])
Base.metadata.drop_all(engine)
Base.metadata.create_all(engine)

with Session(engine) as session:
    teachers = [Teacher(name=f"T{n}") for n in range(10)]
    students = [Student(name=f"S{n}") for n in range(6)]
    for n in range(10):
        session.add(Course(
            title=f"C{n}", teacher=teachers[n],
            lessons=[Lesson(minutes=30 + n) for _ in range(4)],
            enrolments=[Enrolment(student=s, grade=n) for s in students],
        ))
    session.commit()


@contextmanager
def count_queries(label: str):
    seen = []

    def record(conn, cursor, statement, *rest):
        seen.append(cursor.rowcount)

    event.listen(engine, "after_cursor_execute", record)
    try:
        yield
    finally:
        event.remove(engine, "after_cursor_execute", record)
        print(f"{label}: {len(seen)} queries, {sum(seen)} rows")
```

### N+1, and two ways to fix it

```python
def total_minutes(stmt) -> int:
    with Session(engine) as session:
        courses = session.scalars(stmt).unique().all()
        return sum(x.minutes for c in courses for x in c.lessons)


with count_queries("lazy"):
    total_minutes(select(Course))
with count_queries("selectin"):
    total_minutes(select(Course).options(selectinload(Course.lessons)))
with count_queries("joined"):
    total_minutes(select(Course).options(joinedload(Course.lessons)))
```

```text
lazy: 11 queries, 50 rows
selectin: 2 queries, 50 rows
joined: 1 queries, 40 rows
```

Lazy loading sends 11 queries for 10 courses. Selectin always sends two. Joined sends one, and each course came back four times, once per lesson.

### Two collections with joins multiply

```python
def load(*options) -> None:
    with Session(engine) as session:
        session.scalars(select(Course).options(*options)).unique().all()


with count_queries("both joined"):
    load(joinedload(Course.lessons), joinedload(Course.enrolments))
with count_queries("both selectin"):
    load(selectinload(Course.lessons), selectinload(Course.enrolments))
```

```text
both joined: 1 queries, 240 rows
both selectin: 3 queries, 110 rows
```

There are only 110 real rows. The join version sends 240, and this is tiny data. With 50 lessons and 200 students per course, it would be 10,000 rows for **each** course.

### Going deeper, and forbidding the rest

Options can be chained to follow a path. `raiseload("*")` at the end says "everything else is an error":

```python
from sqlalchemy.exc import InvalidRequestError

stmt = (
    select(Course)
    .options(
        joinedload(Course.teacher),
        selectinload(Course.enrolments).joinedload(Enrolment.student),
        raiseload("*"),
    )
    .order_by(Course.id)
    .limit(2)
)

with count_queries("detail"), Session(engine) as session:
    course = session.scalars(stmt).first()
    print(course.teacher.name, [e.student.name for e in course.enrolments][:2])
    try:
        course.lessons
    except InvalidRequestError as error:
        print(error)
```

```text
T0 ['S0', 'S1']
'Course.lessons' is not available due to lazy='raise'
detail: 2 queries, 14 rows
```

### Filtering by a related table

There are two different questions, and people mix them up.

**Which courses** have a long lesson? You filter the parents. Use `any()`, which becomes an `EXISTS`:

```python
with Session(engine) as session:
    stmt = select(Course.title).where(Course.lessons.any(Lesson.minutes > 37))
    print(session.scalars(stmt).all())  # -> ['C8', 'C9']

    joined = select(Course.title).join(Course.lessons).where(Lesson.minutes > 37)
    print(len(session.scalars(joined).all()))  # -> 8
```

The plain join gives each course once per lesson that matches. That is the classic duplicate bug.

**Which lessons** do I want inside each course? You filter the collection. Put the condition into the loader option:

```python
with Session(engine) as session:
    best = Course.enrolments.and_(Enrolment.student_id <= 2)
    stmt = select(Course).options(selectinload(best)).order_by(Course.id)
    course = session.scalars(stmt).first()
    print(len(course.enrolments))  # -> 2
```

Now `course.enrolments` holds only a part of the data. Use this only for reading, and give the result a clear name in your API.

`joinedload` can't be used for filtering, because its table gets a hidden alias. If you already have your own `join()`, `contains_eager()` tells the ORM to fill the relationship from it.

### Async: load first, read later

An async session can't load lazily. This example shows the error and the two solutions:

```python
import asyncio
import os

from sqlalchemy import ForeignKey, select
from sqlalchemy.exc import MissingGreenlet
from sqlalchemy.ext.asyncio import (AsyncAttrs, async_sessionmaker,
                                    create_async_engine)
from sqlalchemy.orm import (DeclarativeBase, Mapped, mapped_column, relationship,
                            selectinload)


class Base(AsyncAttrs, DeclarativeBase):
    pass


class Album(Base):
    __tablename__ = "albums"
    id: Mapped[int] = mapped_column(primary_key=True)
    songs: Mapped[list["Song"]] = relationship()


class Song(Base):
    __tablename__ = "songs"
    id: Mapped[int] = mapped_column(primary_key=True)
    album_id: Mapped[int] = mapped_column(ForeignKey("albums.id"))


async def main() -> None:
    engine = create_async_engine(os.environ["DATABASE_URL"])
    new_session = async_sessionmaker(engine, expire_on_commit=False)
    async with engine.begin() as conn:
        await conn.run_sync(Base.metadata.create_all)
    async with new_session.begin() as session:
        session.add(Album(songs=[Song(), Song()]))

    async with new_session() as session:
        album = (await session.scalars(select(Album))).one()
        try:
            album.songs
        except MissingGreenlet:
            print("a lazy load needs an await")
        print(len(await album.awaitable_attrs.songs))

    async with new_session() as session:
        stmt = select(Album).options(selectinload(Album.songs))
        album = (await session.scalars(stmt)).one()
        print(len(album.songs))
    await engine.dispose()


asyncio.run(main())
```

```text
a lazy load needs an await
2
2
```

`selectinload` is the normal answer. `awaitable_attrs` comes from the `AsyncAttrs` mixin and is an explicit lazy load. It is fine for one object, but in a loop it is N+1 again, only with `await`.

## Pitfalls and interview traps

> [!TRAP]
> **N+1 hidden in the response model.** The endpoint code has no loop. But Pydantic reads `course.lessons` for every course when it builds the JSON. Look at the output model when you choose the loader options.

> [!TRAP]
> **`lazy="joined"` or `lazy="selectin"` on every relationship.** One simple query then pulls half of the database through chains of relationships. Eager loading belongs to the query that needs it.

> [!TRAP]
> **`len(course.enrolments)` to get a number.** This loads every row, only to count them. Ask the database for `count()`.

> [!TRAP]
> **Forgetting `unique()`.** A `joinedload` on a collection repeats the parent in the result. SQLAlchemy raises an error until you call `.unique()` before `.all()`.

> [!TRAP]
> **`secondary=` for a link that has data.** The simple many-to-many form uses a plain table. When the link needs a grade or a date, you need an association object. Changing it later touches a lot of code, so think about it first.

## Interview questions

### Q1. What is lazy loading, and what is good and bad about it?

Lazy loading means that related objects are fetched only when I read the attribute. In SQLAlchemy it is the default for relationships.

The good side is that I don't pay for data that I don't use. If I load one course to change its title, its 200 enrolments stay in the database.

The bad side is that a query is hidden behind something that looks like a normal attribute. In a loop it becomes N+1. After the session is closed it is an error, and in async code it always is.

So I accept lazy loading for a single object in a sync script. In an API I prefer to say what I need in the query. The code is then honest about its cost, and I can see all the data access in one place.

### Q2. Explain the N+1 problem and how you find it.

I load a list with one query. Then, for each of the N items, another query runs to load something related. 100 orders with their customer means 101 queries.

It is hard to see, because each query is fast and correct. The endpoint is just slow, and it gets slower as the customer's data grows.

I find it by counting. In development I turn on `echo=True` and see the same statement repeated with different ids. In production the trace of one request shows a long row of small database spans, or `pg_stat_statements` shows a simple query with a very high number of calls.

The fix is eager loading, `selectinload` for collections and `joinedload` for single objects.

To keep it fixed, I add a test that creates 3 rows and then 10 rows, and checks that the number of queries is the same.

### Q3. When do you use joinedload and when selectinload?

I look at the shape. For a many-to-one, like the teacher of a course, I use `joinedload`. It is one round trip, and no rows are repeated because each course has exactly one teacher.

For a collection I use `selectinload`. It sends one more query with `IN` and the ids. The parent data isn't repeated, and two collections don't multiply each other.

The number of trips matters too. With a slow network to the database, one joined query for a single object with a small collection can be faster than two queries. For a detail page with one parent, both are fine.

There is one more difference. `selectinload` runs a second statement. In read committed isolation, another transaction could change the data between the two. This is rarely a problem, but for a consistent report I use repeatable read.

### Q4. What is the difference between join() and joinedload()?

They have different purposes. `join()` changes the **question**: I use it to filter or sort by another table. It doesn't fill the relationship. If I join lessons and then read `course.lessons`, a lazy load still runs.

`joinedload()` changes only **how objects are loaded**. It must not change which courses I get. That is why it uses an outer join with a hidden alias, and I can't use its table in my `where`.

If I need both, I write my own `join()` and add `contains_eager(Course.lessons)`. It says: fill the relationship from the join that I already have. If I filter that join, the collection contains only the matching lessons, so I treat it as a read-only view.

Mixing the two up gives two typical bugs: the same table joined twice, or hidden lazy loads after a join.

### Q5. What is wrong with this endpoint?

```python
@router.get("/courses")
async def list_courses(session: SessionDep, page: int = 1) -> list[CourseOut]:
    courses = (await session.scalars(select(Course))).all()
    start = (page - 1) * 20
    return [CourseOut(title=c.title, teacher=c.teacher.name,
                      students=len(c.enrolments))
            for c in courses[start:start + 20]]
```

First, it doesn't work. `c.teacher` is a lazy load in an async session, so it raises `MissingGreenlet`. In a sync version it would "work" with 41 queries per page.

Second, it reads the whole table and pages in Python. The `limit` must be in the query, with an `order_by`, because without an order the pages are not stable.

Third, it loads all enrolments to count them.

I would select what I need: the course with `joinedload(Course.teacher)`, and the count as a subquery in the same statement, with `order_by(Course.id)` and `limit(20)`. For deep pages I would use keyset pagination in place of page numbers.

The result is one query, whatever the size of the table.

### Q6. What does this print?

It uses the school data from above: 10 courses with 4 lessons each.

```python
with Session(engine) as session:
    stmt = select(Course).join(Course.lessons)
    print(len(session.scalars(stmt).all()))           # -> 40
    print(len(session.scalars(stmt).unique().all()))  # -> 10
```

It prints 40 and then 10. A join returns one row per pair, so each course appears four times. The identity map makes these four the **same** object, but the list still contains it four times.

`unique()` removes the repeats in Python. It works, but all 40 rows were sent, and with a `limit(20)` I would get 5 courses and not 20. So for filtering I prefer `Course.lessons.any(...)`, which is an `EXISTS` and never creates duplicates.

SQLAlchemy doesn't remove duplicates by itself here, because it is my join and I may want them.

### Q7. How do you model many-to-many?

There is always a third table with two foreign keys. In SQLAlchemy I have two ways to map it.

If the link is only a link, like articles and tags, I use `secondary=` with a plain `Table`. Then `article.tags` is a list, and the ORM adds and removes the link rows for me.

If the link has its own data, like a grade, a role or a join date, it is a real thing in the business. I make it a model, such as `Enrolment`, with a relationship to both sides. The code is a bit longer: `course.enrolments[0].student`. An association proxy can give me a shortcut like `course.students`.

In both cases I make the pair of ids the primary key, so the same link can't exist twice. And I add an index that starts with the second column, for queries from the other side.

If I am not sure, I choose the model, because links usually get data later.

### Q8. Does LIMIT work correctly together with joinedload on a collection?

In SQLAlchemy, yes, and it is interesting why. A simple `LIMIT 20` on the joined rows would count lesson rows and not courses. SQLAlchemy knows this. It puts my query with the limit into a subquery and joins the lessons outside. So I get 20 courses with all their lessons.

The price is a more complicated statement. With `selectinload` the first query is simple with a limit, and the second one loads the lessons of these 20 courses. I use this for pages.

The problem comes back if I write the `join()` myself. Then the limit counts joined rows, and pages have fewer items than expected. For a filter on a related table I use `any()`, so that the outer query has one row per course.

### Q9. What does lazy="raise" do, and would you use it?

It makes a lazy load an error. If the relationship was not loaded in the query, reading it raises an exception and no hidden query runs.

I like it for API code. A forgotten loader option fails in the first test, with a message that names the relationship. Without it, the page gets slowly worse and someone finds it months later. In async code lazy loading fails anyway, but the message of `raise` is much clearer than `MissingGreenlet`.

The cost is comfort. Scripts, the shell and admin tools must also say what they load.

In a new project I set it on the models from the start. In an old project I can't do this at once, because hundreds of places depend on lazy loading. There I add `raiseload("*")` to the hot queries first, and go model by model.

### Q10. What is a MissingGreenlet error?

It means that SQLAlchemy tried to do database work at a place where it can't wait for it. With an async driver, each query needs an `await`. But a lazy load happens inside a normal attribute read, and Python has no way to await there.

The typical causes are a relationship that wasn't loaded, an attribute that expired after a commit, or a value which the server generated during an update.

My fixes follow the causes: load relationships with `selectinload` or `joinedload` in the query, set `expire_on_commit=False`, and use `eager_defaults` for columns such as `updated_at`.

For one single object, `await obj.awaitable_attrs.songs` is an explicit lazy load. I also check where the traceback points. Very often it is the response model that touched the attribute, after my own code was finished.

### Q11. How do you show the number of students for each course without loading them?

I let Postgres count. I write a subquery that counts the enrolments of a course, and select it next to the course:

`select(Course, count_subquery)` gives pairs of the object and the number, in one query.

If I need the number in many places, I map it on the model as a `column_property`. Then `course.student_count` is there. But then every course query calculates it, so I make it `deferred` and ask for it only where it is needed.

If the number is read very often and the tables are large, I store it: a `student_count` column which I change in the same transaction as the enrolment. That is fast to read, but every enrolment of a popular course now locks the same row. I also need a job that checks and corrects the number.

I start with the subquery and move on only with a measurement.

### Q12. A list endpoint went from 80 ms to 2 seconds after a small release. Nobody changed a query. What do you check?

I compare the traces of one request before and after. If the number of database calls went from 3 to 150, it is N+1.

Then I look at the release for a change in the **output**. The usual story: a mobile developer asked for one more field, and someone added `category_name` to the response model with a property that reads `product.category.name`. No query changed, but serialisation now loads a category per product.

I fix it with one loader option and deploy.

If the count didn't change, I look at the size of the result: maybe a new `joinedload` on a second collection multiplies the rows. After that I check the query plan and the data growth.

To prevent it, I add a query count test for the list endpoints, and I alert on database calls per request, not only on latency.

> [!SENIOR]
> Make the general point: with an ORM, the response schema is part of the performance design. A code review of a new nested field should always ask "who loads this?"

### Q13. How would you set loading rules for a team of ten developers?

I want the safe way to be the easy way, so I use rules that a machine can check.

Relationships are `lazy="raise"` by default. Each use case has a query function with a clear name, such as `get_course_detail`, which holds its loader options. Endpoints don't write their own options. So for each screen there is one place to look.

A test fixture counts queries, and each list endpoint has a test with a limit. When someone goes over it, CI fails and the person has to think.

In the traces, everybody can see the number of queries per request. I have found that this teaches more than a document.

And I keep an exit. For reports and exports we select columns, not objects, or use a hand-made query. Not every read must go through the ORM's objects. The rule is about hidden queries, not about style.

> [!SENIOR]
> Add how you bring in such a rule: start with the ten slowest endpoints, show the numbers before and after, and then turn on `raise` for new models only. A rule with proof is accepted much faster.

## Problem solving

### Problem 1: The course list in one constant number of queries

Build the data for a list screen. Each item needs the title, the teacher's name, the number of students and the total minutes of all lessons. There can be thousands of courses, and the screen shows 3 at a time, by title. Prove that the number of queries doesn't depend on the number of courses.

#### Solution

The screen needs two **numbers**, not the students or lessons themselves. So don't load these collections at all. Count and add in the database:

```python
from sqlalchemy import func

students_count = (
    select(func.count())
    .where(Enrolment.course_id == Course.id)
    .scalar_subquery()
)
minutes_sum = (
    select(func.coalesce(func.sum(Lesson.minutes), 0))
    .where(Lesson.course_id == Course.id)
    .scalar_subquery()
)


def course_page(session: Session, size: int):
    stmt = (
        select(Course, students_count, minutes_sum)
        .options(joinedload(Course.teacher), raiseload("*"))
        .order_by(Course.title, Course.id)
        .limit(size)
    )
    return session.execute(stmt).all()
```

A common mistake is to join both tables and use `count` and `sum` with one `group_by`. The joins multiply the rows, and both numbers are wrong. Two separate subqueries avoid this.

Now show it, and compare two page sizes:

```python
with Session(engine) as session:
    for course, students, minutes in course_page(session, 3):
        print(course.title, course.teacher.name, students, minutes)

for size in (1, 10):
    with count_queries(f"page of {size}"), Session(engine) as session:
        [c.teacher.name for c, *_ in course_page(session, size)]
```

```text
C0 T0 6 120
C1 T1 6 124
C2 T2 6 128
page of 1: 1 queries, 1 rows
page of 10: 1 queries, 10 rows
```

One query for both sizes. The subqueries run once per course **on the page**, and the indexes on `course_id` make each one cheap. In a real test I would write `assert` in place of `print`.

If the client also wants to **sort** by the number of students, the count must be calculated for all courses before the limit. That is the moment to think about a stored counter.

## Recap

- Lazy loading is the default: the query runs when you read the attribute.
- N+1 means one query for the list and one more for each item. Find it by counting queries.
- `selectinload` for collections, `joinedload` for single objects.
- Two joined collections multiply rows. Two selectin loads don't.
- `join()` changes which rows you get. `joinedload()` only changes how objects are filled.
- Use `any()` to filter parents by children, so that there are no duplicates.
- Choose loading in the query. On the model, `lazy="raise"` is a good default.
- Async sessions can't load lazily: load everything before you read it.
- A link with its own data becomes an association object.
- Count and add in the database, not with `len()` on a loaded list.
