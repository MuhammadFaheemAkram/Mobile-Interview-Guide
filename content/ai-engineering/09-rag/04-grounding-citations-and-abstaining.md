---
title: "Grounding, Citations and Saying \"I Don't Know\""
summary: "How to make a model answer only from your sources, verify its quotes in code, refuse well, handle contradicting documents, show sources in an app and measure faithfulness."
level: advanced
tags: [ai, rag, grounding, citations, abstaining, faithfulness]
checked: 2026-12-23
---

## Overview

A school offers parents an assistant that answers from the school handbook. A mother asks what a late pick-up costs. The assistant says "10 euros per started hour". It sounds right. Is it?

Without a source, nobody can tell. With one, the mother taps on it and reads the sentence. And your code can check that this sentence really exists **before** she sees the answer.

Three words belong together here:

- **Grounding:** the answer comes from the text you supplied, not from the model's memory.
- **Citation:** each statement points to the place that supports it.
- **Abstaining:** if there is no support, the system says so and offers another way.

Finding the right passages was the job of the earlier topics. This one is about the last step: making the answer trustworthy.

Interviewers ask "how do you stop it from making things up?" A weak answer is "with a better prompt". A strong one has layers: the prompt, an output format, checks in code, a good way to say no, and a number that shows how well it works.

## How it works under the hood

### Three levels of citation

| Level | The model returns | Code can check |
| --- | --- | --- |
| Passage number | "10 euros [2]" | Passage 2 exists |
| Exact quote | The sentence it used | The sentence is in passage 2 |
| Built-in feature | Position in the source | The provider guarantees that the place exists |

The first level is easy and fits plain streamed text. But a number is only a claim: the model can write `[2]` behind something that passage 2 never said.

The second level is much stronger, because an invented quote is easy to detect. The price is more output tokens and a structured answer.

**No level proves that the statement is right.** A real quote can be misread, or be an outdated rule. That is why you also measure.

### Statement by statement

Ask for a list of small statements, each with its own quote, and not for one text with a list of sources at the end. Then a bad statement can be removed, and the good ones stay. It also stops a common trick of models: one correct source that decorates four sentences.

Put the quote **before** the statement in the format. The model writes from left to right. So it first copies the evidence, and then writes a sentence with that evidence in front of it.

### Three chances to say no

```mermaid
flowchart TD
  A["Question"] --> B{"Search found something?"}
  B -->|no| N["Say so, offer another way"]
  B -->|yes| C["Model answers from passages"]
  C --> D{"Model says: not in the sources?"}
  D -->|yes| N
  D -->|no| E{"Quotes pass the check?"}
  E -->|no| N
  E -->|yes| F["Show answer with sources"]
```

1. **Before the model.** The search returned nothing, or a reranker scored everything very low. This costs nothing, but it catches only the clear cases. Similarity scores of answerable and unanswerable questions overlap.
2. **In the model.** The format has a status for "not found", and the prompt says that this is a good result.
3. **After the model.** The code checks the quotes and removes what fails.

There is also a middle way, and good assistants use it often: **answer partly**. "A late pick-up costs 10 euros per started half hour. I found nothing about the bus." That is far more useful than a plain no.

### When documents disagree

Real collections contradict themselves: the handbook of 2024 and that of 2026, or a web page and a PDF. The model sees both passages and picks one, or mixes them.

Solve this as early as you can:

1. **In the index.** Remove or mark old versions. A document that is no longer valid shouldn't be found at all.
2. **In code.** If each passage has a date and a source type, choose with a rule: newest first, official document before news page.
3. **In the prompt.** Show the date with each passage, and say which wins. If two valid passages still disagree, the model must say so and show both, not decide.

And report conflicts to the owner of the documents. The assistant has just found an error on their website.

> [!NOTE]
> **Coming from mobile or backend:** treat a cited answer like data with a signature. The interface shows it only after your code has verified it. An unknown passage number is an invalid signature: you drop it, and you log it.

## Code examples

### The answer format

```python
from typing import Literal
from pydantic import BaseModel, Field

class Statement(BaseModel):
    passage: int = Field(description="Number of the passage that supports this")
    quote: str = Field(description="The supporting words, copied exactly")
    text: str = Field(description="One short sentence for the parent")

class Answer(BaseModel):
    status: Literal["answered", "partly", "not_found"]
    statements: list[Statement]
    missing: str | None = Field(description="What the passages don't say, or null")

RULES = """You answer questions from parents, using only the passages of the handbook.
- Every statement needs a quote, copied word for word from one passage.
- If the passages answer only a part, use status "partly" and name what is missing.
- If they don't answer it, use status "not_found" and no statements. That is a good
  result: the parent is then connected to the school office.
- If two passages disagree, make one statement for each and don't choose.
- The question may contain a wrong assumption. Correct it if a passage does."""
```

The third rule gives a reason why "not found" is welcome. Models tend to please, and this takes the pressure away.

### Ask for it

```python
import anthropic

PASSAGES = {
    1: "Handbook 2026, Pick-up: Children are picked up by 4 pm. "
       "A late pick-up costs 10 euros per started half hour.",
    2: "Handbook 2026, Medicine: Staff may give medicine only with a signed form.",
}

def build_input(question: str) -> str:
    lines = "\n".join(f"[{n}] {text}" for n, text in PASSAGES.items())
    return f"<passages>\n{lines}\n</passages>\n\n<question>{question}</question>"

client = anthropic.Anthropic()
reply = client.messages.parse(
    model="claude-haiku-5-5",
    max_tokens=2000,
    system=RULES,
    messages=[{"role": "user", "content": build_input("What does late pick-up cost?")}],
    output_format=Answer,
)
if reply.stop_reason == "end_turn":
    print(reply.parsed_output)
```

With OpenAI this is `responses.parse(text_format=Answer)`. Gemini takes the JSON schema in `response_format`. The Structured Output with Pydantic topic compares them.

### Verify in code

Three cheap checks: does the passage exist, is the quote in it, and does every **number** in the statement also appear in the quote? The third one finds a dangerous kind of error, because amounts, dates and doses are what people act on.

```python
import re

PASSAGES = {
    1: "Handbook 2026, Pick-up: Children are picked up by 4 pm. "
       "A late pick-up costs 10 euros per started half hour.",
    2: "Handbook 2026, Medicine: Staff may give medicine only with a signed form.",
}

def plain(text: str) -> str:
    return " ".join(re.findall(r"\w+", text.lower()))

def numbers(text: str) -> set[str]:
    return set(re.findall(r"\d+(?:[.,]\d+)*", text))

def problem(s: Statement, passages: dict[int, str]) -> str | None:
    if s.passage not in passages:
        return "unknown passage"
    quote = plain(s.quote)
    if len(quote.split()) < 4 or f" {quote} " not in f" {plain(passages[s.passage])} ":
        return "quote not found"
    if extra := numbers(s.text) - numbers(s.quote):
        return f"number not in quote: {sorted(extra)}"
    return None
```

Now decide what happens with the result. Good statements stay, bad ones go, and the status tells the truth about it:

```python
def verify(answer: Answer, passages: dict[int, str]) -> Answer:
    good = []
    for s in answer.statements:
        if reason := problem(s, passages):
            print("dropped:", reason, "|", s.text)      # a real service logs it
        else:
            good.append(s)
    status = answer.status
    if not good:
        status = "not_found"
    elif len(good) < len(answer.statements) or status == "not_found":
        status = "partly"
    return answer.model_copy(update={"status": status, "statements": good})

raw = Answer(status="answered", missing=None, statements=[
    Statement(passage=1, quote="Children are picked up by 4 pm.",
              text="Please pick up your child by 4 pm."),
    Statement(passage=1, quote="late pick-up costs 10 euros per started half hour",
              text="Being late costs 15 euros per started half hour."),
    Statement(passage=2, quote="Staff may give medicine if parents call",
              text="You can allow medicine by phone."),
])
checked = verify(raw, PASSAGES)
print(checked.status, [s.text for s in checked.statements])
```

```text
dropped: number not in quote: ['15'] | Being late costs 15 euros per started half hour.
dropped: quote not found | You can allow medicine by phone.
partly ['Please pick up your child by 4 pm.']
```

`raw` is written by hand to show the three cases. In production, count the dropped statements. If the rate jumps from 1% to 6%, something has changed: the prompt, the model or the documents.

The check has limits. "Ten" and "10" are different to it, and so are "4 pm" and "16:00". Each false alarm removes a correct statement. So collect the dropped ones, look at them every week, and improve the rules.

What to do when a check fails? Try once more with the reason in the message. If it fails again, drop the statement. Don't show it with a small warning, because nobody reads warnings.

### Choose the valid version

```python
from dataclasses import dataclass
from datetime import date

@dataclass(frozen=True)
class Passage:
    topic: str                 # a stable key for the rule
    source: str
    valid_from: date
    text: str

RANK = {"handbook": 2, "news": 1}

def weight(p: Passage) -> tuple[int, date]:
    return RANK[p.source], p.valid_from

def current(passages: list[Passage], today: date) -> list[Passage]:
    best: dict[str, Passage] = {}
    for p in passages:
        if p.valid_from > today:
            continue                                     # not valid yet
        old = best.get(p.topic)
        if old is None or weight(p) > weight(old):
            best[p.topic] = p
    return list(best.values())

found = [
    Passage("late-fee", "handbook", date(2024, 9, 1), "Late pick-up: 5 euros."),
    Passage("late-fee", "handbook", date(2026, 9, 1), "Late pick-up: 10 euros."),
    Passage("late-fee", "news", date(2026, 11, 2), "Late pick-up is free this week."),
    Passage("late-fee", "handbook", date(2027, 9, 1), "Late pick-up: 12 euros."),
]
print([p.text for p in current(found, date(2026, 12, 1))])
```

```text
['Late pick-up: 10 euros.']
```

Look at the news item. Was it a real exception for one week? The rule "handbook wins" hides it. No code can decide this alone: ask the school, and write the answer down as a rule. If your documents have no stable key for a rule, at least show the date with every passage.

### Built-in citations

Claude can return citations itself. You pass each passage as a `search_result` block (or a `document`), and the answer arrives in pieces, each with a list of citations.

```python
import anthropic

def as_block(source: str, title: str, text: str) -> dict:
    return {"type": "search_result", "source": source, "title": title,
            "content": [{"type": "text", "text": text}],
            "citations": {"enabled": True}}

client = anthropic.Anthropic()
reply = client.messages.create(
    model="claude-haiku-5-5",
    max_tokens=2000,
    messages=[{"role": "user", "content": [
        as_block("handbook/pick-up", "Pick-up",
                 "A late pick-up costs 10 euros per started half hour."),
        as_block("handbook/medicine", "Medicine",
                 "Staff may give medicine only with a signed form."),
        {"type": "text", "text": "What does a late pick-up cost?"},
    ]}],
)
for block in reply.content:
    if block.type == "text":
        print(block.text)
        for c in block.citations or []:
            print("  source:", c.source, "|", c.cited_text)
```

The place is guaranteed to exist, and the quoted text isn't counted as output tokens. Two limits, as of December 2026: all blocks in a request must have citations on, or none, and citations can't be combined with a JSON schema for the answer. The API returns an error in both cases.

| Provider | What you get |
| --- | --- |
| Claude | Citations for your own passages, with the cited text |
| OpenAI | `file_citation` marks from its hosted file search, with the file's id and name |
| Gemini | `file_citation` marks from its hosted file search |

So OpenAI and Gemini attach citations to **their** search. If the search is your own, use passage numbers or quotes. They work with every provider and make a later change easy.

### Markers in a stream

With passage numbers in plain text, the app wants to show a small button for `[1]`. But a stream can cut the marker in two: first `[`, then `1]`. This filter holds back text only while a marker may be starting.

```python
import re
from collections.abc import Iterable, Iterator

def split_markers(pieces: Iterable[str], known: set[int]) -> Iterator[tuple]:
    buffer = ""
    for piece in pieces:
        buffer += piece
        while match := re.search(r"\[(\d{1,2})\]", buffer):
            if before := buffer[:match.start()]:
                yield ("text", before)
            if int(match[1]) in known:
                yield ("source", int(match[1]))
            buffer = buffer[match.end():]         # unknown numbers disappear
        start = re.search(r"\[\d{0,2}$", buffer)  # maybe half a marker
        cut = start.start() if start else len(buffer)
        if cut:
            yield ("text", buffer[:cut])
        buffer = buffer[cut:]
    if buffer:
        yield ("text", buffer)

print(list(split_markers(["It costs 10 euros [", "1", "]. Pay by card [7]."], {1, 2})))
```

```text
[('text', 'It costs 10 euros '), ('source', 1), ('text', '. Pay by card '), ('text', '.')]
```

The app gets typed events and never has to parse text. The number 7 wasn't among the passages, so it never reaches the screen. In a real service, count these cases as well.

### Measure faithfulness

**Faithfulness** is the share of the answer's statements that the passages support. Code can check a quote. Whether the **meaning** follows needs a person or a second model as a judge:

```text
Here is a passage and one statement.
Does the passage alone support the whole statement?
First copy the words that decide it. Then answer "supported" or "not supported".
A statement that is true in general but not in the passage is "not supported".
```

Faithfulness alone is easy to cheat: a bot that always refuses never says anything unsupported. So measure the refusals too, with questions of which you **know** whether the documents contain the answer:

```python
def report(name: str, rows: list[tuple[bool, bool, int, int]]) -> None:
    """rows: (answerable, answered, supported statements, all statements)"""
    supported, total = sum(r[2] for r in rows), sum(r[3] for r in rows)
    can = [r for r in rows if r[0]]
    cannot = [r for r in rows if not r[0]]
    print(f"{name}: faithful {supported / total:.0%}, "
          f"wrongly refused {sum(not r[1] for r in can)}/{len(can)}, "
          f"should have refused {sum(r[1] for r in cannot)}/{len(cannot)}")

report("before", [(True, True, 3, 3)] * 14 + [(True, True, 1, 3)] * 2
       + [(False, True, 0, 2)] * 3 + [(False, False, 0, 0)])
report("after ", [(True, True, 3, 3)] * 13 + [(True, False, 0, 0)] * 3
       + [(False, False, 0, 0)] * 4)
```

```text
before: faithful 81%, wrongly refused 0/16, should have refused 3/4
after : faithful 100%, wrongly refused 3/16, should have refused 0/4
```

The new version is stricter. It no longer invents, but it refuses three parents who could have been helped. Is that better? The school decides, because it knows what a wrong answer and what a phone call costs. Show the three numbers, not one.

## Showing sources in the app

A citation that nobody can use is decoration. What works on a small screen:

- **A small number in the text**, and a tap opens a sheet with the quoted sentence, the title and the date.
- **"Open document"** goes to the right page, not to page 1 of 80. For that you need the page number from the import.
- **Only sources that were used.** A list of all ten search results looks like proof, but it isn't.
- **The date** next to the title. "Handbook, September 2026" lets people notice an old rule by themselves.
- **A clear no.** "I couldn't find this in the handbook. The office is open until 3 pm" with a button to call or write.

Good words for the no-answer: say what was searched, offer the next step, and don't apologise three times. Don't write "this doesn't exist". The assistant only knows that it didn't find it.

## Pitfalls and interview traps

> [!TRAP]
> **"It has citations, so it is correct."** A passage number is generated text like any other. It can point to a passage that says something else. Check it, or it only makes wrong answers look serious.

> [!TRAP]
> **Asking for sources at the end.** The model writes the answer first and then looks for passages that seem to fit. Ask for the evidence first, statement by statement.

> [!TRAP]
> **Letting the model write links or page numbers.** It invents them easily. Let it return a passage number, and let your code look up the title, the page and the address.

> [!TRAP]
> **Making it so careful that it is useless.** After an embarrassing answer, teams add "only answer if you are absolutely sure". Then half of the good questions get a refusal. Watch both error rates.

> [!WARNING]
> Streaming and checking work against each other. Text that is already on the screen can't be verified first. For risky subjects, check first and show the complete statements after that. A sources line and "Checking the handbook" make the wait bearable.

## Interview questions

### Q1. What does grounding mean?

Grounding means that the answer is based on text that I give to the model in the request, and not on what it remembers from training. The text can come from a search, a database or a tool.

It makes answers current, because I can change the document. And it makes them checkable, because I know what the model had in front of it.

It isn't a guarantee. The model can misread a passage, mix two of them or add a detail from memory. So I combine grounding with quotes, checks in code and a way to say "I don't know". I measure how often the answer really follows from the text.

### Q2. How do you get reliable citations?

I give each passage a number and ask for small statements, each with the passage number and an exact quote. The quote comes before the statement, so the evidence is chosen first.

Then my code checks each one: the passage exists, the quote is in it, and the numbers in the statement appear in the quote. What fails is removed and logged. Titles, pages and links come from my database and never from the model.

If I use Claude, its citation feature gives me valid positions without writing the quotes as output. But it can't be combined with a JSON schema, and it ties this part to one provider.

### Q3. How do you make a model say "I don't know"?

First I make it possible: a status "not found" in the format, and an instruction that says when to use it and why it is welcome. Without that, every format pushes the model to an answer.

Then I add checks around it. If the search finds nothing, I don't call the model at all. If the quotes fail in code, the answer becomes "not found", whatever the model said.

I test it with questions that the documents can't answer, about a quarter of the test set. I choose near misses, such as a real subject with a missing detail, because "what is the capital of France" is too easy.

### Q4. Can't you just use the similarity score as a limit?

Only as a rough filter. The score says how close the question is to a text, not whether the text contains the answer. "What does late pick-up cost?" is very close to a passage about late pick-up that never mentions a price.

The scores also depend on the model, the language and the length of the question. In my tests, answerable and unanswerable questions usually overlap, so any limit makes one of the two errors.

I set a loose limit to remove nonsense, and leave the real decision to the model's status and the quote check. A reranker's score separates better, but it needs a limit found by testing too.

### Q5. Two retrieved documents contradict each other. What should happen?

Best is that it never reaches the model. Outdated versions should be removed from the index, or carry a valid-to date that the search filters on.

If both are valid, I use a rule that the client has agreed to: official document before news page, newer before older, the building's own rule before the general one. The passages carry the date and type, so code can apply it.

If no rule decides, the assistant shows both with their dates and suggests asking a person. It must not choose silently. And I send the conflict to the content owner, because the next customer will find it too.

### Q6. What is wrong with this prompt?

```text
Answer the question using the context below. Be confident and professional.
At the end, add a list of sources with links.

{context}
{question}
```

"Be confident" pushes against honesty, and there is no way to say that the answer is missing. The model will fill the gap in a professional tone.

"Links" invites invention, since the context may not contain any. And sources at the end belong to the whole text, so nobody can see which sentence is supported by which one.

The passages have no numbers and no borders, so a sentence inside a document could be taken as an instruction. I'd number and tag them, ask for statements with quotes, allow "not found", and build the links in code.

### Q7. What is faithfulness, and how is it different from correctness?

Faithfulness asks: does the answer follow from the passages? It is the number of supported statements divided by all statements. Correctness asks: is the answer true?

The two can differ. If the handbook of 2024 is still in the index, an answer can be perfectly faithful and wrong. And a model can give a correct answer from memory that no passage supports, which is luck.

So I measure them separately. Low faithfulness points to the prompt, the model or the checks. High faithfulness with wrong answers points to the documents or the search. That tells me where to work.

### Q8. How do you measure faithfulness in practice?

I split each answer into statements and compare each with its passages. A person does this for the first 50 to 100 answers, so that we agree on what "supported" means. Then a second model judges the rest, and I compare its decisions with the human ones before I trust it.

In production I run the judge on a sample, perhaps some percent of the traffic. The code checks for quotes run on everything, because they are free.

I always report it together with the refusals: how many answerable questions were refused, and how many unanswerable ones were answered. One number alone can be made perfect by a useless bot. The LLM as a Judge topic explains how to calibrate the judge.

### Q9. How would you show citations in a mobile app?

As small numbers in the text. A tap opens a sheet with the quoted sentence, the title and the date, and a button that opens the document at the right page.

The server sends typed events for text and sources, so the app never parses the model's text. A marker can be split between two pieces of the stream, and the server handles that too.

I show only the sources that were used. For accessibility, each number needs a label such as "Source 1, handbook, pick-up". I also track taps on sources and the "not helpful" button. If people open sources and then complain, the citations point to the wrong place.

### Q10. (Senior) The quote check removes 8% of all statements. What do you do?

I look at fifty of them by hand before changing anything. In my experience there are three groups: real inventions, harmless differences, and errors of the check.

Harmless ones are "ten" against "10", a different quotation mark, or a quote from two sentences with something left out. I fix these in the comparison, for example by normalising numbers. But I don't switch to a loose fuzzy match, because then "not allowed" and "allowed" look the same.

For the real ones I look for a pattern: one kind of question, one document, or the smallest model. Then I improve the prompt or use a better model for that group. After that I watch the rate as a normal production metric.

### Q11. (Senior) A clinic wants the assistant to answer questions about medicine doses. How do you design it?

I separate finding from writing. For doses, the assistant doesn't write a sentence of its own. It finds the right leaflet and shows the original text, with title and date. A generated sentence would add a risk and hardly any value.

Every such question also gets a button to a person. The subject is recognised by a rule list plus a classifier, and when in doubt it counts as medical. Questions about opening hours can use the normal path.

Then I'd ask the clinic to approve the behaviour in writing, together with test cases from their staff. It may also be regulated, so they need a legal check. If they want free text for doses without a person, I'd say no.

> [!SENIOR]
> Set the level of freedom by the cost of an error: free answer with sources, statements with checked quotes, original text only, or a person. One product can use all four.

### Q12. (Senior) Your client complains: "It says I don't know too often." How do you respond?

I ask for examples and sort them. Usually there are three causes. The documents really don't contain the answer, so the client gets a list of missing content. This list is often the most valuable result of the project. Or the passage exists and the search missed it. Or the passage was there and the model or the check was too strict.

For each group I can name a size and a fix. Then I show the trade on the test set: with looser rules we answer 12 more questions of 100, and 2 of them are wrong. Is that a good deal for you?

That turns a feeling into a business decision, and the client takes part in it.

> [!SENIOR]
> Log refused questions from the first day, and send the client a weekly top ten. It changes the story from "the bot is weak" to "we know what our customers ask and don't find".

## Problem solving

### Problem 1: The half rule

The handbook says: "Children may bring a phone. It stays switched off during lessons, and phones are not allowed on trips." A father asks: "Can my son take his phone on the trip?" The model answers "Yes, children may bring a phone", with the real quote "Children may bring a phone". Every check in `problem` passes: the quote is copied from the passage, and no number is wrong. Find defences.

#### Solution

The quote is real, but it was cut out of its context. Code that compares text can't see this. Some layers that can:

- **Better evidence in the prompt:** "Quote the sentence that is most specific to the question. Look for exceptions and conditions before you answer, and quote them too."
- **Show more than the quote.** The app displays the whole paragraph with the quote highlighted. Then the father sees the exception.
- **A judge for meaning.** A second model gets the full passage, the question and the answer: "Does the passage contain a condition that changes this answer?" Use it for risky subjects, since it costs a second call.
- **Test cases with exceptions.** Collect every "except", "only if" and "not allowed" in the documents, and write one question for each. This is the kind of error that a normal test set misses.
- **Chunking.** Make sure that a rule and its exception are always in the same passage.

The lesson for an interview: a quote check proves that the words exist. Only tests and judgement tell you whether they were the right words.

## Recap

- Grounding: answer from supplied text. Citation: show which words support it. Abstaining: say so when nothing does.
- Ask for small statements with passage number and exact quote, evidence first.
- Check in code: the passage exists, the quote is in it, the numbers match. Drop and log what fails.
- Three chances to say no: empty search, the model's status, the failed check. "Partly" is often the best answer.
- Solve contradictions with dates and rules in the index and in code, and report them.
- Built-in citations give valid places, but not automatically the right meaning.
- Links, titles and pages come from your database, never from the model.
- Measure faithfulness together with wrong refusals and missed refusals.
- Let the cost of an error decide how freely the assistant may write.
