---
title: Serving Models
summary: "How an inference server answers many users with one GPU: prefill and decode, cache memory, continuous batching, quantisation, speculative decoding, and what to ask a host."
level: advanced
tags: [ai, serving, vllm, batching, quantisation, gpu, latency]
checked: 2026-12-23
---

## Overview

You run an open model on your laptop and it writes 40 tokens per second. Good enough. Then a school connects 200 pupils. Do you need 200 laptops?

No. One graphics card can answer many people at the same time, if the server program is made for it. **Serving** means running a trained model so that many requests get answers quickly and cheaply. The program is called an **inference server**.

Think of a shuttle bus at an airport. A taxi per passenger is fast and expensive. A bus is cheap per person, but it has two problems: people wait until it leaves, and there are only so many seats. A good inference server is a bus that never stops. Passengers get on and off while it drives. The seats are memory.

You will probably never build such a server. But interviewers ask about it because it explains things you meet every day:

- why output tokens cost more than input tokens
- why a provider gets slower at busy times
- why a long prompt of one user can hurt others
- why a "cheap" GPU of your own can turn out expensive

This topic stays at the level of an application engineer: ideas, numbers, and the right questions.

## How it works under the hood

### Two phases, two bottlenecks

Every request has two phases. The Inside a Transformer topic explains them, so here only the short version.

| Phase | What happens | Limited by |
| --- | --- | --- |
| **Prefill** | The whole prompt is read in parallel | Computing power |
| **Decode** | One token per step | Memory speed |

In decode, the GPU must read the weights from memory again for every single token. For one user, this is a waste: huge data movement, little calculation. With 30 users in the same step, the weights are read once and used 30 times.

That is the reason for everything that follows. **Batching** means calculating several requests in one step, and it is what makes serving affordable.

### The words for speed

- **TTFT** (time to first token): waiting in the queue plus prefill.
- **ITL** (inter-token latency): the time between two tokens of one answer.
- **Throughput**: tokens per second for **all** users together.

A larger batch raises throughput, and each user's tokens come a little slower. So "how fast is it?" always needs a second question: for one user or for the whole system?

### Static and continuous batching

The simple way collects 8 requests, calculates them together, and starts the next 8 when all are finished. That is **static batching**. If one answer has 400 tokens and seven have 30, seven places drive empty for most of the trip.

**Continuous batching** decides again at every step. A finished answer leaves, and a waiting request takes its place at once.

```mermaid
flowchart LR
  A["Waiting requests"] -->|free place| B["Running batch"]
  B -->|one step| C["One new token for each"]
  C -->|not finished| B
  C -->|finished| D["Send answer, free the place"]
```

All serious servers do this today. You will see the effect in numbers below.

### The cache is the number of seats

Each active conversation keeps its KV cache in GPU memory. The weights take a fixed part, and the rest is for caches.

So the number of users at the same time is mostly a **memory** question. An 8B model with about 128 KB of cache per token needs about 1 GB for a conversation of 8,000 tokens. A card with 17 GB left holds 17 of them.

Three techniques help here:

- **Paged cache.** Older servers reserved memory for the longest possible answer. vLLM introduced small pages, like the virtual memory of an operating system. Memory is given out as the text grows. Its paper from 2023 reported 2 to 4 times the throughput of the systems of that time.
- **Prefix caching.** When many requests begin with the same system prompt, the server calculates that part once and shares it. This is why the stable part belongs at the start of a prompt.
- **Smaller caches.** Newer models share keys and values between heads, and some servers can store the cache with fewer bits.

When the memory is full in spite of this, the server **preempts**: it throws out a request, frees its cache and calculates it again later. For the user, the answer suddenly stops and then goes on.

### One long prompt can block everybody

Reading 100,000 tokens takes a while. If the server did this in one piece, all running answers would freeze.

**Chunked prefill** cuts the long prompt into pieces and mixes them with the decode steps of the others. vLLM does this by default. There is one setting with a clear trade-off, `max_num_batched_tokens`:

- small value: running answers stay smooth, new requests wait longer
- large value: new requests start sooner, running answers stutter more

### Quantisation, seen from the server

**Quantisation** stores numbers with fewer bits. For a server this has two effects: less memory for weights leaves more for caches, and less data to read makes decode faster.

| Format | Bits | Where you meet it |
| --- | --- | --- |
| BF16 | 16 | The normal published form |
| FP8 or INT8 | 8 | GPU servers, small quality loss |
| AWQ, GPTQ, INT4 | 4 | GPU servers with little memory |
| GGUF, for example Q4_K_M | about 2 to 8 | llama.cpp and Ollama |

GGUF is a **file format**, AWQ and GPTQ are **methods**. In blog posts these are often mixed up. For vLLM, the current tool to create such versions is `llmcompressor`. The older AutoAWQ package is no longer maintained.

### Speculative decoding: guess, then check

A small and fast **draft** suggests a few tokens, for example the next four. The large model checks all four in one step. Checking is parallel, like prefill, so it costs little more than writing one token. Correct guesses are kept, the first wrong one is replaced.

The trick is that quality doesn't suffer. With the standard method, the text follows the same probabilities as without the draft. You save time, not quality.

It isn't always a gain. If the draft guesses badly, the work is wasted. And on a full server there is no spare computing power for guesses. The vLLM documentation recommends it for low to medium load.

### When one GPU is not enough

| Situation | Solution |
| --- | --- |
| The model fits, but there are too many users | **Replicas**: the same model on several GPUs, with a load balancer |
| The model doesn't fit | **Tensor parallelism**: each GPU calculates a part of every layer |

Prefer the first. Copies are independent and simple. With the second, the GPUs talk to each other at every step, and if one fails, all stop.

A load balancer for models should know the prefix cache: requests with the same start should go to the same copy. Otherwise every copy calculates the same system prompt again.

### Prefill and decode on different machines

Chunked prefill mixes both kinds of work on one GPU. Large installations can also separate them: some GPUs only read prompts, others only write answers. This is **disaggregated serving**.

The gain is a steady stream: a long prompt no longer disturbs running answers. Total throughput doesn't improve, as the vLLM documentation says plainly.

The price is the trip of the cache. With 128 KB per token, 10,000 tokens are about 1.3 GB. That takes a tenth of a second on a 100 Gbit/s network, and a full second on 10 Gbit/s. In a vLLM test from September 2026, on two GPUs without a fast link, the slowest gaps between tokens (p99) fell from 169 to 29 ms. But even at the lightest load, the typical wait for the first token grew from 0.7 to 2.2 seconds.

So it pays with long prompts, many users at once and a fast link between the GPUs. With little traffic it doesn't. Try the chunk setting first, or give long prompts their own replica.

In December 2026 both vLLM and SGLang can do it, and vLLM still calls it experimental.

### Engines and hosts

- **vLLM** (0.35 in December 2026) and **SGLang** (1.0) are the common open servers for GPUs. Both support an OpenAI-style API.
- **llama.cpp** and **Ollama** are for one or a few users.

If you don't want to run a server, companies do it for you:

| Type | You pay | Watch out for |
| --- | --- | --- |
| Per token, shared | What you use | Busy hours, limits, which quantisation |
| Dedicated | Per GPU hour | Idle time |
| Serverless GPU | Seconds of use | **Cold start**: loading the weights first |

> [!NOTE]
> **Coming from mobile or backend:** an inference server is not like a web server where a new worker is cheap. It's more like a database: one large process with a lot of state in memory, slow to start, and it likes a few well-planned instances. You scale it on queue length and memory use, not on CPU.

### What to watch

vLLM reports these at `/metrics`, ready for Prometheus:

| Metric | What it tells you |
| --- | --- |
| `vllm:num_requests_waiting` | A queue: the first sign of overload |
| `vllm:kv_cache_usage_perc` | How many "seats" are taken, 1 means full |
| `vllm:num_preemptions` | Requests that were thrown out and repeated |
| `vllm:time_to_first_token_seconds` | What new users feel |
| `vllm:inter_token_latency_seconds` | What reading users feel |

> [!SENIOR]
> A high GPU utilisation number doesn't mean a healthy service. The card shows 100 percent with one user as well. The honest signals are the queue, the cache use and p95 of TTFT. Set the alert on those, and measure the maximum load **before** launch with prompts of realistic length.

### Adding GPUs automatically

CPU use says nothing here, and GPU utilisation is high with one user already. Scale on **waiting requests** and **cache use**. On Kubernetes, the autoscaler KEDA reads both from Prometheus:

```yaml
apiVersion: keda.sh/v1alpha1
kind: ScaledObject
metadata:
  name: chat-model
spec:
  scaleTargetRef:
    name: chat-model             # the Deployment
  minReplicaCount: 1            # the default is 0
  maxReplicaCount: 4
  triggers:
    - type: prometheus
      metadata:
        serverAddress: http://prometheus:9090
        query: sum(vllm:num_requests_waiting{model_name="chat"})
        threshold: "5"          # per replica
    - type: prometheus
      metadata:
        serverAddress: http://prometheus:9090
        query: sum(vllm:kv_cache_usage_perc{model_name="chat"})
        threshold: "0.7"        # per replica
```

The larger demand wins. The second trigger matters: when all replicas are just busy enough, the queue is empty, and the first trigger alone would remove a GPU.

- **New capacity comes minutes late,** because of the cold start. Keep some reserve, and start early for known peaks.
- **Scale to zero is for batch work.** At zero the server reports no metrics, so its own queue can't wake it. Use a signal from outside, such as the length of the job queue.

## Code examples

### Static against continuous batching

This simulation has 64 requests with answers between 20 and 400 tokens, and 8 places. One step creates one token for each running request.

```python
import numpy as np

rng = np.random.default_rng(0)
lengths = [int(n) for n in rng.integers(20, 400, size=64)]

def static(lengths, places):
    steps = 0
    for i in range(0, len(lengths), places):
        steps += max(lengths[i:i + places])      # wait for the longest
    return steps

def continuous(lengths, places):
    waiting, running, steps = list(lengths), [], 0
    while waiting or running:
        while waiting and len(running) < places:
            running.append(waiting.pop(0))       # take a free place at once
        steps += 1
        running = [left - 1 for left in running if left > 1]
    return steps

for method in (static, continuous):
    steps = method(lengths, places=8)
    print(f"{method.__name__}: {steps} steps, "
          f"{sum(lengths) / steps:.1f} tokens per step")
```

```text
static: 2852 steps, 4.8 tokens per step
continuous: 1866 steps, 7.3 tokens per step
```

The same GPU does the work in a third fewer steps. The more the answer lengths differ, the larger the gain. A real server also has prefill and memory limits, so real numbers differ.

### How many people fit?

The card has 24 GB. We let the server use 92 percent of it. The model is an 8B with 128 KB of cache per token, as calculated in the Open-Weight Models topic.

```python
def conversations(gpu_gb, weights_gb, tokens_each, kb_per_token=128):
    free_gb = gpu_gb * 0.92 - weights_gb * 1.05
    return int(free_gb * 1024 * 1024 / (tokens_each * kb_per_token))

for name, weights in (("16-bit", 16), ("8-bit", 8), ("4-bit", 4.9)):
    print(name, [conversations(24, weights, t) for t in (2_000, 8_000)])
```

```text
16-bit [21, 5]
8-bit [56, 14]
4-bit [69, 17]
```

Read the result as a rough map, not as a promise. The server also needs working memory. But the direction is clear: shorter prompts and smaller weights both create seats.

### What fewer bits do to the numbers

This is the simplest possible quantisation. Divide a row by its largest value, round to whole numbers, and remember the scale. We measure how much the result of one matrix step changes.

```python
import numpy as np

rng = np.random.default_rng(0)
w = rng.normal(0, 0.02, size=(512, 512))
w[rng.random(w.shape) < 0.001] *= 8           # a few large outliers
x = rng.normal(size=512)

def error(bits, block):
    top = 2 ** (bits - 1) - 1
    parts = w.reshape(512, -1, block)
    scale = np.abs(parts).max(axis=-1, keepdims=True) / top
    restored = (np.round(parts / scale) * scale).reshape(w.shape)
    return np.linalg.norm(restored @ x - w @ x) / np.linalg.norm(w @ x)

for bits in (8, 4, 3):
    print(f"{bits} bits: one scale per row {error(bits, 512):.1%}, "
          f"per 32 numbers {error(bits, 32):.1%}")
```

```text
8 bits: one scale per row 1.6%, per 32 numbers 0.6%
4 bits: one scale per row 27.4%, per 32 numbers 11.1%
3 bits: one scale per row 53.3%, per 32 numbers 25.8%
```

Two lessons. The error grows quickly below 8 bits. And one large number spoils the whole row, because the scale must cover it. With small blocks, only the block suffers. Real methods use blocks and protect the important weights, so they do much better than this toy. The error here is also not the loss in answer quality. That you measure with a test set.

### When does guessing ahead pay?

Suppose the draft suggests 4 tokens, and each one is accepted with probability `p`. We assume that a draft token costs a tenth of a step of the large model.

```python
def speedup(p, guesses=4, draft_cost=0.1):
    tokens = sum(p ** i for i in range(guesses + 1))   # kept, plus one real
    return tokens / (1 + guesses * draft_cost)

for p in (0.9, 0.6, 0.3):
    print(p, round(speedup(p), 2))
```

```text
0.9 2.93
0.6 1.65
0.3 1.02
```

Text that is easy to guess, such as code or a repeated address, gains a lot. Surprising text gains nothing.

### Starting a server

The settings that matter first, with a public model. Nothing else is needed for a test on a machine with a GPU.

```bash
vllm serve google/gemma-4-E4B-it \
  --max-model-len 16384 \
  --max-num-seqs 32 \
  --host 127.0.0.1 --port 8000
```

- `--max-model-len` limits prompt plus answer. The full context of the model would allow single requests that fill the card.
- `--max-num-seqs` limits how many requests run at the same time. The others wait.
- `--host 127.0.0.1` keeps the server private. Your backend or a reverse proxy stands in front.

That last line matters. The vLLM documentation warns that its `--api-key` protects only some paths. Others, such as `/metrics` and several control paths, stay open. So never put the server directly on the internet.

## Pitfalls and interview traps

> [!TRAP]
> **Quoting one speed number.** "It makes 2,000 tokens per second" can be 100 users with 20 each. Always say for whom, at which load, and with which prompt and answer length.

> [!TRAP]
> **Load tests with short prompts.** With "Hello" as the prompt, any server looks great. Real prompts contain rules, documents and history. Use lengths from your own logs, and the same mix.

> [!TRAP]
> **"More GPUs make one answer faster."** Replicas help more users. A single answer stays about as fast as before. For a faster single answer you need less data per token (a smaller or quantised model), faster memory or speculative decoding. Splitting one model over several GPUs can help too, but less than the number of GPUs suggests.

> [!TRAP]
> **Comparing hosts only by price.** Two hosts can offer the same model name with different quantisation, context limits and tool support. Run your test set against the host.

> [!TRAP]
> **A model server on a public address.** It has no idea of your users, and the API key covers only a part of the paths. Keep it in a private network behind your backend.

## Interview questions

### Q1. What are prefill and decode, and why should an app developer care?

Prefill reads the whole prompt in parallel and ends with the first token. Decode writes the answer token by token, and each token needs a full pass through the model.

It explains what I see in the app. A long prompt mostly makes the start slower. A long answer makes the total time longer. That's why streaming helps the feeling so much: the first token arrives early, although the whole answer takes 10 seconds.

It also gives me the right lever. If the start is slow, I shorten the prompt or use prompt caching. If the total is slow, I ask for a shorter answer or use a smaller model.

### Q2. What is continuous batching?

A way to answer many requests on one GPU without waiting for the slowest. The server decides again after every token. A finished request leaves the batch, and a waiting one takes its place immediately.

With the older static batching, a group starts and ends together. One long answer then keeps the places of all short ones blocked.

It works so well because answers have very different lengths. The cost is a more complex server, because requests in prefill and decode are mixed. As an application engineer I don't build it. But I know that one user's speed depends on how many others are in the batch, so I measure latency under load.

### Q3. What limits the number of users on one GPU?

Usually memory. The weights take a fixed part, and each active conversation needs its KV cache, which grows with every token. So short conversations allow many users, long documents only a few.

For an 8B model it can be 1 GB for 8,000 tokens. On a 24 GB card with 4-bit weights, that's about 17 conversations at the same time.

"At the same time" is the important part. People read and type most of the time. If an answer takes 10 seconds and each person asks once a minute, 17 places could serve about 100 people on paper. I plan with 50 to 70, because requests never arrive evenly. For a nightly job that sends requests without a pause, 17 is really 17.

### Q4. What happens when the server is overloaded?

First the queue grows, and time to first token goes up. Running answers are still fine. When the cache memory is full, the server preempts: it removes a request, frees the memory and calculates it again later. That user sees a pause in the middle of the answer.

Without limits, the wait becomes longer than the client's timeout. Then clients retry, and the load grows even more.

So I set a maximum queue in front of the server and answer with 429 or a friendly message beyond it. I watch waiting requests, cache use and preemptions. And important requests get their own queue, so that a batch job can't block people.

### Q5. How does quantisation change latency and capacity?

Three effects. The weights need less memory, so more conversations fit. Decode gets faster, because less data is read for each token. And prefill changes less, since it is limited by calculation.

The risk is quality. 8-bit formats are usually very close to the original. With 4 bits I test carefully, especially for numbers, other languages and long prompts.

There is also a practical side: the format must fit the engine and the card. A GGUF file is made for llama.cpp, while for vLLM I'd look for FP8 or a 4-bit version that its documentation lists for my GPU. Otherwise it runs, but slowly.

### Q6. Explain speculative decoding. Does it change the answer?

A cheap draft proposes several tokens, and the large model checks them in one step. It keeps the correct ones and corrects the first wrong one. Because checking is parallel, several tokens can come from one step.

With the standard method, the answers follow the same distribution as without it. So quality stays the same. A single text can still differ slightly, because of rounding and different batches.

It helps when the text is easy to guess and the server has spare capacity. When the server is full, the extra work can take power away from other users. I'd switch it on for a chat with moderate load and measure both states.

### Q7. What is wrong with this load test?

```text
Tool: 1 client, 500 requests one after another
Prompt: "Tell me a joke"      Answer limit: 20 tokens
Result: average 0.4 s
Conclusion: "One GPU handles 2.5 requests per second. We need 4 GPUs
for 10 requests per second."
```

Three mistakes. The requests run one after another, so the batch always has size one. The test measures the worst use of the GPU and nothing about capacity. With 30 parallel requests, the same card can do a multiple of that.

The prompt and answer are far too short. Real requests may have 3,000 tokens in and 400 out. Then the result is worse, not better.

And the average hides the slow cases. I'd replay real prompt lengths, raise the number of parallel requests step by step, and note p95 for first token and total time. Capacity is the last step at which p95 is still acceptable.

### Q8. When would you use tensor parallelism, and when replicas?

If the model fits on one GPU, I use replicas: the same model several times behind a load balancer. That's simple, one copy can fail, and I can update them one by one.

Tensor parallelism splits every layer over several GPUs. I need it when the model doesn't fit on one card, or when I want more memory for long contexts. The GPUs exchange data at every step, so they need a fast connection, and one broken card stops the group.

In practice I first ask whether a smaller or quantised model passes the test set. That often removes the need for splitting at all.

### Q9. Why is a cold start of a model so slow, and what can you do?

The server must fetch the weights, often many gigabytes, load them into GPU memory and prepare the engine. That can take a minute or several. A normal web container starts in seconds.

Options: keep at least one instance warm at opening hours, store the weights on a fast local disk or in the image, and use a smaller model. For work that can wait, the start doesn't matter: a queue collects jobs, and the GPU starts once an hour.

For a solo project with little traffic, paying per token at a host is usually better. Somebody else keeps the model warm for all customers.

### Q10. What would you ask a company that hosts open models?

About the model: which exact version, which quantisation, which maximum context and answer length, and whether tool calls and structured output work.

About operation: limits per minute, numbers for time to first token at p95, status history, what happens at overload, and how long before a model is switched off.

About data: region, storage time of prompts, training on my data, contract for data processing.

Then I test with my own set and a small load test at a busy hour, on two different days. A price list doesn't show me any of this. I also keep a second host ready, since the same open model is available elsewhere.

### Q11. (Senior) How do you size a GPU setup for a new product?

I start with traffic: requests per minute at peak, tokens in, tokens out. From the product idea I get a rough number, from a pilot a better one. Then I set the target, for example first token under 1.5 seconds at p95.

I calculate whether weights plus caches fit, to choose two or three candidate cards. The rest I measure, because formulas are too rough: I rent the card for a day and raise the load with realistic requests until p95 breaks the target.

The plan is peak load divided by measured capacity, plus about 30 percent reserve and at least one spare instance. Then I compare the monthly price with a hosted service. Often the calculation ends there.

### Q12. (Senior) Users complain: answers stop for seconds in the middle. The GPU looks fine. How do you investigate?

A pause in the middle points to decode, not to the start. I look at inter-token latency at p95 and at the time when the pauses happen.

My first suspect is preemption: full cache memory, requests thrown out and calculated again. The counter and the cache use show it. The fix is fewer parallel requests, a lower maximum context, or more memory.

The second suspect is a few very long prompts that disturb the others. I compare the pauses with prompt lengths in the log. Then I limit the input, change the chunk setting or send long jobs to their own instance.

If the server's numbers are clean, I check the way to the client: a proxy that buffers the stream looks exactly the same to the user.

### Q13. (Senior) The team wants to move from a hosted API to its own vLLM cluster. What do you need to see before you agree?

A reason in numbers or in law. If it is cost, I want the full calculation: peak load, spare machines, working hours and on-call duty, compared with today's bill.

Then proof of quality: our test set on the exact open model and quantisation, next to the current model. And a load test with our prompt lengths.

Then a plan: who is on call, how we update without downtime, and what happens if a GPU type isn't available. I'd suggest starting with one use case that isn't critical, with the hosted API as a fallback. If after three months the numbers hold, we move the next one. That way the decision can be reversed.

### Q14. How would you scale a model server automatically?

On waiting requests and cache use. A GPU looks busy with one user, so its utilisation can't tell me when it's full.

The difficulty is time: a new instance loads the weights first, for a minute or several. So I start early, keep some reserve, plan known peaks by the clock, and put a limited queue in front.

A chat keeps at least one instance. Nightly jobs may go to zero, and the job queue starts the first GPU, because a server that is off can't report its own load. When scaling down, running answers finish first. And a maximum number protects the bill.

### Q15. (Senior) When would you run prefill and decode on different GPUs?

When long prompts of some users make the answers of others stutter, and simpler steps weren't enough. Each side then gets its own machines and its own size.

It isn't free. The cache of each request moves over the network, easily a gigabyte. With a fast link that's a tenth of a second. On a normal network the first token gets clearly slower.

So I first try the chunk size and a separate replica for long prompts. Then I count the requests that meet both targets, first token and gaps between tokens. With two or three GPUs my answer is almost always no.

## Problem solving

### Problem 1: The Monday morning queue

A school platform uses one GPU with room for 16 running answers. On Monday at 8:00, 120 pupils ask a question within one minute. An answer takes 12 seconds while the server is full. How long does the last pupil wait, and what do you change without buying a GPU?

#### Solution

Sixteen places with 12 seconds each finish about 16 / 12 = 1.33 answers per second.

```python
places, seconds, pupils = 16, 12, 120
per_second = places / seconds
print(round(per_second, 2), "answers per second")     # -> 1.33 answers per second
print(round(pupils / per_second), "seconds of work")  # -> 90 seconds of work
```

The work alone takes 90 seconds, but the questions arrive within 60. So the queue grows during the whole minute. A small simulation with evenly spread requests gives about 40 seconds for the last pupil: 28 in the queue and 12 for the answer.

Without new hardware, in this order:

1. Shorter answers for this use case. Half the tokens give about twice the capacity.
2. A stable system prompt at the start, so that prefix caching works.
3. A 4-bit or 8-bit version with more memory for caches, after a quality test.
4. An honest message: "You are number 14 in the queue."
5. A hosted API as overflow for the peak hour, if the data rules allow it.

### Problem 2: Reading the dashboard

At 11:00 you see the values below. Users say: "It takes forever until something appears, then it's fast." What is happening, and what do you do now and later?

```text
num_requests_running      8      (limit: 8)
num_requests_waiting      41
kv_cache_usage_perc       0.35
num_preemptions           0
inter_token_latency p95   0.02 s
time_to_first_token p95   19 s
```

#### Solution

The queue is long, but only 35 percent of the cache memory is used. And the running answers are fast. So the hardware isn't full. The limit of 8 running requests is simply too low.

**Now:** raise `--max-num-seqs`, for example to 20. Based on memory, 8 requests use 0.35, so about 22 would fit. Don't go to the edge, because longer prompts will come. Expect that the time between tokens rises a little. At 0.02 seconds there is plenty of room, since people read far more slowly.

**Later:** a load test with realistic prompts to find the right limit, an alert on waiting requests above zero for more than a minute, and a check of why nobody noticed the setting earlier. It was probably copied from a test on a smaller card.

## Recap

- Decode reads the weights again for every token. Batching shares this work between users and makes serving affordable.
- Speed has several meanings: time to first token, time between tokens, and throughput for everybody.
- Continuous batching fills a free place at every step. Static batching waits for the longest answer.
- The KV cache sets the number of simultaneous conversations. Long prompts take seats away.
- Quantisation creates memory for more users and speeds up decode. Test quality on the exact version.
- Speculative decoding guesses tokens and checks them. It doesn't change quality, and it helps most at low to medium load.
- Use replicas when the model fits on one GPU, and split it only when it doesn't.
- Watch the queue, cache use, preemptions and p95, not GPU utilisation.
- Scale on the queue and cache use, early, because a cold start takes minutes. Splitting prefill and decode pays only with long prompts, many users and a fast link.
- Keep the model server private. Its API key doesn't protect every path.
- For small or irregular traffic, a host that charges per token is usually the better choice.
