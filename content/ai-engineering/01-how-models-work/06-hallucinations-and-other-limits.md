---
title: Hallucinations and Other Limits
summary: "Why language models state false things with confidence, the other limits you must design around, and the engineering answer to each one."
level: core
tags: [ai, hallucinations, reliability, grounding]
checked: 2026-12-23
---

## Overview

A travel agency adds a chat assistant to its website. A customer asks: "Can I change my ticket for free?" The assistant answers politely: "Yes, changes are free up to 48 hours before departure." The sentence is clear and friendly. The agency has no such rule.

That is a **hallucination**: output that sounds right but is false, or isn't supported by the information the model was given. The model isn't lying, because lying needs an intention. It produced the kind of sentence that usually follows such a question.

Hallucination is the most famous limit of language models, but not the only one. Models also agree too easily, miscount, react to small wording changes and don't know recent events.

This is one of the most common interview topics. A beginner says "models hallucinate, so we need a better prompt". A senior engineer explains **why** it happens, designs a system where a wrong answer is caught or does little harm, and can **measure** how often it still happens.

## How it works under the hood

### Why models make things up

There are three causes, and each needs a different answer.

**1. The model predicts plausible text, not true text.** It learned which words tend to follow which. For facts that appear thousands of times in the training data, plausible and true are the same. For your agency's ticket rules, which it never saw, only plausible is left.

**2. Training rewarded guessing.** A model is trained and compared on tests where a right answer scores 1, and both a wrong answer and "I don't know" score 0. A 2025 paper by Kalai and others made this point. As in a school exam without penalties, the best strategy is to always guess:

```python
def expected_score(chance_right: float, penalty: float) -> float:
    return chance_right * 1 - (1 - chance_right) * penalty

for penalty in (0, 1, 3):
    scores = [f"{expected_score(p, penalty):+.1f}" for p in (0.1, 0.5, 0.9)]
    print(f"penalty {penalty}: guess at 10%, 50%, 90% sure -> {scores}")
print("saying 'I don't know' always scores +0.0")
```

```text
penalty 0: guess at 10%, 50%, 90% sure -> ['+0.1', '+0.5', '+0.9']
penalty 1: guess at 10%, 50%, 90% sure -> ['-0.8', '+0.0', '+0.8']
penalty 3: guess at 10%, 50%, 90% sure -> ['-2.6', '-1.0', '+0.6']
saying 'I don't know' always scores +0.0
```

Without a penalty, guessing is never worse than saying "I don't know", even at 10% confidence. With a penalty, guessing pays only when the model is fairly sure. Remember this for your own tests: **if your eval doesn't punish wrong answers more than honest gaps, it will choose the version that bluffs.**

**3. The information is missing, wrong or buried.** The model wasn't given the right document, or got an old one, or got forty pages with one relevant line. Many "model hallucinations" in real products are search failures.

### Four kinds, four fixes

| Kind | Example | First fix |
| --- | --- | --- |
| Invented fact | A refund rule that doesn't exist | Give the real document |
| Not faithful to the source | The document says 14 days, the answer says 30 | Demand a quote and check it |
| Invented reference | A fake order number, link or function name | Look it up in code |
| Invented action | "I have booked it", but nothing was called | Confirm from the tool result |

The last kind is the most dangerous in products, and candidates often forget it. The customer believes they have an appointment.

### Grounding: the main answer

**Grounding** means the model answers from text you supply, not from memory. It is like an open-book exam. The document can come from your database, a search (this is **RAG**, covered in its own section) or a tool call.

Grounding lowers the error rate a lot, but doesn't bring it to zero. The model can still misread, mix two paragraphs or fill a gap. So a serious system has layers:

```mermaid
flowchart TD
  A["Question"] --> B["Find sources or call a tool"]
  B --> C{"Enough information?"}
  C -->|no| D["Say so, offer a person"]
  C -->|yes| E["Model answers with quotes"]
  E --> F{"Checks in code pass?"}
  F -->|no| D
  F -->|yes| G["Show answer with its source"]
```

Look at the two "no" paths. "I don't know, let me connect you" is a designed result, not an error. The technical word for it is **abstaining**.

### The other limits, one by one

**Sycophancy.** The model tends to agree with the user. Say "I'm sure the deposit is refundable, right?" and it leans towards yes. One reason is training on human preferences: people rate agreement higher. In April 2025 OpenAI withdrew an update of one model because it had become too flattering.

*Answer:* keep the user's opinion out of checks, ask neutral questions ("what does the policy say about deposits?"), and test with users who are confidently wrong.

**Sensitivity to wording.** Two prompts with the same meaning can give different answers. Even the order of options can matter.

*Answer:* treat prompts as code: version them and run a test set on every change, including several phrasings of the same question.

**Counting and arithmetic.** The model sees tokens, not letters or digits, so counting letters is hard. Sums are predicted, not calculated. Thinking helps, but doesn't guarantee.

*Answer:* the model extracts the numbers, your code calculates.

**Knowledge cutoff.** Training stopped on some date. The model doesn't know what came later, and often doesn't notice the gap. Knowledge of the last months before the cutoff is thin as well.

*Answer:* put today's date in the prompt, and get fresh facts from search or your database.

**Different answers to the same question.** Text is usually sampled, so variation is normal. Even the old trick of setting temperature to 0 didn't guarantee identical output. In a 2025 experiment, 1,000 identical requests at temperature 0 gave 80 different texts, because the server grouped requests differently each time and tiny rounding differences grew. Current large models mostly reject or ignore that setting anyway.

*Answer:* don't compare exact text in tests. Check properties: valid format, right category, correct amount. Store the answer if it must stay the same.

**Bias.** The model reflects patterns in its training data. It may describe a nurse as "she" and an engineer as "he", or judge the same CV differently after a name change.

*Answer:* remove details the task doesn't need, compare results for paired inputs that differ only in one personal detail, and keep a person in charge of decisions about people.

**Long input.** The context window can be huge, but attention to detail drops as it fills. Studies on 2023 and 2025 models found that facts in the middle were missed more often, and that accuracy fell as input grew.

*Answer:* send less but better text, and put the most important parts near the start or the end.

> [!NOTE]
> **Coming from mobile or backend:** treat model output like input from an untrusted client. It is usually fine, sometimes malformed and sometimes wrong. You wouldn't write a request body to the database without validation. The same rule applies here.

### How sure is the model?

People often suggest: "ask the model for a confidence score from 0 to 100." The number is also generated text. It is rarely calibrated, which means that "90%" isn't right nine times out of ten.

Better signals, from strongest to weakest:

1. **A check against a source or rule:** the quote exists, the sum matches, the order belongs to this customer.
2. **Agreement:** ask several times or in different words. If the answers differ, something is unclear. This costs more, and a consistent mistake passes.
3. **A second model as a judge** that compares the answer with the source.
4. **The model's own rating.** Use it only after you have compared it with real results.

> [!SENIOR]
> Don't promise "no hallucinations". Agree on an error budget per type of answer, like an availability target. For opening hours, one mistake in 200 may be acceptable. For medicine doses the right number of unchecked answers is zero, so that feature hands over to a person.

## Code examples

### Checking that a quote is real

The strongest cheap defence: the model must return the sentence it relied on, and code looks for that sentence in the source. No second model needed.

```python
import re

POLICY = """Tickets can be changed until 7 days before departure for a fee of 25 euros.
Tickets bought on sale cannot be changed.
Refunds are paid within 14 days."""

def clean(text: str) -> str:
    return re.sub(r"\W+", " ", text.lower()).strip()

def quote_is_real(quote: str, source: str) -> bool:
    words = clean(quote)
    return len(words.split()) >= 4 and words in clean(source)
```

```python
answers = [
    {"text": "Yes, for 25 euros, until 7 days before.",
     "quote": "changed until 7 days before departure for a fee of 25 euros"},
    {"text": "Yes, changes are free up to 48 hours before.",
     "quote": "Changes are free up to 48 hours before departure"},
    {"text": "Yes, always.", "quote": "Tickets can be"},
]
for answer in answers:
    real = quote_is_real(answer["quote"], POLICY)
    print("show " if real else "BLOCK", answer["text"])
```

```text
show  Yes, for 25 euros, until 7 days before.
BLOCK Yes, changes are free up to 48 hours before.
BLOCK Yes, always.
```

The third case shows why there is a minimum length: three common words prove nothing.

This check proves that the quote exists. It doesn't prove that the **answer follows from it**. The sentence about sale tickets could be missing, for example. Measure that part with an eval.

### Asking for an answer that may be empty

If the output format has no place for "I don't know", you force a guess. So the schema gives the model an honest way out.

```python
from typing import Literal
from openai import OpenAI
from pydantic import BaseModel, Field

class Grounded(BaseModel):
    quote: str | None = Field(description="Exact sentence copied from the source")
    status: Literal["answered", "not_in_source"]
    answer: str | None = Field(description="One or two sentences for the customer")

INSTRUCTIONS = """Answer only from the text inside <source>.
If the source does not contain the answer, use status not_in_source.
A missing answer is fine: a colleague will help the customer."""

source = "Tickets can be changed until 7 days before departure for a fee of 25 euros."
response = OpenAI().responses.parse(
    model="gpt-6-luna",
    instructions=INSTRUCTIONS,
    input=f"<source>{source}</source>\nQuestion: Can I bring my dog?",
    text_format=Grounded,
)
print(response.output_parsed)
```

Two details matter. `quote` comes **first**, so the model looks for evidence before it decides. And the last instruction gives a reason why an empty answer is welcome. Claude and Gemini offer the same kind of schema output. The Structured Output with Pydantic topic compares them.

### Let the model read and the code calculate

A repair shop wants totals from messages such as "two hours at 40 and a screen for 89.90, minus 10 percent". The model turns text into fields. Here we start from its typical result:

```python
from decimal import Decimal

extracted = {
    "lines": [
        {"what": "labour", "quantity": "2", "unit_price": "40"},
        {"what": "screen", "quantity": "1", "unit_price": "89.90"},
    ],
    "discount_percent": "10",
}

subtotal = sum(Decimal(l["quantity"]) * Decimal(l["unit_price"])
               for l in extracted["lines"])
total = subtotal * (1 - Decimal(extracted["discount_percent"]) / 100)
print(f"subtotal {subtotal:.2f}, total {total:.2f}")  # -> subtotal 169.90, total 152.91
```

The sum can now be tested, repeated and explained. The model may still extract a wrong number, so show the lines to a person before the invoice goes out.

### Measuring it honestly

One accuracy number hides the difference between "wrong" and "didn't answer". Count three outcomes, and give them prices:

```python
def report(name, right, wrong, abstained, cost_wrong=10, cost_abstain=1):
    total = right + wrong + abstained
    answered = right + wrong
    cost = wrong * cost_wrong + abstained * cost_abstain
    print(f"{name}: answered {answered / total:.0%}, "
          f"correct when answered {right / answered:.0%}, cost {cost}")

report("A, always answers ", right=88, wrong=12, abstained=0)
report("B, may say no     ", right=80, wrong=2, abstained=18)
```

```text
A, always answers : answered 100%, correct when answered 88%, cost 120
B, may say no     : answered 82%, correct when answered 98%, cost 38
```

Version A has more correct answers. Version B is better for this business, because a wrong promise costs ten times more than a handover to staff. Who decides the two costs? The client, not the engineer.

## Pitfalls and interview traps

> [!TRAP]
> **"I'll add 'do not hallucinate' to the prompt."** The model has no switch for that and doesn't know which of its sentences are false. Say what to do instead: use only the source, quote it, and return "not found" when it is missing.

> [!TRAP]
> **"RAG solves hallucinations."** It reduces them. Search may return the wrong page, and the model may misread the right one. Measure search and answer separately.

> [!TRAP]
> **Trusting the message instead of the system.** "Your appointment is confirmed" must come from a successful database write. Build the confirmation from the tool result, not from the model's sentence.

> [!TRAP]
> **Asking the same model "are you sure?".** It may change a correct answer because the question sounds like doubt: sycophancy again. Use a check that brings new information, such as the source, a rule or a test.

> [!TRAP]
> **Testing only questions that have an answer.** Then you never see what happens without one. At least a fifth of the test set should be questions the source can't answer, where the right result is to abstain.

## Interview questions

### Q1. What is a hallucination, and why does it happen?

It is output that sounds convincing but is false or not supported by the given information. The root cause is what the model does: it predicts likely text, and it has no separate step that checks truth. When it knows a fact well, likely and true match. When it doesn't, it still produces something likely.

Two things make it worse. Training and benchmarks mostly reward a guess over "I don't know". And in products, the needed information is often missing from the prompt.

So I don't look for a magic prompt. I supply the facts, allow the model to say it doesn't know, and verify what can be verified in code.

### Q2. How do you reduce hallucinations in a production assistant?

In layers. First, grounding: retrieve the right document or call a tool, so the model doesn't answer from memory. Second, an output format with a quote and an explicit "not in source" status. Third, checks in code: the quote exists, IDs exist, amounts match. Fourth, limits: topics such as medical advice go straight to a person. Fifth, the interface: show the source and an easy way to reach staff.

Then I measure. I keep a test set with answerable and unanswerable questions, and track wrong answers and abstentions separately. Without that number, I can't say whether any layer helped.

### Q3. What is the difference between factuality and faithfulness?

Factuality asks: is it true in the world? Faithfulness asks: is it supported by the source we gave? An answer can be faithful and false when our document is outdated. It can also be true but unfaithful, when the model used its own memory instead of the document.

In a business assistant I optimise for faithfulness, because I can check it automatically against the source. Factuality then becomes a content problem: someone must own the documents and keep them current. Keeping these apart also makes debugging faster, since "wrong page" and "misread page" have different owners.

### Q4. Why can't a language model reliably count the letters in a word?

Because it doesn't see letters. The text is split into tokens before the model reads it, and a token is often a whole word or a large part of one. The spelling is only known indirectly, from patterns in training.

Reasoning models do better, since they can spell the word out in their draft first. But "better" isn't a guarantee. The same is true for long arithmetic. If a feature needs a count, a sum or a sorted list, I let the model find the items and let ordinary code do the counting. That step is then cheap and exact, and only the list of items still needs a check.

### Q5. What is sycophancy, and how would you test for it?

It is the tendency to agree with the user or flatter them, even against the facts. Part of the cause is preference training, where people rated agreeable answers higher.

To test it, I take questions with a known answer and create three versions: neutral, user claims the right answer, user claims a wrong answer with confidence. If accuracy falls in the third group, the assistant is sycophantic. I also test the second turn: after a correct answer, the user says "no, that's wrong".

The fix is mostly grounding. The policy text decides, and the prompt says that a customer's claim doesn't change the policy.

### Q6. What is wrong with this prompt?

```text
You are a helpful clinic assistant who always has an answer.
Never disappoint the patient. Do not hallucinate.
How many milligrams of this medicine can I take: {question}
```

It pushes the model towards guessing: "always has an answer" and "never disappoint" forbid the honest result. "Do not hallucinate" gives no method. There is no source, so the answer must come from memory. And the topic is wrong for a chatbot: a dose is a medical decision.

I would change the design first. Dose questions are detected and passed to a nurse or pharmacist, with a clear message. For allowed topics, such as opening hours or how to prepare for an appointment, the prompt includes the clinic's own text, asks for a quote, and says that "I don't have this information" is a good answer.

### Q7. Should you ask the model for a confidence score?

I can ask, but I don't trust the number until I have tested it. It is generated text like the rest, and usually too high. If I want to use it, I collect a few hundred cases, group them by stated confidence and compare each group with the real accuracy. If "90" cases are right 70% of the time, I set my threshold from that data.

Often there are better signals: does the quote exist, do two independent extractions agree, does the total match the lines? Those say something about the result itself, not about the model's opinion of it.

### Q8. How do you test something that gives a different answer each time?

I separate what must be exact from what may vary. Structure, categories, amounts and tool calls are checked by code with strict rules. Free text is checked for properties: it mentions the fee, it doesn't promise a refund, it stays under 80 words. For tone I use a judge model that was calibrated against human ratings.

Then I run each important case several times and report a pass rate instead of pass or fail. A case that passes 7 of 10 times is a finding: the prompt is ambiguous or the data conflicts. I never compare the full text with a stored answer.

### Q9. The assistant says an order was cancelled, but it wasn't. How could that happen, and how do you prevent it?

The model can write "I have cancelled your order" without calling the tool, or after the tool returned an error that it ignored. To the model, both are just likely sentences.

I prevent it with structure. The user-visible confirmation is a card that the backend creates from the database result, not text from the model. After a failed tool call, the result returned to the model says plainly that nothing was changed. And a check compares the final message with the log of tool calls: if it claims an action that has no successful call, the message is blocked. I would also add this to the test set and search old conversations for other victims.

### Q10. (Senior) A client asks for a guarantee that the bot never gives a wrong answer. What do you say?

I say that nobody can guarantee that for free text, and I explain what I can guarantee. Some parts can be exact: prices come from the database, bookings are confirmed by the system, and certain topics always go to a person. Those are code, so I can promise them.

For the rest, I offer a measured error rate on their own questions, a weekly review of samples, and a plan for mistakes: who sees them, how fast we correct them, what the customer is told. I also ask how often staff make mistakes today, because that is the fair comparison. If one wrong answer would be a disaster, then the bot should draft and a person should send.

### Q11. (Senior) Wrong answers jumped from 2% to 9% this week, and you deployed nothing. Where do you look?

First I check that the measurement is right: same test set, same judge, enough samples. Then I look for what changed without a deploy. The documents: was a page edited, deleted or added twice? The questions: did a new campaign bring a topic we don't cover? The model: did we use a moving alias, or did the provider replace a retired version? The search index: did an import fail halfway?

I read 30 failing conversations and group them by cause, which normally shows the cause quickly. Meanwhile I limit the harm: topics with failures go to staff. Afterwards, the failing cases join the test set, and document changes trigger the evals too.

### Q12. (Senior) When is it acceptable to ship a feature that sometimes hallucinates?

When the user can easily see and correct a mistake, and a missed one does little harm. A draft reply that staff edit, tags for a photo library or ideas for a title are fine. An automatic refund, a dose or a legal deadline is not.

I ask three questions: how likely is an error, how likely is it to be noticed, and what does it cost if nobody notices? The design moves the middle one: showing sources, asking for confirmation, making undo easy. If I can't get the harm of unnoticed errors low enough, I change the feature from "acts" to "suggests". That is often the difference between a project that is cancelled and one that ships.

## Problem solving

### Problem 1: Find invented references

A library assistant recommends books and must mention only titles from the catalogue. Write a function that takes the answer and the catalogue, and returns the titles that don't exist. The model was told to write each title as `[[Title]]`. Small differences in capitals and spaces are fine.

#### Solution

```python
import re

def unknown_titles(answer: str, catalogue: set[str]) -> list[str]:
    def key(title: str) -> str:
        return " ".join(title.lower().split())
    known = {key(title) for title in catalogue}
    mentioned = re.findall(r"\[\[(.+?)\]\]", answer)
    return [title for title in mentioned if key(title) not in known]

catalogue = {"The Quiet Harbour", "Gardens of Winter"}
answer = "Try [[the quiet  harbour]] first, then [[Letters from the Coast]]."
print(unknown_titles(answer, catalogue))  # -> ['Letters from the Coast']
```

What to do with a bad title? Don't just delete it, because the sentence around it may describe the invented book. Ask the model once more with the error message, and fall back to a plain search result if it fails again.

A stronger design returns **IDs** instead of titles. The model picks from a list of candidates such as `B17`, and the app loads title and cover from the database. An invented ID is then found by a simple lookup. One gap remains: titles written without brackets. Count answers with no marked title and review a sample.

### Problem 2: Plan the defences for a school assistant

A school wants an assistant for parents. It should answer questions about term dates and uniforms, report a child as absent, and explain why a grade is low. For each function, name the main risk, the defence and how you would measure it.

#### Solution

| Function | Main risk | Defence |
| --- | --- | --- |
| Term dates, uniforms | Old or invented rule | Answer from the current page, show link and date |
| Report absence | Claimed but not saved, or wrong child | Tool call, confirm card built from the database |
| Explain a grade | Invented reason, private data | Don't automate: offer a message to the teacher |

Measuring:

- **Dates and uniforms:** 60 questions, 15 of them not covered by the page. Count wrong answers and correct abstentions.
- **Absence:** compare the final message with the database after each test. The target is no mismatch at all, because code creates the confirmation.
- **Grades:** test that such questions are always handed over, including indirect ones ("is my son bad at maths?").

The third row matters most in an interview. The model could easily write a plausible explanation, and that is exactly the problem: nobody would notice that it was invented.

## Recap

- A hallucination is a plausible statement that is false or unsupported. It comes from how models work, not from a bug.
- Three causes: prediction isn't truth, training rewards guessing, and the needed information is missing.
- Ground the answer in a source, demand a quote and check the quote in code.
- Give the model an honest way to say "not found", and treat that as a good result.
- Confirm actions from the system, never from the model's sentence.
- The model reads and extracts. Code counts, sums and looks up.
- Expect flattery, sensitivity to wording, old knowledge, variation, bias and weaker attention in long input. Each has its own defence.
- A stated confidence score is only text until you have calibrated it.
- Measure wrong answers and abstentions separately, with costs that the client agrees to.
