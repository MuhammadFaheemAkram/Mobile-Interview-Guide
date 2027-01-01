---
title: "Search on the Phone"
summary: "Search by meaning over notes or photos without a network: vectors in SQLite, brute force with measured times, FTS5 beside it, an index that survives being killed, and a model change without empty results."
level: advanced
tags: [ai, on-device, embeddings, sqlite, fts5, search]
checked: 2026-12-31
---

## Overview

A boat owner opens the logbook app in a harbour without a network and types `motor won't start`. The app says "No entries". The log says something else:

```text
SQLite error: fts5: syntax error near "'"
```

SQLite read the apostrophe as part of its query language, and a `catch` turned the error into an empty list. After the fix there is one hit: "Motor oil changed, 4.1 litres". The entry the owner needs says "Engine dead at the lock, turned the key, only a click". It shares no word with the question.

So there are two problems here. The first is a bug. The second is a limit of word search, and it's the reason to add **search by meaning**: a small model turns each note and each question into a list of numbers, an **embedding** or **vector**, and texts with similar meaning get similar numbers. All of it can run on the phone, with the notes staying there.

The Embeddings Explained and Keyword and Hybrid Search topics in the AI Engineering track teach the method for servers. A phone changes the answers. There is one user, a few thousand items, one SQLite file, and a system that stops your work when it likes.

Interviewers ask:

- Do you need a vector database on a phone?
- How do you index 5,000 old notes without making the phone hot?
- What happens to the index when the model changes?

## How it works under the hood

### Four parts, one file

```mermaid
flowchart TD
  A["Note saved"] -->|at once| B["Word index"]
  A -->|later| D["Vectors"]
  B --> G["Merge two rankings"]
  D --> G
  G --> H["Results"]
```

- **Notes**: your normal table, the only truth.
- **Word index**: SQLite's full-text module **FTS5**. Updated in the same transaction as the note, so a new note can be found at once.
- **Vectors**: one row per note and model. Filled later, in the background.
- **Merge**: both searches give a ranking, and the two rankings become one.

Everything except the notes can be rebuilt. That makes repairs and model changes much simpler.

### Brute force is enough, up to where?

The simplest vector search compares the question with **every** vector and keeps the best ones. It's called brute force. It's exact, it needs no index, and deleting a note is deleting a row.

These times are from one core of a server processor (Intel Xeon, 2.6 GHz), with vectors of 256 numbers, 4 bytes each, already in memory. The code is a double loop in C, best of seven runs:

| Vectors | Memory | Plain loop | With vector instructions |
| --- | --- | --- | --- |
| 5,000 | 5 MB | 1.4 ms | 0.2 ms |
| 20,000 | 20 MB | 5.7 ms | 1.9 ms |
| 100,000 | 102 MB | 29.5 ms | 11 ms |
| 500,000 | 512 MB | 144 ms | 55 ms |

With 768 numbers per vector, memory is three times as high, and times were a little more than that.

**A phone is different.** Its processor, memory speed and temperature aren't those of this server, so don't quote these numbers for a phone. What carries over is the shape: time grows in a straight line. Run the same loop on the oldest phone you support.

For one person's notes, that settles it. Five thousand notes in three pieces each are 15,000 vectors. Turning the **question** into a vector will usually take longer than comparing it with all of them.

The language matters too. Plain Python took 118 ms for 20,000 vectors, about 20 times the plain C loop. In an app, use the platform's vector functions or a small native function.

So does reading. Loading 50,000 vectors from SQLite took 62 ms in the same test. Load them once when the search screen opens, and let them go when it closes.

### When brute force ends

Before you look for a cleverer index, make the pile smaller:

1. **Filter first.** One boat, one folder, the last year: ordinary SQL, before any vector is read.
2. **Shorter vectors.** Some models allow you to cut a vector and normalise it again. Google's EmbeddingGemma 2 gives 768 numbers and allows 512, 256 or 128 (December 2026).
3. **Smaller numbers.** One byte per number in place of four. Compare quality before and after.

After that comes approximate search, which looks at a part of the data and sometimes misses a good hit. SQLite's own project has an extension for it, **Vec1**, at version 0.8 in October 2026. It's one more native library for each platform, so ask for a measured reason first.

### Where the vectors come from

| Source | Good | Watch |
| --- | --- | --- |
| System model (Apple's Natural Language, ML Kit on Android) | Nothing for you to ship | May be missing or change, ML Kit's is a preview |
| Your own small model | Same on all phones, version is yours | Download, memory |
| Your server | Strong model | Every note leaves the phone |

EmbeddingGemma 2 is an example for the second row. Google says its text part needs about 191 MB of working memory on a Pixel 11 Pro when quantised, and the full model with images and sound about 567 MB. The licence is Apache 2.0 (December 2026). Because one model handles text **and** images, the question "red sail" can find a photo that has no caption.

### The index is a queue that never forgets

An app with 5,000 old notes gets this feature in an update. Suppose one note takes 40 ms on a mid-range phone. That's 200 seconds of full work, and longer when the phone gets warm. Nobody wants that at app start.

So the work needs three properties:

- **Small steps.** Take 50 notes, save, look whether you should stop.
- **No separate to-do list.** The question "which notes have no current vector?" is a query on the database. If the system kills the app after note 1,731, the same query continues at 1,732.
- **Newest first.** People mostly look for recent things. After 20 seconds the search is already useful.

Use the platform's scheduler, with charging as a condition: `BGProcessingTask` with `requiresExternalPower` on iOS, WorkManager with a charging constraint on Android. The condition says when the work **may** run. The system decides when it does, and perhaps not tonight. So also index a few notes while the app is open.

Until the index is complete, say so: "Search by meaning covers 1,731 of 5,000 notes".

### When the model changes

Vectors from two models can't be compared, even if they have the same length. The danger on a phone is special: with a system model, **you** didn't change anything. An update of the system did.

So store the model's name and revision with every vector. Apple's `NLContextualEmbedding`, for example, has `modelIdentifier` and `revision`.

If you own the model, keep the old one while the new index grows, and switch when it's complete. That costs disk space for two models and two sets of vectors for some days. If the old model is gone, you can't embed questions for the old vectors any more. Then use word search alone and rebuild.

> [!SENIOR]
> Say this unasked: the switch is a decision with a number. For example "use the new model when it covers all notes of the last year and at least 95 percent of the rest". And before the switch, both models answer the same 40 questions with known right notes. A newer model isn't automatically better for short, half-finished notes in three languages.

### An answer in place of a list

If you want a sentence on top ("Last oil change: 4 May"), give the best five notes with their ids to a small language model and ask it to answer only from them, with the id. Check by code that the id was among the five.

Show the notes first and the sentence when it arrives, because the notes are right even when the sentence isn't. If the best match is weak, don't ask the model at all.

> [!NOTE]
> **Coming from mobile or backend:** it's close to offline sync: a table of truth, a derived table, and a query that finds what is missing.

Before you build any of this, look at what the system offers. On iOS 27, `SpotlightSearchTool` lets a language model session search your app's Core Spotlight index, on devices with Apple Intelligence. On Android, the Jetpack library AppSearch can store and compare `EmbeddingVector` values, and ML Kit's embedding API is made to fill them (preview, December 2026). Both save work and take away control over model and ranking.

## Code examples

### Two bugs of the word search

The Python parts run anywhere with SQLite and FTS5. The SQL is the same in your app.

```python run=s
import sqlite3

db = sqlite3.connect(":memory:")
db.executescript("""
create table notes(id integer primary key, body text, version int default 1);
create virtual table notes_fts using fts5(
    body, tokenize = 'unicode61 remove_diacritics 2');
""")
NOTES = [
    "Engine dead at the lock, turned the key, only a click",
    "Replaced impeller P/N 21951346, spare is under the bunk",
    "New battery, engine starts at once",
    "Diesel 62 litres at the marina in Växjö",
    "Motor oil changed, 4.1 litres",
]
for number, body in enumerate(NOTES, 1):
    db.execute("insert into notes(id, body) values (?, ?)", (number, body))
    db.execute("insert into notes_fts(rowid, body) values (?, ?)", (number, body))

def words(query):
    sql = "select rowid from notes_fts where notes_fts match ? order by rank"
    return [row[0] for row in db.execute(sql, (query,))]

for typed in ("motor won't start", "P/N 21951346", "motor -oil", "Vaxjo"):
    try:
        print(typed, "|", words(typed))
    except sqlite3.OperationalError as error:
        print(typed, "|", error)
```

```text output
motor won't start | fts5: syntax error near "'"
P/N 21951346 | fts5: syntax error near "/"
motor -oil | no such column: oil
Vaxjo | [4]
```

Passing the text as a parameter protects you from SQL injection. It doesn't help here, because the **value** itself is a small language with quotes, minus signs and column names. So wrap each typed word in double quotes, and double any quote inside it.

```python run=s
def safe(typed):
    parts = ['"' + w.replace('"', '""') + '"' for w in typed.split()]
    return " OR ".join(parts)

print(safe('motor won\'t'))                # -> "motor" OR "won't"
print(words(safe("motor won't start")))    # -> [5]
print(words(safe("P/N 21951346")))         # -> [2]
```

No more errors, and the wrong note. "starts" in note 3 doesn't count as "start" either: the default tokenizer cuts text into words and doesn't know grammar.

### Vectors beside the words

Real vectors come from a model. These have four invented numbers, for trouble with the engine, electrics, supplies and parts, so that you can check the result by eye. A row holds the model's name, the version of the note, and the numbers as bytes.

```python run=s
import math
from array import array

db.execute("""create table vectors(
    note_id int, model text, version int, vector blob,
    primary key (note_id, model)) without rowid""")

def pack(numbers):
    length = math.sqrt(sum(n * n for n in numbers))
    return array("f", [n / length for n in numbers]).tobytes()

INVENTED = {1: [9, 6, 0, 1], 2: [2, 0, 0, 9], 3: [5, 8, 0, 3],
            4: [0, 0, 9, 0], 5: [1, 0, 8, 1]}
for note_id, numbers in INVENTED.items():
    db.execute("insert into vectors values (?, 'small-1', 1, ?)",
               (note_id, pack(numbers)))

def nearest(question, model, top=3):
    q, scored = array("f"), []
    q.frombytes(question)
    sql = "select note_id, vector from vectors where model = ?"
    for note_id, blob in db.execute(sql, (model,)):
        v = array("f")
        v.frombytes(blob)
        scored.append((math.sumprod(q, v), note_id))
    return [note_id for _, note_id in sorted(scored, reverse=True)[:top]]

question = pack([9, 5, 0, 0])              # "motor won't start"
print(nearest(question, "small-1"))        # -> [1, 3, 2]
```

Note 1 is first now. The vectors are normalised when they're saved, so a simple sum of products is enough for the comparison.

Now the merge. Each list gives points by **place**, not by score, because the two scores have nothing in common. The method is called Reciprocal Rank Fusion, and 60 is the usual constant.

```python run=s
def merge(*rankings, k=60):
    points = {}
    for ranking in rankings:
        for place, note_id in enumerate(ranking, 1):
            points[note_id] = points.get(note_id, 0) + 1 / (k + place)
    return sorted(points, key=points.get, reverse=True)

by_meaning = nearest(question, "small-1")
print(merge(by_meaning, words(safe("motor won't start"))))  # -> [1, 5, 3, 2]
print(merge(by_meaning, words(safe("21951346"))))           # -> [2, 1, 3]
```

The second line shows why the words stay: a part number has no meaning, only letters and digits, and there the word search puts note 2 on top.

Look at the first line again. The oil change is in second place, with exactly as many points as note 1, because it was "first" in a list of one weak hit. Joining the words with `OR` is generous. So ask for all words first, and use `OR` only when the question is a single word or the vectors are missing:

```python run=s
print(words('"motor" "won\'t" "start"'))        # -> []
print(merge(by_meaning, []))                   # -> [1, 3, 2]
```

### Find what is missing

This one query is the queue. It finds new notes, edited notes and all notes after a model change.

```python run=s
def waiting(model, limit=50):
    return db.execute("""
        select n.id, n.version from notes n
        left join vectors v on v.note_id = n.id and v.model = ?
        where v.note_id is null or v.version <> n.version
        order by n.id desc limit ?""", (model, limit)).fetchall()

print(waiting("small-1"))                  # -> []
db.execute("update notes set body = body || '.', version = 2 where id = 3")
print(waiting("small-1"))                  # -> [(3, 2)]
print(len(waiting("small-2")))             # -> 5
```

Save the vector with the version that you **read**, not the current one. If the user edits the note while the model is working, the numbers differ, and the note comes up again by itself.

### Getting a real vector

The Swift and Kotlin parts follow the official documentation of December 2026. The Swift part was run on a Mac, the Kotlin part was only compiled. Apple's sentence model gives an optional at two places, and both need an answer.

```swift
import NaturalLanguage

func vector(for text: String) -> [Double]? {
    guard let model = NLEmbedding.sentenceEmbedding(for: .english)
    else { return nil }              // no model: word search only
    return model.vector(for: text)
}
```

That `nil` can really happen. One developer reported in Apple's forum that the English sentence model couldn't be found on some phones with iOS 27. It's a single report without an answer from Apple, but code that force-unwraps this value would crash there.

On Android, a model of your own runs with LiteRT-LM:

```kotlin
val config = EmbeddingEngineConfig(
    modelPath = modelFile.path,
    backend = Backend.GPU(),
)
EmbeddingEngine(config).use { engine ->
    engine.initialize()
    val text = "title: none | text: " + note.body.trim()
    val vector = engine.computeEmbedding(
        listOf(InputData.Text(text))).embedding
    // cut, normalise, save with note.version
}
```

The start of the text isn't decoration. EmbeddingGemma 2 was trained with this one for stored texts and with `task: search result | query: ` for questions. Mix them up and you get no error, only a worse ranking.

## Pitfalls and interview traps

> [!TRAP]
> **Typed text straight into `MATCH`.** An apostrophe, a slash or a minus sign makes an FTS5 query fail or mean something else. Quote each word. And never turn a database error into "no results", because then nobody reports the bug.

> [!TRAP]
> **Vectors without a model name.** After a change of model, old and new vectors stand side by side. Nothing crashes, the results are just random. Name and revision belong in every row, and in the `where` of every search.

> [!TRAP]
> **Search by meaning always finds something.** The nearest note exists even for a question about dragons. Calibrate a lower limit with your own questions, some of which have no right note, and be ready to say "nothing found".

## Interview questions

### Q1. How would you build an offline search by meaning in a notes app?

I keep everything in one SQLite file. The notes table is the truth. Next to it is a full-text index, updated in the same transaction, and a table with one vector per note, filled in the background by a small embedding model on the phone.

For a search I run both. The words find names, codes and exact terms. The vectors find "engine dead" when somebody types "motor won't start". Then I merge the two rankings by place.

For a few thousand notes I compare the question with all vectors. That's exact and simple. Each vector carries the model's name and the note's version, so new, edited and outdated notes are found with one query.

Without an embedding model, the word search still works.

### Q2. Do you need a vector database on a phone?

Usually not. Suppose one user has 5,000 notes in three pieces, 256 numbers each. That's 15,000 vectors and about 15 MB. Multiplying and adding them all is work of a few milliseconds in native code. I'd measure it on the oldest phone we support before I add anything.

A special index is approximate, so it can miss a hit. It has its own file, its own build for each platform, and it makes deleting harder.

First I'd filter with normal SQL, shorten the vectors, or store smaller numbers. I'd think about an approximate index from a few hundred thousand vectors, and compare its results with brute force on the same data, to know what it misses.

### Q3. Why keep keyword search when you have embeddings?

Because embeddings are weak at exact things. A part number, an invoice id or a rare surname has little meaning, so its vector lands near other odd strings. The full-text index finds it at once.

The word index is also ready the moment a note is saved, while vectors come later. It works on phones without a model.

The opposite is also true. Words fail when the question uses other words than the note, or another language. So I merge both. I use the place in each list and not the score, because the two scores aren't on the same scale.

### Q4. What is wrong with this search function?

```python
def search(db, typed):
    try:
        return db.execute(
            "select rowid from notes_fts where notes_fts match ?",
            (typed,)).fetchall()
    except Exception:
        return []
```

Two things. The parameter prevents SQL injection, but an FTS5 query is itself a small language. If a user types `won't` or `P/N`, SQLite answers with a syntax error. A minus sign can be read as part of a column expression.

The second mistake hides the first one: every error becomes "no results". The user thinks the note is gone. Nobody files a bug, because it looks like an empty search.

I'd wrap each word in double quotes and double the quotes inside. Errors go to the log, without the typed text, and the screen says that the search failed. My tests contain an apostrophe, a slash, a quote and an emoji.

### Q5. How do you index 5,000 existing notes after an update?

In small steps, in the background, and so that it can be killed at any time. I don't keep a separate progress counter. A query finds notes that have no vector from the current model or a vector of an older version. I take 50, compute, save them in one transaction, and look whether I should stop.

I schedule it with charging as a condition. The system may not run it tonight, so I also do a few while the app is open.

Newest notes come first, because those are searched most. The screen says how many are covered. I watch the temperature state and pause when the phone is hot.

### Q6. The system's embedding model changed with an OS update. What happens to your app?

If I stored only numbers, the search breaks without a sound: new questions are compared with old vectors, and the results are random. There's no exception.

So each vector carries the model's identifier and revision. At start I compare them with what the system offers now. If they differ, I stop using the old vectors, because I can't create questions for them any more. Word search takes over, and the index is rebuilt in the background.

If that gap isn't acceptable, I ship my own model. Then I decide when it changes, and I can keep the old one until the new index is ready.

### Q7. How do you decide that nothing was found?

With vectors, there's always a nearest one, so I need a limit. I can't take the number from a blog, because each model spreads its scores differently.

I collect about 60 real questions: 40 with a known right note and 20 whose answer isn't in the data. I look at the best score of each and choose a limit that rejects most of the 20 without losing many of the 40. I repeat that for each model.

On screen, a weak hit by meaning goes under a heading like "Might be related". So a wrong guess costs little.

### Q8. How do you delete a note completely?

Delete the note, its row in the word index and all its vectors in one transaction. Vectors look harmless, but they're made from the text and tell something about it, so they're personal data like the note.

Then the copies: a cached answer that quoted the note, a Spotlight or AppSearch entry, and the sync queue. If a language model wrote a summary from this note, that goes too.

SQLite may leave deleted bytes in the file until pages are reused. With strict requirements, I'd use an encrypted database.

And I test it: save a note with an invented word, delete it, then search for the word by both ways and look for it in the file.

### Q9. (Senior) Product wants photo search by text for 30,000 photos, offline. What do you plan?

30,000 photos with 256 floats each are about 31 MB, so brute force still fits. The expensive part is computing the vectors. Suppose 150 ms a photo: that's 75 minutes of full work, spread over nights on the charger.

I need one model that puts text and images into the same space. It's some hundred megabytes, so I set a minimum device and offer it as a download.

Order matters: newest photos first, and small versions of the pictures, not the originals. The photo library changes all the time, so the queue must handle deleted and edited photos.

I'd start with the last two years and measure on 50 questions. And I'd check whether the system's own photo search is already enough.

### Q10. (Senior) Users say the new search is worse. How do you investigate?

I separate three questions. Is the right note in the index at all? Is it found but too low? Or is it found and only the shown text is bad?

I can't read private notes, so the app logs facts: how many notes are covered, model revision, how many hits came from words and from vectors, at which place the user tapped, and whether they searched again within ten seconds.

Coverage is my first suspect. If 40 percent of users are half indexed, it's not a quality problem but a scheduling problem. Second: a model change after a system update. Third: the merge pushes a perfect word hit down, because vectors bring many average ones.

With consent, I'd ask for one example question and the expected note. Each becomes a case in the test set.

## Problem solving

### Problem 1: The search that got slower every month

A diary app keeps one vector of 768 floats per **paragraph** and reads all vectors from SQLite for each letter typed. A user with 9,000 entries of 8 paragraphs says search takes "ages". What do you calculate, and what do you change first?

#### Solution

```python run
rows = 9_000 * 8
for numbers in (768, 256):
    print(numbers, "->", rows, "rows,", round(rows * numbers * 4 / 1e6), "MB")
```

```text output
768 -> 72000 rows, 221 MB
256 -> 72000 rows, 74 MB
```

Reading 221 MB for each letter is the problem, not the comparison. The changes, in order of effort:

1. Search after a pause of 300 ms in typing, not after each letter. While typing, use only the word index.
2. Load the vectors once for the screen, into one block.
3. Filter by date or tag before loading, if the user chose one.
4. Cut to 256 numbers if the model allows it, and check the test questions again.

## Recap

- One SQLite file is enough: notes, a word index and a table of vectors. Only the notes are truth.
- For some ten thousand vectors, comparing with all of them is exact and fast in native code. Measure on your oldest phone.
- Quote each typed word for FTS5, and never show a database error as "no results".
- Words find codes and names, vectors find meaning. Merge by place in the list.
- The queue is a query: no vector, wrong version or another model. It continues after every kill.
- Store the model's name and revision with each vector. A system update can change it without you.
- Search by meaning always returns something, so choose a limit with your own questions.
- Delete words and vectors together with the note.
