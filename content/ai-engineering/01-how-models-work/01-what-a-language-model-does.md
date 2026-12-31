---
title: What a Language Model Does
summary: "A language model predicts the next piece of text, again and again: how scores become probabilities, how one piece is picked, and why the same prompt can give different answers."
level: core
tags: [ai, llm, sampling, temperature, softmax]
checked: 2026-12-23
---

## Overview

The summary of a long complaint takes almost 13 seconds, so a team spends two days cutting the prompt in half. This is the result:

```text
         prompt         answer       first words   finished
before   6,000 tokens   600 tokens   0.6 s         12.6 s
after    3,000 tokens   600 tokens   0.4 s         12.4 s
```

Two days of work saved 0.2 seconds. The model reads the tokens of a prompt together, but it writes the answer one token at a time, and each one waits for the one before. An answer of 300 tokens would have nearly halved the time.

That one-at-a-time loop is the core of a **large language model** (LLM). It works like the keyboard on your phone, which suggests the next word while you type. But it learned from a huge amount of text, and it looks at the whole conversation. It answers one question: **what probably comes next?** Then your text plus that small piece goes in again, hundreds of times for a long answer.

Four words you need from the start:

| Word | Plain meaning |
| --- | --- |
| Token | A small piece of text: a word, part of a word, or a sign |
| Prompt | All the text you send to the model |
| Completion | The text the model adds |
| Inference | Running a trained model to get an answer |

Interviewers ask about this because it explains almost everything that surprises people later: different answers to the same question, confident mistakes, slow long answers, and why you pay more for output than for input. If you understand the loop, you can explain all four without heavy maths.

## How it works under the hood

### The loop

```mermaid
flowchart TD
  A["All text so far, as tokens"] --> B["Model"]
  B --> C["A score for every known token"]
  C --> D["Pick one token"]
  D --> E{"Stop token or limit?"}
  E -->|no| F["Add it to the text"]
  F --> A
  E -->|yes| G["Finished answer"]
```

The model has a fixed list of tokens it knows, called the **vocabulary**. It often holds 100,000 entries or more. At each step the model gives **every** entry a score. Then a small piece of ordinary code picks one token.

Models that work this way are called **autoregressive**: each step uses the model's own earlier output as input. Two results follow:

- The model can't go back and delete a token. An early mistake stays in the text, and later tokens build on it.
- The model doesn't look up a finished answer. The answer comes into existence token by token.

Generation ends when the model picks a special **stop token** ("I am done"), or when your output limit is reached.

### A tiny model you can read

This is a real next-word predictor. It learns by counting which word follows which in four sentences from a clinic's reception desk.

```python
from collections import Counter, defaultdict

text = """the clinic opens at nine .
the clinic opens at nine on monday .
the clinic closes at five .
the doctor starts at ten ."""

words = text.split()
follows = defaultdict(Counter)
for current, following in zip(words, words[1:]):
    follows[current][following] += 1

def next_word_chances(word):
    counts = follows[word]
    total = sum(counts.values())
    return {w: round(c / total, 2) for w, c in counts.items()}

print(next_word_chances("clinic"))  # -> {'opens': 0.67, 'closes': 0.33}
print(next_word_chances("at"))      # -> {'nine': 0.5, 'five': 0.25, 'ten': 0.25}
```

Now run the loop: always take the most likely word, add it, and ask again.

```python
def generate(start, limit=10):
    answer = [start]
    while answer[-1] != "." and len(answer) < limit:
        chances = next_word_chances(answer[-1])
        answer.append(max(chances, key=chances.get))
    return " ".join(answer)

print(generate("the"))     # -> the clinic opens at nine .
print(generate("doctor"))  # -> doctor starts at nine .
```

Look at the second line. The text said that the doctor starts at **ten**. Our model produced a fluent and wrong sentence, because after "at" the word "nine" was most common. It never checked a fact. It continued a pattern.

This toy looks at one word only. An LLM looks at everything in the prompt, so it makes far fewer mistakes like this. But the goal is the same: a **likely** continuation, not a verified one.

### From scores to probabilities: softmax

A real model doesn't count. It calculates a raw score for each token, called a **logit**. A logit can be any number: 4.0, 0.3, minus 7. To pick a token we need probabilities: all positive, with a sum of 1.

The function that converts them is called **softmax**. It raises the number e to the power of each score, then divides by the total.

```python
import numpy as np

tokens = ["nine", "ten", "noon", "blue"]
logits = np.array([4.0, 3.0, 2.0, -3.0])   # after "The clinic opens at"

def softmax(scores):
    powers = np.exp(scores - scores.max())  # the shift avoids huge numbers
    return powers / powers.sum()

for token, p in zip(tokens, softmax(logits)):
    print(f"{token:5} {p:.3f}")
```

```text
nine  0.665
ten   0.245
noon  0.090
blue  0.001
```

Two details interviewers like:

- Only the **differences** between scores matter. Adding 10 to every logit changes nothing.
- Softmax never gives exactly zero. Even "blue" keeps a tiny chance. That is one reason why strange words can appear.

### Picking a token: greedy or sampling

Now there is a list of probabilities. Something has to choose.

- **Greedy decoding** always takes the most likely token.
- **Sampling** throws weighted dice: here "nine" would win about 66 times in 100 and "ten" about 24 times.

Greedy sounds safer, but for open text it can become flat and repetitive. So chat models normally sample. Three classic settings shape the dice:

| Setting | What it does | Low value | High value |
| --- | --- | --- | --- |
| Temperature | Divides all scores before softmax | Favours the top token | Flatter, more surprising |
| Top-k | Keeps only the k best tokens | Few choices | Many choices |
| Top-p | Keeps the best tokens until their sum reaches p | Few choices | Many choices |

Top-p is also called **nucleus sampling**. It adapts: when the model is sure, one token may be enough to reach 0.9. When it is unsure, twenty tokens stay in the game. Top-k always keeps the same number.

### Temperature in numbers

```python
for temperature in (0.5, 1.0, 2.0):
    p = softmax(logits / temperature)
    print(temperature, [f"{x:.2f}" for x in p])
```

```text
0.5 ['0.87', '0.12', '0.02', '0.00']
1.0 ['0.66', '0.24', '0.09', '0.00']
2.0 ['0.50', '0.30', '0.18', '0.02']
```

A low temperature makes the leader stronger. A high one gives the others a chance. Temperature 0 would be a division by zero, so software treats it as "use greedy".

Note what temperature does **not** do. It adds no knowledge and removes no errors. If the model's top choice is wrong, a low temperature gives you the same wrong answer more reliably.

### Current large models hide these settings

This is where many tutorials are out of date. In December 2026:

| Provider | What happens if you send temperature or top_p |
| --- | --- |
| Claude, current models | The request is rejected with a 400 error |
| OpenAI GPT-6 | Rejected, unless the model allows effort `none` and you set it |
| Gemini 4 | Values in the normal range are ignored, others give a 400 |

Instead you get an **effort** or **thinking level**: how much the model reasons before it answers. That is a different dial. It changes how much work is done, not how the dice are thrown. The Reasoning Models and Thinking topic covers it.

You still need the classic settings. Interviewers ask for them, and open-weight models that you run yourself accept them all.

### Why the same prompt gives different answers

The first reason is sampling: the dice fall differently. One different token early on changes everything after it, because each step reads the text so far.

The second reason surprises people: **even greedy decoding on a hosted API can differ**.

- Computers add decimal numbers with rounding, so the order of adding matters.
- A GPU works on many requests together in a **batch**. The batch size changes with the traffic, and that changes the order of the sums.
- If two tokens have almost the same score, a difference in the last digit changes the winner.

You can see the first point in one line of Python:

```python
print((0.1 + 0.2) + 0.3 == 0.1 + (0.2 + 0.3))  # -> False
```

In one published test from September 2025, 1,000 runs of the same prompt at temperature 0 gave 80 different texts. With special code that made the sums independent of the batch size, all 1,000 were identical, but it ran slower. Providers may also update the model or hardware behind a name.

> [!NOTE]
> **Coming from mobile or backend:** treat a model call like a network service that you don't control, not like a pure function. You don't test that the answer equals one exact string. You test that it is valid, correct and safe, on many examples.

### Why output is slower than input

Reading and writing work differently inside the model.

- **Reading the prompt** (called **prefill**) happens in parallel. The GPU processes thousands of tokens together.
- **Writing the answer** (called **decode**) happens one token at a time, because each token needs the one before it.

So the total time is roughly:

```text
total = time to first token + output tokens x time per token
```

Suppose the first token arrives after 0.4 seconds and each next one takes 20 milliseconds. An answer of 500 tokens takes 0.4 + 500 x 0.02 = 10.4 seconds. Cutting the prompt in half would save a part of the 0.4 seconds. Cutting the **answer** in half saves 5 seconds.

This is also a main reason why output tokens cost more, often about five times the input price.

### Base models and instruction-tuned models

A model fresh from its first training is a **base model**. It only continues text. Give it "What are your opening hours?" and it might add "What services do you offer? Do you accept cards?", because on web pages questions often stand in a list of questions.

Chat models get a second training on examples of good answers. These are **instruction-tuned** models. They treat your text as a request.

But inside, it is still next-token prediction. The provider's server turns your list of messages into one long text with special marker tokens, roughly like this:

```text
[system] You answer questions for a clinic.
[user] When do you open on Monday?
[assistant]
```

The most likely continuation is now a helpful answer. The How Models Are Trained topic explains the second training.

## Code examples

### Top-k and top-p from scratch

Both filters set the losers to zero and scale the rest, so that the sum is 1 again.

```python
def top_k(probs, k):
    kept = np.zeros_like(probs)
    best = np.argsort(probs)[::-1][:k]
    kept[best] = probs[best]
    return kept / kept.sum()

def top_p(probs, p):
    order = np.argsort(probs)[::-1]
    total_before = np.cumsum(probs[order]) - probs[order]
    best = order[total_before < p]     # keep until the sum reaches p
    kept = np.zeros_like(probs)
    kept[best] = probs[best]
    return kept / kept.sum()

probs = softmax(logits)
print(top_k(probs, 2).round(2).tolist())    # -> [0.73, 0.27, 0.0, 0.0]
print(top_p(probs, 0.5).round(2).tolist())  # -> [1.0, 0.0, 0.0, 0.0]
print(top_p(probs, 0.9).round(2).tolist())  # -> [0.73, 0.27, 0.0, 0.0]
```

"blue" is now impossible. That is the purpose: cut the long tail of unlikely tokens, and keep some variety at the top.

### The same loop behind an API

You normally never see the loop. You send text, and the provider runs it for you. OpenAI's small model still accepts a temperature when reasoning is off, so it is good for trying this out:

```python
from openai import OpenAI

client = OpenAI()  # reads OPENAI_API_KEY

for _ in range(3):
    response = client.responses.create(
        model="gpt-6-luna",
        reasoning={"effort": "none"},   # required for temperature
        temperature=1.2,
        max_output_tokens=60,
        input="Suggest a name for a small bicycle repair shop.",
    )
    print(response.output_text)
    print(response.usage.output_tokens, "output tokens")
```

You would typically see different names on each run. With Claude and Gemini 4, leave the temperature out. If you need variety there, ask for it in the prompt: "Give me ten different names in different styles".

### Measure how stable a prompt is

Because answers vary, one good answer proves little. Run the same input several times and count. A small fake model stands in here, so the example needs no key: it picks "repair" about 8 times in 10.

```python
import random
from collections import Counter

rng = random.Random(3)

def fake_model(prompt):
    return rng.choices(["repair", "refund", "other"], weights=[8, 1, 1])[0]

def stability(model, prompt, runs=20):
    counts = Counter(model(prompt) for _ in range(runs))
    label, hits = counts.most_common(1)[0]
    return label, hits / runs

print(stability(fake_model, "My screen is broken, can you help?"))
```

```text
('repair', 0.8)
```

If the share is low for a certain input, the input is unclear, the instructions are unclear, or the task is hard. All three are worth knowing before your users find out.

## Pitfalls and interview traps

> [!TRAP]
> **"Set the temperature to 0 and it is deterministic."** Wrong twice today. Most current large models reject or ignore the setting. And where it works, a hosted model can still give different answers, because of rounding and changing batch sizes.

> [!TRAP]
> **"Low temperature stops hallucinations."** It only makes the choice more predictable. A model that believes a wrong fact repeats it more consistently. Wrong facts need sources, tools and checks.

> [!TRAP]
> **"The model looks up the answer in its training data."** It has no table of documents inside. It has numbers (weights) that make some continuations more likely. That is why it can invent a book title that looks perfect.

> [!TRAP]
> **Testing with exact string comparison.** A test that expects one exact sentence fails on a good answer with other words. Compare parsed values, check rules, or grade with a rubric.

> [!TRAP]
> **Reducing the prompt to fix a slow answer.** For long answers most of the time goes into output tokens. Ask for a shorter answer first.

## Interview questions

### Q1. In simple words, what does a large language model do?

It predicts the next small piece of text. I give it some text, it calculates a probability for every piece it knows, one piece is picked and added, and the whole thing runs again until the answer is complete.

It learned those probabilities from a very large amount of text, so to predict well it had to pick up grammar, facts, styles and a good deal of reasoning. That is why such a simple goal gives such useful results. But the goal also explains the weak side: it produces a likely continuation, not a checked one. So in a product I add what the loop doesn't give me: real data in the prompt, tools for actions and sums, and checks on the output.

### Q2. What are logits, and what does softmax do?

Logits are the raw scores the model gives to every token in its vocabulary at one step. They can be any number, positive or negative. Softmax turns them into probabilities: it takes e to the power of each score and divides by the sum, so everything is positive and adds up to 1.

Only differences between logits matter, so in code I subtract the largest score first. The result is the same, and the exponent can't overflow. Softmax also never gives an exact zero, so every token keeps a tiny chance. That is why samplers cut off the tail with top-k or top-p.

### Q3. Explain temperature, top-k and top-p.

All three shape the random choice of the next token. Temperature divides the logits before softmax. Below 1, the best token gets stronger. Above 1, the distribution becomes flatter and more surprising tokens win. Top-k keeps only the k most likely tokens. Top-p keeps the smallest set whose probabilities add up to p, so the set grows when the model is unsure and shrinks when it is sure.

I'd change one of them at a time, not all together. And I'd add that this is now mostly knowledge for open-weight models. In December 2026 the current Claude models reject these settings, Gemini 4 ignores them, and OpenAI's GPT-6 models accept them only with reasoning switched off, where a model allows that at all.

### Q4. Why can the same prompt give two different answers?

First, sampling: the next token is drawn at random by probability. One different token early changes all later ones, because each step reads the text so far.

Second, even without sampling, a hosted model isn't perfectly repeatable. Floating-point sums depend on their order, and the order depends on how many requests the GPU handles together. When two tokens are almost equal, that decides the winner. Third, the provider may change the model or the hardware.

So I design for it. I ask for structured output, validate it, store the answer I showed to the user, and run each test case several times. If a business step must be repeatable, for example a price, I calculate it in code.

### Q5. A client wants "exactly the same answer every time". What do you say?

I ask what they really need. Often it is one of three things. If it is "the same question gets the same answer", I can store approved answers for common questions, or cache the first answer and serve it again. That is truly identical, and cheaper.

If it is "the facts must not change", I put the facts in the prompt from their database and let the model only word them. And if it is "the decision must be the same", the rule belongs in normal code, with the model only extracting the inputs.

What I don't promise is that a model call itself will repeat word for word. I say that early, in plain words, because it is much cheaper to agree on this before the project than after the first complaint.

### Q6. Why are output tokens slower and more expensive than input tokens?

The model reads the prompt in parallel, but it writes one token at a time, because each token depends on the one before. So 2,000 input tokens may add a fraction of a second, while 2,000 output tokens can take many seconds.

The price follows the work: output often costs about five times as much as input. In practice I look at the answer length first. I ask for a short format, return an ID or an enum instead of a sentence where I can, and set an output limit as a safety net. For chat I stream the text. That doesn't shorten the total time, but the user starts reading after the first token.

### Q7. What is wrong with this code?

```python
def is_urgent(client, message: str) -> bool:
    response = client.messages.create(
        model="claude-haiku-5-5",
        temperature=0,
        messages=[{"role": "user", "content": f"Is this urgent? {message}"}],
    )
    return response.content[0].text == "yes"
```

Several things. `temperature=0` is rejected by this model with a 400 error, and `max_tokens`, which this API requires, is missing. So it fails on the first call.

The deeper fault is the last line. The prompt never asks for the exact word "yes", so the model may answer "Yes, this is urgent." and the function returns `False`. That is a silent error, and here it hides urgent messages. The first content block may also not be text.

I'd use structured output with a boolean or an enum field, describe what "urgent" means for this business, and add an "unclear" value that goes to a person. Then I'd test it on real messages.

### Q8. What is the difference between a base model and an instruction-tuned model?

A base model has only learned to continue text. If I give it a question, it may continue with more questions, because that is what the text looks like on many web pages. An instruction-tuned model got extra training on instructions and good answers, so it treats my text as a request and answers it. It also learned to refuse some things and to follow a system prompt.

For products I use an instruction-tuned model. A base model is interesting mainly as a starting point for training your own model on a special kind of text. Both work by predicting the next token. The second training changed which tokens are likely.

### Q9. Why does the model sometimes state something false so confidently?

Because fluent and true are two different things, and the training goal rewards a likely continuation. If the prompt asks for a phone number, the most likely next tokens look like a phone number, whether the model knows it or not. The tone comes from the same patterns, so a wrong answer sounds as sure as a right one.

The probabilities of the tokens don't fix this either. A high probability means "this wording is typical here", not "this is checked". So I don't ask the model for facts from memory when they matter. I put the source in the prompt, ask for an answer with a reference to it, allow "I don't know", and check what code can check.

### Q10. What does "autoregressive" mean, and which consequences do you see in practice?

It means that the model's own output becomes its input for the next step. I see three consequences. Output is sequential, so long answers are slow. Text can be streamed, because each token is final once it is picked. And errors carry on: after a wrong first sentence, the model tends to defend it, since the most likely continuation of a claim is support for that claim.

The last point has a practical use. The order of the output matters. If I ask for a decision first and the reason second, the reason is written to fit the decision. If I want the reasoning to influence the decision, the reasoning has to come first, or I use a model that thinks before it answers.

### Q11. How would you test a feature that gives a different answer every time?

I split it. Everything around the model is normal code: building the prompt, parsing, validation, permissions, storage. I test that with ordinary unit tests and a fake model, so those tests are fast and exact.

For the model itself I use a set of realistic examples with a definition of "good" for each. Where possible, code decides: right category, right amount, contains the source. Because of the variation I run important cases several times and look at the pass rate, not a single pass. A change from 90 to 94 percent on 50 examples is two cases. That may be only luck, so I look at which cases changed before I decide. Then I keep a few live checks in production, because real users write things I didn't imagine.

> [!SENIOR]
> Say "pass rate" instead of "pass". It shows that you understand the model as a random process, and it leads naturally to thresholds, sample size and cost.

### Q12. Your summary feature takes 14 seconds. Where do you look first?

I measure before I change anything: the time to the first token, the tokens per second, the number of output tokens, and the hidden reasoning tokens if the model thinks. Total time is roughly the first-token time plus output tokens times the time per token.

If the answer has 600 tokens at 50 per second, 12 of the 14 seconds are writing. Then I shorten the output: five bullet points instead of an essay. If many tokens are hidden reasoning, I lower the effort level and check the quality on my examples. If the first token is slow, I look at the prompt size, caching and queueing.

Next come a smaller model, splitting independent parts into parallel calls, and streaming. Streaming is the best improvement for a person who reads along, but it does nothing for a background job.

### Q13. A teammate shows a great answer from a new model and wants to switch today. How do you respond?

I'd be glad that they tried it, and then I'd say that one answer is one roll of the dice. The same prompt may give a worse one next time, and our users send other inputs.

So I propose a small comparison that takes hours, not weeks. We take 50 to 100 real cases, including the ones that failed before, run both models, some cases several times, and compare quality, cost per request and the slow end of the response times.

If the new model wins, we roll it out to a small share of users behind a flag, with the old one ready. If it is equal, we don't switch, because every migration has a cost. And since a new model will appear again soon, I want this test to be cheap to repeat.

> [!SENIOR]
> Interviewers listen for the process here: a fixed test set, repeated runs, cost and latency beside quality, a gradual release and a way back.

## Problem solving

### Problem 1: Complete the sampler

Write one function `next_token(logits, temperature, k)` that returns the index of the next token. Temperature 0 means greedy. Otherwise apply the temperature, keep the k best tokens and sample. Raise an error for a negative temperature.

#### Solution

```python
import numpy as np

def next_token(logits, temperature=1.0, k=50, rng=None):
    if temperature < 0:
        raise ValueError("temperature must be 0 or more")
    logits = np.asarray(logits, dtype=float)
    if temperature == 0:
        return int(logits.argmax())

    best = np.argsort(logits)[::-1][:k]
    scaled = logits[best] / temperature
    powers = np.exp(scaled - scaled.max())
    probs = powers / powers.sum()
    rng = rng or np.random.default_rng()
    return int(rng.choice(best, p=probs))

scores = [2.0, 5.0, 4.5, -1.0]
rng = np.random.default_rng(1)
print(next_token(scores, temperature=0))                         # -> 1
print({next_token(scores, k=2, rng=rng) for _ in range(100)})    # -> {1, 2}
```

Points to say while you write: greedy is a separate branch because of the division by zero. Filtering happens on the scores before softmax, so the remaining probabilities already add up to 1. The random generator is a parameter, so a test can pass a fixed one.

### Problem 2: Estimate the waiting time

A travel agency's assistant writes trip plans of about 900 tokens. The first token arrives after 0.6 seconds and the model writes 60 tokens per second. The client wants the full plan within 8 seconds. Is that possible, and what would you change?

#### Solution

```python
first_token, speed = 0.6, 60

def total_seconds(output_tokens, parallel_parts=1):
    return round(first_token + output_tokens / parallel_parts / speed, 1)

print(total_seconds(900))                    # -> 15.6
print(total_seconds(440))                    # -> 7.9
print(total_seconds(900, parallel_parts=3))  # -> 5.6
```

No: 900 tokens need about 15.6 seconds. The limit allows about 440 tokens. I see three options.

1. Ask for a shorter plan, at most 440 tokens. This is also cheaper.
2. Write three days in three parallel calls, about 300 tokens each. That takes about 5.6 seconds. The price is some repeated input, and the parts must not contradict each other, so I would first fix the cities per day.
3. Stream the plan. The user reads after 0.6 seconds. I'd ask the client whether "within 8 seconds" really means "the full plan" or "no long empty screen".

I would test option 3 first, because it needs no change in quality.

## Recap

- An LLM predicts the next token, adds it to the text and repeats. That loop is called autoregressive generation.
- The model gives every token a score (logit). Softmax turns the scores into probabilities.
- Greedy takes the best token. Sampling draws by probability. Temperature, top-k and top-p shape the draw.
- Current large models mostly reject or ignore these settings and offer an effort level instead, which is a different dial.
- The same prompt can give different answers because of sampling, and even greedy decoding on a hosted API can differ.
- Reading the prompt is parallel, writing is one token at a time. So output is slower and costs more.
- A likely answer is not a checked answer. Facts, sums and decisions need data, tools and code around the model.
- Test with many examples and pass rates, not with one answer or an exact string.
