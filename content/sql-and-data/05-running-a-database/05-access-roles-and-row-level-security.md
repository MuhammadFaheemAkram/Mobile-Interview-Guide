---
title: Access, Roles and Row-Level Security
summary: "Who may read which tables, columns and rows: roles and grants that survive the next migration, row rules that stay fast, masking, and the ways each of them quietly stops working."
level: senior
tags: [postgres, roles, grants, row-level-security, personal-data]
checked: 2026-12-30
---

## Overview

On Monday, somebody sets up a login for the reporting tool. It may read every table, and "future tables too":

```sql
grant select on all tables
  in schema public to tarn_report;
alter default privileges
  in schema public
  grant select on tables to tarn_report;
```

All reports work. On Wednesday a migration adds the table `vouchers`. On Thursday the first report that uses it stops:

```text
ERROR:  permission denied for table vouchers
```

The line about future tables was run by `postgres`, and it only covers tables that `postgres` itself will create. The migration logs in as `tarn_owner`.

Access in a database is built in layers: who may connect, who may see a schema, a table, a column and, with **row-level security**, a single row. The surprises come from who owns a thing, who created it, and with whose rights a view or function runs.

Interviewers ask how you'd set up roles for an application, when row rules don't apply, and what you give an analyst who needs customer data but no names. The Multi-Tenant Isolation topic of the App and API Security track covers tenants. This page is about the database itself, on Postgres 18.

## How it works under the hood

### Roles, owners and groups

Postgres has only **roles**. A role that can log in is what you'd call a user. A role without a login is used as a group: `grant tarn_read to lena` makes Lena a member, and she gets its rights. Roles belong to the whole server, not to one database.

Each table has an **owner**, at first the role that created it. The owner can do everything with it, including `drop`, and doesn't need any grant. So the first question about a system is which role the application uses. If it's the owner of the tables, one stolen password or one injected query can drop them.

A **superuser** is never checked at all. Nothing that runs every day should be one.

### Five doors, one after the other

```mermaid
flowchart TD
  A["Connect to the database"] --> B["Usage on the schema"]
  B --> C["Select, insert, update on the table"]
  C --> D["Column, if the grant names columns"]
  D --> E["Row, if the table has policies"]
```

The error tells you which door is shut: `permission denied for schema finance` means that `usage` on the schema is missing.

A few rights surprise people in their first week:

- `insert ... returning id` needs `select` as well as `insert`, because it reads the new row. ORMs do this all the time.
- A `bigserial` column needs `usage` on its sequence. A column with `generated ... as identity` doesn't.
- Since Postgres 15, ordinary roles can't create tables in the schema `public` of a new database. An old database that was upgraded keeps the old right.
- A new **function** can be run by everyone, until you take that away. Tables start closed, functions start open.

### Default privileges belong to a creator

`grant ... on all tables` works on the tables of this moment. For later ones there are default privileges, and psql shows whose they are with `\ddp`:

```text
   Owner    | Schema | Type  |    Access privileges
------------+--------+-------+--------------------------
 postgres   | public | table | tarn_report=r/postgres
 tarn_owner | public | table | tarn_report=r/tarn_owner
```

On Monday only the first line existed. The fix names the creator: `alter default privileges for role tarn_owner ...`. `vouchers` still needs a plain grant.

A simpler way for a login that may really read everything is the built-in role `pg_read_all_data`. It covers new tables and new schemas, which also means tomorrow's table with salaries.

### Row-level security adds a condition

Tarn's support staff should see only customers from their own countries. The table `staff_countries` says that person 1 has DE and SE, and person 2 has PT. A **policy** turns that into a rule on the table:

```sql
begin;
alter table customers enable row level security;
create policy own_countries on customers
to tarn_support
using (exists (
  select from staff_countries s
  where s.staff_id = nullif(
      current_setting('app.staff_id', true), ''
    )::int
    and s.country = customers.country
));
commit;
```

The application tells the database who is asking, for one transaction: `select set_config('app.staff_id', '1', true)`. The query itself has no filter:

```text
 id | country
----+---------
  2 | DE
  4 | DE
  5 | SE
  7 | DE
```

`using` decides which rows can be seen, changed or deleted. For new and changed rows there's `with check`, and if you leave it out, `using` is used for both. Moving customer 2 to France gives `new row violates row-level security policy`.

Look at what the other cases do **not** give you: an error. Updating a customer from Portugal reports `UPDATE 0`. A forgotten `set_config` returns no rows. A role that has `select` but no policy gets no rows either. The rule fails closed, and it fails quietly. To debug, use `set row_security = off`: the query then stops with an error if a rule would hide something.

### Where the rule isn't applied

The same table of eight customers, with person 2, who has two of them:

| Read through | Rows |
| --- | --- |
| The table, as `tarn_support` | 2 |
| The table, as its owner | 8 |
| A view made by the owner | 8 |
| The same view with `security_invoker = true` | 2 |
| A `security definer` function of the owner | 8 |

The view and the function have the same cause. Views and `security definer` functions use the rights of their **owner**, and owners are exempt. `force row level security` binds the owner too. Then a migration with `update customers ...` reports `UPDATE 0`, because no policy lets the owner through.

Three more gaps:

- **Unique keys look at all rows.** Person 1 may not see Chloe in France. Inserting her email as a German customer gives `duplicate key value violates unique constraint "customers_email_key"`. So they learn that she's a customer.
- **Neighbour tables.** `customers` is protected, `orders` isn't. Person 2 counted all ten orders. Every table that carries the data needs its own rule.
- **Partitions.** A rule on the parent works for queries through the parent. With a grant on a partition, a direct query on it returned the hidden row. Grant only on the parent.

### A function in a policy can run once per row

The rule is part of every query, so its speed matters. Tickets of Tarn's support: 300,300 rows, 300 of them from Portugal, an index on `(country, opened_at)`. I wrote the same rule in different ways and counted as person 2:

| Policy | Pages read | Time |
| --- | --- | --- |
| `sees_country(country)` | 303,103 | 3.4 s |
| `country = any (my_countries())` | 7 | 0.2 ms |
| The same, when no index is used | 302,803 | 2.6 s |
| `country = any ((select my_countries())::text[])` | 7 | 0.1 ms |
| The same, when no index is used | 2,504 | 58 ms |

The first function takes a value of the row, so it must run for each row, and each run is a small query. No index can help, because Postgres can't see inside it.

The second one doesn't depend on the row. With an index it's called once to find the place. Without one, it's called for every row again, although the answer is always the same. `stable` in its definition allows Postgres to call it once, but doesn't force it.

The brackets with `select` are the trick. A subquery without a link to the row is computed once, before the scan. In the plan it's called `InitPlan`. I'd write it that way always.

### Some indexes stop working under a rule

A function in your own query could show a hidden row, for example in an error message. So Postgres checks the rule first, unless the function is marked `leakproof`. `lower` and `like` aren't. On the same tickets, with an index for each search:

| Search for one email | Without rule | With rule |
| --- | --- | --- |
| `email = '...'` | Index | Index |
| `lower(email) = '...'` | Index | Whole table |

A search with `like 'title 777%'` lost its index too. For the email, a stored column with the lower-case address, compared with `=`, brings the index back.

## In practice

### Three roles for one application

```sql
create role tarn_owner login;
create role tarn_app login;
create role tarn_read nologin;

grant create, usage on schema public to tarn_owner;
grant usage on schema public to tarn_app, tarn_read;

alter default privileges
  for role tarn_owner in schema public
  grant select, insert, update, delete
  on tables to tarn_app;
alter default privileges
  for role tarn_owner in schema public
  grant select on tables to tarn_read;
alter default privileges
  for role tarn_owner
  revoke execute on functions from public;
```

`tarn_owner` runs migrations and nothing else. `tarn_app` is what the API uses: it reads and writes rows and can't change a table. People and tools become members of `tarn_read`. Run this **before** the first migration, and the grants for existing tables by hand if you're late.

Set passwords with `\password tarn_app` in psql. Inside `create role`, a password can end up in the server log.

Limits can hang on a role as well, and a reporting tool should have some:

```sql
alter role tarn_report set statement_timeout = '60s';
alter role tarn_report
  set idle_in_transaction_session_timeout = '60s';
```

> [!NOTE]
> These are defaults, and the role can change them in its session. The same is true for `default_transaction_read_only`. They stop accidents. Only missing grants stop a person.

### The function behind a fast policy

```sql
create function my_countries()
returns text[]
language plpgsql stable
security definer
set search_path = public, pg_temp
as $$
begin
  return array(
    select country
    from staff_countries
    where staff_id = nullif(
      current_setting('app.staff_id', true), '')::int
  );
end $$;
grant execute on function my_countries()
  to tarn_support;

create policy own_countries on tickets
to tarn_support
using (country = any (
  (select my_countries())::text[]
));
```

`security definer` is wanted here: the function may read `staff_countries` although the support role may not. The fixed `search_path` stops a caller from putting another `staff_countries` in front. The function has no parameter, so nobody can ask for another person's countries.

A policy with a plain subquery runs with the rights of the caller, so row rules on `staff_countries` apply inside it too. And a policy on `staff_countries` that reads `staff_countries` ends with `infinite recursion detected in policy`. A definer function solves both.

### The setting that stays on the connection

A connection pool hands the same connection to one request after another. I ran two requests on one connection. The first is for person 2 and ends with a commit. The second forgets to say who it is:

```text
                                    first   second
set app.staff_id = '2'              300     300
set_config('app.staff_id','2',true) 300     0
```

With plain `set`, the second request works as person 2. The third argument `true` means "until the end of this transaction". It's the only form you want with a pool.

### A report without names

An analyst wants signups per country and month, and the email domain. No need for the address itself:

```sql
create view customers_masked as
select
  id,
  left(email, 1) || '***@'
    || split_part(email, '@', 2) as email,
  country,
  date_trunc('month', created_at)::date as joined
from customers;

revoke select on customers from tarn_report;
grant select on customers_masked to tarn_report;
```

```text
 id |      email       | country |   joined
----+------------------+---------+------------
  1 | a***@example.com | PT      | 2026-01-01
  2 | b***@example.com | DE      | 2026-01-01
  3 | c***@example.com | FR      | 2026-02-01
```

The view runs with its owner's rights, so the analyst can read it and not the table.

The other tool is a grant on columns: `grant select (id, country, created_at) on customers to tarn_report`. It works, but `select *` then fails with `permission denied for table customers`. I prefer the view.

Neither makes the data anonymous. The `id` still leads to the person, and Tarn has exactly one customer in Sweden. The Privacy topic in the Cyber Security track covers what follows from that.

### Ask the database what is true

Look at the result, not at the scripts:

```sql
select
  r.rolname as role,
  has_table_privilege(
    r.oid, 'customers', 'select') as reads,
  has_table_privilege(
    r.oid, 'customers', 'update') as writes,
  r.rolsuper or r.rolbypassrls as skips_rules
from pg_roles r
where r.rolname !~ '^pg_'
order by role;
```

```text
     role     | reads | writes | skips_rules
--------------+-------+--------+-------------
 postgres     | t     | t      | t
 tarn_app     | t     | t      | f
 tarn_owner   | t     | t      | f
 tarn_read    | t     | f      | f
 tarn_report  | f     | f      | f
 tarn_support | t     | t      | f
```

`has_table_privilege` includes rights through membership. A role with rights on single columns shows `f` here. The owner skips row rules too, which `skips_rules` doesn't show. For the rules themselves, check `relrowsecurity` in `pg_class`, and fail the build if a table lacks one.

## Pitfalls and interview traps

> [!TRAP]
> **`alter default privileges` without `for role`.** It covers only what the current role will create. Name the role that runs the migrations.

> [!TRAP]
> **The application connects as the owner.** Then it can drop tables, and row rules don't apply to it.

> [!TRAP]
> **A view as a hole in row-level security.** A plain view of the owner shows all rows. Use `security_invoker = true` when the rule should hold, and leave it out only when hiding columns is the purpose.

> [!TRAP]
> **"No rows" read as "no data".** Row rules don't complain. A nightly export with a missing setting writes an empty file and reports success. Check counts in every job that runs under a rule.

## Interview questions

### Q1. How do you set up database roles for a web application?

I start with three. An owner role creates the tables and is used only by migrations. An application role gets `select`, `insert`, `update` and `delete` on the tables, and owns nothing. A read role without a login is a group for people and reporting tools.

The point is what happens on a bad day. If somebody steals the application's password or finds an SQL injection, they can read and change rows, but they can't drop tables or switch off row rules.

Each further service gets its own login with only its tables. That also makes the logs useful.

New tables get their grants through default privileges that name the owner role. And I run the tests as the application role, not as a superuser. Otherwise a missing grant shows up on the first day in production.

### Q2. You granted a role SELECT on all tables of a Postgres schema. A week later it can't read a new table. Why?

`grant select on all tables` is a one-time action on the tables that exist at that moment. It isn't a rule for the future.

For future tables there's `alter default privileges`. If that was set too, I'd check who ran it. Default privileges belong to the role that **creates** the table. If an administrator ran the command, it covers the administrator's tables, and the migration tool uses another role. `\ddp` in psql shows the owner of each default.

The fix is `alter default privileges for role migration_role in schema public grant select on tables to reporting`, plus one more grant for the tables that were missed.

Then I'd check the schema. If the new table is in a new schema, the role also needs `usage` on it, and the error says "for schema".

### Q3. What does row-level security do, and how does the database know who is asking?

It attaches a condition to a table. For each role that isn't exempt, Postgres adds this condition to every query on the table, so a forgotten filter in the code can't show the rows of others. `using` is the condition for rows that exist, and `with check` is the one for rows being written.

The condition needs to know the person. If each person had their own database login, it could use `current_user`. Web applications use one shared login, so the application sets a session variable, such as `app.user_id`, at the start of each transaction, and the policy reads it with `current_setting`.

So the database trusts the application. It protects from forgotten filters, and not from someone who can run their own SQL through the application, because they could set the variable too.

### Q4. In which cases does Postgres not apply a row-level security policy?

Superusers and roles with `BYPASSRLS` are never checked. The owner of the table and members of that role are exempt, unless the table has `force row level security`. That's the common one, since many applications use one login for migrations and queries.

A normal view runs with the rights of its owner, so it shows everything the owner sees. Since Postgres 15 a view can have `security_invoker = true`. A `security definer` function also uses its owner's rights. A materialised view is a copy without the rule.

Then there are the checks that must see all rows: unique constraints and foreign keys. Their errors can reveal that a hidden row exists.

And there are gaps in the design: a second table with the same data and no policy, or a direct grant on a partition.

I'd test it as the application role, and compare the number of rows through each path with the expected one.

### Q5. A page became very slow after row-level security was switched on. How do you find out why?

I run the page's query with `explain (analyze)` **as the application role**, with the setting for a real user. As the owner, the policy isn't there, and the plan looks fine.

In the plan I look at the filter line. If it has a function that takes a column, such as `can_see(customer_id)`, that function runs for each row. I rewrite it so that the function returns the list of allowed ids once, and compare with `= any ((select allowed_ids())::bigint[])`. The `select` around it makes Postgres compute it once.

Then I check the index. The column in the policy should usually be the first column of the index that the page needs, because it's now in every query.

Last, I look for an index that is no longer used. Postgres checks the rule before functions that aren't marked `leakproof`, so a search with `lower(email)` or `like` can become a scan of the whole table. I'd store the lower-case value in a column and compare it with `=`.

### Q6. What is wrong with this policy setup?

```sql
create function is_manager() returns boolean
language sql security definer as
$$ select current_setting('app.role') = 'manager' $$;

alter table salaries enable row level security;
create policy own on salaries
  using (employee_id =
    current_setting('app.employee_id')::int);
create policy managers on salaries
  using (is_manager());
```

Normal policies are joined with OR, so a manager sees **all** salaries, not those of their team. That's probably not what was meant.

The role comes from a setting that the application sends. If a request can influence it, anybody becomes a manager. I'd look it up in a table by employee id.

The function doesn't need `security definer`, because it reads no table. If it did, it would need a fixed `search_path`.

There's no `with check` and no limit to `select`. So a person could update their own salary, if the role has the `update` right. I'd write the policies `for select`.

And I'd check two things that aren't shown: does the application role own the table, and is the setting made per transaction?

### Q7. When do you use a view, and when row-level security, to limit what someone sees?

A view hides **columns** and changes values. I give the analyst rights on the view and none on the table. It fits when all people in a role should see the same reduced picture.

Row-level security hides **rows**, depending on who is asking. It works on the table itself, so it also covers queries that nobody has written yet, including updates and deletes.

If a view should respect the row rules of the person who asks, it needs `security_invoker`. Then that person also needs rights on the table below, and the view no longer hides columns from them.

### Q8. Your application uses a connection pool and tells Postgres the current user with a session variable. What can go wrong?

The variable can outlive the request. `set app.user_id = '42'` stays on the connection after a commit. The connection goes back to the pool, and the next request gets it. If that request doesn't set its own value, it acts as user 42.

I set it per transaction, with `select set_config('app.user_id', :id, true)`, in one central place where a transaction begins. After the transaction, the value is gone. The policy treats a missing or empty value as "nobody", so such a request sees no rows.

I'd prove it with a test: a pool of one connection, one request with a user and a commit, then one without, which must return nothing.

### Q9. What is a SECURITY DEFINER function, and what do you check in a review?

It's a function that runs with the rights of its owner, not of the caller. It allows one precise action without a right on the whole table, for example "count today's orders" for a role that can't read orders.

In a review I check five things. Who owns it: if it's a superuser, each mistake inside is a mistake with all rights. The `search_path`: it must be fixed in the function, or a caller could create an object with the same name in a schema that is searched first. The parameters: is there dynamic SQL, and is a value pasted into it? Who may run it: new functions can be run by everyone, so I want a `revoke` from `public` and one precise grant.

And last, what it returns. If it takes a customer id and gives back data, it has to check that the caller may see this customer. Row rules normally won't do it, because the owner is exempt.

### Q10. An analyst needs customer data for a report. The table has names, emails and birth dates. What do you give them?

I first ask for the question behind the report. Usually it's "how many, by country and age group", and that needs none of the three columns.

I'd make a view with what's needed: an id, the country, an age group in place of the birth date, the month of signup. The analyst's role can read the view and not the table.

If they have to recognise the same person across two datasets, I give a random number per customer, and keep the link to the real id in a table they can't read. A hash of the email isn't a safe replacement, since anybody can hash a list of known addresses and compare.

This is still personal data: with an exact date, a small town and one purchase, you can often find the person. So the copy gets an owner and an end date.

### Q11. (Senior) In your company, twelve services and all developers use the same database login, which owns every table. How do you change that without an outage?

Step by step, from the outside in, and with a way back at each step.

First I find out who connects: `application_name`, addresses, and the connection log. There's always a forgotten script.

Then each service gets its own login. At first they're all members of the old role, so they can do almost everything as before. One exception: a table that a service creates now belongs to the new login, so migrations stay on the old role until the end. Now the logs show who does what.

Next I collect which tables each service really uses, for some weeks, including the end of a month. From that I write grants, and take a service out of the old role, starting with the least important. If something fails, putting it back is one command.

Last, migrations move to the owner role, and the old password is changed. That's the moment when the forgotten script shows up.

> [!SENIOR]
> Say how you measure progress: the number of connections per day that still use the old login. When it has been zero for a full month, including the month-end jobs, you can turn it off.

### Q12. (Senior) Some of your team want row-level security for customer data, others say filters in the code are enough. How do you decide?

I'd ask how many ways lead to the data.

With one application, a central data layer that always adds the filter, and good tests, the code is enough for many products, and it's simpler to debug. With several services, reports and people who write SQL by hand, somebody will forget the filter. Then the rule belongs where all of them pass.

The costs are real. Results are empty without an error, each job needs the setting, plans must be checked as the right role, and people have to learn it. If the application connects as the owner, we'd have the costs without the protection.

I'd use both for data that hurts when it leaks: the filter in the code, and the rule as the wall behind it. And I'd start with three tables, not sixty, and measure the effect on the slowest pages.

## Problem solving

### Problem 1: Design the access

A chain of vet practices has 40 locations and one database. Receptionists see appointments of their own location. Vets see the medical records of all animals, but may change only those of their own location. The accountant needs the income per location and month. A nightly job exports everything to a warehouse. Which roles, rules and views do you create?

#### Solution

**Roles.** `vet_owner` for migrations. `vet_app` for the application, which is where receptionists and vets log in through the app. `vet_finance` for the accountant's tool. `vet_export` for the job.

**Rows.** The app sets the staff id per transaction. A definer function returns the locations of this person once, inside `(select ...)`.

- `appointments`: one policy for all commands, location in my locations.
- `records`: a policy `for select` for anyone whose job is vet, and separate policies for `insert` and `update` that allow only my locations. Without the split, "may read all" would also mean "may change all". There's no policy for `delete`, so nobody can.

**Finance.** A view with location, month and sum, owned by `vet_owner`, and no right on any table. No animal, no owner's name. This view shouldn't have `security_invoker`, because the accountant has no rights below.

**Export.** This job must see every row. Give it a read-only role with `bypassrls`, a network rule that allows only the job's address, and its own logging. With the app role it would export an empty file and be green.

**Test.** Two locations, three people, and for each the expected number of rows in each table, run as `vet_app`.

### Problem 2: The empty dashboard

After a release, the support dashboard shows zero open tickets for everyone. No error in the log. The release added row rules to `staff_countries`, "to protect it as well". The policy on `tickets` contains a subquery on that table. What happened, and what do you do?

#### Solution

The subquery in the policy of `tickets` runs with the rights of the caller. `staff_countries` now has rules on, but no policy for the support role. So the subquery finds nothing, no country is allowed, and no ticket is visible.

At once: `alter table staff_countries disable row level security`. It's a short command, so run it with a `lock_timeout`. The dashboard comes back.

Then the real fix: move the lookup into a `security definer` function with a fixed `search_path`, owned by the owner of `staff_countries`. The policy calls it, and the support role needs no right on `staff_countries` at all.

For the pipeline: a test that counts visible tickets for a known person, as the application role.

## Recap

- The application uses a role that owns nothing. Migrations use the owner.
- `grant on all tables` is for now. Default privileges are for later, and belong to the role that creates the tables.
- Tables start closed, functions start open to everyone.
- Row rules fail silently: no rows, `UPDATE 0`, no error.
- Owners, superusers, plain views and definer functions skip the rules. Unique checks see all rows.
- In a policy, compute the allowed values once with `(select ...)`. A function on a column runs per row.
- Tell Postgres the user per transaction with `set_config(..., true)`.
- Views hide columns, policies hide rows. A masked row is still personal data.
- Check plans and tests as the application role. Under a rule, an index on `lower(...)` may no longer be used.
