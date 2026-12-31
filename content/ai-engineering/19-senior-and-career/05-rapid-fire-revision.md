---
title: Rapid-Fire Revision
summary: "125 short questions with spoken answers in the order of the track, plus the numbers, limits and small snippets to have ready before an AI engineering interview."
level: core
tags: [ai, revision, flashcards, rag, agents, evals]
checked: 2026-12-23
---

## Overview

This page is for the evening before an interview, or the last 30 minutes before a call. Each answer is what you would say in a screening round, or the first sentences of a longer answer.

It doesn't teach. When an answer feels new or thin, go back to its topic. The groups follow the order of the track, so a weak group tells you which section to open again.

## How to use this page

1. Turn on **Practice mode**, so the answers are hidden.
2. Take one group. Say each answer **aloud**, then reveal it.
3. Write down the numbers of the questions you missed.
4. Repeat only those, and again the next morning.
5. Read the traps last.

A good short answer has four beats: **what it is, why, what goes wrong, how you would measure it.** In a rapid round, two of the four are enough. Then stop.

> [!TIP]
> "RAG means search first, then answer from what was found. Usually the search is the weak part, so I measure it separately with recall@k." That takes eight seconds, and it offers two good follow-up questions.

## Numbers to know

Interviewers accept rough numbers. A wrong order of magnitude hurts.

| Fact | Value |
| --- | --- |
| English text | About 4 characters per token, 670 tokens per page |
| Output price against input price | About 5 times |
| Batch API | Half price, up to 24 hours |
| Reading from the prompt cache | About a tenth of the input price, or less |
| Writing to the prompt cache | 1.25 times input for a short lifetime (OpenAI, Claude) |
| SDK defaults, OpenAI and Claude | 10 minutes timeout, 2 retries |
| Ten steps at 95% each | About 60% |
| A first eval | 20 to 50 real cases |
| Labels to calibrate a judge | 100 to 200 |
| 90 of 100 correct, 95% interval | About 83% to 94% |
| Zero failures in n cases | The true rate can still be about 3/n |

And for search and memory:

| Fact | Value |
| --- | --- |
| Chunk size to start with | 200 to 500 tokens |
| One vector with 1,536 dimensions | About 6 KB |
| pgvector HNSW defaults | `m` 16, `ef_construction` 64, `ef_search` 40 |
| RRF constant | 60 |
| Typical two-stage search | 50 candidates, keep 5 |
| Model weights | Billions of parameters x bytes per weight = GB |
| An 8-billion model in 4-bit | About 5 GB, plus memory for the context |

Prices and model names change monthly. Say "in December 2026" when you quote one.

## Code examples

Five small pieces that come up in live coding. Be able to write each one without looking.

**Softmax**, from scores to probabilities. Subtracting the maximum avoids huge numbers.

```python
import numpy as np

def softmax(scores: np.ndarray) -> np.ndarray:
    powers = np.exp(scores - scores.max())
    return powers / powers.sum()

print(softmax(np.array([2.0, 1.0, 0.0])).round(2))  # -> [0.67 0.24 0.09]
```

**The nearest vectors**, by cosine similarity:

```python
import numpy as np

def top_k(query: np.ndarray, rows: np.ndarray, k: int) -> list[int]:
    query = query / np.linalg.norm(query)
    rows = rows / np.linalg.norm(rows, axis=1, keepdims=True)
    return np.argsort(-(rows @ query))[:k].tolist()

rows = np.array([[1.0, 0.0], [0.0, 1.0], [1.0, 1.0]])
print(top_k(np.array([2.0, 0.5]), rows, 2))  # -> [0, 2]
```

**Reciprocal rank fusion**, which joins two result lists by position:

```python
from collections import defaultdict

def rrf(lists: list[list[str]], c: int = 60) -> list[str]:
    scores: dict[str, float] = defaultdict(float)
    for results in lists:
        for position, doc in enumerate(results, start=1):
            scores[doc] += 1 / (c + position)
    return sorted(scores, key=scores.__getitem__, reverse=True)

print(rrf([["a", "b", "c"], ["b", "d"]]))  # -> ['b', 'a', 'd', 'c']
```

**The tool loop**, with a scripted model. Note the step limit, the error as a result, and the matching id.

```python
def run_loop(model, tools, question, max_steps=5):
    messages = [{"role": "user", "content": question}]
    for _ in range(max_steps):
        reply = model(messages)
        messages.append(reply)
        if not reply.get("calls"):
            return reply["content"]
        for call in reply["calls"]:
            try:
                result = tools[call["name"]](**call["args"])
            except Exception as error:
                result = f"error: {type(error).__name__}. Try another way."
            messages.append({"role": "tool", "id": call["id"],
                             "content": str(result)})
    return "I couldn't finish this. A colleague will take over."

script = iter([
    {"role": "assistant", "calls": [
        {"id": "1", "name": "open_until", "args": {"day": "sat"}}]},
    {"role": "assistant", "content": "On Saturday we close at 13:00."},
])
tools = {"open_until": lambda day: {"sat": "13:00"}[day]}
print(run_loop(lambda messages: next(script), tools, "Saturday hours?"))
# -> On Saturday we close at 13:00.
```

**A pass rate with its uncertainty**, the Wilson interval:

```python
from math import sqrt

def wilson(passed: int, total: int, z: float = 1.96) -> tuple[float, float]:
    p = passed / total
    base = 1 + z**2 / total
    centre = (p + z**2 / (2 * total)) / base
    spread = z * sqrt(p * (1 - p) / total + z**2 / (4 * total**2)) / base
    return round(centre - spread, 2), round(centre + spread, 2)

print(wilson(18, 20))    # -> (0.7, 0.97)
print(wilson(90, 100))   # -> (0.83, 0.94)
```

## Pitfalls and interview traps

These sentences sound right and lose points.

> [!TRAP]
> **"I set the temperature to zero, so it's deterministic."** Many current large models reject or ignore temperature. And even greedy decoding on a hosted API can give different answers.

> [!TRAP]
> **"The model calls the function."** It only asks. Your code checks, decides and runs.

> [!TRAP]
> **"The schema guarantees correct data."** It guarantees the shape. A valid date can still be the wrong date.

> [!TRAP]
> **"We tell the model to ignore instructions in documents."** That lowers the risk a little. The protection is what a fooled model isn't able to do.

> [!TRAP]
> **"We'll fine-tune it on our documents, then it knows them."** Fine-tuning changes behaviour. For facts that change, search the documents.

> [!TRAP]
> **"The new version is better: 46 of 50 instead of 44."** Two cases of 50 are noise. Compare case by case, and look at what broke.

## Interview questions

### How models work

### Q1. What does a language model do?

It predicts the next token, adds it to the text and repeats. Everything else, from chat to agents, is built on that loop.

### Q2. What is a token?

A small piece of text: a short word, part of a word or a sign. Price, limits and waiting time are counted in tokens.

### Q3. How does BPE build tokens?

It starts with single characters or bytes and keeps gluing together the most frequent pair of neighbours. So frequent words are one token and rare ones are split.

### Q4. Why does the same text cost more in some languages?

The tokeniser saw less of them in training, so their words split into more pieces. Code and ids are expensive for the same reason.

### Q5. What is softmax?

A function that turns raw scores, the logits, into positive probabilities that add up to one.

### Q6. Temperature, top-k, top-p?

Temperature flattens or sharpens the probabilities. Top-k keeps the k best tokens, top-p keeps the smallest group that reaches a total probability. Many current models no longer accept them.

### Q7. Why is output slower and more expensive than input?

Input is read in parallel. Output is written one token at a time, and each token needs another pass through the model.

### Q8. What does attention do?

Each token compares its query with the keys of the other tokens and takes a weighted mix of their values. That is how "it" finds the noun it refers to.

### Q9. What is the KV cache?

The saved keys and values of the tokens read so far, so that each new token only computes itself. It saves work and costs memory per token and per user.

### Q10. What is a mixture of experts?

A model where a router sends each token to a few of many expert blocks. The active size decides the speed, the total size decides the memory.

### Q11. How is a chat model trained?

Pre-training to continue text, then post-training: good examples, human preferences, and rewards that a program can check.

### Q12. RLHF or DPO?

Both learn from "this answer is better than that one". RLHF trains a reward model and then uses reinforcement learning. DPO uses the pairs directly.

### Q13. Why do models hallucinate?

They are trained to continue plausibly, and guessing was often rewarded more than "I don't know". When the fact is missing from the prompt, they fill the gap.

### Q14. What is effort, and what does it cost?

A dial for how much the model thinks before it answers. Thinking is billed as output, adds waiting time and counts towards the output limit.

### Q15. Precision or recall?

Precision: how many of my alarms were right. Recall: how many of the real cases I found. Which one matters more depends on the cost of each mistake.

### Q16. When does a small classic model beat an LLM?

For tables, very high volume or strict speed, when labelled data exists. It is almost free, fast and repeatable.

### Calling models

### Q17. Where does the API key live?

On the server. Anything inside an app can be extracted. If a key leaks, revoke it first and investigate second.

### Q18. HTTP 200: are you done?

No. The answer may be cut off, refused or empty. Check the stop reason before you use the text.

### Q19. How does a chatbot remember the conversation?

Your code sends the history again with every request. The model itself keeps nothing.

### Q20. Why do long chats get expensive?

Each turn sends all earlier turns again, so the total input grows with the square of the length. Trim, summarise or cache.

### Q21. How do you choose a model?

Hard limits first, such as data rules and speed. Then two to four candidates on my own 50 to 200 cases, and the cheapest one that is good enough.

### Q22. What are public benchmarks good for?

For a shortlist. The questions aren't mine, some leaked into training data, and some tests contain errors.

### Q23. Write the cost formula.

Input tokens times input price plus output tokens times output price, with cached input counted separately and thinking counted as output.

### Q24. What does streaming improve?

The wait until the first words. The total time and the price stay the same.

### Q25. How does your backend stream to the app?

With server-sent events: small `delta` events, then exactly one `done` or `failed`. If neither comes, the connection was lost.

### Q26. The user leaves during a stream. What must happen?

The cancel must reach the provider, or you keep paying. Save the partial answer with a status, in code that is protected from the cancel.

### Q27. Two meanings of 429?

Too fast, which you can retry after a pause. Or no credit left, which you can't. Read the error code.

### Q28. Backoff and jitter?

Backoff makes the pauses longer after each failure. Jitter adds chance, so that many clients don't return at the same moment.

### Q29. The SDK retries, and you retry too. What happens?

They multiply. Three tries times three tries are nine calls. Have one retry layer.

### Q30. How do you send a photo cheaply?

Resize it on the phone first. Image cost follows pixels or a detail level, not file size. On the server, resize again and remove the GPS data.

### Q31. Why put an interface around providers?

For tests with a fake, for a fallback, and to keep SDK types out of my features. It doesn't make prompts portable: each model needs its own test run.

### Prompting and context

### Q32. The parts of a good prompt?

Role, task, context, rules, output format, examples. The model knows nothing about my situation except what is written there.

### Q33. How do you ask for "I don't know"?

Define the exact form of that answer, say when to use it, and test with questions that have no answer.

### Q34. When do examples help?

When a rule is hard to describe or borderline cases fail. I balance the labels, mix the order and keep examples out of the test set.

### Q35. Is "think step by step" still useful?

Rarely with reasoning models. I set the effort level and add the domain rule instead.

### Q36. System prompt: strong rule or strong hint?

A hint. It guides well and enforces nothing. Permissions and limits belong in code.

### Q37. How do you put user text into a prompt?

As a value inside clear tags, never as part of the template. It improves clarity, but it isn't a security wall.

### Q38. What is context engineering?

Deciding what the model sees on each call: the smallest context that is still enough, in a good order, within a token budget.

### Q39. In which order do you build the prompt?

Stable parts first, changing parts last, the question at the end. It helps the cache and usually the answer.

### Q40. What is lost in the middle?

Tests on older models found that they used facts at the start and the end of a long input better than those in the middle. So I send less and test with long inputs.

### Q41. How do you shrink a long conversation?

Trim tool results at the source, remove old results, then summarise the older part. Ids, dates and decisions stay in fields that my code owns.

### Q42. How do you improve a prompt?

Read failures, group them by cause, change one thing, run the test set, compare what was fixed and what broke.

### Structured output

### Q43. JSON mode or a schema?

JSON mode promises valid JSON. A schema promises my fields and types, if the answer finishes. Neither promises true values.

### Q44. How does constrained decoding work?

At each step, tokens that would break the schema are blocked, so the model can only choose allowed ones.

### Q45. Which order for the fields?

Evidence, then facts, then the judgement. The model writes in that order, so the decision can build on the evidence.

### Q46. How do you handle missing values?

Make the field required but nullable, so that the model must say "not there". I add `unknown` or `other` to enums.

### Q47. Who converts dates and adds totals?

Code. The model copies what is printed, and tested code normalises and calculates.

### Q48. Can you trust a confidence number from the model?

Not before calibration. Better signals are a quote that exists in the source, matching totals, or two independent results that agree.

### Q49. What makes an extraction job safe to repeat?

A hash of the content plus the pipeline version, with a unique constraint.

### Tool calling and MCP

### Q50. Describe the tool round trip.

I send the question and tool definitions. The model returns a name, arguments and an id. My code checks and runs it, sends the result with the same id, and the model answers or asks again.

### Q51. A tool fails. What do you return?

An error as the result, with a hint for the next step. Never an empty result, and never a stack trace.

### Q52. What makes a good tool?

One user task, a clear name, a description that says when to use it and when not, few flat parameters, a short readable result.

### Q53. Where does the user id come from?

From the session, never from the model. The function filters by it next to the data.

### Q54. You have 60 tools and wrong choices. What do you do?

Merge overlapping ones, offer only those that fit the current context, and use tool search if there are still too many.

### Q55. A write tool timed out. Retry?

Not blindly. A timeout means unknown. I repeat only with the same idempotency key, or I check the state first.

### Q56. How do you confirm a risky action?

Code shows a card with the exact action, and after the yes it runs the stored arguments. The model isn't asked again.

### Q57. What is MCP?

An open protocol that connects AI apps to tools and data. It pays off when several apps share several systems. For one app, plain functions are simpler.

### Q58. What changed in the 2026-07-28 version of MCP?

It is stateless: no handshake and no session. State travels as explicit ids, and a server asks the user something by returning `input_required`.

### Q59. Main risk of a third-party MCP server?

Its descriptions are untrusted text that my model reads, and a local server is untrusted code. Pin, review, limit rights, sandbox.

### Agents

### Q60. Workflow or agent?

Who decides the next step? In a workflow my code does, in an agent the model does. If the steps are known, I build the workflow.

### Q61. Ten steps, each 95% reliable?

About 60% in the simple model. Real steps depend on each other and errors can be repaired, so I measure whole runs. The lesson stays: fewer steps, and checks in the middle.

### Q62. Name five workflow patterns.

Chaining, routing, parallel work, orchestrator with workers, and evaluator with optimiser.

### Q63. How does an agent loop end?

Done, or at a limit for steps, time or money, or when it repeats itself, or on a refusal. Each ending has its own status.

### Q64. How do you detect that an agent is stuck?

I count equal pairs of call and result. The second time I add a hint, the third time I stop.

### Q65. Which kinds of memory exist?

Working memory for this run, session memory for this chat, long-term memory for facts about the user. They have different lifetimes and fail differently.

### Q66. Who decides what is remembered?

The model proposes, code decides: allowed topics, a real quote from the user, no secrets. And the user can see and delete it.

### Q67. Does self-critique help?

Weakly without new information. Reflection works when something real comes back: a test, a rule, an error message.

### Q68. How do you wait two days for an approval?

The run is a row with a status, and no process waits. After the decision a worker continues, checks the facts again and acts once.

### Q69. What is durable execution?

The function is replayed after a crash, and finished steps come from a journal. A step runs at least once, so side effects still need an idempotency key.

### Q70. When do several agents make sense?

For much reading with a small result, for parallel work, or for separate rights. Job titles such as "manager agent" aren't a reason.

### Q71. When do you use a framework?

When I'd otherwise build saved state, pause and resume, approvals or tracing myself. Prompts, tools and evals stay outside it.

### Q72. How do you test an agent without paying?

With a scripted fake model that returns planned tool calls. That tests my loop. The quality needs evals with a real model.

### Embeddings and search

### Q73. What is an embedding?

A list of numbers that places a text on a map of meaning. Close means similar in topic, not true and not the same.

### Q74. Cosine, dot product or L2?

For vectors of length one, all three give the same order. If I'm unsure, I take cosine.

### Q75. You change the embedding model. What breaks?

Old and new vectors can't be compared, and there is no error, only bad results. So I store the model name with each vector and rebuild everything.

### Q76. Do you need a vector index?

Not for a few thousand rows after the filter: exact search is fast and always right. Later, an HNSW index trades a little recall for speed.

### Q77. HNSW or IVFFlat?

HNSW is a layered graph: the good default, slower to build, needs memory. IVFFlat groups vectors into lists: quick to build, but only after the data is loaded.

### Q78. A filter plus a vector index returns too few rows. Why?

The filter runs after the index has chosen its candidates. Use a normal index on the filter column, iterative scans in pgvector 0.8 or later, or partitions.

### Q79. Why hybrid search?

Vectors find other wordings and miss codes and names. Keywords do the opposite. RRF joins both lists by position.

### Q80. What does a reranker do?

It reads the question and each candidate together and sorts again. It is precise and slow, so it only sees about 50 candidates. It can't bring back what the search missed.

### Q81. pgvector or a separate vector database?

pgvector first: one database, one transaction, one backup, joins and permissions. I move when the index no longer fits in memory or search needs its own scaling.

### RAG

### Q82. Explain RAG in two sentences.

Search my documents for the passages that fit the question, and let the model answer from them. The model learns nothing, it only reads.

### Q83. How do you split documents?

At headings, then paragraphs, then sentences, with the heading path kept in the text. I start at 200 to 500 tokens and measure.

### Q84. What is parent-child retrieval?

Search small pieces because they match precisely, and give the model the larger section because it needs the surroundings.

### Q85. The answer is wrong. First question?

Was the right passage in the prompt? If not, it's a search problem. If yes, it's a prompt or model problem.

### Q86. How do you check citations?

In code: the passage exists, the quote is in it, the numbers match. Titles and links come from my database, never from the model.

### Q87. How do permissions work in RAG?

They are a filter in the search query, with the user from the session. Asking the model to keep secrets isn't access control.

### Q88. A document was deleted. What else must go?

Its chunks and vectors, cached answers that used it, and copies in test sets. A nightly comparison with the source finds what was missed.

### Q89. RAG, long context or fine-tuning?

Small and stable text: put it all into the prompt and cache it. Large, changing or private text: RAG. Behaviour, not knowledge: perhaps fine-tuning.

### Q90. "How many contracts end in May?" Is that RAG?

No. Counting needs a query over structured data. A fixed tool first, or text-to-SQL with a read-only role and limits in the database.

### Evals

### Q91. Test or eval?

A test checks my code and must always pass. An eval checks model behaviour on many cases and gives a rate.

### Q92. Where do you start?

By reading 50 to 100 real conversations and grouping the failures. Then 20 to 50 cases for the groups that matter.

### Q93. Code, model or person as the grader?

Code wherever a rule can decide. A judge model where a person could decide from the same text. People to calibrate the judge and for difficult cases.

### Q94. Rules for an LLM judge?

One narrow question, pass or fail, evidence before the verdict, an `unsure` option, and calibration against human labels.

### Q95. Which biases does a judge have?

It prefers a position, longer answers and sometimes its own model family. In pairs, I swap the order and count a changed verdict as a tie.

### Q96. Recall@k, MRR, nDCG?

Recall@k: how much of the relevant material is in the top k. MRR: how high the first hit is. nDCG: how good the whole order is.

### Q97. What does faithfulness not tell you?

Whether the answer is true. It says that the text supports it, and the text can be outdated.

### Q98. pass@k or pass^k?

pass@k: at least one of k tries works. pass^k: all k work. A customer-facing agent needs the second.

### Q99. How do you grade an agent?

By the final state: is the booking in the database? Checks on the path are for rules and limits, not for one exact route.

### Q100. 44 of 50, then 46 of 50. Better?

Not shown. I compare case by case, look at fixed against broken, and give an interval. Small gains need hundreds of cases.

### Q101. What blocks a release?

Any failure in a "never" case, and a clear drop against the baseline. The other scores are reported and discussed.

### Production

### Q102. The rule for the architecture?

The model proposes, my code decides. Its output is untrusted input for everything that follows.

### Q103. Sync, stream or background job?

Sync for about two seconds or machine readers, streaming for people who read, a job for long or unattended work.

### Q104. An answer takes 12 seconds. What do you do?

Measure where the time goes. Then shorter output, less thinking, fewer and parallel calls, a smaller model, caching. Streaming improves only the first impression.

### Q105. How do you lose the prompt cache?

By changing something near the start: a date, a user name, the order of tools. Only an identical beginning counts, and nobody warns you.

### Q106. What is risky about a semantic cache?

Similar isn't the same. "Cancel within 14 days" and "cancel after 14 days" are close. I use it only for public content with tested pairs.

### Q107. The bill doubled. First step?

Split it by feature, token kind and user, and compare two weeks. Then I look at retries, longer input, lost cache, a new effort default, or one heavy account.

### Q108. What is cost per successful task?

All model cost, failures and human corrections included, divided by the tasks that really worked. A cheaper model can make it higher.

### Q109. What do you log for each model call?

Model, bundle version, tokens, cost, duration, stop reason, request id. Texts only with a reason and a deletion date, because they hold personal data.

### Q110. How do you release a prompt change?

Prompt, model and settings are one version. Test set first, then shadow or a canary, compare, then everybody. Rollback is a configuration change that I have tried.

### Q111. How many workers does an AI backend need?

Few, if the calls are async, because they wait and don't compute. I plan with open requests: arrivals per second times duration.

### Safety and security

### Q112. What is prompt injection?

Text that changes what the model does, typed by the user or hidden in content that it reads. Instructions and data share one stream, so there is no complete fix.

### Q113. What is the lethal trifecta?

Private data, untrusted text and a way to send data out. Together they allow theft, so I remove at least one in code.

### Q114. How can data leave through a picture?

The model writes an image link that carries data in its address, and the app loads it automatically. Allow only known hosts, and let code build links.

### Q115. Guardrail or permission?

A guardrail judges content and can be wrong. A permission is exact code about who may do what. Never build one from the other.

### Q116. Which OWASP lists do you know?

The Top 10 for LLM Applications in the 2026 edition, and the one for Agentic Applications. I always say the year, because the numbers changed.

### Q117. A client asks: "Is our data used for training?"

With the paid APIs of the large providers, not by default. It is still stored for a while. Free tiers can differ, so no client data goes there.

### Q118. What does the EU AI Act mean for a chatbot?

People must be told that they are talking to an AI, unless it's obvious. That has applied since August 2026. High-risk uses, such as hiring, get stricter duties later. For details I'd ask a lawyer.

### Open models, products and design

### Q119. Open weights or open source?

Open weights means I can download and run the model. The licence decides what I may do with it, so I read it first.

### Q120. When does self-hosting pay?

When data may not leave, a version must be kept for years, or a steady high volume keeps the GPUs busy. For most small products, a hosted model is cheaper.

### Q121. What is LoRA?

A cheap form of fine-tuning. The model stays frozen, and only small extra matrices are trained. QLoRA does it on a 4-bit model.

### Q122. When does a model on the phone make sense?

For private, short tasks, offline use and no cost per call. The context is small and not every device has it, so check availability and plan a fallback.

### Q123. When is chat the wrong interface?

When a button, a form or a list is faster. Choosing a date is a tap. Chat fits open questions and unclear wishes.

### Q124. What makes AI system design different?

I also state a quality target, how I measure it, the cost per task, what happens when the model is wrong or away, and what it may never do.

### Q125. You don't know the answer. What do you say?

That I don't know, what I do know nearby, and how I'd find out. In a field this young, that's normal. A confident guess isn't.

## Problem solving

### Problem 1: Three sums in your head

Say the answer and the way to it, in under a minute each.

1. A bot answers 20,000 questions a month, with 3,000 input and 300 output tokens each. Prices: $1 and $5 per million. What does a month cost?
2. How much memory do the weights of a 12-billion model need in 4-bit?
3. The first token comes after 0.5 seconds, then 50 tokens per second. How long does an answer of 400 tokens take?

#### Solution

1. Input: 60 million tokens, $60. Output: 6 million tokens, $30. Together **$90**. Input is the larger part, so look at history and documents first.
2. Four bits are half a byte: 12 x 0.5 = **6 GB**, in practice a little more, plus memory for the context.
3. 0.5 + 400 / 50 = **8.5 seconds**. Half the length saves four seconds. A faster start saves at most half a second.

## Recap

- Four beats: what it is, why, what goes wrong, how you would measure it. Then stop.
- The model predicts tokens. It remembers nothing, checks nothing and learns nothing from your calls.
- It asks for tools, and your code decides. Identity comes from the session.
- Right shape isn't right content. Supported by the text isn't true.
- Known steps: workflow. Unknown steps with checkable results: agent with limits.
- For RAG, ask first whether the right passage was in the prompt.
- Evals: real cases, one narrow grader each, case-by-case comparison, an interval.
- Limit what a fooled model can do. Filters only lower the rate.
- Go back to a topic only for questions you missed twice, then rest.
