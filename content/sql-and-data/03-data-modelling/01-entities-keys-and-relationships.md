---
title: Entities, Keys and Relationships
summary: "How to turn a talk with a product owner into tables: which questions to ask, what one row means, which key to pick, and what a wrong guess costs two years later."
level: core
tags: [sql, postgres, data-modelling, primary-key, uuid, relationships]
checked: 2026-12-30
---

## Overview

A customer puts a rain jacket in size M in the basket. She adds the same jacket in size L for her partner, and the app shows an error.

```text
insert into order_items values (110, 1, 1, 12900);
ERROR:  duplicate key value violates unique
        constraint "order_items_pkey"
DETAIL:  Key (order_id, product_id)=(110, 1)
         already exists.
```

The quick fix goes live the same day: on a conflict, add one to the quantity. The error is gone. The parcel arrives with two jackets of the same size.

The primary key `(order_id, product_id)` says: "a product appears at most once in an order". That was true when the shop sold stoves and maps. For clothes, the thing in the basket isn't the product. It's a product **in one size**, and no table knew that such a thing exists.

**Data modelling** is deciding which things get a table, what one row of each table stands for, and how rows point to each other. Code can be rewritten in a week. A wrong table collects two years of rows, and the facts it didn't store can't be brought back.

In the modelling round of an interview you get three vague sentences and thirty minutes. The interviewer watches for the questions you ask before you draw, for the key of every table, and for the moment they add "and now a customer wants to...".

The Python track's page on relational modelling shows how to write such tables as SQLAlchemy models. Here the subject is how you find them.

## How it works under the hood

Everything runs on Postgres 18, with the tables of Tarn, a small shop for outdoor gear.

### Start with sentences, not with tables

Tarn wants to rent out tents. The product owner says:

> Customers can rent a tent for a few days. They choose the dates in the app and collect it in the shop. If it comes back broken, we charge something. We have about a dozen of each.

Underline the nouns: customer, tent, days, shop, damage. A noun is only a **candidate** for a table. It becomes an **entity**, a thing with its own rows, if you need to tell one from another and store facts about it.

Then ask. These seven questions find most mistakes while they are still free:

| Ask | What the answer decides |
| --- | --- |
| Show me two of them. What makes them different? | The natural key |
| Can one have several of the other? And the other way round? | One-to-many or many-to-many |
| Can it exist without the other? | Null or not null |
| Can this change later? Do you need the old value? | Overwrite or history |
| What happens when it is cancelled or deleted? | Status, delete rule |
| Is there ever more than one? "Never", or "not yet"? | A column or a table |
| Which list or number do you want to see in the end? | Whether the model is complete |

The answer to the first one changes the design. "Two tents of the same model? They have a number on the bag. We need to know which one came back broken."

So "tent" is two things: a **product** that has a name and a price, and a **physical item** that has a serial number and a hole in it.

### Say what one row means

Write one sentence per table, before any column. If the sentence needs an "or" or an "and also", it is two tables.

- `products`: one thing we list in the shop.
- `rental_items`: one physical object, with a number on the bag.
- `rentals`: one booking by one customer.
- `rental_lines`: one physical object, in one booking, for one span of days.

```mermaid
flowchart TD
  C["customers"] -->|makes| R["rentals"]
  R -->|contains| L["rental_lines"]
  I["rental_items"] -->|is lent in| L
  P["products"] -->|exists as| I
```

Mixing up the kind and the copy is a mistake that nearly every such interview has room for. A library has a book and four copies of it. An airline has flight 212 and the flight 212 of 3 March. A clinic has "blood test" and the blood test of one patient. A shop has a jacket and the jacket in size L.

There can also be a level in between. Tarn's jackets need `product_variants`: size L in red is a kind too, but it's the kind you sell, count and scan.

### Natural keys and surrogate keys

A **key** is a set of columns that identifies one row. Two sorts exist:

- A **natural key** comes from the real world: an email, a serial number, a country code.
- A **surrogate key** is a number or UUID that your system makes up.

The usual design has both. The surrogate is the primary key that other tables point to, because it never changes. The natural key gets a `unique` constraint, because it is what makes two rows different for people.

Leaving the second half out is the expensive mistake. An id column doesn't stop duplicates. It only gives each duplicate its own number:

```text
 id |    name     |     vat_no
----+-------------+----------------
  1 | Nordfell AB | SE556000000001
  2 | Nordfell AB | SE556000000001
```

Half of the purchase orders now point to 1 and half to 2. Two years later, merging them means changing every table that holds a supplier id.

Before you call something a natural key, try to break it. Does everybody have one? Can it change? Is it ever reused or typed wrong? Emails change, phone numbers get a new owner, and an official number is missing for foreigners. Codes from a fixed standard, such as ISO country codes, are the rare natural keys that work well as a primary key.

### bigint, UUIDv4, UUIDv7

The Python track measures the three. The short version: a random UUIDv4 lands anywhere in the index, while `bigint` and UUIDv7 are added near its end. Postgres 18 has `uuidv7()` built in.

What a v7 id tells the world is easy to forget:

```sql
select
  uuid_extract_timestamp(
    '01a2c7f8-6cd8-7745-a7c0-51edfd835fdb'
  ) as made_at;
```

```text
          made_at
----------------------------
 2026-12-30 17:21:16.504+00
```

Anyone who holds the id can read when the row was made. For an order that rarely matters. For a patient record or an anonymous report it might. A `bigint` in a URL has another leak: order 48,210 on Monday and 48,900 on Friday tell a competitor how much you sell.

A calm default: `bigint` or UUIDv7 inside, and a separate random id for things that strangers see in a link. In every case, the server checks who may read the row.

> [!TIP]
> For numbers, write `bigint generated always as identity`. With `always`, an insert that brings its own id fails at once. With `by default` or the old `serial`, it is accepted, the counter doesn't notice, and a later normal insert hits that number and fails.

### Relationships, and the facts that live on them

The foreign key goes on the "many" side. For many-to-many, a third table holds one row per pair. Those shapes are on the Python page; here are the questions that decide details:

- **Must the link exist?** `not null` says yes. A nullable foreign key says "an order may have no customer", so be sure that you mean it.
- **Can the same pair appear twice?** If not, the pair is the primary key. If a customer can rent the same tent in June and in August, the pair alone is not a key.
- **Does the link have facts of its own?** Days, price, condition on return. Then it is an entity with a real name (`rental_lines`, `enrolments`), not `customers_items_link`.
- **From which side do you search?** The primary key `(rental_id, item_id)` serves "what is in this rental". "Where has this tent been?" needs a second index that starts with `item_id`.

For one-to-one, use the parent's id as the child's primary key. `loyalty_cards (customer_id bigint primary key references customers (id))` can't hold two cards for one customer, and it needs no extra column.

### What a wrong guess costs later

| Decision in week one | Two years later |
| --- | --- |
| Kind and copy in one table | Nobody can say which tent was broken, for any past rental |
| `phone1`, `phone2` as columns | Every search asks two columns; the third phone goes into the notes |
| Email as primary key | One changed address touches every table that stores it |
| Only a surrogate key | Duplicates, and a merge project |
| "One address per customer" | Old orders show the new address |
| Id in a text column, no foreign key | Orphans, found by the first person who joins |

The rows of this table differ in one way: some can be repaired with a long migration, and some can't, because the fact was never written down. Spend your questions on the second sort.

## In practice

### The rental tables

```sql
create table rental_items (
  id bigint generated always as identity primary key,
  product_id bigint not null references products (id),
  serial_no text not null unique,
  bought_on date not null,
  retired_on date
);
create table rentals (
  id bigint generated always as identity primary key,
  customer_id bigint not null references customers (id),
  booked_at timestamptz not null default now()
);
create table rental_lines (
  rental_id bigint not null
    references rentals (id) on delete cascade,
  item_id bigint not null references rental_items (id),
  from_day date not null,
  to_day date not null,
  returned_on date,
  condition_note text,
  day_price_cents int not null check (day_price_cents >= 0),
  primary key (rental_id, item_id),
  check (to_day >= from_day)
);
create index on rentals (customer_id);
create index on rental_lines (item_id);
```

Small choices carry the answers from the talk. `retired_on` and not a delete, since a broken tent still belongs to old rentals. The day price is stored on the line, because next year's price must not change this year's rental. Lines are deleted with their rental. A tent that was ever rented can't be deleted at all: the default of a foreign key, refuse, is what you want there.

### Ask the model your questions

A model is finished when it answers the lists from the last question of the talk. Write those queries before anyone builds a screen. With four items and two rentals filled in, "which tents can I rent from 10 to 14 June?" is:

```sql
select i.serial_no
from rental_items i
where i.product_id = 3
  and i.retired_on is null
  and not exists (
    select 1
    from rental_lines l
    where l.item_id = i.id
      and l.from_day <= date '2026-06-14'
      and l.to_day >= date '2026-06-10'
  )
order by i.serial_no;
```

```text
 serial_no
-----------
 T2-001
```

T2-002 is out from 6 to 12 June, and T2-003 is retired. Two spans overlap when each starts before the other ends: that is the pair of conditions inside. One gap to raise with the owner: a tent that is late counts as free after its planned last day. "Which tents are late?" works too:

```sql
select c.email, i.serial_no, l.to_day
from rental_lines l
join rentals r on r.id = l.rental_id
join customers c on c.id = r.customer_id
join rental_items i on i.id = l.item_id
where l.returned_on is null
  and l.to_day < date '2026-06-15';
```

```text
       email       | serial_no |   to_day
-------------------+-----------+------------
 deniz@example.com | T2-002    | 2026-06-12
```

"How much did we charge for damage?" doesn't work. There is no place for it, so the model isn't finished.

One rule is still missing too: nothing stops two people from booking T2-001 for the same days. The query shows a free tent to both. The page on constraints closes that hole inside the database.

### The jacket, repaired

```sql
create table product_variants (
  id bigint generated always as identity primary key,
  product_id bigint not null references products (id),
  sku text not null unique,
  size text not null,
  colour text not null,
  price_cents int not null check (price_cents >= 0),
  unique (product_id, size, colour)
);
```

A **SKU** (stock keeping unit) is the code of one sellable variant, the one behind the barcode. Order lines now point to `variant_id`. A stove gets one variant called "one size", so that every line works the same way.

Old lines are the hard part. A migration can give each old product a default variant, but it can't find out which size was in last year's parcels.

## Pitfalls and interview traps

> [!TRAP]
> **Drawing after ten seconds.** The candidate hears "library" and draws `books` and `members`. The interviewer asks where the second copy of the same book is. Ask "show me two of them, what makes them different?" first, and say what one row means for every box you draw.

> [!TRAP]
> **"It has an id, so it has a key."** A surrogate id makes the row easy to point to. It says nothing about duplicates. For every table, name the columns that would make two rows the same thing in the real world, and put a unique constraint on them.

> [!TRAP]
> **Solving an error by changing what a row means.** `on conflict do update set quantity = quantity + 1` was correct SQL and a wrong answer. When a key gets in the way, first ask whether it describes the business. The error was right, and the fix silenced it.

> [!TRAP]
> **A "never" from the product owner.** "A customer never has two companies" often means "none has asked". Ask how sure it is, and what a second one would look like. Making a table for it now is cheap; making everything flexible is not.

> [!SENIOR]
> Say which mistakes can be repaired. "If I'm wrong about one address per customer, that's a migration. If we don't record which tent went out, no migration will ever tell us. So I'd settle that second one today." Sorting decisions by how they can be undone is what the interviewer hopes to hear.

## Interview questions

### Q1. How do you get from a talk with a product owner to a set of tables?

I collect the nouns, and for each I ask for two examples and what makes them different. That gives me the entities and their natural keys. Then I ask in both directions how many of one belong to the other, whether each can exist alone, what can change, and what happens on a cancel.

For every table I write one sentence: "one row is one physical tent". If I can't write that sentence, the table isn't clear yet.

Then I check the model from the other end. I take the lists and numbers that people want, and write the queries. A question with no query means a missing fact.

Only after that do I pick types and indexes. I also note the assumptions, such as "one address per order", and send them back in plain words, because the product owner can check a sentence but not a diagram.

### Q2. What is the difference between a natural key and a surrogate key, and which do you choose?

A natural key is real data that identifies the thing: an email, a serial number, a VAT number. A surrogate key is a value that my system creates, a number or a UUID, with no meaning.

I normally use both. The surrogate is the primary key, since other tables copy it and it never has to change. The natural key gets a unique constraint, because the surrogate doesn't stop duplicates.

An exception is a small table of standard codes, such as countries or currencies. There `'PT'` as the primary key makes every table that uses it readable without a join. A pure link table is another: the two foreign keys together are its key.

If somebody proposes a natural primary key, I ask whether everyone has one, whether it can change, and whether it is ever reused.

### Q3. A table has an id column as its primary key, and it still fills up with duplicates. Why?

Because the id is made up for every insert. Two inserts of the same supplier get 1 and 2, and both rows are unique as far as the database knows.

What is missing is a unique constraint on the columns that identify the thing for people, here the VAT number. A check in the application isn't enough: two requests can both look, find nothing, and both insert.

To repair it, I first find the groups with more than one row and choose the one to keep. Then I point the foreign keys of all other tables to it, delete the rest, and add the constraint, all in one transaction if the size allows it. Before that I'd stop the source of new duplicates, or the constraint will fail while I am cleaning.

### Q4. How do you model a library that owns several copies of the same book?

With two levels. `books` holds one row per title or edition: ISBN, title, author. `copies` holds one row per physical book on the shelf, with a barcode, the branch and its condition. A loan points to the copy, because one person takes home one physical object.

`loans` has the copy, the member, the day it left, the day it is due, and the day it came back, which is null while it is out. A partial unique index on `copy_id` where `returned_on is null` makes sure that a copy isn't lent twice at once.

A reservation is different: people reserve a title, not a copy. So `reservations` points to `books`.

The pattern is a kind and its copies. It returns as product and serial number, flight number and departure, or course and lesson.

### Q5. What is wrong with this design for a small library?

```sql
create table loans (
  book_title text,
  member_email text,
  loaned_on date,
  returned boolean
);
```

There is no key, so the same loan can be stored twice, and nothing tells the two rows apart.

The book is a title. With two copies on the shelf, nobody knows which one is out, and a typing error creates a new book. It needs a `copy_id` with a foreign key. The member is an email, which changes; it should be a `member_id`.

`returned` is a boolean, so we lose **when** the book came back. A nullable `returned_on` holds both facts: null means still out. There is also no due date, so we can't list late books.

Every column accepts null. A loan without a book or a member makes no sense, so those should be `not null`.

### Q6. bigint, UUIDv4 or UUIDv7: how do you decide?

I look at who creates the id, how big the table gets, and who sees it.

`bigint` is 8 bytes and quick to read in a log. The database has to hand it out, and in a public URL it shows how many rows you have.

A UUID can be made on the phone, before there is a network. Version 4 is random, so inserts land all over the primary key index and it grows larger. Version 7 begins with the time in milliseconds, so new rows go near the end. It costs 16 bytes, in every foreign key as well, and anyone can read the creation time out of it.

For a new service I'd take v7 if clients create rows offline or several systems share the ids, and `bigint` for the rest. If a link is public and the time is sensitive, I add a random id for that link.

### Q7. How do you model a many-to-many relationship, and what do people forget?

With a third table that has one row per pair and two foreign keys. If a pair can appear once, the two columns together are the primary key.

Three things are often forgotten. First, the index for the other direction. A primary key on `(order_id, product_id)` doesn't help much with "all orders with this product", so I add an index that starts with `product_id`.

Second, the facts of the link itself: quantity, price at the time, role, joined date. Then the link is a real entity and deserves a proper name.

Third, whether the pair really is unique. A member can belong to a club from 2019 to 2021 and again since 2024. With the pair as the key, the second membership is refused, or somebody overwrites the first one to get it in. There I'd add the start date to the key, and prevent overlapping periods.

### Q8. When is one-to-one right, and how do you build it?

My first question is whether it should be one table. If both parts always exist and are read together, I keep them together.

I split when one part is optional for most rows, when it's large and rarely read, when other people may see it, or when it is deleted on another schedule. Identity documents are a good example: few employees may read them, and they must go after a fixed time.

To build it, the child uses the parent's id as its own primary key, with a foreign key to the parent. A second row for the same customer is then impossible. A separate id plus a unique foreign key works as well, but it needs one more column and one more index.

It gives "zero or one". If the child must always exist, the application creates both rows in one transaction.

### Q9. The product owner says "a user belongs to one company, always". Do you add company_id to users?

I'd ask what happens when someone works for two of them, such as an external accountant, and what happens on a job change. The word "always" often means that nobody has met the case yet.

If it's really one, a `company_id` column is right, and simple. If two are likely within a year, I'd use a `memberships` table now: user, company, role, since when. The role belongs to the membership and not to the user, and that is a sign that the link is a thing of its own.

The cost is one more join, and the app has to know which company is active. The cost of being wrong the other way is higher: people create a second account with a second email, and later you have to merge accounts.

I'd write down the decision and the reason, so the next person knows that it was a choice.

### Q10. Which behaviour on delete do you give a foreign key?

I start with the default, which refuses the delete. It is the only one that can't lose data by surprise.

`on delete cascade` is for parts that have no meaning without the parent: the lines of a draft order, the tags of a photo. I'd never let it run from customers to orders to payments, because one delete in an admin tool would then remove accounting records.

`on delete set null` fits an optional link, such as the person a task is assigned to.

Two practical points. The foreign key column needs its own index in Postgres, or each delete of a parent scans the child table. And for business records the honest answer is often no delete at all, but a status or an end date, with a separate process for privacy requests.

### Q11. You inherit a database with no foreign keys and 300 tables. How do you find out how it fits together?

I'd look for evidence, since names can lie. Column names such as `customer_id` give candidates. Then I test each candidate with a query: how many values have no match on the other side? Zero orphans in a million rows is a strong sign if the name fits too. Small whole numbers alone prove little, because they find a match in almost any table with an id.

The code and the query statistics show which joins really run. Row counts and the newest date show which tables are alive. In old systems, many aren't.

I'd draw only the twenty tables that matter and check the picture with someone from the business.

Then I'd add constraints step by step, the most valuable first. Postgres can add a foreign key as `not valid`: it checks new rows at once and the old ones later. The orphans it finds are often the best list of past bugs that you will ever get.

> [!SENIOR]
> Add the human side: some of the missing keys are missing for a reason, such as an import that loads children before parents. Ask before you add a constraint that stops a nightly job.

### Q12. In a design review, two senior engineers disagree: one table for "party" that covers customers, suppliers and staff, or three tables. What do you say?

I'd ask which questions need all of them together. If the same company is often both customer and supplier, and we send one statement to it, then a shared table for the identity is useful, with separate tables for each role.

If the only argument is that all have a name and an email, I'd keep three tables. They have different rules, different owners and different access rights. A shared table collects nullable columns, and each query needs a filter on the type that somebody will forget.

It also matters which mistake is easier to undo. Joining three clear tables in a view is a day of work. Splitting one table with five mixed meanings, used by twelve services, is a project.

I'd propose the three tables now, with the VAT number stored in the same form in each, so that we can match them later.

## Problem solving

### Problem 1: The swimming school

A swimming school tells you: "Children take a course, Tuesdays at four for ten weeks. A teacher leads it, and sometimes another one steps in. Parents pay when they sign up. Before each lesson we tick who is there. We also need to know who may pick up the child." Design the tables, and write the query for "how often was each child present so far?"

#### Solution

First the questions. Can a child have two parents, and a parent two children? Yes, so many-to-many. Can one lesson be cancelled? Yes, for a public holiday. Does the price change? Every year. Can parents pay in two parts? Then payments get a table of their own, as in the shop.

"Course" is again two things: the course, and the lesson on one date. The substitute teacher and the attendance belong to the lesson.

```sql
create table guardians (
  child_id bigint not null references children (id),
  person_id bigint not null references people (id),
  may_collect boolean not null default true,
  primary key (child_id, person_id)
);
create table lessons (
  id bigint generated always as identity primary key,
  course_id bigint not null references courses (id),
  starts_at timestamptz not null,
  teacher_id bigint not null references people (id),
  cancelled_at timestamptz,
  unique (course_id, starts_at)
);
create table enrolments (
  course_id bigint not null references courses (id),
  child_id bigint not null references children (id),
  enrolled_at timestamptz not null default now(),
  price_cents int not null check (price_cents >= 0),
  primary key (course_id, child_id)
);
create table attendance (
  lesson_id bigint not null references lessons (id),
  child_id bigint not null references children (id),
  primary key (lesson_id, child_id)
);
```

`people`, `children` and `courses` are plain tables with an id. A row in `attendance` means "was there". Absence is a missing row, so the query starts from what should be there:

```sql
select
  c.full_name,
  count(a.child_id) as present,
  count(*) as lessons
from enrolments e
join children c on c.id = e.child_id
join lessons l on l.course_id = e.course_id
left join attendance a
  on a.lesson_id = l.id
  and a.child_id = e.child_id
where e.course_id = 1
  and l.cancelled_at is null
  and l.starts_at < now()
group by c.id, c.full_name
order by c.full_name;
```

Starting from `attendance` would hide the child who never came. A child who joined in week four gets the first three lessons counted as missed; `l.starts_at >= e.enrolled_at` in the `where` changes that. Say one weak spot aloud: nothing stops a tick for a child who isn't enrolled. That may be right (a trial lesson) or wrong, so it's a question for the school.

## Recap

- Ask for two examples and what makes them different, before you draw anything.
- One sentence per table: "one row is one...". An "or" in it means two tables.
- Look for the kind and the copy: book and copy, product and size, course and lesson.
- A surrogate primary key for pointing, a unique constraint on the natural key against duplicates.
- UUIDv7 is kind to the index and shows its creation time. A counter shows your volume.
- A link with facts of its own is an entity: give it a name, and an index for the other direction.
- Refuse on delete by default; cascade only for parts that mean nothing alone.
- Write the queries for the lists people want. A question without a query is a missing fact.
- Some mistakes cost a migration. Facts that were never stored are gone, so ask about those first.
