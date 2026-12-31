---
title: Trees, Tags and Flexible Data
summary: "Shapes that don't fit a simple table: category trees that can form a loop, comments on anything, tags, attributes that differ per product, and one database for many customers."
level: advanced
tags: [sql, postgres, data-modelling, hierarchy, jsonb, polymorphic, multi-tenancy]
checked: 2026-12-30
---

## Overview

Someone in the shop's admin tool drags the category "Tents" and drops it on "Winter tents". A slip of the hand: winter tents is a **child** of tents. The tool says "Saved". On the app's menu, both categories are gone, and so is every product in them.

```text
 id |    name    | depth
----+------------+-------
  1 | Shop       |     0
  2 |   Camping  |     1
  5 |     Stoves |     2
  6 |   Clothing |     1
```

No row was deleted, and there is no error in any log. Tents now has the parent winter tents, and winter tents has the parent tents. Nothing connects the two to the top any more. The menu starts at the top and walks down, so it never meets them.

A foreign key promises that the parent exists. It doesn't promise that the whole thing is still a tree.

This page is about the shapes that don't fit "one table, a few columns, a foreign key": trees, comments on five kinds of things, tags, attributes that differ for each product, and data of many companies in one database. For each there are several known designs.

Interviewers use them to see how you choose. "Design comments for posts, photos and videos" has no single answer, but it has questions that a good candidate asks first.

## How it works under the hood

The examples run on Postgres 18.

### Trees: four ways to store them

The simplest design gives each row the id of its parent:

```sql
create table categories (
  id bigint primary key,
  parent_id bigint references categories (id),
  name text not null,
  check (parent_id <> id)
);
```

It is called an **adjacency list**. Reading a whole branch needs a recursive query: see the topic Recursive Queries and Pivots, also for what such a query does inside a loop. The alternatives store more, so that reading gets easier:

| Design | Reading a branch | Moving a branch |
| --- | --- | --- |
| Parent id | Recursive query | Change one row |
| Path, such as `shop.camping.tents` | One condition with an index | Rewrite every path below |
| Closure table: a row for each ancestor and descendant pair | One join | Delete and insert many pairs |
| Nested sets: left and right numbers | One range condition | Renumber large parts |

Start with the parent id. One foreign key protects every link, and nothing is stored twice. A category tree has a few hundred rows, and a recursive query over them is quick.

A **path** is worth it when you read branches of a large tree all the time: folders, comment threads, places. Postgres has the extension `ltree` for it:

```sql
select path
from category_paths
where path <@ 'Shop.Camping'
order by path;
```

```text
              path
---------------------------------
 Shop.Camping
 Shop.Camping.Stoves
 Shop.Camping.Tents
 Shop.Camping.Tents.Winter_tents
```

`<@` means "is inside", and a GiST index on the path serves it. But a path is only text: nothing stops `Shop.Outdoor.Tents` when no `Shop.Outdoor` exists. Build paths from ids and not from names, or each rename rewrites the branch.

A **closure table** answers "everything below" and "everything above" with one plain join, and works in any database. Our six categories need 15 rows in it: each node with itself, its parent, its grandparent. It fits when permissions follow the tree, because "is this person allowed on any ancestor?" is asked on every request.

### Before the tree, ask whether it is one

Real categories often aren't a tree. A head torch belongs under "Camping" and under "Running". With one `parent_id` the shop will add the product twice.

If a **product** may be in several categories, that is a many-to-many link between products and categories, and the categories stay a tree. If a **category** may have several parents, you have a graph, and then paths and nested sets don't work any more.

### Links to "anything"

Comments should be possible on products, on articles, later on orders. The design that many frameworks offer is a type and an id:

```text
 id | target_type | target_id | body
----+-------------+-----------+------------------------
  1 | product     |         3 | Pitched in ten minutes
  2 | article     |         2 | Very clear
  3 | Article     |         1 | Thanks
  4 | product     |        99 | Is this back soon?
```

This is a **polymorphic link**. It's flexible, and the database can't help with it: a foreign key points to one table, not to one of several. Row 4 points to a product that never existed. Row 3 has a capital letter, so nobody finds it. And when article 2 is deleted, its comment stays. If you inherit such a table, run a nightly query that left joins every kind and lists the comments with no match.

Four designs, from loose to strict:

| Design | Good when |
| --- | --- |
| Type and id | Many kinds, and a lost link does little harm (activity feed, audit) |
| One foreign key column per kind | Two to five kinds that rarely change |
| One table per kind: `product_comments` | The kinds differ in columns or rights |
| A parent table: every commentable thing has a row in `threads` | Many kinds, and the link must hold |

The second is the calm default. Each link is a real foreign key, and a check says that exactly one is filled. Add an index on each link column, because Postgres doesn't, and every delete of a product looks for its comments:

```sql
create table comments (
  id bigint generated always as identity primary key,
  product_id bigint
    references products (id) on delete cascade,
  article_id bigint
    references articles (id) on delete cascade,
  body text not null,
  constraint one_target check (
    num_nonnulls(product_id, article_id) = 1
  )
);
```

The fourth turns the arrow round. `products.thread_id` and `articles.thread_id` point to `threads`, and comments point to `threads` as well. A comment needs only one ordinary foreign key, whatever comes later.

### One thing with several kinds

A payment method is a card or a gift card. Both have an owner and a status. Only cards have an expiry date. Three designs:

- **One table** with nullable columns and a check for each kind. Best while the kinds share most columns.
- **A shared table and one per kind.** The shared one holds what all have. Each detail table uses the same id as its primary key.
- **Separate tables** with nothing shared. Right when nobody ever asks for "all payment methods" at once.

The second has a hole: a gift card could get a row in `cards`. Repeat the kind in both tables, and let the foreign key compare it:

```sql
create table cards (
  method_id bigint primary key,
  kind text not null default 'card' check (kind = 'card'),
  last4 text not null,
  expires date not null,
  foreign key (method_id, kind)
    references payment_methods (id, kind)
);
```

`payment_methods` needs `unique (id, kind)` for it. It makes the mistake impossible.

### Tags

A tag table and a link table, `product_tags (product_id, tag_id)`, is the full solution: tags can be renamed, counted and described. The rule that people forget is the spelling. `Winter`, `winter` and `winter ` must be one tag:

```sql
create table tags (
  id bigint generated always as identity primary key,
  name text not null unique,
  check (name = lower(btrim(name)) and name <> '')
);
```

If tags are only labels, an array column with a GIN index is enough: `where tags @> array['winter', 'gift']` finds products that have both. You save two joins. You lose the foreign key, and a rename means updating every product that has the tag.

### Attributes that differ for each row

A tent has a weight and a number of persons. A lamp has lumens. Next month there will be boots. Three designs compete:

**EAV** (entity, attribute, value): a table with one row per attribute, `(product_id, name, value)`. **JSONB**: one document per product. **Real columns**: one per attribute, mostly null.

Eight number attributes for 100,000 products, stored in each form on a small container:

| | Table | Indexes |
| --- | --- | --- |
| EAV | 38 MB, 800,000 rows | 25 MB |
| JSONB | 23 MB, 100,000 rows | 2 MB |
| Columns | 7 MB, 100,000 rows | 2 MB |

A filter on three attributes read the wide table quickest, took about three times as long on JSONB, and about twenty times as long on EAV, which has to join itself once per attribute. The order is no accident: JSONB repeats every key name in every row, and EAV repeats the name, the product id and the row's own overhead for every value.

The EAV design also loses the types, because every value is text. "Products under 1,000 grams", with weights of 2450, 390 and 85:

```text
select product_id from product_attributes
where name = 'weight_g' and value < '1000';

 product_id
------------
(0 rows)
```

As text, `'85'` is larger than `'1000'`, because 8 comes after 1. No error, no rows.

There's a rule of thumb that holds up well: **columns for what you filter, sort or join by, JSONB for what you only show, EAV almost never.** EAV is still defensible when administrators define the attributes themselves and each needs its own rights or history.

### Many customers in one database

In a product for companies, each company is a **tenant**. The Python track compares the three levels: shared tables, a schema per tenant, a database per tenant. With shared tables, the tenant belongs in the **keys**:

- `primary key (tenant_id, id)`, and foreign keys with both columns. A line of tenant 2 then can't point to an order of tenant 1.
- `unique (tenant_id, order_no)`. Each tenant has its own order 1. A unique without the tenant blocks one company because of another, and even tells it that a value exists.
- Indexes begin with `tenant_id`, since every query has it.

The same column is later the natural choice to split data over several machines. Adding it to 80 tables after two years is one of the most painful migrations there is. If a product might ever serve companies, put it in from the start.

## In practice

### Keep the tree a tree

The self-check `parent_id <> id` stops only the smallest loop. For the larger ones, walk up from the new parent and see whether you meet yourself:

```sql
create function refuse_category_loop() returns trigger
language plpgsql as $$
begin
  if new.parent_id is null then return new; end if;
  perform pg_advisory_xact_lock(hashtext('categories'));
  if exists (
    with recursive up as (
      select id, parent_id
      from categories
      where id = new.parent_id
      union
      select c.id, c.parent_id
      from categories c
      join up on c.id = up.parent_id
    )
    select 1 from up where id = new.id
  ) then
    raise exception
      'category % would be its own ancestor', new.id
      using errcode = 'check_violation';
  end if;
  return new;
end $$;

create trigger no_category_loop
  before insert or update of parent_id on categories
  for each row execute function refuse_category_loop();
```

```text
update categories set parent_id = 4 where id = 3;
ERROR:  category 3 would be its own ancestor
```

Two details carry it. `union` and not `union all`: if a loop exists already, `union` drops rows it has seen, and the query ends. And the **advisory lock** lets only one move happen at a time. Without it, two people can each make a harmless move, "tents under stoves" and "stoves under tents", and only together do they form a loop. With the lock, the second one waits and is then refused. That holds in the default isolation level, where the check gets a fresh view of the data after the wait.

For data that is damaged already, compare all rows with those you can reach:

```sql
with recursive reachable as (
  select id from categories where parent_id is null
  union
  select c.id
  from categories c
  join reachable r on c.parent_id = r.id
)
select id, name
from categories
where id not in (select id from reachable)
order by id;
```

```text
 id |     name
----+--------------
  3 | Tents
  4 | Winter tents
```

### All of these tags, not any of them

"Winter **and** gift" is asked in many SQL rounds. `in` gives any of them, so count what you found:

```sql
select p.name
from products p
join product_tags pt on pt.product_id = p.id
join tags t on t.id = pt.tag_id
where t.name in ('winter', 'gift')
group by p.id
having count(*) = 2
order by p.name;
```

```text
    name
------------
 Head torch
 Wool socks
```

`count(*) = 2` is right here because the link table's key forbids the same tag twice, and tag names are unique. Without those two, write `count(distinct t.name)`.

### JSONB with rules

JSONB doesn't have to mean "anything goes". A check can protect a key:

```sql
alter table products
  add column attrs jsonb not null default '{}',
  add constraint weight_is_number check (
    jsonb_typeof(attrs -> 'weight_g') = 'number'
  );
```

`{"weight_g": "400"}` is refused, because that is text. `{"wieght_g": 400}` goes in: the key is missing, the result is null, and a check passes on null. If a key is required, add `attrs ? 'weight_g'`, which is true or false.

When one of the keys becomes important, promote it to a column that can be indexed:

```sql
alter table products
  add column weight_g numeric
  generated always as ((attrs ->> 'weight_g')::numeric) stored;
create index on products (weight_g);
```

It is `numeric` for a reason: the check lets `400.5` in, and a cast to `int` would fail on it. On a large table in production, take another way: the `alter table` rewrites the whole table and blocks all access meanwhile. An index on the expression, built with `create index concurrently`, avoids that.

A second gain: for a column, the planner knows how the values are distributed. For a key inside JSONB it guesses, unless you have an index or extended statistics on that expression. On the 100,000 products, "weight below 10" matched 978 rows. The planner expected 954 for the column and 33,333 for the JSONB key, a flat third of the table. With a join behind it, such a guess leads to a bad plan.

## Pitfalls and interview traps

> [!TRAP]
> **"A foreign key to the same table keeps the tree correct."** It checks that the parent exists. Loops and lost branches are possible. Say how you prevent them, and what happens when two moves run at the same moment.

> [!TRAP]
> **Type and id without saying what it costs.** It's a fair choice for an activity feed. Name the price before the interviewer does: no foreign key, no cascade, and a join per kind to show the list.

> [!TRAP]
> **A JSONB column as a way to avoid the talk.** "We don't know the fields yet" often means that nobody asked. After a year, the app reads `weight`, `weight_g` and `Weight`. Write down the keys, protect the ones you use, promote the ones you filter by.

> [!SENIOR]
> Give the way back with each choice. "I start with a parent id. If reading branches gets slow, I can add a path column that is computed from it, and drop it again."

## Interview questions

### Q1. How do you store a category tree in a relational database?

I start with a parent id in each row. It's one column, a foreign key makes sure that the parent exists, and moving a branch changes one row. A recursive query reads a whole branch, and for a few hundred or thousand categories that is quick.

If reading branches of a large tree is the main work, I'd add a path, such as the ids from the top to the node. "Everything below" is then one indexed condition. Moving a branch rewrites all paths below it.

A closure table, one row per ancestor and descendant, is the third option. It suits permission checks along the tree, and works in any database.

Two things I'd add in every case. A guard against loops, since the foreign key doesn't prevent them. And a question for the product owner: can a product be in two categories? Then that link is many-to-many, and no tree design solves it.

### Q2. A category and all its products disappeared from the menu after someone reorganised the tree. No rows were deleted. What do you suspect?

A loop. Someone moved a category under one of its own descendants. Each of the two has a valid parent, so the foreign key is content, but the branch isn't connected to the top any more. The menu walks down from the top and never reaches it.

To confirm it, I collect everything that can be reached from the rows without a parent, and list the rest. To repair it, I set the parent of the moved category back, from the audit history if there is one.

Then I'd close the hole. A trigger, or the code that moves categories, walks up from the new parent and refuses the move if it finds the category itself. Because two moves at the same moment can form a loop together, the moves must take a lock.

### Q3. Design comments for products, articles and orders.

My first question is how different they are, and how many kinds will come.

For three kinds with the same behaviour, I'd use one `comments` table with three nullable foreign keys and a check that exactly one is filled. Every link is real, deletes behave, and "all comments by this person" is one query. A new kind means one more column.

If comments on orders are internal and need other rights, they get their own table. Data with different readers shouldn't share a table by accident.

If many kinds will come, each thing gets a row in a `threads` table, and comments point to the thread.

The usual framework answer is a type and an id. I'd accept it for a log or a feed. For comments it means that the database can't stop a link to nothing, so I'd need a job that looks for orphans, and care on every delete.

### Q4. EAV, JSONB or columns for product attributes that differ by category?

I sort the attributes by use. What we filter, sort or join by gets a real column with a type, even if it is null for many products. Nulls cost very little.

What we only show on the detail page goes into one JSONB column. Its shape may differ per category, and a check protects the keys that code relies on.

EAV, one row per attribute, I'd avoid. Each filter needs one more join, all values are text, and "weight under 1000" compares letters unless everyone remembers to cast. It's also the largest: in a test with eight attributes it took more than five times the space of columns, without the indexes.

There is one case for it: customers define their own fields, and each field has its own label, rules or rights. Even then, definitions in a table and values in JSONB is often the better mix.

### Q5. What is wrong with this query for products that have both tags?

```sql
select p.id, p.name
from products p
join product_tags pt on pt.product_id = p.id
join tags t on t.id = pt.tag_id
where t.name = 'winter'
  and t.name = 'gift';
```

It never returns a row. The `where` looks at one joined row at a time, and one row holds one tag. A name can't be "winter" and "gift" at once.

Changing `and` to `or` returns products with at least one of them, and those with both appear twice.

The usual repair groups by product: keep the rows with either tag, group by the product, and keep the groups with two different tags, `having count(distinct t.name) = 2`.

Another way is two `exists` conditions, one per tag. It reads almost like the sentence, and it extends to "winter but not gift" with `not exists`. For a list of tags whose length changes, the grouped form is easier to build.

### Q6. When is JSONB the right choice, and how do you keep it under control?

It's right when the shape isn't mine or really varies: the body of a webhook, settings of a plugin, display attributes. And when the whole document is read and written together.

It's wrong as a replacement for thinking about columns. The price is real: key names are stored in each row, changing one key rewrites the whole value, the planner has no statistics on the keys by default, and no foreign key can point out of it.

To keep it under control, I treat the keys as a contract. A check makes sure that a value has the expected type, and I remember that a missing key gives null and passes. A schema version inside the document helps when the shape changes. The code reads it through one typed model.

When people start to filter by a key, I make it a column. In Postgres a stored generated column can take it from the document and carry an index.

### Q7. How do you model "a payment method is a card, a bank account or a gift card"?

By what the kinds share, and how they're used.

If they share most columns, one table with a `kind` and some nullable columns is simplest. Checks say which columns each kind must have.

If each has many own columns, I'd use a shared table for owner, status and dates, and one table per kind that uses the same id as its primary key. Orders point to the shared table, so they don't care about the kind. A combined foreign key on id and kind prevents a gift card with a row in the card table.

For cards I'd store the provider's token and the last four digits, never the full number: storing it brings our systems under the strictest card industry rules.

### Q8. How does multi-tenancy change your table design?

Every table that belongs to a customer gets a `tenant_id`, and it becomes part of the keys and not just another column.

Foreign keys contain it, so a row of one tenant can't point to a row of another, even if the code has a bug. Unique rules contain it, because each company may have its own invoice number 1. Indexes start with it, since each query filters by it.

In addition I'd use row-level security as a second lock, so a forgotten filter returns nothing instead of a stranger's data.

Then I'd think about size. One tenant may hold half of all rows. Plans that suit small tenants are bad for the large one, and a report for it slows everybody down. So I want limits per tenant and a way to move one to its own database. With the tenant in every key, that move is an export with one condition.

### Q9. An online shop's product table has 180 nullable columns, and each new category adds more. The team wants to move everything to a document database. What do you say?

I'd separate the two problems. The table is hard to work with, that is true. It doesn't follow that orders, stock and payments need another database.

First I'd look at the use: which of the 180 columns appear in a filter, a sort or a join? In shops I'd expect a small number, maybe fifteen. Those stay. The rest is display data, and moves into one JSONB column, category by category, with a definition of the allowed keys.

Search with facets, such as "waterproof, size 42, under 100 euros", may deserve a search engine that is fed from the database. That is a copy that can be rebuilt.

Moving the whole shop would cost a year, and the team would write the joins and the foreign keys in code. I'd offer a trial with one category for two weeks, and compare the effort.

> [!SENIOR]
> Ask who suffers. If the pain is "a migration for each new attribute takes a week of approvals", the problem is the process, and a JSONB column with a definition table solves it in days.

### Q10. Your closure table and your parent ids disagree. How can that happen, and what do you do?

The parent id is the source, and the closure table is a copy made for quick reads. They disagree when something changed one without the other: a script, a failed job, or two moves at the same time that each updated the pairs based on an old state.

First I'd compare them: compute all pairs from the parent ids with a recursive query, and look at the difference in both directions. The size shows whether it's one branch or everything.

Because the source is clear, the repair is simple: rebuild the wrong branches, or the whole table, inside one transaction. For some thousand nodes that takes little time. If permissions depend on these pairs, I'd also check the access log for the affected branches.

To prevent it, moves go through one function that changes both and takes a lock, and the comparison runs every night.

### Q11. A bug let support attach a document of company A to a case of company B. Both ids were valid. How do you make this impossible?

The foreign key only checked that the document exists. It didn't compare the owners. So I'd put the tenant into the key.

`documents` gets `unique (tenant_id, id)`, the link table gets a `tenant_id`, and it has two combined foreign keys: tenant and document, tenant and case. Both use the same tenant column. A link between two companies then has no valid value for it, and the database refuses it whatever the code does.

Before I can add this, I have to find existing links that break the rule. Each of them is possibly a data leak, so I'd hand the list to the people who handle such cases, and not just delete the rows.

In the application I'd load documents only through the current tenant, so the wrong one isn't offered in the first place. The constraint is the layer that still works when that is forgotten.

## Problem solving

### Problem 1: Folders with permissions

A document app has folders inside folders, about 200,000 of them, up to 12 levels deep. A person who gets access to a folder can see everything below it. "May this person open this document?" is asked thousands of times a second. Folders are moved a few hundred times a day. Which design?

#### Solution

Reads are far more frequent than moves, and the read asks about **ancestors**: does the person have a right on this folder or on any folder above it?

Keep `parent_id` as the source. Add a closure table as a copy:

```sql
create table folder_links (
  ancestor_id bigint not null references folders (id),
  folder_id bigint not null references folders (id),
  primary key (folder_id, ancestor_id)
);
create index on folder_links (ancestor_id);

select exists (
  select 1
  from folder_links l
  join folder_grants g on g.folder_id = l.ancestor_id
  where l.folder_id = 4711
    and g.person_id = 42
);
```

With twelve levels, a folder has at most twelve rows here, itself included. So the check reads up to twelve short index entries on each side, if `folder_grants` has the key `(person_id, folder_id)`. The table holds at most 2.4 million rows. The second index finds everything below a folder, for a move.

A move of a large folder rewrites the pairs of everything below it, in one transaction, under a lock for that organisation. A folder with 20,000 descendants may take a noticeable moment, which is fine a few hundred times a day.

Compare the pairs with the parent ids every night: a wrong pair here is a leak.

### Problem 2: The form builder

A clinic group wants to build its own questionnaires: a doctor adds questions, some are numbers, some are choices. Patients fill them in on a tablet. Later, doctors want to compare answers over time, and a question may be reworded. Design the tables.

#### Solution

The questions change, the answers must not. So a published form is never edited: a change makes a new version.

- `forms (id, name)`
- `form_versions (id, form_id, version_no, published_at)`, unique on form and number
- `questions (id, form_version_id, code, label, kind, position)`, unique on version and `code`
- `submissions (id, form_version_id, patient_id, submitted_at, answers jsonb)`

`code` is the stable name, such as `pain_level`. The label can be reworded in version 3, and the code stays, so doctors can compare over time. If the meaning changes, it needs a new code, and a person has to decide that.

Answers as JSONB, `{"pain_level": 4}`, keep one submission in one row. It's written once and read as a whole. One row per answer would also work here. It's better if single answers are corrected or commented on, or if most queries go across patients by question.

Whichever you take, the server checks each answer against the question's kind, because the database can't look from the document into the `questions` table.

## Recap

- A foreign key to the same table doesn't prevent loops. Guard the move, and take a lock.
- Parent id first. Add a path or a closure table as a copy when reading branches is the main work.
- Check that it is a tree: a product in two categories is a many-to-many link.
- Type and id has no foreign key. For a few kinds, use one column each and "exactly one is filled".
- "All of these tags" means group and count, or one `exists` per tag.
- Columns for what you filter by, JSONB for what you show, EAV almost never.
- A check on a JSONB key passes when the key is missing.
- With many tenants, put `tenant_id` into primary, foreign and unique keys from the first day.
