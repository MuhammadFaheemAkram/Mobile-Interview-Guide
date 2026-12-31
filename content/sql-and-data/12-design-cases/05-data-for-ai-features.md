---
title: Data for AI Features
summary: "Documents and events for search, an assistant and a model of your own: values as they were known at the time, a log of what was shown, rights on each document, freshness per use, and test data that stays out of training."
level: senior
tags: [data-engineering, ai, rag, training-data, system-design]
checked: 2026-12-30
---

## Overview

A hotel site trains a model that puts hotels in a better order. The test takes pairs of hotels, one that was booked and one that wasn't, and asks how often the booked one gets the higher score. A coin would reach 50%.

```text
in the test, on six weeks of old searches    74%
live, two weeks later                        63%
```

The model code is fine. This is the table that it learned from:

```sql
select s.booked, coalesce(p.bookings_90d, 0) as score
from showings s
left join (
  select hotel_id, count(*) as bookings_90d
  from bookings
  where booked_on > date '2026-12-14' - 90
  group by hotel_id
) p using (hotel_id)
where s.shown_on >= date '2026-11-02'
```

"Bookings in the last 90 days" sounds harmless. But it's counted back from **today**, and the searches are from the six weeks before. A search of 10 November that ended in a booking gets a number in which that booking is already included. The model was allowed to look at the answer. Live, on the morning of the search, nobody knows it.

I built this with 360,000 invented showings. Counted as known on the day of each search, the same number reaches 63% in the test too. The test had promised something that never existed.

> "We book hotels online and want AI in three places: better ranking in search, an assistant that answers questions about a hotel, and later a model of our own. Design the data for it."

Interviewers use this case to see if a data engineer can serve AI teams without becoming one. They push on four points: what was known when, how fast a change arrives, who allowed the use of a text, and how you know that an answer is right. The models themselves, chunking and vector search are in the AI Engineering track, above all in RAG in Production. The six steps come from The Data Design Framework.

## Step 1: Ask first

| You ask | They answer | What it changes |
| --- | --- | --- |
| Which decision does each feature take? | Order of 25 hotels. An answer such as "the pool is closed until May". The own model: "we'll see" | Two real uses. The third gets a place, not a system |
| What does a wrong answer cost? | A bad order: a bit of revenue. "Pets are welcome", and they aren't: an angry guest at the desk | The assistant's sources need to be fresh and named |
| How old may the data be? | Prices: never old. House rules: an hour. Reviews: a day | Prices aren't part of this at all, see step 5 |
| Whose texts are they? | Hotels, guests, and a company that sells descriptions | Rights belong on every document |
| Who judges if an answer is right? | "The AI team?" | The support team, with a set of questions that they own |
| What may we use for training? | Nobody had asked | A column that says no until somebody says yes |

The last two rows are the typical gaps. Search works without them for a demo. Then a lawyer or an angry hotel owner asks, and there's nothing to look up.

**Out of scope:** booking itself, fraud, and choosing the model.

## Step 2: Sums that decide something

```python
hotels = 90_000
pieces = hotels * (12 + 60)               # house text, plus one per review
tokens = pieces * 200
print(f"{pieces / 1e6:.1f} million pieces, {tokens / 1e9:.1f} billion tokens")
print(f"embed all of it: {tokens / 1e6 * 0.02:.0f} dollars")
print(f"vectors, 512 half-precision numbers: {pieces * (2 * 512 + 8) / 1e9:.1f} GB")

searches, results = 1_500_000, 25         # a day
rows = searches * results
print(f"{rows / 1e6:.1f} million shown results a day, "
      f"{rows * 40 / 1e9:.1f} GB stored, suppose 40 bytes each")
print(f"13 months: {395 * rows * 40 / 1e12 * 23:.0f} dollars a month at 23 per TB")
changes = hotels * 0.02 * 4 + 25_000      # house texts, plus new reviews
print(f"{changes:,.0f} pieces change a day, {changes / 86400:.1f} a second")
```

```text
6.5 million pieces, 1.3 billion tokens
embed all of it: 26 dollars
vectors, 512 half-precision numbers: 6.7 GB
37.5 million shown results a day, 1.5 GB stored, suppose 40 bytes each
13 months: 14 dollars a month at 23 per TB
32,200 pieces change a day, 0.4 a second
```

A **token** is a piece of a word, and an **embedding** is a list of numbers that stands for the meaning of a text. The price of 0.02 dollars per million tokens is that of a small OpenAI embedding model in December 2026.

- **Embedding everything costs 26 dollars.** *So a better recipe for the index is a normal Tuesday job. Nothing here needs to be saved for fear of the price.*
- **The vectors fit in the memory of one server.** *Postgres with a vector extension is enough to begin with.*
- **The log of what was shown is the largest table, and it costs 14 dollars a month.** *There's no excuse for not having it. It also can't be bought or built later.*
- **0.4 changes a second.** *Volume is no problem. A single change that never arrives is.*

## Step 3: What is one row?

| Table | One row is | Why it exists |
| --- | --- | --- |
| `documents` | One version of one text, with source, rights and dates | The one place that all AI uses read from |
| `shown_results` | One hotel at one position in one search | What people could choose, and what they chose |
| `hotel_days` | One hotel on one day, with its numbers as known that morning | Learning without looking into the future |
| `test_questions` | One question with the right answer, its source and its author | Knowing if it works |

**`shown_results` is the table that beginners forget.** Clicks alone tell you what people took. They don't tell you what people saw and left. To learn an order, a model needs both. So for each search we store the hotels, their positions, whether the row was really visible on the screen, the version of the ranking, and what happened after.

**`hotel_days` is history in small pieces.** Each morning, one row per hotel is added and never changed: bookings in the last 90 days, average review, number of photos. 90,000 rows a day are nothing. With it, "what did we know on 10 November?" is a join. Start it early: old bookings can be counted again, but a number of photos that was overwritten can't.

The pieces of text and their vectors are a third kind of thing: a copy that can be made again from `documents` at any time. I don't treat them as data that I must protect, only as an index.

## Step 4: The drawing

```mermaid
flowchart TD
  T["Texts, reviews"] --> D["Documents with rights"]
  E["Searches, bookings"] --> H["Shown results, hotel days"]
  D -->|1| I["Search index"]
  D -->|2| L["Training sets"]
  H -->|2| L
  I --> A["Assistant"]
  L --> R["Ranking model"]
```

1. **Serving.** A hotel changes a rule. The change becomes a new version in `documents`, and a job updates the pieces in the index within minutes. How one document is replaced safely is the subject of RAG in Production.
2. **Learning.** Once a month, SQL builds a training set from both sides, for a fixed period, with a name and a version.
3. **Forgetting.** A guest withdraws a review. The row in `documents` gets a date of deletion. The index drops it in minutes, the next training set doesn't contain it, and old training sets have an end date.

**Trace one change.** On Monday at 9:10, a hotel writes "The pool is closed until 1 May". Version 4 of its house text lands in `documents` at 9:10, and the piece with the pool is replaced at 9:12. At 9:30, a guest asks about swimming, and the answer names the text and its date. Version 3 stays in the table. When somebody asks why the assistant said "open" on Sunday, we can show it.

> [!NOTE]
> **Coming from mobile or backend:** the index is a cache and `documents` is the server's truth. You'd never repair a cache by hand. You'd delete it and fill it again. If the team ever says "we can't rebuild the vectors, there are manual corrections in them", the truth has moved to the wrong place.

## Step 5: Decisions with a price

### Values as they were known

The repair for the opening is a join on time. For each showing, take the newest row of `hotel_days` that isn't later than the day of the search:

```sql
select s.showing_id, s.booked, d.bookings_90d
from showings s
asof left join hotel_days d
  on d.hotel_id = s.hotel_id
  and d.day <= s.shown_on
where s.shown_on >= date '2026-11-02'
```

`left` keeps the showings of a hotel that has no row yet. Without it, they'd vanish in silence. `asof join` exists in DuckDB and, with its own syntax, in Snowflake and ClickHouse. In Postgres, a `left join lateral` with `order by day desc limit 1` does the same. The row of a day holds only bookings from **before** that day, so nothing leaks through midnight. This is called a **point-in-time join**, and it gave the honest 63%.

| Option | Good | Bad |
| --- | --- | --- |
| Join with today's values | Easy | The answer leaks into the question |
| **Daily rows, joined by time** | New values can be tested on old searches | A day is the finest step |
| **Log the values used at the search** | Exactly what the model saw live | Only for values that existed then |

I take the last two together. The live service writes the values that it used into `shown_results`. For a new idea, I compute the past from `hotel_days`. If the two disagree for the same day, the code for learning and the code for serving compute something differently. That's a common and silent reason for a model that disappoints.

### One document table, with rights

Every text has columns that no model looks at, but a lawyer does: who gave it, for what it may be used, and until when. `current_documents` is a view with the newest version of each document, so that version 3 of a house text can't come back into an answer:

```sql
select kind,
  count(*) as docs,
  count(*) filter (where may_answer
    and coalesce(show_until, '9999-12-31') >= today
    and deleted_at is null) as answer,
  count(*) filter (where may_train
    and coalesce(show_until, '9999-12-31') >= today
    and deleted_at is null) as train
from current_documents,
  (select date '2026-12-30' as today)
group by kind
order by kind
```

```text
kind          docs  answer  train
bought text      1       0      0
guest mail       1       0      0
guest review     3       2      1
house text       1       1      1
```

Six documents, three may be used in an answer, two for training. The bought description has expired. The mails of guests are in the table so that the rule "never" is written down.

Showing and training are **two permissions**. A guest who writes a review expects other guests to read it. That it teaches a model may need another sentence in the terms, and the answer depends on the country. The default for a new source is false for both.

**Refused:** each team collects its own texts. It's faster for a month. Then a hotel leaves the platform, and somebody must find its texts in four places.

### How fresh, per use

| Data | May be this old | So |
| --- | --- | --- |
| Price, free rooms | Not at all | Never in the index. The assistant asks the booking service |
| Deleted or no longer allowed | 5 minutes | Goes first in the queue |
| House rules, closed pool | 1 hour | A message for each change, plus a nightly comparison |
| Reviews, ranking values | 1 day | The nightly job |
| Training sets | 1 month | A named version |

The first line saves the most trouble. If a price stands in a text that the model reads, it will be quoted, and it'll be wrong by the evening. Remove such numbers from documents where you can.

### Test data stays out

The support team writes 400 real questions with the right answer and the document that contains it. Three rules keep them useful:

- **Never train on them.** Their documents and hotels are on a list, and the job that builds training sets checks it.
- **Split by time.** The model learns from September and October and is tested on November. A random split puts the same guest and the same week on both sides.
- **Look after them.** When a hotel changes its rule, the right answer changes. A question whose document has a new version goes back to its author.

> [!SENIOR]
> Give each training set and each test a small sheet: period, SQL commit, number of rows, ids of the source versions, rows left out and why, end date. When somebody asks in June why the model likes seaside hotels, you can build the same table again. Table formats keep old versions only for a limited time, so a reference such as "version 812" alone isn't enough after a cleanup. Store the ids, or a copy.

## Step 6: When it's wrong

### Nine days of silence

The hotels' texts come from a partner's interface. One day, it starts to answer each request for changes with "nothing new". No error, status 200. Our job is green each hour. For nine days, the assistant tells guests about breakfast times that no longer exist.

A test that counts errors sees nothing. These would:

1. **Count changes per day and source.** On normal days 2% of the hotels change something. Zero for 24 hours is an alarm.
2. **Measure the delay.** For each piece in the index: time in the index minus time of change at the source. Watch the slowest 5%.
3. **A test document.** One invented hotel, not visible to guests, whose text changes each hour: "The code of the day is 4711." A job asks the search for it and measures how long the old code comes back. It tests the whole way, from the source to the answer, in one number. If the partner's side can't be tested like this, start it at our own door and know the gap.
4. **Compare with something else.** A nightly comparison through the same interface believes the same wrong answer. Once a week, take the partner's full export and compare all ids and dates with `documents`.

### The backfill, and the thing without one

The repair itself is easy. Fetch all texts of the nine days, store them as new versions, rebuild those pieces. It costs cents. Then look at what was said in those days: the assistant's answers are stored with the ids of the documents that they used. So I can list the answers that quoted an old version, and support can write to the guests whose booking depended on it.

Now the other direction. In spring, the team wants to know if the photo at the top matters. **Which photo was shown wasn't logged.** No job can produce that. Texts can be fetched again, vectors computed again, daily values built from old bookings. What a person saw on a screen in October is gone.

> [!WARNING]
> Before you build any model, write the log of what was shown. It has a waiting time: three months of data need three months. The same is true for daily values that the source overwrites. Nearly everything else can be bought, rented or computed again.

### Other failures

| What fails | What it looks like | Who notices |
| --- | --- | --- |
| The app logs 25 results as shown, but only 6 fit on the screen | Hotels at the bottom seem unloved | Clicks per position, per app version |
| The model learns from its own order | The top stays the top, new hotels never rise | Share of new hotels in the first five places |
| The source sends an empty list | All hotels "deleted" at night | A brake: stop if more than, say, 2% would go |
| A test question gets into training | The score rises by ten points | A comparison of ids before each training |

The second row has a price that somebody must agree to. For a small part of the searches, say 1%, two neighbouring hotels change places at random. That costs a little revenue and tells us what people choose when the order isn't ours.

**What I gave up.** The own language model has no pipeline of its own, only columns that keep it possible. The ranking is a day behind. And the assistant refuses questions about prices in texts, which some people will find strange.

## Pitfalls and interview traps

> [!TRAP]
> **Joining old events with today's values.** The test looks brilliant and the live result doesn't. Ask for each column: "Did we know this at that moment?"

> [!TRAP]
> **Storing only clicks.** Without what was shown, at which position and whether it was visible, nobody can tell "not wanted" from "never seen".

> [!TRAP]
> **Putting prices and free rooms into the index.** They change faster than any index. Let the assistant ask the system that knows them.

> [!TRAP]
> **"It's on our server, so we may train on it."** Showing, answering and training are different uses. If there's no column for it, you can't take one document back.

> [!TRAP]
> **Buying a feature store and a vector database first.** One table per day and one Postgres carry this company for a long time. The missing things are a log of what was shown and 400 good questions.

## Interview questions

### Q1. Design the data foundation for AI search, an assistant and a future own model. Give the overview.

I'd ask first which decision each feature takes and what a wrong answer costs. For "a model of our own later", I keep the way open and don't build a system.

The base is one table of documents with versions, source, rights and dates. From it, a job keeps the search index fresh in minutes. The index is a copy that I can rebuild at any time.

The second part is events: for each search, what was shown at which position, and what the person did. This has to start first, because it can't be created later.

Third, daily values per product or hotel, stored as they were known each morning. With these, training sets can be built without looking into the future.

And a set of a few hundred questions with right answers, owned by people who know the business, that never goes into training.

Prices and stock stay out. The assistant asks the live system for them.

### Q2. A ranking model is much better in the offline test than live. What do you suspect first?

That the training data knew something that wasn't known at the moment of the decision. The usual case: old events are joined with today's values, for example "bookings in the last 90 days" counted from now. Then the result that the model should predict is already in the number.

I'd take ten rows and check by hand, for each column, when the value was created. Then I build the set again with a join on time: for each event, the newest value that's older than the event. If the test result falls to the live level, that was it.

Second, the same value may be computed in two ways, once in SQL for learning and once in the service. I compare the logged live values with the computed ones for one day.

Third, the split. If training and test were divided at random, the same person or week is in both. I'd test on the weeks after the training period.

### Q3. Which events must you log before anybody builds a recommendation or ranking model?

What was shown, not only what was clicked. For each request: an id, the items in their order, the position of each, whether it was really visible on the screen, the version of the ranking, and the values that it used. Then the click, the purchase, the return, with the same request id.

Without the things that weren't chosen, the model has no counterexample. Without the position, it learns that the first place is attractive. Without "visible", it believes that people disliked things they never scrolled to.

I'd do this months before the first model, since the past can't be logged afterwards. The amount is small: 40 million rows a day may be a gigabyte or two when stored in columns.

I also keep it private: the request has a session id, and the link to a person has an end date. A ranking model rarely needs to know who somebody was a year ago.

### Q4. What is wrong with this training table?

```sql
create table training as
select v.user_id, v.item_id, v.viewed_at,
  u.total_spent, i.avg_rating,
  p.item_id is not null as bought
from views v
join users u using (user_id)
join items i using (item_id)
left join purchases p using (user_id, item_id);
```

`total_spent` and `avg_rating` are today's values. For a view in March, they include everything that happened after, also the purchase itself. The model learns from the future.

The join with purchases has no time either. A purchase from before the view counts as its result. And a person who bought the same item twice makes two rows for each view.

The table takes only things that were viewed. What was offered and ignored is missing.

It isn't repeatable: no period, no version. Next week, the same statement gives another table.

And inner joins drop users who were deleted, which may be right for privacy, but then somebody should have decided it.

I'd join values by time, count a purchase only within, say, a day after the view, reduce it to one row per view, and store the period and the commit with the table.

### Q5. How fresh does the data for an AI assistant have to be?

It depends on what an old answer costs, so I set it per kind of data and not for the whole system.

Prices and stock: never from an index. The assistant calls the service that knows them. Deletions and lost permissions: minutes, and they go before all other work in the queue. Rules and opening hours: an hour. Reviews: a day is fine.

Then I measure it, because a green job doesn't prove it. For each piece I store when the source changed and when the index had it, and I watch the slowest five percent. I also like a test document that changes each hour, with a job that asks the search for it. That gives one number for the whole way.

And the answer shows its age. "According to the hotel's text of 3 December" lets a person judge for themselves. If a source hasn't sent anything for a day, I'd like the assistant to know that, too.

### Q6. How do you handle rights and licences for documents used by AI features?

Each document has columns for it: who gave it, for which use, until when, and when it was withdrawn. The uses are separate: show it, answer from it, train on it. A new source starts with no for everything.

The jobs that fill the index or build a training set filter by these columns. So it's one place, and a test checks that no piece in the index belongs to a document without permission.

Withdrawing is the real test. For the index it's easy, it's gone in minutes. For a training set, the next version doesn't contain it, and old versions are deleted after some months. For a model that has already learned from it, I'd ask the lawyer before we train and not after.

I keep the terms under which a text came in as a version as well. If the company changes its terms in May, a review from March still lives under the old ones.

### Q7. How do you build and protect evaluation data?

I start with real questions from the search log or the support team, a few hundred, across the topics that matter, with the rare and expensive ones over-represented. People from the business write the right answer and name the document that proves it.

Then I protect it. The ids are on a list, and the job for training sets refuses them. I also look for near copies, since the same review can stand on two pages. For models that learn from events, the test period lies after the training period.

It gets old, too. If a document changes, its question goes back to the author. I'd rather have 300 correct questions than 3,000 of which a tenth is wrong.

And I keep a part that nobody looks at in daily work. If the team tunes on the same questions for half a year, the score rises and the product doesn't. A new sample from real traffic each quarter shows the difference.

### Q8. Do you need a feature store?

A feature store keeps the values that models use, once for training with history and once for serving with a quick lookup, and it makes sure that both are computed in the same way.

For one or two models I don't need the product. A table with one row per item and day covers the history. The newest row goes into Postgres or Redis for the live service. What matters is that both come from the same code.

I'd think about it when five or more teams share the same values, when values must be fresh within seconds, or when we've twice had a model that failed because training and serving differed.

What I'd do on day one, with or without the product: log the values that the live model used. This lets me compare them with the computed ones, and it's the best training data that we can have.

So my answer is usually: the idea yes, the product later.

### Q9. A user asks you to delete their review and everything made from it. What happens in your pipeline?

The row in the documents table gets a date of deletion, and the text itself is removed. A message starts the job for the index, before all normal updates, and its pieces and vectors are gone in minutes. Cached answers that used it are dropped by the document's id.

The training sets that contain it are found by the ids that each set stores. The next version is built without it, and older ones are deleted at their end date. If the user has the right to faster deletion, I rebuild the set now, since it's one SQL job.

Logs of answers may quote the review. They have a short life, and I can search them by document id. Backups run out after a fixed time, and after a restore the deletions are applied again.

For models that were trained on it, there's no delete button. So I'd agree with the lawyer beforehand on what we promise, and train on reviews only if people have said yes.

Last, a check: search for a sentence of the review in all places. An invented review takes this path each month as a test.

### Q10. The company wants an assistant that turns questions into SQL on the warehouse. What do you prepare?

The data before the model. If five tables could mean "revenue", a person guesses, and a model guesses faster. So I'd give it a few modelled tables with clear names, a description per column, and one definition for each number.

There are measurements that support this. In a small test that dbt Labs published in April 2026, plain text-to-SQL was right in about 65% of the runs. With a few well-modelled tables it reached 84 and 90%, depending on the model. It was only eleven questions, and the company sells tools in this field, so I take the direction and not the number.

Then limits: a role that can only read these tables, a maximum of bytes or seconds per query, and no personal data.

The answer shows its SQL and the definition that it used. And I'd build a test set of real questions with right results, and run it for each change of the model or the tables. For questions outside of the prepared area, "I can't answer this" is the right result.

### Q11. Your new embedding model is better. How do you change it without breaking search, and what does the data side need for it?

The vectors of two models can't be compared, so I need a second index beside the first. The pieces are built again from the documents table. For six million short pieces that costs tens of dollars and some hours. The limit is usually the provider's rate, not the money.

During that time, new changes go into both indexes. I run the test questions against both, and send a copy of real searches to the new one without showing the result. Then I switch with one setting and keep the old index for a week.

What the data side must have ready: the original texts with versions, so nothing has to be fetched from partners. The recipe as code with a version: loader, size of pieces, model. And the test questions.

If somebody has corrected pieces by hand in the index, this plan fails. So corrections go into the documents table or not at all.

### Q12. An AI team asks for "all our data" for a model of its own. How do you respond?

With interest and with questions. What should the model do that a bought one with our documents in the prompt can't? How would we know that it works? Often, the honest answer is a better search or a small model on events.

If the need is real, I offer a path in steps. First, a list of sources with rights: which texts may be used for training at all. That usually makes "all our data" a lot smaller, and it's better to know this in week one.

Then a first set, with a fixed period, without personal data where possible, without doubles, with a sheet that says what's in it. Text from customers' mails doesn't go in just because it's there.

And a test set first, not last.

I'd also ask who owns the model in a year: who trains it again, who answers when a customer finds their own sentence in it. If nobody raises a hand, we've saved a lot of money. This isn't a no. It's the same list I'd use for any data product.

## Problem solving

### Problem 1: The unloved hotels

After an app update, the ranking model is trained again. In the next weeks, hotels at positions 7 to 25 sink further, also good ones. The log has 25 rows for each search. Before the update, a row was written when a hotel became visible on the screen. What happened, and what do you do?

#### Solution

The new app writes all 25 rows **when the list is loaded**. Most people see six or seven. So for the model, a hotel at position 15 was shown a hundred thousand times and nearly never clicked. It learns "unloved", puts it lower, and the next log confirms it.

**Proof:** clicks per shown row, by position and app version. In the old version, the share falls gently, because a row meant "seen". In the new one, it drops sharply after the first screen. Also: the number of shown rows per search. If it jumped from 9 to 25 on the day of the release, there it is.

**Now:** put the model of before the update back. Mark the rows of the new version as "loaded", not "seen", and leave them out of training. They can't be repaired, because the phone never said what was visible.

**Then:** the app sends "visible for at least half a second" as its own event. The column says which kind of row it is, so nobody mixes them up again.

**So it doesn't return:** a nightly check of shown rows per search and of clicks per position for each new app version. And training refuses versions that haven't passed it.

### Problem 2: Plan the first eight weeks

A company with 30 people sells spare parts for coffee machines. They have manuals as PDF, 4,000 products, a shop, and mails from customers. They want "an AI that says which part fits". You're the only data person. What do you build first?

#### Solution

**The question behind it:** "Which part fits my machine?" That's mostly a table and not a text: machine, part, fits yes or no, from which year. If this table doesn't exist, no assistant can answer reliably.

**Weeks 1 and 2:** collect 150 real questions from the mails, without names, and let a technician write the right answer. That's the test set, and it shows what people really ask. Start logging what the shop's search shows and what's clicked.

**Weeks 3 to 5:** the table of machines and parts. A model may read the PDFs and suggest rows. A technician confirms them, first for the 30 machines that cause most of the questions. Each row keeps the source, with document and page.

**Weeks 6 and 7:** the manuals as `documents`, with version and permission. An index in the existing Postgres. The assistant looks into the table first, and into the text for "how do I change it?".

**Week 8:** run the 150 questions. Wrong part named: that must be close to zero, since it causes a return. "I don't know, ask us": acceptable for a third of the questions.

**Not built:** a vector database, a feature store, training. The best investment in this plan is the technician's time.

## Recap

- Ask for each column if it was known at that moment. Join old events with the values of that day.
- Log what was shown, where, and if it was visible. It can't be made later.
- Keep one table of documents with versions, sources and rights. The index is a copy that you can rebuild.
- Answering from a text and training on it are two permissions, and the default is no.
- Set freshness per kind of data. Prices and free rooms never go into an index.
- Silence from a source is a failure. Count changes per day, and let a test document measure the whole way.
- Test questions belong to people from the business and never go into training. Split by time.
- Each training set has a sheet: period, commit, rows, source ids, end date.
- Changing the embedding model is cheap if the original texts and the recipe are stored.
- Start with one Postgres, one table per day and a few hundred good questions.
