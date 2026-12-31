---
title: Inside a Transformer
summary: "What happens between your prompt and the next token: embeddings, attention built from scratch in numpy, stacked layers, mixture of experts and the KV cache behind response times."
level: advanced
tags: [ai, transformer, attention, kv-cache, mixture-of-experts]
checked: 2026-12-23
---

## Overview

Read this message to a repair shop: "The phone fell in the sink and **it** doesn't start." You know at once that "it" is the phone, not the sink. You connected two words that stand apart.

A **transformer** is the kind of neural network inside almost every current language model. Its main trick is to make such connections for all tokens at the same time. The mechanism is called **attention**. The design comes from a 2017 paper with the title "Attention Is All You Need".

You can build good AI features without this topic. So why learn it?

- Interviewers for AI engineer roles often ask "explain attention" or "what is the KV cache?".
- It explains things you see every day: the wait before the first token, why a stable prompt start is cheaper, and why long prompts cost memory.

You need no heavy maths. If you know that a **vector** is a list of numbers and that two vectors can be multiplied to one number that says "how well do these match", you can follow everything here. That number is the **dot product**: multiply position by position, then add up.

## How it works under the hood

### The whole path in one picture

```mermaid
flowchart TD
  A["Token numbers"] --> B["Embeddings: one vector per token"]
  B --> C["Attention: tokens exchange information"]
  C --> D["Feed-forward: each token is processed alone"]
  D --> E["Repeat for dozens of layers"]
  E --> F["A score for every possible next token"]
```

One attention step plus one feed-forward step is a **block** or **layer**. A model stacks many of them, all with the same shape but with different learned numbers.

The learned numbers are the **weights** or **parameters**. "A 30B model" has about 30 billion of them. They are fixed after training. Your prompt never changes them.

### Step 1: embeddings

A token arrives as a number, for example 5012. That number has no meaning by itself. So the model has a large table with one row per token. The row is a vector of hundreds or thousands of numbers, called an **embedding**.

These numbers were learned. Tokens that are used in similar ways end up with similar vectors.

At this point the vector for "it" is the same in every sentence. After the layers it isn't: the vector for "it" now carries something like "the phone that fell in the sink". That is the purpose of the whole network: **turn a general vector into one that fits this context**.

### Step 2: attention, with a library picture

Think of a library. You come with a question. Each book has a label on its back, and content inside. You compare your question with all labels, and then you take most from the books that match best.

In attention, each token makes three vectors from its own embedding:

| Vector | In the library | Meaning for a token |
| --- | --- | --- |
| Query (Q) | Your question | What am I looking for? |
| Key (K) | The label | What do I offer? |
| Value (V) | The content | What do I pass on? |

Then for each token:

1. Compare its query with the key of every token (dot product). High means a good match.
2. Turn these scores into weights that add up to 1, with softmax.
3. Mix the values of all tokens with these weights. That mix is the output.

Softmax (scores to shares that sum to 1) is explained in the What a Language Model Does topic. As a formula, the famous line is:

```text
attention(Q, K, V) = softmax(Q x K-transposed / sqrt(d)) x V
```

`d` is the length of the key vectors. Dividing by its square root keeps the scores from growing too large. Without it, softmax would give nearly everything to one token, and training would become difficult.

### Attention in ten lines of numpy

```python
import numpy as np

def softmax(x):
    e = np.exp(x - x.max(axis=-1, keepdims=True))
    return e / e.sum(axis=-1, keepdims=True)

def attention(q, k, v, mask=None):
    scores = q @ k.T / np.sqrt(k.shape[-1])
    if mask is not None:
        scores = np.where(mask, scores, -np.inf)
    weights = softmax(scores)
    return weights @ v, weights
```

Now three tokens. In a real model Q, K and V come from learned weights. Here we write them by hand, so you can read them. The first position stands for "thing", the second for "action".

```python
tokens = ["phone", "fell", "it"]
Q = np.array([[0.0, 1.0],      # phone looks for an action
              [1.0, 0.0],      # fell looks for a thing
              [4.0, 0.0]])     # it looks for a thing, strongly
K = np.array([[1.0, 0.0],      # phone is a thing
              [0.0, 1.0],      # fell is an action
              [0.2, 0.0]])     # it is only weakly a thing
V = np.array([[10.0, 0.0], [0.0, 10.0], [1.0, 1.0]])

output, weights = attention(Q, K, V)
for token, row in zip(tokens, weights):
    print(f"{token:5}", row.round(2).tolist())
print("new vector for 'it':", output[2].round(1).tolist())
```

```text
phone [0.25, 0.5, 0.25]
fell  [0.49, 0.24, 0.28]
it    [0.86, 0.05, 0.09]
new vector for 'it': [8.7, 0.6]
```

Read the third row: "it" takes 86 percent of its new content from "phone". Its new vector is now close to the value of "phone". That is all attention does, repeated many times with learned numbers.

### The causal mask: no looking ahead

When a model predicts the next token, it must not see the future. So a **causal mask** hides all later tokens: their scores become minus infinity, and softmax gives them exactly zero.

```python
mask = np.tril(np.ones((3, 3), dtype=bool))   # lower triangle
_, weights = attention(Q, K, V, mask)
print(weights.round(2).tolist())
# -> [[1.0, 0.0, 0.0], [0.67, 0.33, 0.0], [0.86, 0.05, 0.09]]
```

"phone" now sees only itself. This has a very useful side effect: the result for an early token never changes when more tokens arrive. Remember this for the KV cache.

### Many heads

One attention can only look for one kind of relation at a time. So each layer runs several in parallel, called **heads**, each with its own learned Q, K and V. One may connect pronouns to nouns, another an opening bracket to its closing one. The results are joined together.

Nobody assigns these jobs. They appear during training, and many heads don't have a clear meaning for people.

### Position: attention doesn't know the order

The formula compares every token with every token. Nothing in it says who came first. Without help, "the dog bit the man" and "the man bit the dog" would hold the same information.

So the model needs position information. Most current open models use **RoPE** (rotary position embedding). The idea: turn each query and key vector by an angle that depends on its position, like the hand of a clock. When two vectors are compared, only the **difference** of the angles matters. So the score knows how far apart two tokens are.

```python
import numpy as np

def rotate(vector, position, step=0.3):
    a = position * step
    turn = np.array([[np.cos(a), -np.sin(a)], [np.sin(a), np.cos(a)]])
    return turn @ vector

q, k = np.array([1.0, 0.0]), np.array([1.0, 0.0])
for q_pos, k_pos in [(5, 3), (105, 103), (9, 3)]:
    score = rotate(q, q_pos) @ rotate(k, k_pos)
    print(q_pos, k_pos, round(float(score), 3))
```

```text
5 3 0.825
105 103 0.825
9 3 -0.227
```

A distance of 2 gives the same score at the start and deep in the text. A real model uses many pairs of numbers with different turning speeds, so it can tell short and long distances apart.

### Feed-forward layers, residuals and normalisation

After attention, each token goes through a small network **alone**, with no contact to the others. This is the **feed-forward** layer. A simple way to remember the two parts: attention **collects** information from other tokens, feed-forward **works** on it. A large share of the parameters sits here.

Two more parts make deep stacks possible:

- **Residual connection**: each step adds its result to its input and doesn't replace it. Like comments added to a document, the original stays available. It also lets the training signal reach the early layers.
- **Normalisation**: keeps the numbers in a healthy range, so that they don't explode or vanish over dozens of layers.

After the last layer, the vector of the **last** token is compared with every entry in the vocabulary. That gives the scores for the next token.

### Mixture of experts

A bigger feed-forward layer knows more, but costs more for every token. **Mixture of experts** (MoE) avoids this. The layer holds many feed-forward networks, the "experts", and a small **router** sends each token to only a few of them.

The names of open models show both sizes. `gpt-oss-120b` has about 117 billion parameters, but only about 5 billion are active for one token.

- **Active** parameters decide the speed.
- **Total** parameters decide the memory, because all experts must be loaded.

Don't imagine a doctor, a lawyer and a programmer inside. Experts specialise in ways that are mostly not readable for people. They are also not agents that talk to each other.

### The KV cache: why the first token is slow

Generation adds one token at a time. A simple program would calculate the whole text again for every new token. But thanks to the causal mask, the keys and values of old tokens never change. So the server stores them. This store is the **KV cache**.

```mermaid
flowchart LR
  A["Prompt"] --> B["Prefill: all tokens together"]
  B --> C["KV cache"]
  C --> D["Decode: one new token"]
  D -->|adds its key and value| C
```

This gives two phases with different behaviour:

| Phase | Work | What limits it | What you notice |
| --- | --- | --- | --- |
| Prefill | Reads the whole prompt in parallel | Computing power | Time to first token |
| Decode | One token per step, uses the cache | Memory speed | Tokens per second |

The cache costs memory on the GPU, and it grows with every token and every user:

```text
bytes per token = 2 x layers x key-value heads x head size x bytes per number
```

The 2 stands for key and value. For the older open model Llama 2 7B this gives 2 x 32 x 32 x 128 x 2 = 512 KB per token, so about 2 GB for one conversation of 4,096 tokens. That is why long contexts are expensive for the provider, and why many newer models share keys and values between several heads (**grouped-query attention**).

> [!NOTE]
> **Coming from mobile or backend:** the KV cache is like memoisation with a strict key. It works only if everything **before** the point is byte for byte the same. Provider **prompt caching** builds on this idea: it keeps the calculated state of a prompt start between requests. One changed character at the top makes everything after it a miss.

### Encoder and decoder models

| Type | Sees | Good for |
| --- | --- | --- |
| Decoder only | Earlier tokens | Writing text: chat models |
| Encoder only | The whole text, both directions | Understanding: many embedding and classification models |
| Encoder plus decoder | Encoder reads, decoder writes | Classic translation, speech to text |

Nearly all chat models are decoder only. When you use a small model for embeddings or reranking, it may well be an encoder such as those of the BERT family. It has no causal mask, because it doesn't need to predict what comes next.

## Code examples

### A complete small block

With `attention` from above, a full block needs a few lines more. The weights are random here, so the output has no meaning. The **shapes** are what you should follow.

```python
class Block:
    def __init__(self, dim, heads, rng):
        self.heads, self.size = heads, dim // heads
        make = lambda a, b: rng.normal(size=(a, b)) / np.sqrt(a)
        self.q, self.k, self.v = (make(dim, dim) for _ in range(3))
        self.out = make(dim, dim)
        self.up, self.down = make(dim, 4 * dim), make(4 * dim, dim)

    def __call__(self, x):
        n = len(x)
        mask = np.tril(np.ones((n, n), dtype=bool))
        x = x + self.multi_head(norm(x), mask)          # residual 1
        hidden = np.maximum(0, norm(x) @ self.up)       # keep the positive
        return x + hidden @ self.down                   # residual 2

    def multi_head(self, x, mask):
        q, k, v = x @ self.q, x @ self.k, x @ self.v
        parts = []
        for h in range(self.heads):
            cut = slice(h * self.size, (h + 1) * self.size)
            parts.append(attention(q[:, cut], k[:, cut], v[:, cut], mask)[0])
        return np.concatenate(parts, axis=-1) @ self.out

def norm(x):
    spread = x.std(axis=-1, keepdims=True) + 1e-6
    return (x - x.mean(axis=-1, keepdims=True)) / spread
```

Stack three of them:

```python
rng = np.random.default_rng(0)
x = rng.normal(size=(5, 16))                  # 5 tokens, 16 numbers each
layers = [Block(dim=16, heads=4, rng=rng) for _ in range(3)]

def run(x):
    for layer in layers:
        x = layer(x)
    return x

print(run(x).shape)                           # -> (5, 16)
print(np.allclose(run(x)[:3], run(x[:3])))    # -> True
```

The input and output have the same shape, so blocks can be stacked. The second check proves the point about the mask: the first three tokens give the same result, whether two more tokens follow or not.

### A KV cache that proves itself

This class keeps the keys and values. Each step sends in only **one** new token.

```python
class CachedAttention:
    def __init__(self, dim, rng):
        self.wq, self.wk, self.wv = (rng.normal(size=(dim, dim))
                                     for _ in range(3))
        self.keys = np.empty((0, dim))
        self.values = np.empty((0, dim))

    def step(self, token):
        self.keys = np.vstack([self.keys, token @ self.wk])
        self.values = np.vstack([self.values, token @ self.wv])
        out, _ = attention(token @ self.wq, self.keys, self.values)
        return out

rng = np.random.default_rng(1)
x = rng.normal(size=(6, 8))
layer = CachedAttention(8, rng)
one_by_one = np.vstack([layer.step(x[i:i + 1]) for i in range(6)])

mask = np.tril(np.ones((6, 6), dtype=bool))
full, _ = attention(x @ layer.wq, x @ layer.wk, x @ layer.wv, mask)
print(np.allclose(one_by_one, full))   # -> True
```

Same result, much less work. The next sum shows how much. It counts how many tokens must go through the layers for a prompt of 1,000 tokens and an answer of 500:

```python
prompt, answer = 1_000, 500
without_cache = sum(prompt + i for i in range(answer))
with_cache = prompt + answer - 1
print(without_cache, with_cache)            # -> 624750 1499
print(round(without_cache / with_cache))    # -> 417
```

## Pitfalls and interview traps

> [!TRAP]
> **"Attention means the model understands what is important."** It is a weighted mix, learned from data. High attention weights are not a reliable explanation of why the model gave an answer.

> [!TRAP]
> **"The KV cache remembers old conversations."** It belongs to the calculation of one text. It is not knowledge and not user memory. Prompt caching keeps it a bit longer for an identical start, nothing more.

> [!TRAP]
> **"The model learns from my prompt."** The weights don't change when you use the model. The prompt only changes the vectors in this one calculation. When the call ends, they are gone.

> [!TRAP]
> **"An MoE model with 5 billion active parameters runs on a small GPU."** The active number tells you the speed. All experts must still fit into memory.

> [!TRAP]
> **Putting the date and time at the top of the prompt.** Every request then has a different start, and no cached state can be reused. Put changing parts at the end.

## Interview questions

### Q1. Explain a transformer to a developer who has never seen one.

It is a network that turns a list of tokens into a prediction for the next one. Each token becomes a vector. Then the vectors go through many identical layers. In each layer two things happen. In attention, each token looks at the earlier tokens and collects what is relevant for it. In the feed-forward part, each token is processed alone.

After dozens of layers, the vector of the last token contains what the model needs, and it is compared with the whole vocabulary to get a score per possible next token.

The big advantage over older designs, which read text word by word, is that all tokens of a prompt can be processed in parallel. That fits GPUs very well and made training on huge amounts of text practical.

### Q2. What are queries, keys and values?

They are three vectors that each token produces from its own vector, using three learned matrices. The query says what this token is looking for. The key says what a token offers. The value is the information it passes on.

To update a token, I compare its query with all keys, turn the scores into weights with softmax, and take the weighted sum of the values. I like the library picture: my question, the labels on the books, and the content.

Why separate key and value? Because being found and being useful are different jobs. A token may be found because it is a noun, but what it passes on is which noun it is and what happened to it.

### Q3. Why do we divide by the square root of the dimension?

To keep the scores in a good range. A dot product adds up many terms, so with longer vectors the typical size of the score grows with the square root of the length. Large scores make softmax extreme: one token gets nearly everything and the others almost zero.

In that situation the gradients, the signals that tell the weights how to change, become tiny, and learning slows down or stops. Dividing by the square root brings the spread back to about one, whatever the vector length. It is a small detail, but it is a good test of whether somebody understands the formula or only learned it by heart.

### Q4. What is multi-head attention for?

One attention calculation produces one set of weights per token, so it can focus on one kind of relation. With several heads in parallel, each with its own smaller projections, a layer can follow different relations at once: the subject of a verb, the matching bracket, the earlier mention of a name.

The total cost is about the same as one big head, because the vector is divided among the heads. The outputs are joined and mixed by one more matrix.

In serving, heads also matter for memory, since each head has its own keys and values in the cache. That is why many modern models let a group of query heads share one key-value head. It cuts the cache size with little loss of quality.

### Q5. What is the causal mask and why is it needed?

It stops a token from seeing later tokens. Technically, the scores for later positions are set to minus infinity before softmax, so their weight is zero.

In training it is needed because the model predicts every next token in a text at the same time. Without the mask it could simply read the answer. At generation time there is no future yet, but the mask has a second benefit: the result for a token depends only on what comes before it. So it never has to be calculated again when the text grows. That property makes the KV cache and prompt caching possible.

Models that only need to understand a finished text, such as many embedding models, don't use this mask and look in both directions.

### Q6. How does a transformer know the order of the words?

Not from attention itself. Attention compares pairs and has no idea of position, so without extra information a sentence would be like a bag of words. The original design added a position vector to each embedding. Most current open models use RoPE, which rotates queries and keys by an angle that grows with the position.

The nice property is that the comparison then depends on the distance between two tokens, not on their absolute place. That is also why context windows can be extended after training, by changing the rotation speeds and training a little more. Accepting a longer text doesn't prove good use of it, though. So I'd test a long-context claim on my own data.

### Q7. What is the KV cache, and what does it explain about latency?

It stores the keys and values of all tokens processed so far. When a new token is generated, only its own query, key and value are calculated, and it attends to the stored ones. Without it, each step would process the whole text again.

It explains the two phases users feel. In prefill, the whole prompt is processed and the cache is filled. That is the wait before the first token, and it grows with the prompt. In decode, each token is one small step, so the speed is fairly constant, but it reads the whole cache from memory each time.

It also explains cost. The cache takes GPU memory for each active user, so long contexts reduce how many users one server can handle.

### Q8. What is wrong with this prompt layout, if the goal is a fast and cheap assistant?

```text
Current time: 2026-12-23 14:05:31
User: Amina, session 8f3a
[6,000 tokens of rules and price list, the same for everyone]
[question]
```

The changing part is at the top. Prompt caching reuses the calculated keys and values only for an identical start of the text. Here the first line changes every second, so the 6,000 tokens of rules are calculated and billed at the full rate on every request.

I'd turn it around: rules and price list first, then the user data, then the time and the question at the end. If minutes are enough, I'd drop the seconds. Then all users share the cached beginning, which lowers the cost and the time to the first token. I'd confirm it with the cached-token count in the usage data, not just hope that it works.

### Q9. What is mixture of experts, and what trade-off does it make?

The feed-forward part of a layer is replaced by many such networks, and a small router picks a few of them for each token. So the model can hold a lot of knowledge in total, while each token only costs the work of the chosen ones.

The trade-off is memory against speed. All experts must be loaded, so the memory need follows the total size. The speed follows the active size. That is great for a provider with many GPUs and much traffic, and less attractive for one small server. It is also harder to train, because the router must not send everything to the same experts.

As an API user I don't see any of this. It becomes relevant when I choose an open model to host.

### Q10. Why does doubling the prompt length more than double some costs?

In full attention every token is compared with every earlier token. So the number of comparisons grows with the square of the length: twice the text, about four times the attention work in prefill. The feed-forward part grows only linearly, and implementations are very optimised, so in practice the time grows somewhere between the two.

With the KV cache, generating one more token is linear in the length, because one new token looks at all stored ones. The memory of the cache is linear as well.

For my design this means: long context is technically possible but not free. Some providers show it openly with a higher price above a certain prompt length. So I treat context as a budget and send the relevant part.

### Q11. Do you need to know this to build products with APIs?

Not to write the first version. A good engineer can ship a useful assistant with only the API. But a few parts of this knowledge pay off quickly. Prefill and decode tell me where to look when it is slow. The cache explains why the stable part of the prompt goes first. Attention explains why irrelevant text can disturb. And frozen weights explain why the model doesn't learn from users by itself.

I wouldn't pretend to be a researcher. I can explain the parts and build a small version in numpy, and I know where my knowledge ends: training at scale and GPU kernels are other jobs. Saying that clearly makes the rest of the answer more believable.

> [!SENIOR]
> Always connect theory to a decision. "Decode reads the cache from memory, so I shorten the output first" is a much stronger sentence than the attention formula alone.

### Q12. Your team hosts an open model. With short chats it serves 40 users at once, with long documents only 4. Explain and propose.

The likely limit is the memory for the KV cache. The weights take a fixed part of the GPU, and the rest is shared by the caches of all active conversations. A document with ten times more tokens needs ten times more cache, so ten times fewer users fit.

First I'd confirm it in the metrics of the server: cache usage, waiting requests, requests that were pushed out. Then I'd look at the input. Do we need the whole document, or could we search for the relevant parts? That is often the largest gain, and it needs no hardware.

On the server side I'd look at sharing the cache for identical prompt starts, and at a limit on the context length. Long jobs get their own queue, so they don't block the chats. A model with fewer key-value heads would also help. A second GPU is the last step, after we know the cost per request.

## Problem solving

### Problem 1: Find the leak

A colleague wrote this mask for a text generator. In training the error is nearly zero after a short time, but the generated text is nonsense. Find the fault, prove it in code and fix it.

```python
mask = np.triu(np.ones((n, n), dtype=bool))
```

#### Solution

`np.triu` keeps the **upper** triangle, so each token sees itself and the **later** tokens. In training the model can read the answer, which explains the tiny error. When it generates, there are no later tokens, so it has learned nothing useful.

```python
n = 4
wrong = np.triu(np.ones((n, n), dtype=bool))
right = np.tril(np.ones((n, n), dtype=bool))

def leaks(mask):
    """Does changing the last token change the result of the first one?"""
    a = np.random.default_rng(5).normal(size=(n, 8))
    b = a.copy()
    b[-1] += 1.0
    first = lambda x: attention(x, x, x, mask)[0][0]
    return not np.allclose(first(a), first(b))

print(leaks(wrong), leaks(right))   # -> True False
```

The test is worth more than the fix. "A change in the future must not change the past" is a property you can check in any implementation. And the general lesson fits all machine learning: a result that is too good, too early, usually means that the answer leaked into the input.

### Problem 2: Can one GPU serve this?

You want to host a model whose weights need 14 GB on a GPU with 24 GB. Keep 2 GB free for other needs. The model has 32 layers, 8 key-value heads and a head size of 128, with 2 bytes per number. How many conversations with 8,000 tokens each fit at the same time?

#### Solution

```python
GB = 1024**3
per_token = 2 * 32 * 8 * 128 * 2
per_chat = per_token * 8_000
free = (24 - 14 - 2) * GB
print(per_token // 1024, "KB per token")          # -> 128 KB per token
print(round(per_chat / GB, 2), "GB per chat")     # -> 0.98 GB per chat
print(free // per_chat, "chats")                  # -> 8 chats
```

About 8 at the same moment. That doesn't mean 8 users: people read and type between messages, so a server with 8 places can handle more users if waiting requests queue for a moment.

If the average is 2,000 tokens instead of 8,000, four times as many chats fit. So measure the real length of your conversations before you buy hardware.

## Recap

- A transformer turns tokens into vectors and passes them through many equal layers.
- Attention lets each token collect information from others: query against keys, softmax, weighted mix of values.
- The causal mask hides the future. So results for old tokens never change, and they can be cached.
- Several heads follow several relations. RoPE gives attention a sense of distance.
- Feed-forward layers process each token alone. Residuals and normalisation make deep stacks trainable.
- Mixture of experts: active size decides speed, total size decides memory.
- Prefill reads the prompt in parallel and decides the time to the first token. Decode writes one token at a time.
- The KV cache saves work but costs memory per token and per user. Keep the start of the prompt stable to reuse it.
- Your prompt never changes the weights.
