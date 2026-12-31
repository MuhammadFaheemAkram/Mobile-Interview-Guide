---
title: Loading and Chunking Documents
summary: "How to turn PDFs, web pages, tables and scans into clean passages: loading, cleaning, splitting by structure, metadata, parent-child chunks and measuring which size works."
level: advanced
tags: [ai, rag, chunking, documents, pdf, metadata]
checked: 2026-12-23
---

## Overview

A driver has a parcel of 24 kg for a village outside the city, and asks the company's bot for the extra fee. The bot says 4 euros. The drivers' handbook, a PDF, says 6.50. This is the passage that the model received:

```text
Over 20 kg 4.00 6.50
Fragile 2.00 2.00
```

Which number is for the city, and which for the villages around it? The table in the PDF has a header, but it stayed behind in the piece of text before this one. The bot found the right row and had no way to read it.

Before any search can work, a file like this handbook must become a list of short, clean texts. That is done in two steps:

- **Loading:** get the text out of the file, in the right order, without rubbish.
- **Chunking:** cut the text into passages, called **chunks**, that are small enough to be about one thing and complete enough to be understood alone.

It sounds like boring preparation. In practice it decides the quality of the whole system. Once a table is a row of loose numbers, no embedding model, reranker or prompt can bring the meaning back.

Interviewers like the question "how would you chunk this?", because there is no fixed answer. They want to hear that you look at the documents, that you know what gets damaged, and that you measure.

## How it works under the hood

### The pipeline

```mermaid
flowchart TD
  A["File"] --> B["Load: text with headings"]
  B --> C["Clean: remove noise, repair lines"]
  C --> D["Split by structure, then by size"]
  D --> E["Add metadata"]
  E --> F["Look at samples, then embed"]
```

Try to bring every format into **one** intermediate form. Markdown is a good choice: it is plain text, it keeps headings, lists and tables, and models read it well. Then you need only one chunker.

### Each format has its own damage

| Format | What goes wrong | What helps |
| --- | --- | --- |
| PDF with text | Columns mixed, headers repeated, words cut | A layout-aware tool, cleaning |
| Scanned PDF | No text inside at all | OCR or a vision model |
| HTML | Menus, footers, cookie texts | Keep the main part only |
| Word | Text boxes and comments get lost | Convert to Markdown, check |
| Slides | Three words without context | One chunk per slide, with its title |
| Tables | Numbers lose their column names | One sentence per row |

A PDF is the hardest one, because it isn't really a text format. It stores drawing instructions: "put these letters at this position". Paragraphs, columns and tables exist only for the eye. A simple library returns the letters in the order in which they were drawn.

For simple PDFs, `pypdf` is enough. For columns and tables, use a tool that analyses the layout. **Docling** is one open-source example (MIT licence): it reads PDF, Word, PowerPoint and HTML, recognises tables, supports OCR and exports Markdown. Cloud providers sell similar services.

For scans and very messy pages, a model that reads images can write the Markdown. That costs money per page and can invent text, so check numbers against a sample. The Images, Documents and Audio topic covers it.

### Split by structure first, by size second

The naive way is to cut every 1,000 characters. It cuts sentences, tables and rules in half.

A better order:

1. **Split at headings.** The author has already told you where one subject ends.
2. **If a section is short, keep it whole.**
3. **If it is too long, split at paragraphs**, and only then at sentences.
4. **Put the heading path on every chunk:** "Damaged parcels > Photos". The text "Take three photos" means little alone.

Point 4 is the cheapest improvement that I know. The path goes into the text that you embed and into the text that the model reads.

### How big should a chunk be?

There is a real trade-off:

| Small chunks (about 100 tokens) | Large chunks (about 1,000 tokens) |
| --- | --- |
| One clear subject, precise match | Several subjects, vague vector |
| May miss the exception in the next line | Has the context |
| Little text to pay for | Expensive and noisy prompt |

A common start is 200 to 500 tokens. One published study (Chroma, July 2024) shows why bigger isn't simply better. Chunks of 200 tokens without overlap found 88.1% of the relevant text. Chunks of 800 tokens with 400 overlap found 87.9%. But of the text that was sent, 7.0% was relevant with the small chunks and only 1.4% with the large ones. So the result was about the same, for much less text. It is one study, not a law.

There is also a hard limit: the embedding model's maximum input, for example 8,192 tokens. Some models return an error above it. Others **cut the text silently**, and the end of your chunk is simply not searchable.

### Overlap

**Overlap** means that a chunk repeats the last sentence or two of the chunk before. It helps when a cut separates two sentences that belong together.

If you split at headings and paragraphs, you need little of it. Large overlap fills the results with near-copies: three of your five places hold almost the same text.

### Parent and child

You can have both sizes. Search with small **child** chunks, because they match precisely. Then give the model the larger **parent**, for example the whole section, because it needs the context.

```mermaid
flowchart TD
  Q["Question"] --> A["Find the best small chunks"]
  A --> B["Look up the section of each"]
  B --> C["Remove double sections"]
  C --> D["Send whole sections to the model"]
```

In Postgres, this is a `section_id` on the chunk and a join.

> [!NOTE]
> **Coming from mobile or backend:** it is like a search in a chat app. You match on one message, but you open the conversation around it. The unit that you find and the unit that you show don't have to be the same.

### Metadata

Each chunk carries fields that the search and the answer need later:

| Field | Used for |
| --- | --- |
| Document id, title, page | The link to the source |
| Heading path | Meaning, and a readable citation |
| Tenant, access group | The permission filter |
| Valid from, version | Preferring the current rule |
| Section id, position | Loading the parent or the neighbours |
| Content hash, chunker version | Embedding only what changed |

Collect them while you load. The page number is known at that moment and nowhere later.

## Code examples

### Clean the text of a PDF

This is typical raw text from two PDF pages: a line repeated on each page, page numbers, a word cut by a hyphen, and a line break after every few words.

```python
import re
from collections import Counter

PAGES = [
    "City Parcels - Driver Handbook\nIf a parcel is dam-\naged, take three\nphotos.\n1",
    "City Parcels - Driver Handbook\nCall the office within\none hour.\n\nBreaks are paid.\n2",
]

def clean(pages: list[str]) -> str:
    lines = [page.splitlines() for page in pages]
    seen = Counter(line for page in lines for line in set(page) if line.strip())
    repeated = {line for line, n in seen.items() if n > 1 and n >= len(pages) * 0.6}
    kept = [line for page in lines for line in page
            if line not in repeated and not re.fullmatch(r"\s*\d+\s*", line)]
    text = "\n".join(kept)
    text = re.sub(r"(\w)-\n(\w)", r"\1\2", text)        # dam-\naged
    text = re.sub(r"(?<!\n)\n(?!\n)", " ", text)        # single line breaks
    return re.sub(r"\n{2,}", "\n\n", text).strip()

print(clean(PAGES))
```

```text
If a parcel is damaged, take three photos. Call the office within one hour.

Breaks are paid.
```

Every rule here can also do damage. The hyphen rule turns "e-\nmail" into "email", which is fine, and "20-\n30 kg" into "2030 kg", which is not. So test cleaning rules on real pages, and read the result.

### Web pages: keep the content, drop the menu

The standard library is enough for simple pages. This loader writes headings as Markdown and ignores navigation and scripts.

```python
import re
from html.parser import HTMLParser

class ToMarkdown(HTMLParser):
    SKIP = {"nav", "footer", "script", "style", "aside"}
    PREFIX = {"h1": "# ", "h2": "## ", "h3": "### ", "li": "- ", "p": ""}

    def __init__(self):
        super().__init__()
        self.depth, self.out = 0, []

    def handle_starttag(self, tag, attrs):
        if tag in self.SKIP:
            self.depth += 1
        elif tag in self.PREFIX and not self.depth:
            self.out.append(self.PREFIX[tag])

    def handle_endtag(self, tag):
        if tag in self.SKIP:
            self.depth -= 1

    def handle_data(self, data):
        if not self.depth and self.out and data.strip():
            self.out[-1] += re.sub(r"\s+", " ", data)

page = """<nav><a>Home</a><a>Login</a></nav><h1>Breaks</h1>
<p>After <b>six hours</b> you take a break.</p><ul><li>30 minutes</li></ul>
<footer>Cookies and imprint</footer>"""
parser = ToMarkdown()
parser.feed(page)
print("\n".join(line.strip() for line in parser.out))
```

```text
# Breaks
After six hours you take a break.
- 30 minutes
```

### Tables: give each number its name back

A row such as `Over 20 kg | 4.00 | 6.50` has no meaning without its header. When a table is cut into chunks, the header stays in the first one. So write each row as a complete line:

```python
def table_rows(title: str, header: list[str], rows: list[list[str]]) -> list[str]:
    return [
        f"{title}, {row[0]}: "
        + ", ".join(f"{name} {value}" for name, value in zip(header[1:], row[1:]))
        for row in rows
    ]

for line in table_rows(
    "Extra fee in euros",
    ["Parcel", "city", "region"],
    [["over 20 kg", "4.00", "6.50"], ["fragile", "2.00", "2.00"]],
):
    print(line)
```

```text
Extra fee in euros, over 20 kg: city 4.00, region 6.50
Extra fee in euros, fragile: city 2.00, region 2.00
```

For questions that need calculation over many rows ("what is the average fee?"), text search is the wrong tool. Put such tables into a database and query them.

### A chunker by structure

First cut the Markdown into sections, and remember the path of headings:

```python
import re
from dataclasses import dataclass

@dataclass(frozen=True)
class Section:
    path: tuple[str, ...]
    text: str

def sections(markdown: str) -> list[Section]:
    path: list[tuple[int, str]] = []          # heading level and title
    lines: list[str] = []
    found: list[Section] = []

    def close() -> None:
        if body := "\n".join(lines).strip():
            found.append(Section(tuple(title for _, title in path), body))
        lines.clear()

    for line in markdown.splitlines():
        if match := re.match(r"(#{1,6}) (.+)", line):
            close()
            level = len(match[1])
            while path and path[-1][0] >= level:   # it ends equal and deeper ones
                path.pop()
            path.append((level, match[2].strip()))
        else:
            lines.append(line)
    close()
    return found
```

Then fill chunks up to a limit. Units are paragraphs. Only a paragraph that is too long is cut into sentences.

```python
@dataclass(frozen=True)
class Chunk:
    section_id: int
    path: tuple[str, ...]
    text: str

    @property
    def search_text(self) -> str:             # this is what you embed
        return " > ".join(self.path) + "\n" + self.text

def size(text: str) -> int:
    return len(text.split())                  # words; use real tokens if you can

def units(text: str, limit: int) -> list[str]:
    result = []
    for paragraph in re.split(r"\n\s*\n", text):
        paragraph = paragraph.strip()
        fits = size(paragraph) <= limit
        result += [paragraph] if fits else re.split(r"(?<=[.!?])\s+", paragraph)
    return result
```

```python
def split(text: str, limit: int, overlap: int = 0) -> list[str]:
    """Pack units up to `limit` words; repeat the last `overlap` units."""
    packs: list[list[str]] = [[]]
    for unit in units(text, limit):
        current = packs[-1]
        if current and size(" ".join([*current, unit])) > limit:
            tail = current[-overlap:] if overlap else []
            if size(" ".join([*tail, unit])) > limit:
                tail = []                     # never exceed the limit for overlap
            packs.append([*tail, unit])
        else:
            current.append(unit)
    return ["\n".join(pack) for pack in packs if pack]

def chunk(markdown: str, limit: int = 60, overlap: int = 0) -> list[Chunk]:
    return [
        Chunk(number, section.path, text)
        for number, section in enumerate(sections(markdown))
        for text in split(section.text, limit, overlap)
    ]
```

### Test it like any other code

Chunking is deterministic, so it deserves normal unit tests. Three rules are worth more than comparing exact output: nothing is lost, nothing is too long, nothing crosses a heading.

```python
HANDBOOK = """# Damaged parcels
Take three photos before you move the parcel. Send them in the app.

Call the office within one hour. After that the driver pays the first 50 euros.
## Exceptions
The driver never pays if the parcel was already wet at the depot.
# Breaks
After six hours you take a break of 30 minutes. It is paid.
# Nobody is home
Ring twice and wait two minutes. Then try one neighbour.

Never leave a parcel worth more than 100 euros at the door. Bring it back.
# Returns
Customers can hand you a return with a printed label. Scan it at the door.
"""

def test_chunker():
    chunks = chunk(HANDBOOK, limit=15)
    joined = " ".join(c.text for c in chunks)
    body = [line for line in HANDBOOK.splitlines() if not line.startswith("#")]
    assert joined.split() == " ".join(body).split()       # nothing lost
    assert all(size(c.text) <= 15 for c in chunks)        # nothing too long
    exception = next(c for c in chunks if "wet" in c.text)
    assert exception.path == ("Damaged parcels", "Exceptions")

test_chunker()
print(chunk(HANDBOOK, limit=15)[1].search_text)
```

```text
Damaged parcels
Call the office within one hour. After that the driver pays the first 50 euros.
```

A sentence longer than the limit would stay whole here. That is a decision: a chunk that is a little too long is better than half a sentence. Write such decisions into a test.

### Measure instead of guessing

Take questions, and for each one the parts of the text that a **complete** answer needs. For each chunk size, count how often all parts are in the three best chunks, and how many words you send.

```python
import hashlib
import numpy as np

SMALL = set("a the i is it do you to in of if my at after must long how what".split())

def embed(text: str, dim: int = 512) -> np.ndarray:    # stand-in, sees words only
    vector = np.zeros(dim)
    for word in re.findall(r"\w+", text.lower()):
        if word not in SMALL:
            h = int(hashlib.sha256(word.encode()).hexdigest(), 16)
            vector[h % dim] += 1
    return vector / (np.linalg.norm(vector) or 1)

CASES = [                                  # question, all parts of the full answer
    ("what do I do with a damaged parcel", ["three photos", "within one hour"]),
    ("how fast must I call the office", ["within one hour", "first 50 euros"]),
    ("parcel was wet, who pays", ["already wet"]),
    ("how long is my break after six hours", ["30 minutes", "is paid"]),
    ("can I leave a parcel at the door", ["Never leave", "Bring it back"]),
    ("customer has a return without label", ["printed label"]),
]
```

```python
def score(chunks: list[Chunk], parents: list[str] | None = None, k: int = 3):
    index = np.array([embed(c.search_text) for c in chunks])
    hits = words = 0
    for question, parts in CASES:
        best = np.argsort(-(index @ embed(question)), kind="stable")[:k]
        if parents:                       # send each section once
            texts = {parents[chunks[i].section_id] for i in best}
        else:
            texts = {chunks[i].text for i in best}
        hits += all(part in " ".join(texts) for part in parts)
        words += sum(size(text) for text in texts)
    return hits, words // len(CASES)

whole = [section.text for section in sections(HANDBOOK)]
for limit in (8, 15, 60):
    hits, words = score(chunk(HANDBOOK, limit))
    print(f"limit {limit:2}: complete {hits} of {len(CASES)}, {words} words sent")
hits, words = score(chunk(HANDBOOK, 8), parents=whole)
print(f"parents : complete {hits} of {len(CASES)}, {words} words sent")
```

```text
limit  8: complete 2 of 6, 24 words sent
limit 15: complete 5 of 6, 40 words sent
limit 60: complete 6 of 6, 56 words sent
parents : complete 6 of 6, 43 words sent
```

The tiny chunks **found** a right sentence but lost its neighbour, for example "Bring it back". The large ones are complete and send the most text. Searching small and sending the section gives complete answers with less text.

This handbook is a toy with six questions. On your documents the winner may be another one. The method is what you take with you: same questions, several settings, two numbers.

### Look at your chunks

Before you embed ten thousand chunks, print twenty at random, the five shortest and the five longest. It takes ten minutes and finds most problems: empty chunks, menus, tables without names, half sentences. No metric replaces this.

## Pitfalls and interview traps

> [!TRAP]
> **Losing the exception.** "The driver pays" is in one chunk, "never if the parcel was wet" in the next. The answer is wrong and has a real source. Keep the heading path, send the whole section, and test questions about exceptions.

> [!TRAP]
> **Counting characters or words when the model counts tokens.** Text in Urdu, Arabic or code needs far more tokens per word than English. Measure the limit in tokens of your embedding model, or stay well below it.

> [!TRAP]
> **Ignoring empty pages.** A scanned page gives an empty string, not an error. The import says "done", and half of the documents can't be found. Count characters per page and report pages with nearly none.

> [!WARNING]
> Changing the chunker means embedding everything again, and old and new chunks must not mix. Store a chunker version with each chunk, build the new set beside the old one, compare, then switch.

## Interview questions

### Q1. Why is chunking needed at all?

For three reasons. The embedding model gives one vector per text, and one vector for forty pages describes no part of them well. The prompt should contain only what helps, because every token costs money and distracts. And the user wants a source that points to a paragraph, not to a book.

The price is that a cut can separate things that belong together. So good chunking means small enough to be about one subject and complete enough to be understood alone. If the documents are already short, like FAQ entries, I don't split them at all.

### Q2. How do you choose the chunk size?

I start with the structure, not with a number: sections and paragraphs, with a limit of about 200 to 500 tokens. Then I measure.

I need 50 or more real questions with the passage that answers them. For three or four sizes, I check how often the full answer is in the first results, and how many tokens I send. Small chunks usually match more precisely, large ones keep the context.

If the two goals fight, I separate them: search small chunks and send the parent section. The right size depends on the documents. Contracts, chat logs and product pages need different ones.

### Q3. Do you use overlap?

A little, and only where I cut inside a running text. Overlap repairs a cut between two sentences that belong together.

When I split at headings and paragraphs, most cuts are natural, and overlap adds little. A lot of overlap has a cost: more vectors to store, and search results that repeat each other. In one published comparison, 400 tokens of overlap on chunks of 800 brought no better recall than small chunks without any, and sent much more irrelevant text.

So overlap is a setting that I test, not a rule that I follow.

### Q4. What is semantic chunking, and is it worth it?

Semantic chunking looks for the places where the subject changes. A common way is to embed each sentence and cut where two neighbours differ strongly. Another way is to let a language model choose the cuts.

It helps with text that has no structure, such as transcripts of calls. For documents with headings, the author has already marked the subjects, and that is free.

It costs a model run for every document, it is harder to repeat exactly, and the gain is uncertain. I'd first do structure plus heading path, and try semantic cuts only if my test shows a gap that they close.

### Q5. How do you handle tables?

I make sure that no number loses its name. For small tables I write each row as a sentence: "Extra fee, over 20 kg: city 4.00, region 6.50". Then a search for "heavy parcel region" finds a complete fact.

For large tables I ask what people want to know. A lookup works with rows as text. Sums, averages and filters belong in a database, with a tool that queries it.

If the layout is complicated, with merged cells or footnotes, I use a layout-aware converter or a vision model for these pages, and I check a sample against the original by hand. Prices are the last place where I'd accept a silent error.

### Q6. What is wrong with this ingestion code?

```python
text = "".join(page.extract_text() for page in PdfReader(path).pages)
chunks = [text[i:i + 1000] for i in range(0, len(text), 1000)]
for chunk in chunks:
    save(chunk, embed(chunk))
```

It cuts at a fixed number of characters, so words, sentences and tables are split anywhere. Pages are joined without a space, so the last word of one page sticks to the first of the next.

There is no metadata: no document, no page, no heading. So there can be no source link, no permission filter and no update of one document. Headers and page numbers stay in the text. Scanned pages disappear without a message.

It also makes one API call per chunk, and running it twice saves everything twice. I'd load to Markdown, split by structure, attach metadata, embed in batches and use a content hash.

### Q7. What is parent-child retrieval?

I index small chunks and link each one to a larger parent, usually its section. The search runs on the small chunks, since they match precisely. Before I build the prompt, I replace each hit by its parent and remove duplicates.

So the model gets the rule and its exception together, while the search stays sharp. In Postgres it is one more column and a join.

The limit is the size of the parents. Three sections of 3,000 tokens are a long prompt, so very long sections need a cap, for example the hit and its neighbours. It also doesn't help if the right small chunk isn't found in the first place.

### Q8. How do you process scanned documents?

First I detect them: a page with almost no extracted text is probably a picture. This check runs for every page, because many files are mixed.

Then I choose between OCR and a vision model. OCR is cheap and gives positions and scores. A vision model is better with tables, stamps and bad layouts, but it costs more and may write something plausible where the page is unreadable.

I store how each page was read. Then the answer can say "from a scan", and I can process those pages again when a better tool appears. For numbers that matter, I compare a sample by hand before the launch.

### Q9. How do you know that your chunking is bad?

Three signs. When I read random chunks, I can't understand them without the document. When I check bad answers, the right document was found but the needed sentence was cut off or in the next chunk. And the hit rate for documents is high while the answers are still incomplete.

So I measure on two levels: did we find the right document, and did we send the sentences that are needed? A gap between the two points to chunking. If the right document isn't found at all, I look at the search first.

### Q10. (Senior) A client has 30,000 mixed files: PDFs, Word, scans, e-mails. How do you plan it?

I don't write a perfect loader for everything. I count first: types, sizes, languages, scans, duplicates, dates. Usually many files are copies or old versions, and removing them is the cheapest improvement.

Then I take the files that the first users really need, perhaps 500, and build the full path for them with a test set. I also agree on who decides which version is valid.

After that I add formats in order of value. Each file gets a status: done, partly read, failed, with a reason. The client sees this list. "We have indexed 27,400 of 30,000, and here are the rest" is much better than a bot that silently doesn't know a tenth of the documents.

> [!SENIOR]
> Estimate the cost by page type. Text pages cost almost nothing. Scans through a vision model cost money and hours. A sample of 100 random files gives you the mix before you give the client a price.

### Q11. (Senior) You found a better chunk size. How do you bring it into production?

I treat it like a schema migration with a backfill. The new chunks get a new version number and are built beside the old ones, by a background job with a rate limit. The live search still filters on the old version.

When the new set is complete, I run the test questions against both. I look at the total and at the questions that got worse. Then I switch the version in the configuration, watch for a few days, and delete the old rows.

During the build, changed documents must be written in both versions. And I check the storage, because for a while the index is about twice as large.

### Q12. Would you use a library for chunking?

For loading, yes. Reading PDF and Word is deep work, and I don't want to maintain it. For splitting, I often write my own, because it is about 60 lines and depends on the documents.

A library is a fast start. The recursive splitter in LangChain, for example, tries paragraphs, then lines, then words until the piece fits, and that is a good default. But I still need to add headings, permissions and page numbers.

Whatever I choose, I hide it behind one function that returns my own `Chunk` type, with tests. Then I can replace it without touching the rest.

## Problem solving

### Problem 1: Chunk a chat history

A repair shop wants to search old support chats. A chat has 5 to 60 short messages from a customer and an employee. There are no headings. Design the chunks.

#### Solution

A single message is too small: "Yes, that worked" means nothing alone. A whole chat may contain three different problems.

- **Unit:** cut where there is a long pause, for example more than some hours, or where the order number changes. Inside a part, pack messages up to about 300 tokens and never cut inside a message.
- **Keep the speaker** in the text: "Customer: ...", "Shop: ...". Who said it changes the meaning.
- **Path instead of headings:** device, order type and month, for example "Dishwasher repair, March 2026".
- **A short summary per part** ("Pump replaced after error E24") written by a small model is a good **child** for the search. The original messages are the parent that you show.
- **Privacy:** remove names, addresses and phone numbers before indexing, and delete the chunks when the customer's data is deleted.

Test it with twenty questions that the employees really asked, such as "how did we fix E24 last time?"

## Recap

- Loading and chunking decide the quality before any model is involved.
- Bring every format into Markdown with headings, then use one chunker.
- Split at headings, then paragraphs, then sentences. Never at a fixed number of characters.
- Put the heading path into the text that you embed and send.
- Start at 200 to 500 tokens, with little or no overlap, and measure completeness and text sent.
- Parent-child: search small, send the section.
- Write table rows as full sentences, and keep calculations in a database.
- Collect page, permissions, version and hash while loading.
- Test the chunker with simple rules, and read random chunks before you embed them.
