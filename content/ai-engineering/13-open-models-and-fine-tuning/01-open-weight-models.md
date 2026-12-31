---
title: Open-Weight Models
summary: "What you get when you download a model, how licences differ, how to calculate the memory it needs, and the sum that shows when running it yourself pays."
level: core
tags: [ai, open-weights, licences, ollama, llama-cpp, self-hosting]
checked: 2026-12-23
---

## Overview

A small clinic wants letters summarised. The rule is strict: patient text must not leave the building. A normal model API is out, because every letter would travel to another company.

There is another way. Some companies publish the finished model as files. You download them, start a server program on your own machine, and send your prompts to `localhost`. A model that you can download like this is called an **open-weight model**.

The **weights** are the numbers a model learned in training. They are the model. A "7B" or "8B" in a name means 7 or 8 billion such numbers, also called **parameters**.

Interviewers ask about open models for three reasons:

- It shows whether you know **what drives cost**. Memory and idle time decide here, not a price per token.
- Clients ask for "our own AI, on our own server". You need an honest answer.
- It is a common trap question: "It's free, so why don't we use it for everything?"

A good answer has a reason, a licence check, a memory calculation and a cost comparison. This topic gives you all four.

## How it works under the hood

### What you download

| File | Job |
| --- | --- |
| Weights | The learned numbers, from under 1 GB to many hundreds |
| Config | Number of layers, sizes, maximum context |
| Tokenizer | Cuts text into the tokens this model knows |
| Chat template | Turns your list of messages into the one text the model saw in training |

The files contain no server. A separate program, the **inference server**, loads them and answers requests. "Inference" simply means using a trained model.

The chat template is the part that people forget. If the server uses a wrong template, the model still answers, only clearly worse. Then the model gets the blame.

```mermaid
flowchart LR
  A["Your backend"] -->|HTTP| B["Inference server"]
  B --> C["Chat template and tokenizer"]
  C --> D["Weights in memory"]
  D -->|tokens| B
```

Most inference servers copy the request format of the OpenAI API. So your code can often stay the same, and only the address and the model name change.

### Open weights is not the same as open source

With open-source software you get everything you need to rebuild the program. With most open models you get the result, but not the training data or the full recipe. You can use and adapt it. You can't rebuild it or check what it was trained on.

> [!NOTE]
> **Coming from mobile or backend:** it's like getting a compiled framework that you may ship and patch, but without its source. The licence text tells you what you may do with it, and "it was on a public website" tells you nothing.

### Licences: three groups

| Group | Examples | What to watch |
| --- | --- | --- |
| Standard open licences | Apache 2.0, MIT | Keep the notice. Commercial use is fine |
| Own community licence | Llama 4 | Extra conditions, see below |
| Changed standard licence | "Modified MIT" of Mistral Large 4 | Reads like MIT, but has an added condition |

The Llama 4 licence is a good example to know. Products must show "Built with Llama". A company with more than 700 million monthly users at the release date needs separate permission from Meta. If you use the model or its answers to train another model and distribute it, that model's name must begin with "Llama".

None of this stops a small business. But you should know it **before** the client's lawyer asks.

Read the licence of the exact model and version. Terms change inside a family: Gemma 3 had Google's own terms, Gemma 4 has Apache 2.0.

### Which families exist

This list ages faster than anything else in this topic. It shows the state of **December 2026**.

| Family | Sizes | Licence |
| --- | --- | --- |
| Gemma 4 (Google) | From phone size to 31B | Apache 2.0 |
| gpt-oss (OpenAI) | 20b and 120b, from August 2025 | Apache 2.0 |
| Qwen (Alibaba) | Very many, tiny to huge | Small ones mostly Apache 2.0, the largest has its own |
| DeepSeek V4 | Very large | MIT |
| Mistral | Small to very large | Differs by model |
| Meta | Llama 4 (April 2025), Muse Glimmer 30B | Llama licence, Apache 2.0 for Glimmer |

In an interview, don't recite versions. Say how you choose: size that fits the machine, licence, languages, and then your own test set.

### Memory: the first calculation

A model must fit into fast memory. On a server that is the memory of the graphics card (**GPU**), called **VRAM**. On a Mac it is the shared memory of the machine.

The rule is simple:

```text
weights in GB = parameters in billions x bits per weight / 8
```

Models are usually published with 16 bits per weight, so 2 GB per billion. **Quantisation** stores each weight with fewer bits, like saving a photo with fewer colours. With 8 bits you need 1 GB per billion, with 4 bits about 0.5 to 0.6.

| Model | 16-bit | 8-bit | 4-bit |
| --- | --- | --- | --- |
| Gemma 4 E4B | 17.9 GB | 8.9 GB | 4.5 GB |
| Gemma 4 12B | 26.7 GB | 13.4 GB | 6.7 GB |
| Gemma 4 31B | 69.9 GB | 34.9 GB | 17.5 GB |

These are Google's own figures. They include about 20 percent for loading, but **no context**. Each conversation needs extra memory for its tokens, the KV cache from the Inside a Transformer topic. With long prompts or many users, this part can become larger than the weights.

### The mixture-of-experts surprise

Many large open models are **mixture of experts** (MoE). Only a small part of the weights works on each token. A name such as "26B A4B" means 26 billion in total, 4 billion active.

- The **active** number tells you the speed.
- The **total** number tells you the memory.

Gemma 4 26B A4B writes at roughly the speed of a small model, but it needs 14.4 GB at 4 bits.

### Four places to run one

| Place | You pay | Fits |
| --- | --- | --- |
| Your laptop | Nothing extra | Learning, tests, private notes |
| Hosted open model | Per token | Most products that want an open model |
| Rented GPU | Per hour, also when idle | Steady volume, strict control |
| Own hardware | Purchase, power, care | Data that may not leave the building |

The second row is often forgotten. Many companies run open models and sell them per token, like any other API. You get the price of an open model without running a GPU. And because several companies host the same model, you can change the host.

### Programs that run models

- **llama.cpp**: a small, fast engine for laptops and servers, also without a GPU. It reads the **GGUF** file format. Version 1.0 came out in November 2026.
- **Ollama**: the easiest start. One command downloads and runs a model.
- **LM Studio**: a desktop app for people who prefer windows and buttons.
- **vLLM** and **SGLang**: servers for GPUs and many users at the same time.

The rule: the first three for one person on one machine, the last two for a product. The Serving Models topic explains why.

### When does running it yourself pay?

Good reasons:

- Data can't leave, by law or contract. Or the place has no internet.
- You need one exact version for years. Nobody can retire a file that you own.
- You trained your own version of the model.
- The volume is large **and steady**, and your calculation shows a gain.

Weak reasons:

- "It's free." The weights are free. The GPU, the second GPU and the person who gets the call at night are not.
- "It's more private." Only if you run it better than the provider would. A model server with an open port is worse than a good contract.
- "We don't want to depend on anybody." You depend on hardware, drivers and an inference server instead.

> [!SENIOR]
> The deciding number is **utilisation**: the share of the time in which the GPU has real work. A rented GPU costs the same at 3 in the morning. A clinic with 200 letters a day keeps a GPU busy for well under an hour a day. So it may still choose its own machine for privacy, but nobody should present it as a saving.

## Code examples

### How much memory do I need?

The example uses the published sizes of Llama 3.1 8B: 32 layers, 8 key-value heads, head size 128. You find these numbers in the `config.json` of every model.

```python
def weights_gb(params_billion, bits):
    return params_billion * bits / 8

def cache_kb_per_token(layers, kv_heads, head_size, bytes_per_number=2):
    return 2 * layers * kv_heads * head_size * bytes_per_number / 1024

for bits in (16, 8, 4.9):
    print(bits, "bits:", round(weights_gb(8, bits), 1), "GB")

per_token = cache_kb_per_token(layers=32, kv_heads=8, head_size=128)
print("cache per token:", per_token, "KB")
```

```text
16 bits: 16.0 GB
8 bits: 8.0 GB
4.9 bits: 4.9 GB
cache per token: 128.0 KB
```

Why 4.9? A popular "4-bit" file type of llama.cpp, called Q4_K_M, keeps some parts at higher precision. For this model it uses about 4.9 bits on average, so the file has 4.9 GB.

Now add the users. The factor 1.2 is a common allowance for overhead.

```python
def needed_gb(params_billion, bits, users, tokens_each):
    cache = users * tokens_each * per_token / 1024 / 1024
    return round(weights_gb(params_billion, bits) * 1.2 + cache, 1)

print("1 user,   4,000 tokens:", needed_gb(8, 4.9, 1, 4_000), "GB")
print("1 user,  32,000 tokens:", needed_gb(8, 4.9, 1, 32_000), "GB")
print("20 users, 8,000 tokens:", needed_gb(8, 4.9, 20, 8_000), "GB")
```

```text
1 user,   4,000 tokens: 6.4 GB
1 user,  32,000 tokens: 9.8 GB
20 users, 8,000 tokens: 25.4 GB
```

The same model goes from a laptop to a large graphics card, only because of context and users. This is the calculation to show in an interview.

### Where is the break-even?

Suppose a hosted open model costs $0.10 per million input tokens and $0.40 per million output tokens. (In December 2026, the middle price for `gpt-oss-120b` at one marketplace was close to that.) A small rented GPU costs about $0.70 per hour.

```python
from decimal import Decimal

HOURS = 730                                   # one month

def per_request(tokens_in, tokens_out, price_in, price_out):
    return (tokens_in * Decimal(price_in)
            + tokens_out * Decimal(price_out)) / 1_000_000

request = per_request(1500, 300, "0.10", "0.40")
one_gpu = Decimal("0.70") * HOURS
real_setup = one_gpu * 2 + 600                # second GPU, 10 hours of work

for name, monthly in (("one GPU", one_gpu), ("real setup", real_setup)):
    print(f"{name}: ${monthly}, break-even at {int(monthly / request):,} requests")
```

```text
one GPU: $511.00, break-even at 1,892,592 requests
real setup: $1622.00, break-even at 6,007,407 requests
```

Six million requests a month, only to be equally expensive. And the comparison is even friendly to self-hosting: a cheap card can't hold a 120B model, so you would run a smaller one. Now the question that many forget: can those machines deliver it?

```python
requests = int(real_setup / request)
per_second = requests / (HOURS * 3600)
print(round(per_second, 1), "requests per second on average")
print(round(per_second * 300), "output tokens per second on average")
```

```text
2.3 requests per second on average
686 output tokens per second on average
```

That is the average over day and night. The peak at noon may be four times higher. Whether your GPUs manage that is something you **measure** with your own prompts. The Serving Models topic shows what decides it.

Compare against the API you would really use instead. Against a dearer model at $1 and $5 per million, the same setup breaks even at about 540,000 requests. That comparison is only fair if the small model passes the same quality test.

### Run one on your laptop

Two commands with Ollama. Take a small model for the first test.

```bash
ollama pull gemma4:e4b
ollama run gemma4:e4b "Summarise in one sentence: the printer was repaired."
```

Ollama also listens on port 11434 with an OpenAI-style API. So your Python code needs only another address:

```python
import os
from openai import OpenAI

client = OpenAI(
    base_url=os.environ.get("MODEL_URL", "http://localhost:11434/v1"),
    api_key=os.environ.get("MODEL_KEY", "not-used-locally"),
)

answer = client.chat.completions.create(
    model=os.environ.get("MODEL_NAME", "gemma4:e4b"),
    messages=[{"role": "user", "content": "Summarise: ..."}],
)
print(answer.choices[0].message.content)
```

This uses the older Chat Completions format on purpose. It's the one that nearly every open-model server understands. Test structured output and tool calls for each server and model. That is where the copies differ.

## Pitfalls and interview traps

> [!TRAP]
> **"Open weights means free for any use."** The licence decides. Check the exact model and version, and save a copy of the licence text with the project. Terms have changed between two versions of the same family.

> [!TRAP]
> **"It's a 26B model with 4B active, so it needs the memory of a 4B model."** All weights must be loaded. Active parameters decide speed, total parameters decide memory.

> [!TRAP]
> **Testing one version and running another.** The benchmark was made with 16 bits, or you tested through a hosted API. On your machine runs a 4-bit file. Run your test set on the exact file and server that will answer the users.

> [!TRAP]
> **A small default context.** Ollama chooses the context by GPU memory. Below 24 GB the documented default was 4,000 tokens (checked October 2026). A long document then doesn't fit, although the model could read much more. Set `OLLAMA_CONTEXT_LENGTH` and check the real value with `ollama ps`.

> [!TRAP]
> **Opening the port to reach it from a phone.** Ollama listens only on the local machine by default. When you change that to `0.0.0.0` on a public server, anybody can use your model. Put your own backend with login and rate limits in front.

## Interview questions

### Q1. What is an open-weight model?

It's a model whose trained numbers, the weights, can be downloaded. I can run it on my own hardware, rent it from different hosts, or train it further.

It isn't automatically open source. Usually the training data and the complete recipe are missing, so I can't rebuild it or check what is inside. And the licence may have conditions.

In practice it gives me control over three things: where the data goes, which version runs, and how long I can use it. The price for that is operations: I need the hardware, the server program and somebody who looks after them. If I only want the model and not the work, I use a company that hosts it per token.

### Q2. How do you estimate whether a model fits on a machine?

First the weights: billions of parameters times bits per weight, divided by 8. So 8 billion at 16 bits are 16 GB, and at 4 bits about 4 to 5 GB. I add roughly 20 percent for overhead.

Then the context: each token of each active conversation needs space in the KV cache. For an 8B model that can be 128 KB per token. Twenty users with 8,000 tokens each need about 20 GB, more than the weights.

For mixture-of-experts models I use the total number of parameters, not the active one. After the estimate I load the model and test with the longest realistic prompt and the number of users at peak time.

### Q3. What does quantisation do, and what does it cost?

It stores the weights with fewer bits, for example 4 instead of 16. The model needs about a quarter of the memory. It often runs faster too, because memory speed limits the writing of tokens.

The cost is precision. At 8 bits the loss is usually very small. At 4 bits it's often acceptable, and below that quality drops quickly. Small models suffer more than large ones, because they have less to spare.

I don't trust a general statement here. I run my own test set on the 16-bit and the 4-bit version. I look closely at the hard parts: long documents, other languages, exact numbers and structured output.

### Q4. A client says: "Let's use an open model, it's free." What do you answer?

I agree with one half: the weights cost nothing. Then I show the rest. A small rented GPU is about $500 a month if it runs all the time, busy or not. A serious setup needs a second one, monitoring, updates and a few hours of my time each month.

Then I calculate the same work with a hosted small model. For a few thousand requests a month, that is often under $10. So for a small shop, self-hosting would cost about fifty times as much, or more.

If the real wish is privacy or independence, I take it seriously. Then we compare a contract with a provider in the right region, a hosted open model, and a machine of their own.

### Q5. What is the difference between Ollama and vLLM?

Both load weights and offer an HTTP API. They are built for different situations.

Ollama is for one person on one machine. It downloads the model, chooses settings, also works on a laptop, and by default handles one request per model at a time. Others wait in a queue.

vLLM is for a server with GPUs and many users. Its strength is that it mixes many requests in the same calculation steps and manages the memory for their context. So the GPU stays busy. It needs more knowledge to run.

I use Ollama to try a model in the evening. I wouldn't put it behind a product with a hundred users at the same time.

### Q6. Which licence questions do you check before you recommend a model?

Five of them. Is commercial use allowed? Is there a limit by revenue or number of users? Must I show a name or a notice? May I train the model further and distribute the result? And may I use its answers to train another model?

Then I check that the text belongs to the exact version. Gemma 3 and Gemma 4 have different terms, for example. I also look at who uploaded the file, because a converted copy on a public site should carry the same licence as the original.

I write the result into the decision document, with the date. For a large contract I ask for a legal opinion, since I'm not a lawyer.

### Q7. What is wrong with this plan?

```text
Plan: a school wants an assistant for 40 teachers.
- Rent one server with a 24 GB GPU
- Run a 26B mixture-of-experts model in 16-bit ("only 4B are active")
- Open the port of the model server, so that the app can call it directly
- Saves money compared with an API
```

Four problems. A 26B model at 16 bits needs more than 50 GB, because all weights are loaded. So it doesn't fit. At 4 bits it needs about 14 GB, and the rest of the card limits context and users.

The app must not call the model server directly. There would be no login, no limits per teacher and no log. A backend belongs in between.

One server is also a single point of failure. And the saving is probably not real: 40 teachers create a small volume, so a hosted model is cheaper. I'd ask for the reason first. If it's the privacy of pupils' data, we discuss that directly.

### Q8. Is a self-hosted model always better for privacy?

No. It removes one risk: the text doesn't go to a model provider. All other risks are now mine. Who can reach the server? Are prompts written to a log file? Is the disk encrypted? Who installs security updates?

A provider with a good contract, a fixed region and short retention may protect data better than a forgotten machine under a desk.

I'd choose self-hosting when the law, a contract or a missing internet connection demands it, and when somebody is responsible for the machine. Then I plan it like any system with sensitive data: private network, access control, no prompt text in normal logs, and a deletion rule.

### Q9. How do you choose between a hosted open model and a closed model?

On my own test set, like any other candidates. I compare quality on real tasks, cost per finished task, latency and the data terms.

The open model has two extra points. Several hosts offer the same weights, so I can move without changing the behaviour much. And no company can take that version away from me.

The closed model often has advantages too: stronger results on hard tasks, better tool calls, prompt caching, one contract. One warning about hosted open models: two hosts can run the same model with different quantisation or context limits. So I test the host, not only the model name.

### Q10. Your tests looked good, but the self-hosted model gives poor answers in production. What do you check?

I compare the two setups, because the weights are rarely the reason.

First the chat template: does the server build the same text as the test setup? Then the context: was the prompt cut because the server started with a small limit? Then quantisation: is it the same file? After that the settings, such as temperature and maximum output.

I take one bad request from the log and send it to both systems, with the final prompt text as the server sees it. Usually the difference is visible there. Afterwards I add a start-up check: five fixed prompts with known properties, run against every new deployment before it gets traffic.

### Q11. (Senior) How do you calculate the break-even point for self-hosting?

I calculate the full monthly cost of the setup: GPU hours for the whole month, a second machine for failures, storage, monitoring and working hours at a real rate. Then I divide by the price of one average request at the API that I'd use instead. That gives the number of requests.

Next I check whether the machines can deliver that number at peak time with acceptable latency. Often they can't, so I need more GPUs, and the point moves up again.

Two assumptions deserve a doubt. API prices for the same quality have fallen, so a two-year plan should include that. And the comparison needs equal quality. If the small model needs a second attempt in ten percent of cases, that belongs in the sum.

### Q12. (Senior) A hospital group wants everything on its own hardware. How do you lead that project?

I begin with the requirement behind it: which data, which rule, which systems may touch it. Sometimes only one of five use cases is that strict, and the rest can use a normal service.

For the strict part I'd prove quality first. I rent a GPU for a week, use artificial or anonymised letters, and test two or three models of different sizes. Only then do we know which hardware to buy.

The proposal then contains hardware with a spare machine, a named owner, an update rhythm, access control, logs without patient text, and a test set for every model change. I also say what they give up: the strongest closed models and quick scaling. I'd rather hear "that's too much" now than after the purchase.

### Q13. (Senior) How do you avoid being locked in to one model or host?

I keep three things mine: the test set, the prompts with their history, and a thin interface in the code. With those I can evaluate a new model in a day.

For open models I also store the exact files with a checksum, plus the licence. A public site can remove a file, or a new upload can replace it under the same name.

But I don't promise that a change is free. Every model reacts differently to the same prompt, and a trained adapter fits only its own base model. So I test a second candidate once or twice a year and note the result. Then the change is a known cost, and not an emergency.

## Problem solving

### Problem 1: Which model fits?

A workshop has a computer with a 16 GB graphics card. It wants to summarise repair notes: up to 6,000 tokens each, 4 people at the same time. The candidates are Gemma 4 12B at 4 bits (6.7 GB with overhead) and Gemma 4 31B at 4 bits (17.5 GB). Assume 150 KB of cache per token for the 12B model. What do you recommend?

#### Solution

The 31B model is out: 17.5 GB don't fit into 16 GB, even without context.

For the 12B model:

```python
cache_gb = 4 * 6_000 * 150 / 1024 / 1024
print(round(cache_gb, 1), "GB cache")        # -> 3.4 GB cache
print(round(6.7 + cache_gb, 1), "GB total")  # -> 10.1 GB total
```

It fits, with about 6 GB free. That leaves two options: longer notes and more people, or the 8-bit version. The 8-bit version needs 13.4 GB plus 3.4 GB, which is too much for 16 GB. So 4 bits it is.

The assumption of 150 KB must be checked with the real `config.json`. And before buying anything, test 30 real notes for quality. A smaller model such as E4B may already be good enough, and it would be faster.

### Problem 2: The honest offer

A delivery company sends 60,000 customer messages a month to a model for sorting. Each has about 400 input and 20 output tokens. The owner asks for "our own model, to save money". The current API costs $1 per million input and $5 per million output tokens. A GPU server costs $500 a month. Write the numbers and a recommendation.

#### Solution

```python
messages, tokens_in, tokens_out = 60_000, 400, 20
api = (messages * tokens_in * 1 + messages * tokens_out * 5) / 1_000_000
print(f"API today: ${api:.0f} a month")           # -> API today: $30 a month
print(f"Server: {500 / api:.0f} times as much")   # -> Server: 17 times as much
```

The recommendation, in the words you could send:

> Your API costs about $30 a month. A server of your own would cost about $500, without the hours to look after it. So it wouldn't save money. If you want to spend less, we can test a cheaper hosted model this week and may get under $10. If the reason is where your customers' data goes, tell me. Then we look at regions and contracts first.

It answers the real question and doesn't sell a project that harms the client.

## Recap

- An open-weight model is a set of files that you can download and run. The training data is usually not included, so it's not the same as open source.
- Read the licence of the exact version. Llama 4 has its own conditions, Gemma 4 and gpt-oss use Apache 2.0.
- Weights in GB = billions of parameters x bits / 8. Add about 20 percent, and then the cache for context and users.
- For mixture of experts: active parameters give the speed, total parameters give the memory.
- You can run it on a laptop, rent it per token, rent a GPU or buy hardware. The per-token host is often the best first choice.
- Ollama and llama.cpp are for one person, vLLM and SGLang for many users.
- Idle time makes self-hosting expensive. Calculate the break-even, and then check that the machine can deliver it.
- Privacy, a fixed version and no internet are good reasons. "It's free" is not.
- Test the exact file, server and context setting that will run in production.
