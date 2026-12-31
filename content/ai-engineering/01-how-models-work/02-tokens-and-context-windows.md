---
title: Tokens and Context Windows
summary: "Prices and limits are counted in tokens: how text is split, why some languages and code cost more, what happens at the limit, and how to plan a budget."
level: core
tags: [ai, tokens, bpe, context-window, cost]
checked: 2026-12-23
---

## Overview

A clinic's chat assistant gets slower and more expensive the longer a patient talks to it, although the questions don't get longer. Two lines from the log of one conversation:

```text
turn  1   "Are you open on Saturday?"   input:  1,300 tokens
turn 40   "And on Sunday?"              input: 16,900 tokens
```

The last question is the shorter one, and its input is 13 times as long. The model keeps nothing between two calls, so the app sends the whole conversation again each time: the instructions, plus 39 earlier questions and answers of about 400 tokens each.

A language model counts and charges by **token**, as a taxi charges by kilometre. A token is a small piece of text: often a whole short word, sometimes a part of a word, sometimes only a comma.

The **context window** is the maximum number of tokens a model can work with in one call. Think of a desk of fixed size. Your instructions, the documents, the old messages, the new question **and** the answer must all lie on it. When the desk is full, something has to go.

These two ideas decide:

- what a request costs
- how long the user waits
- how much of a conversation or a document the model can see
- why an answer is cut off in the middle

Interviewers ask about tokens early, because someone who has run a real feature knows the numbers. A good candidate can estimate tokens on paper, and also knows that a **large** window is no reason to fill it.

## How it works under the hood

### Why not simply use words or letters?

A model works with numbers, so text must be cut into pieces, and each piece gets a number (an ID).

| Piece | Problem |
| --- | --- |
| Whole words | Endless list: names, typing mistakes, every form of every verb |
| Single letters | Short list, but very long sequences, so slow and expensive |
| Parts of words | A good middle: common words stay whole, rare words split |

The program that does the cutting is the **tokeniser**. It is separate from the model, and it is fixed before the model is trained. That is why each model family has its own, and why you must count with the right one.

### BPE: how the pieces are chosen

The best-known method is **byte pair encoding** (BPE). The idea is simple: start with single characters, find the pair that stands together most often, glue it into one piece, and repeat.

First the glue step:

```python
from collections import Counter

def merge(symbols, pair):
    out, i = [], 0
    while i < len(symbols):
        if tuple(symbols[i:i + 2]) == pair:
            out.append("".join(pair))
            i += 2
        else:
            out.append(symbols[i])
            i += 1
    return out

print(merge(["r", "e", "p", "a", "i", "r"], ("r", "e")))
# -> ['re', 'p', 'a', 'i', 'r']
```

Then the training. We learn ten rules from the notes of a repair shop. The sign `_` marks the end of a word.

```python
def train(text, steps):
    words = [list(word) + ["_"] for word in text.split()]
    rules = []
    for _ in range(steps):
        pairs = Counter(p for w in words for p in zip(w, w[1:]))
        best = pairs.most_common(1)[0][0]
        rules.append(best)
        words = [merge(w, best) for w in words]
    return rules

notes = ("repair repair repair repaired repaired "
         "screen screen screens battery")
rules = train(notes, steps=10)
print(["".join(r) for r in rules])
```

```text
['re', 'rep', 'repa', 'repai', 'repair', 'repair_', 'sc', 'scre', 'scree', 'screen']
```

"repair" and "screen" became single pieces, because they are frequent. To cut a new text, apply the same rules in the same order:

```python
def tokenise(word):
    symbols = list(word) + ["_"]
    for rule in rules:
        symbols = merge(symbols, rule)
    return symbols

for word in ("repair", "screens", "repaired", "printer"):
    print(word, "->", tokenise(word))
```

```text
repair -> ['repair_']
screens -> ['screen', 's', '_']
repaired -> ['repai', 're', 'd', '_']
printer -> ['p', 'r', 'i', 'n', 't', 'e', 'r', '_']
```

Here you see the real behaviour in small:

- A frequent word is **one** token. An unknown word falls apart into many.
- The cut follows statistics, not meaning. "repaired" became `repai` + `re` + `d`.
- Nothing is impossible to write. In the worst case it is spelled in tiny pieces.

Real tokenisers do the same with a huge text, and end with a vocabulary of often 100,000 pieces or more. They usually start from **bytes**, not letters, so any language and any emoji can be represented.

### The rule of thumb, and where it breaks

For normal English, a rough estimate is:

- 1 token is about 4 characters, or three quarters of a word
- 1 page of 500 words is about 670 tokens

This is good enough for a whiteboard. It is not good enough for a bill, for three reasons.

**Other languages cost more.** The tokeniser learned its merges mainly from texts that were common in its data, often English. Many scripts also need more bytes per letter, and the byte is where the pieces start:

```python
samples = {
    "English": "Your order is ready",
    "Arabic": "طلبك جاهز",
    "Hindi": "आपका ऑर्डर तैयार है",
    "Japanese": "注文の準備ができました",
}
for name, text in samples.items():
    print(name, len(text), "characters", len(text.encode("utf-8")), "bytes")
```

```text
English 19 characters 19 bytes
Arabic 9 characters 17 bytes
Hindi 19 characters 51 bytes
Japanese 11 characters 33 bytes
```

Bytes are not tokens, but they show the direction. The same message can cost clearly more tokens in Hindi than in English. Newer tokenisers have reduced the difference, so measure with real messages of your users.

**Code and data cost more.** Brackets, indentation, IDs, hashes and long numbers have few common pieces. A UUID of 36 characters takes far more than the 9 tokens that the rule of thumb promises.

**Models differ.** The same text gives different counts on different models. For Claude, one published note says that an OpenAI tokeniser counts 15 to 20 percent too low on normal text. Newer versions from the same provider can differ too: a recent Claude tokeniser gives about 30 percent more tokens for the same text than the one before.

> [!WARNING]
> Changing the model can change your token counts, even if no word of your prompt changes. Compare the cost of a **finished request**, not the price per million tokens.

### What fills the context window

```mermaid
flowchart TD
  A["Instructions and tool definitions"] --> W["One context window"]
  B["Old messages and documents"] --> W
  C["The new question"] --> W
  W --> D["Hidden thinking tokens"]
  D --> E["Visible answer"]
```

Input and output share the same window. Four parts are easy to forget:

- **Tool definitions.** Every function you offer to the model is sent as text on every call.
- **History.** The model has no memory between calls. Your code, or the provider for you, sends the old messages again each time.
- **Images and files.** They are turned into tokens too.
- **Thinking.** Reasoning models write hidden tokens before the answer. You pay for them as output, and they take space.

In December 2026 the large models of OpenAI, Claude and Gemini all offer about **one million tokens**. At OpenAI and Claude, the answer can use up to about 128,000 of them. With the rule of thumb, a million tokens are around 1,500 pages of English. Small open models, and models on a phone, have far less: Android's on-device model typically allows about 4,000 tokens for input and output together.

### What happens at the limit

There are two different limits, and people mix them up.

| Situation | What you see |
| --- | --- |
| The **input** is too long | The request fails with a 400 error. No answer |
| The **output** reaches your cap | The call succeeds, but the answer is cut off |

The second is more dangerous, because it looks like success. JSON ends in the middle, or a reasoning model used all tokens for thinking and the visible answer is empty.

Each provider tells you, if you look:

| Provider | Sign that the output was cut |
| --- | --- |
| OpenAI (Responses API) | `status` is `incomplete`, with the reason `max_output_tokens` |
| Claude | `stop_reason` is `max_tokens` |
| Gemini (Interactions API) | `status` is `incomplete` |

A rare third case: the input fits, but the window becomes full while the model writes. Claude reports this as `model_context_window_exceeded`.

OpenAI also offers `truncation="auto"`, which drops the oldest items when the input is too long. It sounds handy. But you don't choose what is lost, and it may be the message with the customer's allergy.

### A big window is not a good memory

A window of a million tokens means that the model **accepts** the text. It doesn't mean that it uses every line equally well. Two studies are often quoted:

- **Lost in the middle** (2023): models found a fact best when it stood at the start or the end of the input, and worse in the middle.
- **Context rot** (July 2025): 18 models became less reliable as the input grew, even far below their limit. In one test, a focused prompt of about 300 tokens beat a full history of about 113,000 tokens.

Both tested models that are older than today's. Newer ones may do better, so don't quote the numbers as today's truth. The direction still matters for design, for three reasons: more text means more similar and distracting passages, more cost, and more waiting for the first token.

An everyday picture: ask a colleague a question and give them the right page, or give them the whole filing cabinet. Both contain the answer.

> [!SENIOR]
> Someone says: "The window is a million tokens, so we don't need retrieval." Ask for three numbers: accuracy on your own questions at 5,000 and at 500,000 tokens, cost per question, and time to the first token. Then decide.

## Code examples

### Count before you send

Each provider has a counting endpoint that uses the right tokeniser. With Claude:

```python
import anthropic

client = anthropic.Anthropic()  # reads ANTHROPIC_API_KEY

count = client.messages.count_tokens(
    model="claude-haiku-5-5",
    system="You answer questions about library loans.",
    messages=[{"role": "user", "content": "Can I keep my book a week longer?"}],
)
print(count.input_tokens)
```

The others look like this:

| Provider | Call | Field |
| --- | --- | --- |
| Claude | `client.messages.count_tokens(...)` | `input_tokens` |
| OpenAI | `client.responses.input_tokens.count(...)` | `input_tokens` |
| Gemini | `client.models.count_tokens(...)` | `total_tokens` |

These calls count the **input**. Nobody can count the output before it exists. For that, look at your own past requests.

### Estimate locally

A network call for every keystroke is too much. For OpenAI models there is `tiktoken`, a local library:

```python
import tiktoken

encoding = tiktoken.get_encoding("o200k_base")  # downloads its data once
text = "Can I keep my book a week longer?"
print(len(encoding.encode(text)))
print([encoding.decode([t]) for t in encoding.encode(text)])
```

Treat the result as an **estimate**. In December 2026, `tiktoken` doesn't know the GPT-6 models by name, and it is wrong for Claude and Gemini. It also knows nothing about tools, images and the hidden wrapping around each message.

For quick checks without any library, a careful guess is enough. Never use it for billing:

```python
import math

def estimate_tokens(text: str) -> int:
    """A rough guess for normal text. IDs and code need more."""
    by_chars = len(text) / 4
    by_bytes = len(text.encode("utf-8")) / 3
    return math.ceil(max(by_chars, by_bytes))

print(estimate_tokens("Can I keep my book a week longer?"))  # -> 11
print(estimate_tokens("注文の準備ができました"))                 # -> 11
```

### Read what you really used

After each call, the response tells you the true numbers. Log them from the first day. This example uses Gemini:

```python
from google import genai

client = genai.Client()  # reads GEMINI_API_KEY

result = client.interactions.create(
    model="gemini-helium",
    input="List three rules for returning a library book late.",
    generation_config={"thinking_level": "low", "max_output_tokens": 2000},
)
if result.status == "incomplete":
    print("The answer was cut. Do not show or parse it as complete.")
usage = result.usage
print(usage.total_input_tokens, usage.total_output_tokens)
print("hidden thinking:", usage.total_thought_tokens)
```

Notice the generous cap of 2,000. The cap includes the hidden thinking, so a cap of 100 could leave no room for the answer.

### A token budget

A budget says how many tokens each part may use. Decide it once, write it in code, and refuse to send a request that breaks it.

```python
from dataclasses import dataclass

@dataclass(frozen=True)
class TokenBudget:
    total: int
    output: int          # visible answer plus thinking
    instructions: int
    tools: int
    documents: int

    @property
    def history(self) -> int:
        used = self.output + self.instructions + self.tools + self.documents
        if used >= self.total:
            raise ValueError("no room left for the conversation")
        return self.total - used

budget = TokenBudget(total=20_000, output=4_000, instructions=1_200,
                     tools=1_800, documents=6_000)
print(budget.history)          # -> 7000
print(budget.history // 350)   # -> 20
```

With about 350 tokens per exchange (one question and one answer), this chat can keep the last 20 exchanges. Note the total: 20,000, not one million. **You** choose the limit from cost, speed and quality. The provider's window is only the outer wall.

What to do when the history is longer (cut, summarise, or search in it) is the subject of the Messages, Roles and Conversation State topic and the Context Engineering topic.

## Pitfalls and interview traps

> [!TRAP]
> **"One token is one word."** In English a token is about three quarters of a word. In other languages, code, IDs and tables it can be much less. Estimate with real samples.

> [!TRAP]
> **Counting with the wrong tokeniser.** A `tiktoken` number for Claude or Gemini is simply wrong, and a limit check built on it lets oversized requests through. Use the provider's counting call.

> [!TRAP]
> **Ignoring the stop reason.** If you save a cut answer as a complete one, you store half an invoice. Check the status before you parse.

> [!TRAP]
> **A tiny output cap on a thinking model.** The thinking counts against the cap. You pay for hidden tokens and get an empty answer. Lower the effort level to save money, not the cap.

> [!TRAP]
> **"The context window is the model's memory."** Nothing stays after the call. If the next request doesn't contain the fact, the model doesn't know it. Memory is something your application builds.

## Interview questions

### Q1. What is a token?

It is the unit in which a language model reads and writes. A tokeniser cuts the text into pieces from a fixed vocabulary, and each piece has a number. A common English word is often one token. A rare word, a name or an ID splits into several.

It matters because everything is measured in tokens: the price, the rate limits, the context window and, for output, the waiting time. My rule of thumb for English is four characters per token, so a page of 500 words is around 670 tokens. I use that for a first estimate only. For real numbers I use the provider's counting call and the usage values in the responses.

### Q2. How does byte pair encoding work?

It learns a vocabulary by gluing pieces together. It starts with single bytes or characters, counts which two neighbours appear together most often, and makes that pair a new piece. Then it counts again, until the vocabulary has the wanted size. To tokenise a new text, it applies the same merges in the same order.

The result is a good compromise. Frequent words become one token, so normal text is short. Rare words split into parts, so nothing is unknown. A weak side is that the cuts follow frequency and not grammar, so the same word can be cut differently with a space or a capital letter in front. And languages that were rare in the tokeniser's data get longer sequences.

### Q3. Why do models struggle to count the letters in a word?

Because they don't see letters. The word arrives as one or a few token numbers, and the number doesn't show the spelling. The model may have learned the spelling of common words indirectly, but it isn't reading it from the input.

The same reason makes some arithmetic on long numbers and some rhyme or word games harder. Reasoning models do better, because they can spell the word out step by step in their thinking, and then each letter becomes its own token. In a product I don't depend on that. If a feature needs a character count, for example a text message limit of 160 characters, my code counts, and the model gets a second try if the text is too long.

### Q4. What is a context window, and what counts towards it?

It is the maximum number of tokens in one model call. Everything counts: system instructions, tool definitions, the conversation history, documents, images, the new question, the hidden thinking and the answer itself.

In December 2026 the big hosted models offer around one million tokens, with a smaller limit for the output. Two consequences are important in practice. First, the API is stateless in principle, so a long chat sends its whole history again and again, and the input grows with every turn. Second, I must keep room for the output. If I fill the window with documents, the answer has no space. So I plan a budget per part, and I keep it far below the technical limit.

### Q5. What happens when you exceed the limits?

It depends on which limit. If the input is too long, the request is rejected with a 400 error. That is not a temporary failure, so a retry with the same input is useless. I need to shorten the input.

If the output reaches the cap, the request succeeds and the answer is cut. The only sign is the status or stop reason, so I check it on every call. For JSON, a cut answer is broken or, worse, valid but incomplete if I repair it carelessly. My reaction depends on the task: raise the cap and run again, ask for a shorter answer, or split the job into parts. I also count how often it happens, because a growing rate usually means that inputs have become longer.

### Q6. The model has a window of a million tokens. Why not send everything?

Because "fits" and "works well" are different. There are three costs. Money: I pay for every input token on every call, although caching makes a repeated prefix cheaper. Time: the model has to read it all before the first token. And quality: studies on older models showed that facts in the middle are used less well and that accuracy falls as the input grows. Newer models may do better, but I wouldn't assume it without a test.

There are good uses, such as one long contract that must be read as a whole, or a small stable handbook with caching. For a large or changing collection I search first and send the best passages. I'd test both on the same questions before I decide.

### Q7. What is wrong with this code?

```python
def summarise(client, document: str) -> str:
    text = document[:4000]   # stay under the 4,000 token limit
    response = client.responses.create(
        model="gpt-6-luna",
        input=f"Summarise this document:\n{text}",
        max_output_tokens=150,
    )
    return response.output_text
```

It cuts characters, not tokens. For English, 4,000 characters are only about 1,000 tokens, so it throws away most of the space it wanted to use. For another script it could be a very different number.

It also cuts silently. The summary covers only the beginning, and nobody learns that the rest is missing. A contract may hide the important clause on the last page.

The output cap of 150 includes thinking tokens, so the text may be cut or empty, and the code never looks at `response.status`. I'd count with the provider's call, split long documents into parts and combine the summaries, give the output more room with low effort, and treat `incomplete` as an error.

### Q8. Why does the same text cost more in one language than in another?

The tokeniser learned its merges from a collection of text. Languages that were common there got long, efficient pieces. Others are cut into small ones. Scripts such as Hindi or Arabic also need two or three bytes per letter, and many tokenisers start from bytes. So the same sentence can need clearly more tokens.

For a product this has effects beyond the bill. Answers arrive more slowly, because output speed is measured in tokens. Limits per message feel unfair if they are set in tokens. And a budget tested only in English breaks for other users. So I measure with real messages per language, keep instructions in the language that works best, often English, and set limits from the most expensive language I support.

### Q9. Your chat feature becomes slower and more expensive the longer a user talks. Why, and what do you do?

Because every turn sends the whole conversation again. If one exchange has 400 tokens, turn 50 sends about 20,000 tokens for one new question. The total cost of the chat grows roughly with the square of its length.

I'd first confirm it with the logged input tokens per turn. Then I'd combine several measures. Keep the last few exchanges word for word. Replace older ones with a short summary. Store important facts, such as the booking number, as structured data and always include them. Keep the beginning of the prompt stable, so that prompt caching works. Also cut large tool results after they have been used.

The risk is losing something the user expects us to know. So I test with long conversations that ask about an early detail.

> [!SENIOR]
> Mention the trade-off between trimming and caching. Every time you rewrite the history, the cached prefix is lost. So summarise in larger steps, for example every 20 turns, not on every message.

### Q10. After you moved to a newer model with the same price per token, the bill went up by 25 percent. What could be the reason?

The price per token stayed the same, so the number of tokens changed. I see three usual suspects. A new tokeniser may cut the same text into more pieces. A higher default effort means more hidden thinking tokens, which are billed as output. Or the answers have simply become longer. A fourth one is caching: a changed prompt or model starts with an empty cache, or has other cache rules.

I'd compare the logged usage before and after, split into input, cached input, visible output and thinking. That shows the cause in minutes. Then I'd act on it: lower the effort where the quality holds, ask for shorter answers, or repair the cache. For the next migration I'd add cost per finished task to the comparison, not only quality.

### Q11. A client wants the assistant to "know" 3,000 pages of manuals. How do you approach it?

First the arithmetic. At roughly 670 tokens per page that is about 2 million tokens. It doesn't fit into a window of one million, so sending everything isn't an option. Even a third of it would be slow and expensive for each question.

So I'd build a search step: split the manuals into passages, find the few that fit the question, and send perhaps 3,000 to 5,000 tokens with their page numbers. The answer can then show its source, and when a manual changes, only that part is indexed again.

Before building, I'd collect 50 real questions with the right pages, and check whether tables, drawings or scanned pages are involved. The client gets a first version on one manual before we do all 3,000 pages.

> [!SENIOR]
> Do the token sum out loud before you name a technology. It shows the client why the design is needed, and it shows the interviewer that you check feasibility first.

### Q12. How would you set token limits for a public chatbot?

I'd set limits at several levels. Per message: a maximum input length, shown in the app in characters, because users don't know tokens. Per answer: an output cap with enough room for thinking. Per conversation: a history budget with a summary after it. Per user and day: a token or money budget, checked on the server before the call.

I'd choose the numbers from data: look at the 95th percentile of real use and allow a bit more, so that normal people never see a limit. When someone does reach one, the message must be friendly and clear, for example an offer to start a new chat or to talk to a person. And I'd have an alert on the total spend, because one script can send more than all normal users together.

## Problem solving

### Problem 1: Will it fit?

A travel agency wants one request to compare 12 hotel contracts. Each has about 40 pages with 500 words. The instructions need 2,000 tokens, and you reserve 20,000 tokens for thinking and answer. The window is 1,000,000 tokens. Does it fit? What does one request cost if input costs $1 and output $5 per million tokens? Would you do it this way?

#### Solution

```python
WORDS_PER_TOKEN = 0.75

def tokens(pages, words_per_page=500):
    return round(pages * words_per_page / WORDS_PER_TOKEN)

contracts = tokens(12 * 40)
total = contracts + 2_000 + 20_000
cost = (contracts + 2_000) / 1e6 * 1 + 20_000 / 1e6 * 5
print(contracts)        # -> 320000
print(total)            # -> 342000
print(round(cost, 2))   # -> 0.42
```

It fits, with about a third of the window. One request costs about $0.42 at these prices. But check the price page first: some providers charge a higher rate for very long prompts. In December 2026, OpenAI bills a GPT-6 request with more than 272,000 input tokens at double the input rate, for the whole request.

I'd still not start this way. A comparison needs perhaps ten facts per contract: price, cancellation, dates. So I'd make 12 small calls that each extract these facts with a page reference, and then one call, or plain code, that compares the table. Each step can be checked, one failed contract doesn't break the rest, and a new contract costs one more small call.

## Recap

- A token is a small piece of text. Price, limits and waiting time are all counted in tokens.
- BPE builds the pieces by gluing the most frequent neighbours together. Frequent words are short, rare ones split.
- For English: about 4 characters per token, about 670 tokens per page. Other scripts, code and IDs cost more.
- Each model family has its own tokeniser. Count with the provider's call and log the real usage.
- The context window holds everything: instructions, tools, history, documents, thinking and the answer.
- Too much input gives an error. Too much output gives a cut answer, so always check the status.
- A large window is a technical limit, not a promise of quality. Send what helps, not what fits.
- Set your own token budget per part, based on cost, speed and measured quality.
