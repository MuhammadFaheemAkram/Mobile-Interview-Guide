---
title: Django, DRF and Flask Compared
summary: "What Django, Django REST Framework and Flask give you compared with FastAPI, how the Django ORM differs from SQLAlchemy, and how to choose or migrate."
level: core
tags: [django, drf, flask, fastapi, orm, architecture]
checked: 2026-12-23
---

## Overview

Python has three large web frameworks. They answer one question differently: **how much should the framework decide for you?**

| Framework | In one line |
| --- | --- |
| **Django** | Everything for a database website: ORM, migrations, admin, users, forms |
| **DRF** (Django REST Framework) | An add-on that makes JSON APIs from Django models |
| **Flask** | A small core: routes and requests. You choose the rest |
| **FastAPI** | Typed APIs: validation, docs and async. You choose the database layer |

Interviewers ask because many Python jobs have a Django or Flask codebase, even when the new services use FastAPI. You don't need years of Django. You need to know its ideas, its ORM and the usual traps, and to compare without being a fan of one side.

> [!NOTE]
> **Coming from Swift, Kotlin or Dart:** Django is like building with everything the platform vendor ships: one way to do storage, navigation and settings. Flask is a small router package plus libraries you pick yourself. FastAPI is also small, but it uses your types to do the work, a bit like `Codable` with validation on every route.

## How they work

### The path of a request in Django

```mermaid
flowchart TD
  A["Server: Gunicorn or Uvicorn"] --> B["Middleware: security, session, login"]
  B --> C["URLconf: which view?"]
  C --> D["View: your function or class"]
  D --> E["ORM: models and queries"]
  D --> F["Template or JSON response"]
```

The words differ from other frameworks:

- A **project** is the whole site with its settings. An **app** is one part of it, such as `orders`, with its own models, views and migrations.
- A **view** is the request handler. In FastAPI you call it a path operation.
- A **template** is the HTML file. Django calls the whole pattern MTV: model, template, view.
- The **settings** are one Python module, used by every part of Django.

### What DRF adds

Plain Django can return JSON, but you would validate and convert by hand. DRF gives you:

- **Serializers**: check input and turn models into JSON. They have the role of Pydantic models.
- **ViewSets and routers**: list, create, read, update and delete for one model in a few lines.
- **Authentication, permissions, throttling, filtering and pagination** as classes you switch on.
- A **browsable API**: web pages where you can try each endpoint.

### How Flask works

Flask gives you routing, the request object, templates (Jinja) and a test client. For a database, login or validation you add an **extension** or a normal library.

Its special idea is the **context local**. You import `request` once and use it anywhere, and it always means "the current request". It looks like a global variable, but each request has its own value, stored in a context variable. This is short to write. It also hides an input of your function, so tests need a request context.

Larger Flask apps use **blueprints** (groups of routes, like `APIRouter`) and an **application factory**, a `create_app()` function that builds the app.

### Django ORM and SQLAlchemy

This is the difference that matters most for you. They follow two different patterns:

- **Active Record** (Django): the object saves itself, `book.save()`. The model knows about the database.
- **Data Mapper with a unit of work** (SQLAlchemy): the session tracks many objects and writes all changes together at the flush.

| | Django ORM | SQLAlchemy ORM |
| --- | --- | --- |
| Save | `book.save()` sends SQL now | `session.add()`, SQL at flush |
| Transaction | Each query commits by itself, or use `atomic()` | Always in one, until `commit()` |
| Same row twice | Two separate objects | One object (identity map) |
| Joins | Written as `author__name` | Written as `join()` |
| Complex SQL | Possible, sometimes awkward | Its strong side |

A Django query is a **QuerySet**. It is lazy: you can chain `filter()` and `order_by()`, and nothing goes to the database until you loop over it, call `len()` or slice one item.

### Loading related objects

Both ORMs have the N+1 problem: one query for the list, then one more for each item. The tools have different names:

| Need | Django | SQLAlchemy |
| --- | --- | --- |
| One related object, with a join | `select_related("author")` | `joinedload(Book.author)` |
| Many related objects, second query | `prefetch_related("books")` | `selectinload(Author.books)` |
| Error on a hidden load | `fetch_mode(FETCH_RAISE)` | `raiseload("*")` |

Django 6.1 added **fetch modes**. `FETCH_PEERS` loads a missing relation for all objects of the same query at once, so most forgotten `select_related` calls cost one extra query, not N.

### Migrations

Django has migrations built in: `makemigrations` writes the files, `migrate` runs them. It compares your models with the **earlier migration files**. Alembic compares your models with the **real database**.

Django also asks "did you rename this field?", while Alembic sees one dropped and one new column. The safety rules for big tables are the same in both, and the Migrations with Alembic topic explains them.

### Async support

| | Async today |
| --- | --- |
| FastAPI | Built on ASGI. `async def` is the normal case |
| Django | Async views under ASGI. ORM methods such as `aget()` and `async for` exist, but the database work runs in a thread, and `atomic()` is still sync only |
| DRF | Sync views only |
| Flask | `async def` views work, but each request still holds a worker |

So for thousands of open connections (chat, streaming), FastAPI is the simple choice. For normal pages and CRUD, sync Django with enough workers is fine.

### A decision table

| Situation | I would pick |
| --- | --- |
| Internal tool, content site, back office | Django: the admin alone saves weeks |
| CRUD API and an admin, team knows Django | Django with DRF |
| New API for a mobile app or for ML models | FastAPI |
| Streaming, WebSockets, many slow calls to others | FastAPI |
| Very small service or an existing Flask team | Flask |

The team's experience often matters more than the framework.

## Code examples

### A Django model, without a project

Normally `django-admin startproject` creates the files. To show the ORM in one script, we configure Django by hand:

```python
import django
from django.conf import settings
from django.db import connection, models

settings.configure(
    DATABASES={"default": {"ENGINE": "django.db.backends.sqlite3", "NAME": "shop.db"}},
    INSTALLED_APPS=["rest_framework"],
    REST_FRAMEWORK={"DEFAULT_AUTHENTICATION_CLASSES": [], "UNAUTHENTICATED_USER": None},
    ROOT_URLCONF=__name__,
    ALLOWED_HOSTS=["testserver"],
)
django.setup()


class Author(models.Model):
    name = models.CharField(max_length=100)

    class Meta:
        app_label = "shop"


class Book(models.Model):
    title = models.CharField(max_length=100)
    price = models.DecimalField(max_digits=8, decimal_places=2)
    stock = models.IntegerField(default=0)
    author = models.ForeignKey(Author, models.CASCADE, related_name="books")

    class Meta:
        app_label = "shop"
```

Every model gets an `id` and a manager called `objects`, the start of every query. Now the tables and some data. In a real project, `migrate` creates the tables:

```python
with connection.schema_editor() as editor:
    editor.create_model(Author)
    editor.create_model(Book)

for name in ("Ada", "Linus", "Grace"):
    author = Author.objects.create(name=name)
    for n in (1, 2):
        author.books.create(title=f"{name} {n}", price="9.90", stock=5)

cheap = Book.objects.filter(author__name="Ada", price__lt=20).order_by("title")
print([book.title for book in cheap])  # -> ['Ada 1', 'Ada 2']
```

`author__name` means "follow the relation, then compare the name". The ORM writes the join. `price__lt` means "less than".

### N+1 in Django, counted

A small helper counts the queries of each version:

```python
from django.db.models import FETCH_PEERS
from django.test.utils import CaptureQueriesContext


def count(label: str, work) -> None:
    with CaptureQueriesContext(connection) as queries:
        work()
    print(f"{label:<24}{len(queries)}")


books, authors = Book.objects, Author.objects
count("books, plain", lambda: [b.author.name for b in books.all()])
count("select_related", lambda: [b.author.name for b in books.select_related("author")])
count("FETCH_PEERS", lambda: [b.author.name for b in books.fetch_mode(FETCH_PEERS)])
count("authors, plain", lambda: [len(a.books.all()) for a in authors.all()])
count(
    "prefetch_related",
    lambda: [len(a.books.all()) for a in authors.prefetch_related("books")],
)
```

```text
books, plain            7
select_related          1
FETCH_PEERS             2
authors, plain          4
prefetch_related        2
```

Six books cost seven queries in the plain version. `FETCH_PEERS` helps with a forgotten foreign key. It does not help when you go from an author to the many books, so `prefetch_related` is still your job.

### A lost update, and F()

`save()` writes **all** columns with the values that this object has in memory:

```python
from django.db.models import F

first, second = Book.objects.get(id=1), Book.objects.get(id=1)
first.stock -= 1
first.save()
second.stock -= 1
second.save()
print(Book.objects.get(id=1).stock)  # -> 4

Book.objects.filter(id=1, stock__gt=0).update(stock=F("stock") - 1)
print(Book.objects.get(id=1).stock)  # -> 3
```

Two sales took only one book from the stock, because both objects had read 5. `F("stock")` means "the column's value at this moment in the database", so the calculation happens inside the `UPDATE`.

SQLAlchemy has the same trap, and the same cure: `update(Book).values(stock=Book.stock - 1)`.

### A full CRUD API with DRF

A serializer, a viewset and a router give six endpoints:

```python
from rest_framework import routers, serializers, viewsets
from rest_framework.test import APIClient


class BookSerializer(serializers.ModelSerializer):
    class Meta:
        model = Book
        fields = ["id", "title", "price", "author"]


class BookViewSet(viewsets.ModelViewSet):
    queryset = Book.objects.order_by("id")
    serializer_class = BookSerializer


router = routers.DefaultRouter()
router.register("books", BookViewSet)
urlpatterns = router.urls

client = APIClient()
new = {"title": "Dune", "price": "12.50", "author": 1}
created = client.post("/books/", new, format="json")
print(created.status_code, created.json())
bad = client.post("/books/", {"title": "", "author": 99}, format="json")
print(bad.status_code, list(bad.json()))
print(client.patch("/books/7/", {"price": "8.00"}, format="json").json()["price"])
```

```text
201 {'id': 7, 'title': 'Dune', 'price': '12.50', 'author': 1}
400 ['title', 'price', 'author']
8.00
```

The serializer read the rules from the model: maximum length, required fields, and that author 99 does not exist. That last check is a database query, which Pydantic never does.

In a real API you add permissions, and you limit the rows to the current user:

```python
class OrderViewSet(viewsets.ModelViewSet):
    serializer_class = OrderSerializer
    permission_classes = [permissions.IsAuthenticated]

    def get_queryset(self):
        mine = Order.objects.filter(owner=self.request.user)
        return mine.select_related("shop").order_by("-id")

    def perform_create(self, serializer):
        serializer.save(owner=self.request.user)
```

Because `get_queryset` filters by owner, someone else's order gives a `404` on every action.

### The same idea in Flask

```python
from flask import Blueprint, Flask, jsonify, request

books = Blueprint("books", __name__, url_prefix="/books")
STORE = {1: {"id": 1, "title": "Dune"}}


@books.get("/<int:book_id>")
def read_book(book_id: int):
    if book_id not in STORE:
        return jsonify(error="not found"), 404
    return STORE[book_id]


@books.post("/")
def create_book():
    data = request.get_json()  # "request" is the current request
    if not isinstance(data.get("title"), str):  # you validate, or add a library
        return jsonify(error="title is required"), 422
    book = {"id": max(STORE) + 1, "title": data["title"]}
    STORE[book["id"]] = book
    return book, 201


def create_app() -> Flask:
    app = Flask(__name__)
    app.register_blueprint(books)
    return app


client = create_app().test_client()
print(client.get("/books/1").json["title"])                 # -> Dune
print(client.post("/books/", json={"title": 5}).status_code)  # -> 422
print(client.post("/books/", json={"title": "Emma"}).json["id"])  # -> 2
```

There is no schema, no automatic documentation and no type conversion of the body. You can add all of it, and then you maintain that choice.

### Calling the Django ORM from async code

```python
import asyncio

from django.core.exceptions import SynchronousOnlyOperation


async def main() -> None:
    try:
        len(Book.objects.all())
    except SynchronousOnlyOperation:
        print("sync query in async code: refused")
    print((await Book.objects.aget(id=7)).title)
    print([a.name async for a in Author.objects.order_by("name")])


asyncio.run(main())
```

```text
sync query in async code: refused
Dune
['Ada', 'Grace', 'Linus']
```

Django refuses the blocking call. That is kinder than what most sync libraries do, which is to block the event loop and say nothing.

## Pitfalls and interview traps

> [!TRAP]
> **Filtering after a prefetch.** `author.books.filter(stock__gt=0)` sends a new query for each author, even after `prefetch_related("books")`. The prefetched list is used only by `.all()`. Put the filter inside: `Prefetch("books", queryset=Book.objects.filter(stock__gt=0))`.

> [!TRAP]
> **Bulk operations skip your code.** `queryset.update()` and `bulk_create()` don't call `save()` and don't send the save signals. Logic that lives there silently doesn't run, and `auto_now` fields don't change on `update()`.

> [!TRAP]
> **Starting a background job inside a transaction.** The worker can start before the commit and not find the row. Use `transaction.on_commit(lambda: send_receipt.delay(order.id))`.

> [!TRAP]
> **`fields = "__all__"` in a serializer.** The next column someone adds to the model, such as `is_staff` or an internal note, goes to every client and may even be writable. List the fields by name.

> [!TRAP]
> **Starting with the default user model.** Changing `AUTH_USER_MODEL` after the first migration is painful, because many tables point to it. Create your own user model on day one, even if it is empty.

## Interview questions

### Q1. How would you compare Django, Flask and FastAPI in one minute?

Django decides most things for you. ORM, migrations, admin, users and security defaults come together and fit together. It is the fastest way to a complete database product.

Flask is a small core with routing and requests. You pick every other part. That is pleasant for a small service. In a large one, each team ends up with its own mix.

FastAPI is also small, but it is built around type hints. From one function signature it validates input, writes the OpenAPI document and injects dependencies. It is async from the start. You bring your own database layer, usually SQLAlchemy.

I would choose by the product: Django when the admin and server pages matter, FastAPI for a typed API behind mobile apps, and Flask mostly where it already exists.

### Q2. What does Django's admin give you, and what are its limits?

It is a ready web interface for your models. With a few lines, staff can search, filter and edit data, with permissions and a history of changes. For a new product this replaces a back office that would cost weeks.

The limits: it is made for trusted staff, not for customers. It works on tables, not on tasks. "Refund this order" is a process with rules, and editing the status field by hand can break them. So I make such fields read only and add an admin **action** that calls the same service function as the API.

It can also be slow on big tables because of N+1 queries and counting. `list_select_related` and `show_full_result_count = False` help.

### Q3. When does a QuerySet hit the database?

When I need the data: looping over it, `list()`, `len()`, `bool()`, printing it, or taking one item by index. Building it with `filter`, `exclude` and `order_by` sends nothing.

A QuerySet keeps its rows after the first full loop, so a second loop is free. But each new call such as `.filter()` makes a new QuerySet with a new query.

Two habits come from this. I use `exists()` when I only need yes or no, and `count()` when I only need the number, unless I will load the rows anyway. And I use `iterator()` for very large results, so that they are not all kept in memory.

### Q4. What is the difference between select_related and prefetch_related?

`select_related` makes a SQL join and brings the related object in the same row. It works for relations to one object: a foreign key or one-to-one.

`prefetch_related` runs a second query with `WHERE author_id IN (...)` and matches the rows in Python. It is for relations to many objects, where a join would repeat the parent row for each child.

In SQLAlchemy words, they are `joinedload` and `selectinload`.

The usual mistake is to add `prefetch_related` and then call `.filter()` on the relation in the loop. That ignores the prefetched rows. I check it with a test that asserts the number of queries: Django has `assertNumQueries`.

### Q5. How does the Django ORM differ from SQLAlchemy?

Django uses Active Record. The model object saves itself, and each `save()` sends SQL immediately. By default every statement commits by itself, unless I am inside `transaction.atomic()`.

SQLAlchemy uses a session with a unit of work. I change several objects, and the session sends the needed SQL at the flush, all in one transaction. It also has an identity map, so the same row is the same object in one session.

Django is faster to learn and to write for normal cases, and other apps can build on it: admin, DRF, forms. SQLAlchemy gives more control over the SQL and keeps the domain code further from the database.

For a Django project I use Django's ORM. Mixing in SQLAlchemy means losing the admin and much of the ecosystem.

### Q6. What does this print, and how many queries does it send?

```python
books = Book.objects.filter(stock__gt=0)
if len(books) > 0:
    first = books[0]
    print(books.count(), first.title)
```

Assume that the table has six books, all in stock. It prints 6 and the title of one book, and it sends **one** query.

`len(books)` loads all rows and keeps them in the QuerySet. After that, `books[0]` takes the item from the kept list, and `books.count()` returns the length of that list, without SQL.

If I change the first line to `if books.exists()`, the QuerySet is not loaded. Then `exists()`, `books[0]` and `count()` send one query each, so three in total. For a table with a million rows, three small queries are much better than loading everything.

There is also a quiet bug: without `order_by`, "the first book" is not defined.

### Q7. What are Django signals, and would you use them?

A signal is an event inside the process, such as `post_save`. Other code can subscribe to it. It runs synchronously, in the same request and usually in the same transaction. It is not a queue.

I avoid signals for business logic. Someone reads `order.save()` and cannot see that it also sends an email and updates stock. The order of effects is unclear, tests become surprising, and `bulk_create` and `update` skip them.

I use them when I can't change the sender, for example to react to a model of a third-party app. For my own code I write a service function, `place_order()`, that does the steps in plain sight.

### Q8. Can Django be used for async work?

Partly. Under ASGI I can write `async def` views, and they are useful when a view waits for several other services. The ORM has async methods, such as `aget`, `acreate` and `async for`.

But the database drivers behind it are used in a sync way, so these calls run in a thread. Transactions with `atomic()` don't work in async code, so I put such a block in a sync function and call it with `sync_to_async`. One sync middleware also adds thread switching to each request. And DRF views are sync.

So I don't choose Django for thousands of open WebSockets. If the main product is Django, I keep it and put the streaming part into a small FastAPI service.

### Q9. How do DRF serializers compare to Pydantic models?

Both validate input and shape output. A Pydantic model knows only the data. It is typed, so the editor and the type checker understand it, and version 2 has a fast core written in Rust.

A `ModelSerializer` knows the database. It reads field rules from the model, checks that a foreign key exists, checks unique fields and can save the object. That is less code for CRUD, but it mixes validation, queries and saving in one class. Large ones become hard to test.

Performance traps differ too. A nested serializer or a `SerializerMethodField` that touches a relation gives N+1 queries, so the view must prefetch what the serializer reads.

In a large DRF project I keep serializers thin and call a service function from `perform_create`.

### Q10. How do you secure a Django or DRF API?

Django gives good defaults: the ORM uses parameters against SQL injection, templates escape HTML, forms need a CSRF token, and passwords are hashed. `manage.py check --deploy` lists missing production settings.

What stays my job: `DEBUG = False`, the secret key outside the repository, `ALLOWED_HOSTS`, and HTTPS cookie flags.

In DRF I set `IsAuthenticated` as the default permission, because without a setting the default is open to everyone. Then I filter `get_queryset` by the current user. An `IsAuthenticated` check alone lets user A read user B's order by changing the id. That is the most common hole in real APIs.

I also list serializer fields by name, and mark fields like `owner` as read only.

### Q11. A company asks you to choose the framework for a new product with a mobile app and a back office. How do you decide?

I ask three things: what the team knows, how much back office there is, and what kind of traffic we expect.

If staff need many screens to manage data, I lean to Django with an API on top. The admin, users, permissions and migrations are there on day one. If the product is mainly an API, with streaming, calls to other services and few staff screens, I lean to FastAPI with SQLAlchemy.

I don't decide by benchmark charts. In a CRUD endpoint most of the time goes to the database, so framework speed rarely changes the bill.

A mix is possible, such as Django for the admin and FastAPI for the public API on one database. But then two ORMs describe the same tables. I would accept it only if one side clearly owns the migrations.

> [!SENIOR]
> Name what is hard to undo. Routes and handlers are easy to rewrite. The data model, the user table and the migration history stay for ten years. So choose the owner of the schema with more care than the web framework.

### Q12. How would you move a Django and DRF API to FastAPI without stopping?

First I would ask why. If the reason is "it is slow", I profile first. It is usually N+1 queries or a missing index, and those move with us.

If the reason is real, such as streaming or a separate team, I do it step by step, the **strangler fig** pattern. Nginx or the gateway sends one path at a time to the new service. The old one keeps the rest.

Before moving an endpoint, I record its real behaviour as contract tests: status codes, field names, error format, date formats. Old apps depend on all of it, even on the mistakes. Then I run both and compare answers for read requests.

Two things need a plan. Login: the new service must accept the same sessions or tokens. Schema: Django stays the only owner of migrations until the end. The new service only maps the tables it uses.

> [!SENIOR]
> Give an exit rule. If after a few months only a third is moved and nobody has time, the company pays for two systems. Agree at the start which endpoints move, by when, and what makes us stop.

### Q13. How do you keep a five-year-old Django project healthy?

I keep the framework current in small steps. I run the tests with deprecation warnings turned on and fix them before the next upgrade. Skipping several versions turns a day of work into a project. The naming is also changing: after 6.2 comes Django 2028, and then one release per year.

In the code, the typical problem is huge models and views. I move business rules into service functions, one use case at a time, and let views, admin actions and jobs call them.

Then there are borders between apps. In old projects every app imports every other. I pick the direction that should be allowed and check it in CI.

For the database, I squash old migrations when a fresh test database takes minutes, and I watch slow queries. I do this next to normal feature work, not as a separate rewrite.

## Problem solving

### Problem 1: A slow DRF list

`GET /orders/` returns 50 orders and takes 2 seconds. Each order shows the shop name, the number of items and the names of the items. Here is the code. Find the problems and fix them.

```python
class OrderSerializer(serializers.ModelSerializer):
    shop_name = serializers.CharField(source="shop.name")
    item_count = serializers.SerializerMethodField()
    items = ItemSerializer(many=True)

    class Meta:
        model = Order
        fields = "__all__"

    def get_item_count(self, order):
        return order.items.count()


class OrderViewSet(viewsets.ModelViewSet):
    queryset = Order.objects.all()
    serializer_class = OrderSerializer
```

#### Solution

Count the queries for 50 orders: 1 for the list, 50 for `shop`, 50 for `items`, and 50 for `count()`. That is 151.

Load what the serializer reads, and count without a query:

```python
class OrderViewSet(viewsets.ReadOnlyModelViewSet):
    serializer_class = OrderSerializer
    pagination_class = OrderCursorPagination  # a CursorPagination subclass

    def get_queryset(self):
        mine = Order.objects.filter(owner=self.request.user)
        return mine.select_related("shop").prefetch_related("items")


# in the serializer
def get_item_count(self, order):
    return len(order.items.all())  # uses the prefetched list
```

Now there are 2 queries for any page size: orders joined with shops, and items.

If the screen needs only the number and not the items, drop the prefetch and let the database count: `Order.objects.annotate(item_count=Count("items"))`.

There were three more bugs in the old code:

- It returned **everybody's** orders. The filter by owner fixes that.
- `fields = "__all__"` sends every column. List them.
- There was no fixed order. `CursorPagination` sorts by a field you name, and that field needs an index.

To keep it fixed, add a test with `assertNumQueries(2)`. A new nested field then fails in CI and not in production.

### Problem 2: Explain this to a Django team

A Django team moves to FastAPI and SQLAlchemy. They write this and say "the ORM is broken, nothing is saved". What do you tell them?

```python
@app.post("/books/{book_id}/sell")
def sell(book_id: int, session: SessionDep):
    book = session.get(Book, book_id)
    book.stock -= 1
    return {"stock": book.stock}
```

#### Solution

In Django, they would call `book.save()` and it would be committed at once. In SQLAlchemy the change is only marked in the session. Nobody calls `commit()` (unless the session dependency does), so closing the session rolls it back. The response still shows the lower number, because it comes from memory.

There are three more things to fix while we are here:

- **The lost update.** Two requests read 5 and both write 4. Let the database calculate.
- **Negative stock.** Put the rule in the `WHERE` part.
- **A missing book** gives `None` and then a `500`.

```python
@app.post("/books/{book_id}/sell")
def sell(book_id: int, session: SessionDep):
    left = session.scalar(
        update(Book)
        .where(Book.id == book_id, Book.stock > 0)
        .values(stock=Book.stock - 1)
        .returning(Book.stock)
    )
    if left is None:
        raise HTTPException(409, "Unknown book or nothing in stock")
    session.commit()
    return {"stock": left}
```

A good summary for the team: "In Django you save an object. In SQLAlchemy you finish a transaction."

## Recap

- Django decides for you, Flask leaves it to you, FastAPI builds on type hints. DRF adds APIs to Django.
- Django's ORM is Active Record with a commit per statement. SQLAlchemy is a session with one transaction.
- QuerySets are lazy and keep their rows after the first full read.
- `select_related` joins one object. `prefetch_related` loads many with a second query. Filtering afterwards ignores the prefetch.
- Use `F()` or an `UPDATE` with a condition for counters. `save()` writes old values back.
- DRF: set a safe default permission, filter `get_queryset` by user, and name the fields.
- Django has async views, but its ORM work runs in threads and DRF is sync.
- Choose by team, back office needs and traffic type, not by benchmarks.
- Migrate path by path, with contract tests and one owner of the schema.
