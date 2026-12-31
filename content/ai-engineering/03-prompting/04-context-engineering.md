---
title: Context Engineering
summary: "How to decide what the model sees on every call: a token budget, ordering, retrieval at the right moment, trimming, compaction and notes, with a context builder in code."
level: advanced
tags: [ai, context, prompting, agents, tokens]
checked: 2026-12-23
---

## Overview

At the end of a long chat, a travel agency's assistant recommends a lovely hotel room: third floor, no lift. The customer's first message had been: "My father is coming with us. He can't climb stairs." In the app, everyone can still scroll up and read it. The model can't:

```python
reply = ask_model(instructions=RULES, messages=history[-20:])
```

There were 26 messages, and the code sends the last 20. The obvious repair is to send everything, every time. That helps this customer. But every later question gets slower and more expensive, and the one important sentence lies under pages of old search results.

A language model remembers nothing between calls. Everything it knows about your user, your rules and the task so far has to be in the text you send. That text is the **context**. It is measured in **tokens** (pieces of words, roughly four English characters each), and the most a model can handle at once is its **context window**.

**Context engineering** is the work of choosing what goes into that window on each call, in what form and in what order. It is like briefing a new doctor before each appointment: leave out the allergy and they make a mistake, hand over 400 pages and they miss it on page 212.

How does it differ from prompt engineering?

- **Prompt engineering** asks: how do I word the instructions?
- **Context engineering** asks: of everything I could send, what should the model see right now?

For one short request the two are almost the same. It changes in a long chat, or in an agent: a model that works in a loop and calls your functions, called **tools**. There, most of the text is history, documents and tool results that your code put there. Interviewers ask about this topic because most "the model got confused" bugs live in that part.

## How it works under the hood

### What fills the window

| Part | Who writes it | How it grows |
| --- | --- | --- |
| Instructions (system prompt) | You | Slowly, with each bug fix |
| Tool definitions | You | With each new tool |
| Retrieved documents | Your search code | With each question |
| Tool results | Your functions | Fast, the usual problem |
| Conversation history | User and model | Every turn |
| State (cart, booking, plan) | Your code | Stays small if you design it |
| The answer, and any hidden thinking | The model | Shares the same window on many models |

Your code builds this package again for every call. A chat only feels continuous because you resend the past.

### A budget, not a target

Large models in December 2026 accept a million tokens. That tempts people to send everything. Three costs argue against it:

1. **Quality.** Attention is spread over more text. A 2023 study ("Lost in the Middle") found that models used facts at the start and end of a long input better than facts in the middle. A 2025 test of 18 models found all of them less reliable as the input grew, even far below their limit. The nickname is **context rot**. Newer models are better, so measure yours, but don't assume the problem is gone.
2. **Money.** You pay for the whole package on every call.
3. **Time.** More input means a longer wait for the first word.

So the question is never "does it fit?" It is "does this part earn its place?" The goal is the **smallest set of text that is enough to do the task well**.

"Enough" matters as much as "smallest". A model without the refund policy will invent one. Cutting too much is also a bug.

### A budget table

Decide limits before you write code. For a travel agency assistant you might choose:

| Part | Limit | If it is too big |
| --- | --- | --- |
| Instructions and tools | 3,000 | Refuse to deploy: a person must shorten it |
| Current booking state | 500 | Bug: state should be small |
| Policy passages | 4,000 | Keep the best ones |
| Recent turns | 4,000 | Drop or summarise the oldest |
| Room for the answer | 2,000 | Raise only with a reason |

The total is 13,500 tokens, although the model would accept many times more. The numbers are product decisions. You find them by testing quality at different sizes, as in Q11.

### Order: stable first, question last

```mermaid
flowchart TD
  A["Instructions and tools: same for everyone"] --> B["Documents or policy: changes rarely"]
  B --> C["History and tool results: grows"]
  C --> D["Current state: small and fresh"]
  D --> E["The user's question"]
```

Two reasons lead to the same order.

**Caching.** Providers charge much less for a beginning that is byte for byte the same as in a recent call. This is **prompt caching**, covered in the Caching topic. One timestamp in the first line breaks it for everything after.

**Attention.** The end of the input is a strong position. Put the question, and the rule that matters most for this step, after the long material.

### Load up front or just in time

There are two ways to bring in outside information:

- **Up front:** your code fetches the likely passages and puts them in the first call. Fast and predictable. Good when you know what is needed.
- **Just in time:** you give the model a list of titles or ids and a tool such as `read_document(id)`. It loads only what it decides to read. Good when the task is open. It costs extra calls, and the model can fail to look.

A common mix is: load the small, always-needed facts up front, and offer tools for the rest. Tool definitions can work the same way. **Tool search** shows the model a short index of tools and loads a full definition only on request.

### Four ways to shrink a long run

| Technique | What it does | What you lose |
| --- | --- | --- |
| Trim at the source | Tool returns 4 useful fields, not 60 | Nothing, if you choose well |
| Clear old results | Replace an old result with a short marker | Details, but the model can call again |
| Compaction | Summarise old turns, continue from the summary | Whatever the summary missed |
| Notes | Save facts and plan outside, reload when needed | Little, but you must build it |

Trimming is free, so start there. Compaction is always a gamble: the summary is written before you know which detail will matter later.

A fifth option is to give a reading-heavy subtask to a **sub-agent**: a separate call with its own clean window that returns only a short finding. The Multi-Agent Systems topic covers it.

> [!NOTE]
> **Coming from mobile or backend:** this is memory management on a small device. The window is RAM, and your database is disk. You keep the visible rows in memory, page in the rest on demand, and drop caches under pressure. The difference is that RAM returns every byte equally well, while a crowded window makes the model worse before it is full.

### Four ways a context goes bad

A context can fit and still be harmful. These names are common in the field:

- **Poisoning:** a wrong statement enters the history and is then treated as fact. Example: the model guesses a booking number once, and every later step uses it.
- **Distraction:** so much history that the model repeats old actions instead of thinking about the present one.
- **Confusion:** irrelevant passages or tools that the model tries to use because they are there.
- **Clash:** two parts disagree, such as an old and a new policy, or an early "I want Rome" and a later "make it Lisbon".

The model can't know which part you trust. Label and date your sources, remove what was replaced, and keep important values in state owned by your code.

## Code examples

All examples share one small token counter. Four characters per token is a rough rule for English only. In production use the provider's counting endpoint, or the `usage` numbers returned with each answer.

### Trim a tool result at the source

Here a hotel search returns far more than the model needs.

```python
import json

def tokens(text: str) -> int:
    return max(1, len(text) // 4)      # rough estimate for English

raw = [
    {"id": f"H{i}", "name": f"Hotel {i}", "price": 80 + i, "free": i % 2 == 0,
     "images": [f"https://example.com/{i}/{n}.jpg" for n in range(8)],
     "legal": "Prices may change. " * 12, "internal_score": 0.123456}
    for i in range(20)
]

def slim(hotels: list[dict], limit: int = 5) -> str:
    free = sorted((h for h in hotels if h["free"]), key=lambda h: h["price"])
    lines = [f"{h['id']} | {h['name']} | {h['price']} EUR" for h in free[:limit]]
    if len(free) > limit:
        lines.append(f"({len(free) - limit} more. Filter by price or area.)")
    return "\n".join(lines)

print(tokens(json.dumps(raw)), "->", tokens(slim(raw)))
print(slim(raw).splitlines()[-1])
```

```text
2972 -> 36
(5 more. Filter by price or area.)
```

Never cut in silence. If the model does not know that rows are missing, it will say "there are only five hotels". This text is sent again on every later step, so each saved token is saved many times.

### Choose parts by priority, print them in reading order

Priority and position are different things. Priority decides **what survives**. Position decides **where it is read**. The list below is in reading order, and each part carries its own priority.

```python
from dataclasses import dataclass

@dataclass(frozen=True)
class Part:
    name: str
    text: str
    priority: int              # 1 is the most important
    required: bool = False

def choose(parts: list[Part], budget: int) -> tuple[list[Part], list[str]]:
    kept: set[str] = set()
    dropped: list[str] = []
    left = budget
    for part in sorted(parts, key=lambda p: (not p.required, p.priority)):
        size = tokens(part.text)
        if size <= left:
            kept.add(part.name)
            left -= size
        elif part.required:
            raise ValueError(f"required part {part.name} does not fit")
        else:
            dropped.append(part.name)
    return [p for p in parts if p.name in kept], dropped
```

A required part that doesn't fit raises an error. It would be worse to send a request without the safety rules and get a fluent answer.

### Keep whole turns of history

A **turn** here is a user message plus everything that follows until the next user message. Cut only between turns. If you cut in the middle, a tool result can stay without its tool call, and providers reject that request.

The code assumes your own storage format: text content, and tool results with the role `tool`. In Claude's format they have the role `user`, so check the block type there.

```python
def recent_turns(messages: list[dict], budget: int) -> list[dict]:
    turns: list[list[dict]] = []
    for m in messages:
        if m["role"] == "user" or not turns:
            turns.append([])
        turns[-1].append(m)

    kept: list[list[dict]] = []
    for turn in reversed(turns):           # newest first
        size = sum(tokens(m["content"]) for m in turn)
        if size > budget:
            break                          # no gaps in the conversation
        budget -= size
        kept.insert(0, turn)
    return [m for turn in kept for m in turn]
```

### Put the builder together

```python
def build(rules, state, passages, history, question, budget):
    parts = [
        Part("rules", rules, 1, required=True),
        *(Part(f"passage-{i}", f"<policy>{p}</policy>", 3 + i)
          for i, p in enumerate(passages)),
        Part("state", f"<booking>{json.dumps(state)}</booking>", 2, required=True),
        Part("question", question, 1, required=True),
    ]
    fixed = sum(tokens(p.text) for p in parts if p.required)   # comes first
    history_text = recent_turns(history, min(budget // 4, budget - fixed))
    spent = sum(tokens(m["content"]) for m in history_text)
    kept, dropped = choose(parts, budget - spent)
    by_name = {p.name: p.text for p in kept}
    context = "\n".join(p.text for p in kept if p.name.startswith("passage"))
    last = "\n".join(filter(None, [context, by_name["state"], question]))
    report = {"history": len(history_text), "dropped": dropped,
              "total": spent + sum(tokens(p.text) for p in kept)}
    return by_name["rules"], [*history_text, {"role": "user", "content": last}], report

history = [{"role": r, "content": f"{r} message {i} " * 6}
           for i in range(6) for r in ("user", "assistant")]
system, messages, report = build(
    rules="You help travellers of a small agency. Use only the policy given.",
    state={"id": "T-104", "city": "Lisbon", "nights": 3},
    passages=["Free change until 7 days before. " * 12,
              "Refund within 14 days. " * 12, "Luggage rules. " * 30],
    history=history, question="Can I move my trip by one week?", budget=320)
print(report)
print(messages[-1]["content"][-90:])
```

```text
{'history': 2, 'dropped': ['passage-2'], 'total': 267}
g>{"id": "T-104", "city": "Lisbon", "nights": 3}</booking>
Can I move my trip by one week?
```

The passages were found for this question, so they travel with the question, after the history. A document that every request needs would go to the top instead.

One passage was dropped to stay inside the budget. Log this report with every request. When a customer gets a bad answer, the first question is "what did the model see?", and `dropped` often tells you.

### Compaction with your own code

Compaction needs a good instruction. A plain "summarise this" gives a nice story and loses the booking number. Say what the summary is **for**:

```text
Another assistant will continue this conversation and will see only your summary.
Write these sections. Copy ids, dates, amounts and names exactly.

GOAL: what the customer wants now
DECIDED: choices that are final, and choices the customer rejected
FACTS: ids, dates, amounts, limits the customer gave
OPEN: questions without an answer, promises we made
Write "none" for an empty section. Do not add anything that was not said.
```

The code keeps the newest turns word for word and replaces the rest. The model call is passed in as a function, so a test can use a fake.

```python
def compact(messages, keep_turns, summarise):
    starts = [i for i, m in enumerate(messages) if m["role"] == "user"]
    if len(starts) <= keep_turns:
        return messages
    cut = starts[-keep_turns]
    summary = summarise(messages[:cut])
    first = messages[cut]
    note = f"<summary_of_earlier>\n{summary}\n</summary_of_earlier>\n"
    return [{**first, "content": note + first["content"]}, *messages[cut + 1:]]

def fake_summarise(old):
    return f"GOAL: change trip T-104\nFACTS: {len(old)} older messages"

short = compact(history, keep_turns=2, summarise=fake_summarise)
print(len(history), "->", len(short))      # -> 12 -> 4
print(short[0]["content"].splitlines()[1])  # -> GOAL: change trip T-104
```

Keep the original messages in your database. The summary is only what the model sees. Screens, support and debugging need the full history.

### Notes: state that survives

For a long task, let the model fill in a small structured note instead of trusting the history. Your code validates it, stores it (a row in Postgres is fine) and puts it at the end of each request:

```json
{
  "goal": "Rebook trip T-104",
  "done": ["checked policy: free change until 7 days before"],
  "facts": {"new_date": "2027-03-14"},
  "next_step": "ask customer to confirm the new date"
}
```

The task can now continue after a crash, a compaction or a week.

### What providers offer

Some of this can run on the provider's side. It is convenient, but you control less of what survives, and you depend on that provider's format.

| Provider | Built-in help (December 2026) |
| --- | --- |
| OpenAI | Compaction above a token threshold (`context_management`), or `truncation="auto"`, which drops the oldest items |
| Claude | Compaction and context editing (clears old tool results), both beta |
| Gemini | `previous_interaction_id` keeps history on the server. You still pay for it as input |

> [!WARNING]
> Some reasoning models return signed "thinking" blocks that must come back unchanged. On current Claude models, editing earlier turns that contain them can fail with a 400 error. In a tool loop, prefer the provider's own clearing and compaction, or start a fresh conversation from your summary.

## Pitfalls and interview traps

> [!TRAP]
> **"The model has a million tokens, so we don't need context engineering."** The limit says what is accepted, not what is used well. You also pay for every token on every call.

> [!TRAP]
> **Cutting history by message count.** The last 10 messages can be 200 tokens or 80,000. It also splits tool calls from their results. Cut by tokens, between turns.

> [!TRAP]
> **A clock at the top of the system prompt.** `Now: 2026-12-23 14:03:22` changes on every call, so nothing after it can be reused from the cache. Put the time near the end, and use only the date if that is enough.

> [!TRAP]
> **Summarising a summary.** After five rounds, small errors have become facts and ids are gone. Keep exact values in structured state, and build a new summary from the original messages when you can.

> [!TRAP]
> **Pasting ten search results "to be safe".** Extra passages that look similar but are wrong for this question can do more harm than clearly unrelated ones. Send fewer, better passages, and measure it.

## Interview questions

### Q1. What is context engineering?

It is deciding what a model sees on each call: instructions, tool definitions, documents, history, tool results and current state. The model has no memory of its own, so my code builds that package from scratch every time.

Prompt engineering is the part about wording. In a real product most of the text comes from my own code, so most failures come from there: a missing policy, an old address, a tool that returns 60 fields. My goal is the smallest context that is still enough to do the task. I check that with a test set, and I log what was sent, so I can answer "what did it see?" for any bad reply.

### Q2. Why not send everything if it fits?

Three reasons: quality, cost and time. Quality is the one people forget. Published tests on 2023 and 2025 models showed answers getting less reliable as the input grew, well below the limit. Current models are better, but I'd measure it, not assume it.

I also pay for the input on every call. A 50,000 token context sent 20 times is a million input tokens for one conversation. Caching lowers the price but doesn't solve the quality problem.

There is an exception: for one small, stable document, sending all of it with caching is often simpler and better than building search.

### Q3. In what order do you arrange the context?

Stable things first, changing things last. Instructions and tool definitions, then documents that rarely change, then history, then fresh state, then the question.

The first reason is prompt caching. It works on an identical prefix, so one changed character near the top makes everything after it full price. The second is attention: the end is a strong position, so the question and the key rule for this step go there. I may repeat one critical rule there, but not everything, because duplicates drift apart over time and then contradict each other.

### Q4. What is just-in-time retrieval, and when do you prefer it?

The model gets titles or ids and a tool to open them, and reads only what the task turns out to need. The alternative is to fetch likely passages in my code before the call.

I prefer up-front loading when the need is predictable, for example an FAQ bot. It is one call, fast and easy to test. I prefer just in time when the path is open, like "find out why this delivery was late", where the second lookup depends on the first. The price is more calls and more waiting, and the model may not look when it should. I often mix them: customer record up front, everything else behind tools. Then I check in the traces whether it opened the right things.

### Q5. How do you handle a conversation that gets too long?

In layers, cheapest first. I make tool results small at the source, because that loses nothing. Then I replace old tool results with a short marker such as "cleared, call again if needed". When that is not enough, I compact: the oldest turns become a structured summary, and the newest stay word for word.

Beside that, I keep important values, like the booking id and the confirmed date, in state owned by my code. Then a poor summary can't lose them.

I trigger on tokens, not on message count, and at a level where quality is still good, not at the hard limit. I also test it: conversations where the needed fact is early, asked about after compaction.

### Q6. What is context poisoning, and how do you prevent it?

A false statement gets into the context and is treated as true from then on. The model guesses an order number, the guess stays in the history, and the next five steps build on it. It gets worse with compaction, because the summary writes the guess down as a fact.

Prevention is mostly about ownership. Values that matter come from the database or a tool result, never from the model's earlier text. Tools validate ids and return a clear error. Failed attempts are removed or marked as wrong. When a user corrects something, I update the state and don't leave both versions in view.

If a run is already poisoned, arguing with it rarely helps. I restart with a clean context built from the verified state.

### Q7. What is wrong with this code?

```python
def make_prompt(user, docs, history, question):
    return f"""Time: {datetime.now()}
{question}
{json.dumps(user)}
{docs}
{history[-20:]}
Answer the question using the documents."""
```

Several things. The time is first and changes every call, so caching never works. The question sits above a long block of text, far from the end. `json.dumps(user)` sends the whole user record, which may include a phone number or notes the model does not need: that is a privacy problem as well as noise.

`history[-20:]` cuts by count, so its size is unknown and it can start in the middle of a turn. Nothing separates documents from instructions, so text inside a document can act like a command. And there is no limit: one long document can push the request over the window.

I'd pass a budget, choose user fields one by one, wrap each document in tags, cut between turns, and put the question last.

### Q8. Summary, sliding window or retrieval over history: how do you choose?

A **sliding window** keeps the last N tokens. It is simple, free and exact for recent things, but it forgets the start completely. It fits short support chats.

A **summary** keeps the main line of the whole conversation in little space. It costs a call, and it loses details I didn't ask it to keep. It fits long tasks with one goal.

**Retrieval** stores old turns and searches them for the current question. It can bring back an exact sentence from last month. It fits long relationships with many subjects, but search can miss, and it needs per-user isolation.

In production I usually combine a window with a summary and add structured state for facts. I add retrieval only when users really ask about old conversations.

### Q9. An agent works well for 10 steps and gets strange at 40. How do you investigate?

I open the trace of a bad run and look at the exact input of the step where it first went wrong, not the last step. I check the total size, the share of each part, and what was cleared or summarised just before.

Typical findings are: the goal is buried under tool output, two results contradict each other, a summary dropped a constraint, or the model copies its own earlier pattern of actions. To confirm it, I replay that step with a clean context: goal, notes and only the relevant results. If the clean version succeeds, the problem is context and not the model.

The fix follows from the finding: smaller results, notes repeated at the end, or splitting the task. Then the case goes into the regression set.

> [!SENIOR]
> Say "I replay the failing step with a clean context" out loud. It is a real experiment that separates a context problem from a model problem in one call, and it costs almost nothing compared with switching models.

### Q10. Does clearing old tool results always save money?

No. Clearing changes the middle of the conversation, so the provider's cached prefix ends there and the rest is written again at full price or more. With caching, an untouched history is read at perhaps a tenth of the normal input price. Clearing on every step can cost more than leaving everything in place.

So I separate two goals. If the reason is **quality or space**, I clear, but rarely and in big batches: one large clean-up at a threshold, not a small one per step. If the reason is only **cost**, I compute it with the real cache prices first. Trimming at the source has no such conflict, because the text never enters the history. Problem 2 shows the sums.

### Q11. How do you decide how many retrieved passages to send?

By measurement. I take a set of real questions with known answers and run the same pipeline with 2, 4, 8 and 16 passages. For each size I record answer quality, cost and waiting time.

Usually quality rises, becomes flat and sometimes falls again. I choose the smallest number on the flat part. I also check whether the right passage was found at all. If it is missing with 16, the search is the problem and not the number.

Questions that compare two policies may need more passages than simple ones. Then a relevance threshold with a maximum works better than "always 8".

### Q12. Your team wants one shared assistant with 70 tools and a 9,000 token system prompt. What do you say?

I'd say the size is a symptom. Every request pays for the text and is distracted by rules for tasks it doesn't have. I would look at the logs first: which tools are used, how often, and by which kind of request.

Then I'd split by task. A small classifier or router sends billing questions to a short prompt with six tools, and travel changes to another. Rare tools go behind tool search. Rules that must always hold move from the prompt into code, because "never refund above 200 euros" belongs in the refund function.

The trade-off is more pieces to maintain and a router that can be wrong. So I'd move one task first and continue only if it wins on the same test set. That turns an opinion about long prompts into something the team can check.

## Problem solving

### Problem 1: Brief the next step

A delivery company has an agent that handles late parcels. This is the state after 15 steps. Write the context for the next call, and say what you leave out.

- System rules, 900 tokens
- 14 tool results, together 31,000 tokens (driver positions, depot scans, two customer records)
- The first tracking lookup used the wrong parcel number, P-7718. The right one is P-7781
- The customer said: "After 6 pm only, and please don't call, I'm at work"
- The agent has just found a free evening slot for tomorrow, 18:00 to 20:00

#### Solution

```text
<rules> ...900 tokens, unchanged, so the cache still works... </rules>

<task_state>
Parcel: P-7781 (verified in depot scan)
Goal: arrange a new delivery
Customer limits: after 18:00 only. Do not phone, use messages.
Found: free slot tomorrow 18:00 to 20:00, slot id S-55
Done: found the parcel, checked the driver route, checked the slot
</task_state>

Next: write a message to the customer that offers slot S-55 and asks for
a yes or no. Do not book before the customer agrees.
```

Left out, and why:

- **The 14 raw results.** The next step needs one slot, not driver positions. They stay in the database and can be loaded by id.
- **The wrong number P-7718.** This is the poison. Even "not P-7718" keeps a wrong value in view for no benefit.
- **The other customer record.** It is not needed, and it is personal data about somebody else.

What must **not** be left out: "do not phone". It is one small sentence from an early turn, exactly the kind of thing a careless summary drops.

### Problem 2: Does clearing pay?

An agent starts with 5,000 tokens and makes 30 calls. Each step adds a 2,000 token tool result. Suppose input costs $1 per million tokens, a cache read costs 0.1 times that, and a cache write 1.25 times. Compare three plans: never clear, clear on every step (keep the last 3 results, 100 tokens for each older one), and clear once at step 15.

#### Solution

```python
BASE, RESULT, MARK, KEEP, STEPS = 5_000, 2_000, 100, 3, 30
READ, WRITE = 0.1, 1.25

def cost(clear_at) -> tuple[int, int]:
    """Return (tokens sent, tokens paid, in full-price tokens)."""
    size, sent, paid, full = BASE, BASE, BASE * WRITE, 0
    for step in range(1, STEPS):
        full += 1                                  # one more full result
        if clear_at(step) and full > KEEP:
            stable = size - RESULT * (full - 1)    # unchanged beginning
            changed = MARK * (full - KEEP) + RESULT * KEEP
            size, full = stable + changed, KEEP
        else:
            stable, changed = size, RESULT
            size += RESULT
        sent += size
        paid += stable * READ + changed * WRITE
    return sent, round(paid)

for name, rule in {"never": lambda s: False, "every step": lambda s: True,
                   "once": lambda s: s == 15}.items():
    sent, paid = cost(rule)
    print(f"{name:<10} sent {sent:>9,}  paid like {paid:>8,}")
```

```text
never      sent 1,020,000  paid like  174,450
every step sent   353,100  paid like  230,350
once       sent   678,000  paid like  146,230
```

Without caching, clearing on every step looks like a huge win: about a third of the tokens. With caching it is the most expensive plan, because each clean-up forces a rewrite. One clean-up in the middle wins.

What to add in an interview: this counts only input cost. If quality drops above 40,000 tokens, clearing can be right even when it costs more. And if the pause between steps is longer than the cache lifetime, the cached prices don't apply at all.

## Recap

- The model remembers nothing. Your code builds everything it sees, on every call.
- Aim for the smallest context that is still enough. A larger window is a limit, not a goal.
- Set a token budget per part, and fail loudly when a required part doesn't fit.
- Order: stable first, changing last, question at the end. It helps the cache and the answer.
- Load predictable facts up front, and open-ended ones just in time through tools.
- Shrink in this order: trim at the source, clear old results in batches, compact, keep notes outside.
- Keep ids, dates and decisions in state owned by your code, never only in prose.
- Watch for poisoning, distraction, confusion and clash. A clean restart from verified state beats arguing.
- Log what was sent and what was dropped, and test quality at several context sizes.
