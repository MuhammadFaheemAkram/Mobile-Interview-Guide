---
title: Reasoning Models and Thinking
summary: "What a model does when it thinks before it answers, what those hidden tokens cost in money and time, and how to choose an effort level with evidence."
level: advanced
tags: [ai, reasoning, thinking, effort]
checked: 2026-12-23
---

## Overview

Ask a colleague "what is 17 times 23?" and demand the answer at once. You get a guess. Give them paper and ten seconds, and you get 391.

A **reasoning model** is a language model that was trained to use that paper. Before it answers, it writes a private draft: it splits the problem, tries something, checks it and corrects itself. This draft is called **thinking** or **reasoning**. Only then does it write the answer you see.

In 2024 this was a special kind of model. In December 2026 almost every current model from the big providers can think, and you control **how much** with a setting called **effort** or **thinking level**.

Interviewers like this topic because quality, money and speed meet here. Why did a simple request cost ten times more than you calculated? Why was the answer empty, with no error? When is more thinking a waste?

## How it works under the hood

### Thinking is just more tokens

A model produces text one token at a time. A token is a small piece of text, often a word or part of one. Thinking uses the same process. There is no second engine: the model first generates thinking tokens, then the answer tokens.

Why does it help? Each new token is chosen after reading everything before it. If the steps of a calculation are written down, the final answer can build on them. Without them, the model must jump from question to answer in one go.

Models learn to do this well through **reinforcement learning**: they try many drafts on tasks with a checkable answer, such as maths or code with tests, and drafts that lead to a correct answer are rewarded. The How Models Are Trained topic covers that step.

```mermaid
flowchart TD
  A["Your prompt"] --> B["Thinking tokens: hidden, billed"]
  B --> C["Answer tokens: visible, billed"]
  C --> D["Usage report counts both as output"]
```

### Hidden, but not free

Three facts surprise people in their first week:

1. **You pay for thinking at the output price**, which is usually about five times the input price.
2. **You normally don't see it.** Providers return a short summary, encrypted data or nothing. The raw draft stays on their side.
3. **You wait for it.** The user sees nothing until the thinking ends, unless you show a status.

So a reply of 100 visible tokens can bill 2,100 output tokens. The usage report shows it:

| Provider | Where thinking tokens are counted |
| --- | --- |
| OpenAI | `usage.output_tokens_details.reasoning_tokens` |
| Claude | `usage.output_tokens_details.thinking_tokens` |
| Gemini, Interactions API | `usage.total_thought_tokens` |
| Gemini, `generate_content` | `usage_metadata.thoughts_token_count` |

For OpenAI and Claude, `output_tokens` already includes thinking. In both Gemini APIs, thoughts are a separate number that you must **add** to the visible output when you calculate cost. As a check, input, output and thoughts together should give the reported total, unless built-in tools added tokens.

> [!NOTE]
> **Coming from mobile or backend:** think of thinking tokens as background CPU work done on your behalf. The response body is small, but the meter ran the whole time. Log the thinking count beside the visible count, as you log query time beside response size.

### The effort dial

Older APIs let you give an exact thinking budget in tokens. Current ones give you **levels**. A level is a hint about how thorough to be, not a limit. The model still decides how much each question needs, so an easy question at a high level may think only a little.

Settings as of December 2026:

| Provider | Setting | Levels |
| --- | --- | --- |
| OpenAI GPT-6 | `reasoning={"effort": ...}` | `none` (smaller models only), `low`, `medium`, `high`, `xhigh`, `max` |
| Claude | `output_config={"effort": ...}` | `low`, `medium`, `high`, `xhigh`, `max` |
| Gemini | `thinking_level` in `generation_config` | `minimal` to `xhigh`, depends on the model |

**The defaults differ**, and this matters more than the names:

- `gpt-6-luna` and `claude-haiku-5-5` use **medium** when you say nothing.
- `gemini-helium` uses **high**.

So "the same small-model call" on three providers does not mean the same amount of work. Always set the level yourself.

Can you switch thinking off? Sometimes. `gpt-6-luna` accepts `none`. Claude Haiku 5.5 accepts `thinking={"type": "disabled"}` up to effort `high`. The largest current models always think at least a little. The lowest level is then your "off".

> [!WARNING]
> Level names are not a standard unit. `medium` on one model and `medium` on its successor can spend very different numbers of tokens. When you change the model, test the level again.

### What it does to cost and waiting time

Suppose input costs $1 and output $5 per million tokens, the first token takes half a second, and the model writes 100 tokens per second. The question has 800 tokens and the visible answer 150.

```python
def one_call(thinking: int, visible: int = 150, prompt: int = 800):
    output = thinking + visible
    dollars = prompt * 1 / 1_000_000 + output * 5 / 1_000_000
    seconds_until_text = 0.5 + thinking / 100
    return dollars, seconds_until_text

for thinking in (0, 300, 2_000, 8_000):
    dollars, wait = one_call(thinking)
    print(f"{thinking:>5} thinking  ${dollars:.5f}  text starts after {wait:.1f} s")
```

```text
    0 thinking  $0.00155  text starts after 0.5 s
  300 thinking  $0.00305  text starts after 3.5 s
 2000 thinking  $0.01155  text starts after 20.5 s
 8000 thinking  $0.04155  text starts after 80.5 s
```

The visible answer is identical in length. Thinking decides both numbers. With 8,000 thinking tokens the same call costs about 27 times more than with none, and a user would stare at the screen for over a minute.

### The output cap covers both

Every API lets you cap the output: `max_output_tokens` or `max_tokens`. On reasoning models **the cap includes thinking**. The model isn't careful about your cap: it can spend all of it on the draft.

So with a cap of 500, the model may think for 500 tokens and stop. The request succeeded with HTTP 200, the text is empty, and you paid. The API does tell you, in a status field:

| Provider | Sign that the cap was hit |
| --- | --- |
| OpenAI | `status == "incomplete"`, reason `max_output_tokens` |
| Claude | `stop_reason == "max_tokens"` |
| Gemini, Interactions API | `status == "incomplete"` |

The rule: **use the cap as an emergency brake, and use effort to control spending.** OpenAI advises reserving at least 25,000 tokens for reasoning and output when you begin, then adjusting once you have real numbers.

### Thinking inside a tool loop

When a model can call your functions, one task takes several requests: the model asks for a tool, your code runs it, you send back the result. (The Tool Calling Fundamentals topic explains this.)

The model often thinks before it asks for the tool. That draft holds its plan. If you drop it, the next request starts without the plan. So the providers return thinking as opaque items, and you must **send them back unchanged**:

- **OpenAI:** append every item of `response.output`, or use `previous_response_id`.
- **Claude:** append `response.content` as a whole, not just the text or the tool call.
- **Gemini:** use `previous_interaction_id`, or append the whole content object, which carries a "thought signature".

Rebuilding the message by hand is a common cause of 400 errors, or of an agent that forgets why it called a tool.

### When to raise effort, when to lower it

| Task | Start with | Why |
| --- | --- | --- |
| Sorting messages into categories | lowest | One step, easy to check |
| Extracting fields from a form | lowest or low | The answer is in the text |
| Rewriting in a friendly tone | lowest or low | No hidden steps |
| Answer from three documents | low or medium | Some comparing |
| Planning, code, maths, conflicting rules | medium or high | Mistakes early spoil the end |
| Long agent work with many tools | medium, then measure | Better plans can mean fewer calls |

Two warnings about "just use the highest":

- **More thinking has diminishing returns.** On many tasks quality is flat after low or medium, while cost keeps rising.
- **Thinking can't supply missing facts.** If the price list isn't in the prompt, an hour of thinking won't find it. Give the model the document or a tool.

> [!SENIOR]
> Effort is a product setting, not one global constant. Give each feature its own model, effort and output cap, keep them in config, and log them with every request. When the bill doubles, you can then say which feature moved and why.

### Prompting a model that thinks

With older models, "think step by step" in the prompt improved answers, because it forced a visible draft. Reasoning models already do this. The habits that work now:

1. **State the goal and the limits, not the steps.** Detailed steps can force a worse route than the model's own.
2. **Remove "think step by step" and "think harder".** Change the effort setting instead.
3. **Give a way to check.** "The totals must add up to the invoice total" lets the model test its own draft.
4. **Keep examples for the output format**, less for the reasoning.

One more change: the old **temperature** setting, which controlled randomness, is rejected or ignored by most current reasoning models. Depth is the dial now.

## Code examples

### Setting effort with three SDKs

The task is small: sort a customer message for a repair shop. So we choose the lowest useful level.

```python
from google import genai

PROMPT = "Answer with one word, repair, price or other: 'My phone screen is cracked.'"

client = genai.Client()                     # reads GEMINI_API_KEY
result = client.interactions.create(
    model="gemini-helium",
    input=PROMPT,
    generation_config={"thinking_level": "minimal", "max_output_tokens": 1024},
)
print(result.output_text)
print("thinking tokens:", result.usage.total_thought_tokens)
```

OpenAI and Claude use the same idea with other names:

```python
import anthropic
from openai import OpenAI

PROMPT = "Answer with one word, repair, price or other: 'My phone screen is cracked.'"

a = OpenAI().responses.create(
    model="gpt-6-luna", input=PROMPT,
    reasoning={"effort": "none"}, max_output_tokens=1024,
)
print(a.output_text, a.usage.output_tokens_details.reasoning_tokens)

b = anthropic.Anthropic().messages.create(
    model="claude-haiku-5-5", max_tokens=1024,
    output_config={"effort": "low"},
    messages=[{"role": "user", "content": PROMPT}],
)
print("".join(block.text for block in b.content if block.type == "text"))
```

Note the last line. With Claude the first block of `content` can be a thinking block, so `b.content[0].text` is a bug that waits for its day.

### Handling an answer cut off by thinking

This helper checks the status before it trusts the text. If the cap was hit, it tries again with a bigger cap. We test it with a small fake that thinks for 900 tokens.

```python
from types import SimpleNamespace as NS

class FakeResponses:
    """Imitates responses.create: 900 tokens of thinking, 40 of text."""
    def create(self, *, max_output_tokens, **_):
        done = max_output_tokens >= 940
        return NS(
            status="completed" if done else "incomplete",
            output_text="The lamp is covered until 4 May." if done else "",
            incomplete_details=None if done else NS(reason="max_output_tokens"),
            usage=NS(output_tokens=min(940, max_output_tokens)),
        )

fake = NS(responses=FakeResponses())
```

```python
class NoAnswer(Exception):
    """The model ended without a usable answer."""

def ask(client, prompt: str, cap: int = 500, biggest: int = 8_000) -> str:
    while True:
        r = client.responses.create(
            model="gpt-6-luna", input=prompt, max_output_tokens=cap)
        print(f"cap {cap}: {r.status}, billed {r.usage.output_tokens} output tokens")
        if r.status == "completed" and r.output_text:
            return r.output_text
        reason = r.incomplete_details.reason if r.incomplete_details else r.status
        if reason != "max_output_tokens" or cap >= biggest:
            raise NoAnswer(reason)
        cap = min(cap * 8, biggest)

print(ask(fake, "Is this lamp still under warranty? ..."))
```

```text
cap 500: incomplete, billed 500 output tokens
cap 4000: completed, billed 940 output tokens
The lamp is covered until 4 May.
```

You paid 500 tokens for nothing, then 940 for the answer. A generous cap from the start is cheaper: a cap costs nothing when it isn't reached.

### Keeping thinking in a tool loop

The important line is the one that appends `response.content` whole.

```python
import anthropic

client = anthropic.Anthropic()
TOOLS = [{
    "name": "find_booking",
    "description": "Look up one booking by its reference.",
    "input_schema": {
        "type": "object",
        "properties": {"reference": {"type": "string"}},
        "required": ["reference"],
    },
}]
messages = [{"role": "user", "content": "When does booking R-204 start?"}]

for _ in range(5):                                     # never loop without a limit
    response = client.messages.create(
        model="claude-haiku-5-5", max_tokens=4096,
        output_config={"effort": "low"}, tools=TOOLS, messages=messages)
    messages.append({"role": "assistant", "content": response.content})   # whole
    calls = [b for b in response.content if b.type == "tool_use"]
    if not calls:
        break
    messages.append({"role": "user", "content": [
        {"type": "tool_result", "tool_use_id": c.id, "content": "Starts 3 March, 09:00"}
        for c in calls]})
else:
    raise RuntimeError("no final answer after 5 steps")

print("".join(b.text for b in response.content if b.type == "text"))
```

### Choosing effort with a small eval

An **eval** is a test set with known answers that you run against the model. Here a scripted fake stands in for the model: harder questions need a higher level. The numbers are invented to show the method. With a real model, you replace `fake_model`.

```python
LEVELS = ["low", "medium", "high"]
SPENT = {"low": 200, "medium": 900, "high": 4_000}     # output tokens per call

# (question id, level it needs). 16 easy, 3 middle, 1 that always fails
CASES = [(i, "low") for i in range(16)] + [(i, "medium") for i in range(16, 19)]
CASES += [(19, "impossible")]

def fake_model(needs: str, level: str) -> tuple[bool, int]:
    solved = needs in LEVELS and LEVELS.index(level) >= LEVELS.index(needs)
    return solved, SPENT[level]

def sweep(level: str) -> tuple[int, int]:
    results = [fake_model(needs, level) for _, needs in CASES]
    return sum(ok for ok, _ in results), sum(tokens for _, tokens in results)

for level in LEVELS:
    solved, tokens = sweep(level)
    print(f"{level:<7} {solved}/20 correct  {tokens:>6} tokens  "
          f"{tokens / solved:>5.0f} per correct answer")
```

```text
low     16/20 correct    4000 tokens    250 per correct answer
medium  19/20 correct   18000 tokens    947 per correct answer
high    19/20 correct   80000 tokens   4211 per correct answer
```

`high` buys nothing here. The choice is between `low` and `medium`, and the price of a wrong answer decides it.

There is a third option when your code can **detect** a failure, for example with a sum that must match or a test that must pass. Run everything low, and repeat only the failures at a higher level:

```python
solved = tokens = 0
for _, needs in CASES:
    ok, spent = fake_model(needs, "low")
    if not ok:                              # needs a real check, not a feeling
        ok, more = fake_model(needs, "medium")
        spent += more
    solved += ok
    tokens += spent
print(f"low, then medium: {solved}/20 correct, {tokens} tokens")
# -> low, then medium: 19/20 correct, 7600 tokens
```

The quality of `medium` for less than half the tokens. The price is a slower answer in the failed cases. With 20 cases a difference of one or two answers can be luck, so use more cases before you decide. The Metrics and Statistics for Evals topic shows how many.

## Pitfalls and interview traps

> [!TRAP]
> **Setting a small output cap to save money.** The cap includes thinking. You get empty or cut answers and still pay for them. Lower the effort, and leave the cap generous.

> [!TRAP]
> **Reading an empty string as "the model had nothing to say".** Check the status or stop reason first. An answer that was cut, a refusal and a tool request can all come without visible text.

> [!TRAP]
> **Leaving effort at the default.** Defaults differ between providers and between versions of one model. A model upgrade can then change your bill and your response time although no code changed.

> [!TRAP]
> **"High effort fixes hallucinations."** It helps with multi-step logic. It doesn't add facts the model doesn't have, and it can produce a longer, more convincing wrong answer. Facts come from documents and tools.

> [!TRAP]
> **Showing the thinking to users as an explanation.** Summaries may be incomplete and can mention internal rules or data from the prompt. Show a neutral status such as "Checking your booking" instead.

## Interview questions

### Q1. What is a reasoning model, in plain words?

It is a language model that was trained to write a private draft before its final answer. The draft lets it break a problem into steps, test an idea and correct itself, which a direct answer can't do.

Technically nothing magical happens: it generates extra tokens first, and the final answer is conditioned on them. The training is what differs. The model was rewarded, with reinforcement learning, for drafts that led to checkable correct answers.

The price is that those tokens cost money and time. So I see it as a dial: for sorting support messages I keep it at the lowest level, for a tricky scheduling problem I turn it up and verify that it helps.

### Q2. Are thinking tokens billed if I can't see them?

Yes, at the output price. They also use up the context window and count towards the output cap. The usage object tells me how many there were: `reasoning_tokens` for OpenAI, `thinking_tokens` for Claude, and a separate thought count for Gemini.

In practice I log three numbers per request: input, visible output and thinking. When a feature with one-word answers costs more than expected, the thinking column normally explains it. Then I lower the effort for that feature and rerun its test set to be sure quality held.

### Q3. A call returns HTTP 200 with an empty answer. What do you check?

First the finish status: `incomplete` with OpenAI or Gemini, `stop_reason` equal to `max_tokens` with Claude. The most likely reason is that thinking used the whole output cap, so there was no room for text.

Then I check the other two reasons for missing text: a refusal, and a tool call that my code ignored. The fix for the first is a larger cap and perhaps a lower effort. I also make the client wrapper raise a clear error whenever the status isn't "completed", so an empty string can never be saved as an answer. Finally I add an alert on the rate of cut answers.

### Q4. How do you choose the effort level for a feature?

With a small test set, not by feeling. I collect 30 to 50 real cases with known good answers, including some hard ones, and run them at each level with everything else unchanged. For each level I record the pass rate, the cost per correct answer and the slow end of the response times.

Then I look at the curve. If it is flat, I take the lowest level. If it climbs, I ask what a wrong answer costs the business. If only a few cases need more, I route those cases up, or rerun failures at a higher level when code can detect them. I repeat the test when the model or prompt changes.

### Q5. Does "think step by step" still help?

Much less. It helped older models because it made them write steps in the visible answer. Current models already do that in private, so the phrase mostly adds noise, and it can make the visible answer longer.

What still helps is a clear goal, the constraints, and a way to check the result, for example "the three room prices must add up to the total". If I need deeper work I raise the effort setting. The exception is a small model with thinking switched off, or an open model without reasoning. There, asking for short steps before the answer is still a valid technique.

### Q6. What is wrong with this code?

```python
def summarise(client, text):
    r = client.messages.create(
        model="claude-haiku-5-5",
        max_tokens=100,
        messages=[{"role": "user", "content": f"Summarise in 50 words:\n{text}"}],
    )
    return r.content[0].text
```

Three problems. The cap of 100 looks right for 50 words, but this model thinks by default and thinking counts towards `max_tokens`, so the summary can be cut or missing. Second, `content[0]` may be a thinking block, which has no `text`. Third, nobody checks `stop_reason`, so a half sentence is saved as if it were complete.

I would set a low effort, raise the cap to about 2,000, join only the blocks of type `text`, and raise an error if the stop reason isn't `end_turn`. The length goes into the prompt, which already says 50 words. The cap is only a safety limit.

### Q7. Why must thinking blocks be sent back in a tool loop?

Because the API is stateless and the plan lives in those blocks. The model decided "first find the booking, then compare the dates" while thinking. If I send back only the tool call and the result, the next turn has lost its reasoning, and quality drops. With some models the request is simply rejected.

So I append the provider's output exactly as I received it, without editing, filtering or changing the order. Or I let the server keep the state, with `previous_response_id` or `previous_interaction_id`. One consequence for fallbacks: thinking data belongs to one provider, and often to one model, so I don't move a half-finished tool loop to another provider.

### Q8. How do you keep the interface pleasant when the model thinks for 20 seconds?

First I ask whether it must think that long: a lower effort, less input or a smaller model may solve it. If the time is justified, I show honest progress. Streaming helps only once the text starts, so before that I show a status such as "Comparing three offers", based on events that really happened.

For anything longer than about half a minute I stop holding the request open. The backend runs a job, the app shows a pending card, and a push notification brings the user back. I also provide a cancel button and really cancel the work on the server, because otherwise we pay for an answer that nobody reads.

### Q9. (Senior) After a model upgrade, quality is the same but the bill rose by 60%. How do you investigate?

I compare usage per request before and after, for each feature: input, cached input, visible output and thinking. A new tokenizer would raise the input count for the same text. A different default effort, or a level that now means more work, would raise only thinking.

If it is thinking, I run our test set at lower levels on the new model. Often one level down matches the old quality. If it is the tokenizer, I recalculate budgets and look at the prompt size.

Then I fix the process: effort is set explicitly for every feature, upgrades go through a comparison of quality **and** cost, and we roll out to a small share of traffic first. The surprise on the invoice was the real failure.

### Q10. (Senior) Is it better to use a small model at high effort or a large model at low effort?

It depends on the task, and the price list doesn't answer it. A small model with many thinking tokens can cost as much per solved task as a large model that thinks a little, and be slower. On the other hand, a large model is wasted on work the small one already does right.

So I compare **cost per correct answer** and response time for both combinations on my own cases. My rule of thumb: if the small model fails because it misses steps, more effort helps. If it fails because it doesn't understand the domain or the language, a larger model helps. I also look at the hardest tenth of the cases, since that is where the two differ.

### Q11. Can you trust the reasoning summary as an explanation of the decision?

Not as evidence. It is generated text about a process, usually shortened by the provider, and it may not mention what actually decided the answer. For a clinic or a loan decision, I would never store it as the official reason.

If a reason is needed, I design one that can be checked: the model must return the rule number and the exact sentence from the policy it used, and my code verifies that the sentence exists. That gives an audit trail that a person can follow. I use summaries only for debugging and progress messages.

### Q12. (Senior) A client says: "Set everything to maximum, I want the best quality." What do you answer?

I agree with the goal and question the setting. Maximum effort means the longest waits and the highest cost for every message, including "thank you". On many tasks it isn't measurably better, and it doesn't fix missing information, which is the usual cause of bad answers.

I offer a small test: 40 of their real questions at three levels, with their own staff marking the answers without knowing which level produced which. Then we look at quality, waiting time and the monthly cost together. If `medium` and `max` score the same, the numbers make the decision easy. And if maximum really wins for one feature, we use it for that feature.

## Problem solving

### Problem 1: Settings for a travel agency

A travel agency wants four features:

1. Sort incoming emails into six folders, 3,000 per day.
2. Answer visa questions from an official document, in a chat.
3. Build a five-city plan with fixed dates, budget and train times.
4. Translate a short confirmation message.

Choose a starting effort level and an output cap for each, and say how you would check your choice.

#### Solution

| Feature | Effort | Cap | Check |
| --- | --- | --- | --- |
| Sort emails | lowest or off | 1,000 | Compare with 200 emails sorted by staff |
| Visa answers | low | 4,000 | Quoted sentence must exist in the document |
| Trip plan | medium, then high | 25,000 | Code checks dates, budget and connections |
| Translation | lowest | 2,000 | A speaker reviews 30 samples |

Reasons:

- **Sorting** is one step with high volume, so thinking multiplies the bill for nothing.
- **Visa answers** depend on the document. The risk is a missing or wrong fact, so effort goes into good retrieval and the quote check, not into thinking.
- **The trip plan** has constraints that interact: this is where thinking pays. Because code can check the result, you can start at `medium` and repeat only failed plans at `high`. Run it as a job, not as a chat reply.
- **Translation** has no hidden steps.

After a week, look at real usage and set each cap well above the largest normal answer.

### Problem 2: The expensive one-word answer

A shop classifies 100,000 reviews per month. Each request has 300 input tokens and a one-word answer of 5 tokens. The developer estimated the cost with input at $1 and output at $5 per million tokens. The real invoice was $180.

Calculate the estimate, find the hidden tokens per review, and suggest a fix.

#### Solution

```python
from decimal import Decimal as D

reviews = 100_000
price_in, price_out = D(1) / 1_000_000, D(5) / 1_000_000

estimate = reviews * (300 * price_in + 5 * price_out)
print(f"estimate: ${estimate:.2f}")                      # -> estimate: $32.50

invoice = D(180)
output_money = invoice - reviews * 300 * price_in
output_tokens = output_money / price_out / reviews
print(f"output per review: {output_tokens:.0f}")         # -> output per review: 300
print(f"hidden thinking: {output_tokens - 5:.0f}")       # -> hidden thinking: 295
```

Each review used about 295 thinking tokens for a one-word answer. Thinking is 82% of the invoice.

The fix, in order:

1. Set effort to the lowest level, or off if the model allows it, and compare 200 reviews with labels made by people.
2. If quality drops, improve the category definitions before raising the effort again.
3. The job isn't urgent, so send it as a batch, which the three big providers sell at half price.
4. Log thinking tokens per feature, so the next surprise appears in a chart first.

## Recap

- A reasoning model writes a private draft before it answers. The draft is made of ordinary output tokens.
- You pay for thinking at the output price, and you wait for it, even when you can't see it.
- Effort is a hint about depth, not a limit. Names, levels and defaults differ, so always set it explicitly.
- The output cap includes thinking. Use the cap as a brake and effort as the control.
- An empty answer with HTTP 200 usually means the cap was reached. Check the status before the text.
- In tool loops, send thinking items back unchanged.
- Lowest level for sorting, extracting and rewriting. Higher levels for planning, code, maths and conflicting rules.
- Thinking improves logic, not knowledge. Facts come from documents and tools.
- Choose the level by cost per correct answer on your own cases, and test again when the model changes.
