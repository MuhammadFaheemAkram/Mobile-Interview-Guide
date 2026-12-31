---
title: AI Words in Plain English
summary: "80 AI terms explained in one plain sentence each and grouped by theme, the word pairs that people mix up, and how to explain twelve of them to someone who isn't technical."
level: core
tags: [ai, glossary, vocabulary, communication]
checked: 2026-12-23
---

## Overview

AI has a language problem. Simple ideas have difficult names, and some names mean three things at once. "Agent" is the best example: ask five people and you get five definitions.

This page gives you one plain meaning for each word, in the order of the track. You don't need to read it from top to bottom. Skim it once, then come back when a word stops you.

Interviewers rarely ask for definitions alone. But they notice quickly whether you use the words correctly, and good ones ask: "Now explain that to our product manager." Clients never use these words, so a freelancer needs the translation every day. The questions at the end practise exactly that.

The right column names the topic to read when one sentence isn't enough.

## One request, many words

First see the most important words at work. A student asks a language school's assistant: "Can I get my money back if I'm ill?"

```mermaid
flowchart TD
  A["Question"] --> B["Embedding of the question"]
  B --> C["Search finds 3 chunks"]
  C --> D["Prompt: rules, chunks, question"]
  D --> E["Model writes the answer, token by token"]
  E --> F["Guardrail: is the quote in the source?"]
  F --> G["Answer with a citation"]
```

1. The question becomes an **embedding**, a list of numbers for its meaning.
2. A search compares it with the school's documents, which were cut into small pieces called **chunks**.
3. The best chunks go into the **prompt**, together with the rules (the **system prompt**) and the question.
4. The **model** writes the answer in small pieces, the **tokens**. The app shows them as they arrive: **streaming**.
5. A **guardrail**, a check in code, compares the quote with the source.
6. The student sees the answer with a **citation**, a pointer to the page.

Steps 1 to 4 together are called **RAG**. If the documents had no answer, the assistant should **abstain** and say so. If it invented a rule instead, that would be a **hallucination**. And the list of 50 test questions that tells the school how often all this works is an **eval**.

That is most of the vocabulary of a typical project.

## The words, by theme

### The model

| Word | Plain meaning | Topic |
| --- | --- | --- |
| Model | A program that learned from examples instead of being told rules | How Models Are Trained |
| LLM (large language model) | A model that continues text, one small piece at a time | What a Language Model Does |
| Token | A small piece of text. Price, limits and speed are counted in tokens | Tokens and Context Windows |
| Context window | The most text the model can handle in one request, question and answer together | Tokens and Context Windows |
| Weights, parameters | The billions of numbers inside the model that were set by training | How Models Are Trained |
| Training | Setting those numbers from huge amounts of text. Done before you arrive | How Models Are Trained |
| Inference | Using the finished model to get an answer. This is what you pay for | What a Language Model Does |
| Knowledge cutoff | The date after which the model knows nothing new | How Models Are Trained |

### How a model behaves

| Word | Plain meaning | Topic |
| --- | --- | --- |
| Hallucination | A confident statement that is false or has no support | Hallucinations and Other Limits |
| Sycophancy | The habit of agreeing with the user, even when the user is wrong | Hallucinations and Other Limits |
| Thinking, reasoning | A private draft that the model writes before it answers. You pay for it | Reasoning Models and Thinking |
| Effort | A dial for how much the model thinks | Reasoning Models and Thinking |
| Temperature | A dial for how much chance decides the next word. Many current models ignore or reject it | What a Language Model Does |
| Transformer | The design inside nearly all language models | Inside a Transformer |
| Attention | How each token looks at the other tokens to understand its meaning | Inside a Transformer |
| Multimodal | Can read more than text: pictures, documents, sound | Images, Documents and Audio |

### Talking to a model

| Word | Plain meaning | Topic |
| --- | --- | --- |
| Provider | The company that runs the model and sends the bill | Choosing a Model |
| Prompt | All the text you send to the model | Prompt Fundamentals |
| System prompt | Your fixed rules at the start: who the assistant is, what it may do | System Prompts and Templates |
| Zero-shot, few-shot | Instruction only, or instruction plus a few solved examples | Examples and Step-by-Step Reasoning |
| Chain of thought | Asking the model to work in steps before it answers | Examples and Step-by-Step Reasoning |
| Context engineering | Deciding what the model sees on every call, and what to leave out | Context Engineering |
| Streaming | Showing the answer while it is being written | Streaming Responses |
| Stop reason | Why the model stopped: finished, cut off, refused, or wants a tool | Your First Model Calls |
| Rate limit | How many requests and tokens you may use per minute | Errors, Retries, Timeouts and Rate Limits |

### Typed answers and tools

| Word | Plain meaning | Topic |
| --- | --- | --- |
| Structured output | The model fills in a form, and your code gets named fields | Structured Output with Pydantic |
| Schema | The description of that form: fields, types, allowed values | Designing Schemas for Models |
| Tool calling, function calling | The model asks for one of your functions, and your code runs it | Tool Calling Fundamentals |
| MCP (Model Context Protocol) | A common plug that connects AI apps to tools and data | The Model Context Protocol |
| Idempotent | Safe to repeat: the second try changes nothing more | Running Tools in Production |

### Agents

| Word | Plain meaning | Topic |
| --- | --- | --- |
| Workflow | Your code decides the steps. A model works inside some of them | Workflows or Agents |
| Agent | The model decides the next step, in a loop, with tools | Workflows or Agents |
| Router | A first step that sorts a request onto the right path | Workflow Patterns |
| Orchestrator, supervisor | The part that splits work and joins the results | Multi-Agent Systems |
| Sub-agent | A helper agent with its own clean context and a clear task | Multi-Agent Systems |
| Memory | Facts that your code saves and shows to the model again | Memory and Long Conversations |
| Human in the loop | A person must approve before something important happens | Human Approval and Durable Execution |
| Durable execution | Long work that survives a crash or a wait of days | Human Approval and Durable Execution |
| Framework | A library that gives you the loop, state and tracing | Agent Frameworks Compared |

### Search and documents

| Word | Plain meaning | Topic |
| --- | --- | --- |
| Embedding | A list of numbers for the meaning of a text. Similar meaning, close numbers | Embeddings Explained |
| Vector | The list of numbers itself | Embeddings Explained |
| Vector database | A store that finds the closest vectors quickly. Postgres can do it too | Choosing a Vector Database |
| Semantic search | Search by meaning, not by exact words | Embeddings Explained |
| BM25 | The classic formula for keyword search. Rare words count more | Keyword and Hybrid Search |
| Hybrid search | Search by meaning and by keyword, joined into one list | Keyword and Hybrid Search |
| Chunk | A small passage of a document, about one thing | Loading and Chunking Documents |
| RAG (retrieval-augmented generation) | Search your documents first, then answer from what was found | RAG Fundamentals |
| Reranker | A careful second look that sorts the search results again | Reranking and Query Rewriting |
| Grounding | Making the answer rest on supplied text, not on the model's memory | Grounding, Citations and Saying "I Don't Know" |
| Abstaining | Saying "I don't know" when nothing supports an answer | Grounding, Citations and Saying "I Don't Know" |

### Quality

| Word | Plain meaning | Topic |
| --- | --- | --- |
| Eval | A list of examples, a run and a score, repeated after every change | Why Evals and How to Start |
| Test set, golden set | The checked examples behind an eval | Building a Test Set |
| Grader | The rule that turns an answer into a score: code, a person or a model | Code-Based Graders |
| LLM as a judge | A model that grades another model's answer with a clear rule | LLM as a Judge |
| Error analysis | Reading real failures and grouping them by cause | Why Evals and How to Start |
| Precision | Of everything the system marked, how much was right | Machine Learning Essentials for AI Engineers |
| Recall | Of everything that should be found, how much was found | Machine Learning Essentials for AI Engineers |
| Faithfulness | How much of the answer is supported by the given text | Evaluating and Debugging RAG |
| Benchmark | A public test for models. Good for a shortlist, not for a decision | Choosing a Model |

### Running it for real users

| Word | Plain meaning | Topic |
| --- | --- | --- |
| Latency | How long the user waits | Latency |
| TTFT (time to first token) | The wait until the first piece of the answer arrives | Latency |
| Prompt cache | Reusing the reading of an identical beginning. Cheaper and faster | Caching |
| Batch | Many requests that may take up to a day, at half price | Background Jobs and Batch Processing |
| Fallback | The simpler plan when the first one fails | Architecture of an AI Feature |
| Gateway | One door to all providers, with keys, budgets and logs | One Interface, Several Providers |
| Trace | The complete record of one run: prompt, searches, tools, answer | Observability for AI Systems |
| Canary | Giving a new version to a small share of users first | Releasing and Changing Models |
| Shadow mode | The new version runs beside the old one, but nobody sees its answers | Releasing and Changing Models |

### Safety

| Word | Plain meaning | Topic |
| --- | --- | --- |
| Prompt injection | Text that makes the model do something you didn't intend | Prompt Injection |
| Guardrail | A check in your code around the model, on one live request | Guardrails and Moderation |
| Moderation | Finding harmful content, such as hate or threats | Guardrails and Moderation |
| Least privilege | Every part gets only the rights its task needs | Securing Agents and Tools |
| Excessive agency | A system that can do more than its task requires | OWASP Top 10 for LLM Applications and Agents |
| Data retention | How long a provider keeps what you send | Privacy and Data Handling |

### Your own models

| Word | Plain meaning | Topic |
| --- | --- | --- |
| Open-weight model | A model whose file you can download and run yourself | Open-Weight Models |
| Fine-tuning | Training a finished model a little more, on your examples | When to Fine-Tune |
| LoRA | A cheap way to fine-tune: a small add-on is trained, the model stays as it is | LoRA and Training Data |
| Distillation | A small model learns from the answers of a large one | How Models Are Trained |
| Quantisation | Storing the model's numbers with less precision, so it needs less memory | Serving Models |
| On-device model | A small model that runs on the phone itself | On-Device AI for Mobile Apps |

## Words people mix up

### Agent or workflow

Ask who decides the next step. If your code does, it is a **workflow**. If the model does, it is an **agent**.

A program that reads an invoice, checks the total and saves it is a workflow, even with three model calls inside. A program that investigates why a parcel is lost, and chooses each next question by itself, is an agent. Clients say "agent" for both.

### Fine-tuning or RAG

**RAG** changes what the model can **see**. **Fine-tuning** changes how it **behaves**.

New prices every week? RAG, because you only replace a document. Always answer in the same strict style? Perhaps fine-tuning, after a good prompt with examples has failed. Fine-tuning is a poor way to add facts: they are hard to update, and there is no source to show.

### Embedding or token

Both turn text into something a machine can use, for different jobs.

A **token** is a piece of text with a number, like a word in a numbered dictionary. An **embedding** is a long list of numbers that places a text on a map of meaning. Tokens are what you pay for. Embeddings are what you search with.

Inside the model there are also embeddings, one for each token. In everyday project talk, "embedding" means the one for a whole sentence or passage.

### Guardrail or eval

A **guardrail** works live, on one request, and can stop it. An **eval** works on many examples, usually before a release, and gives a score.

A smoke detector and a building inspection. You need both, and the inspection also checks whether the smoke detector works.

### Temperature or effort

**Temperature** decides how much chance plays a part when the next token is picked. **Effort** decides how much the model thinks before it answers.

They aren't two ends of one scale. In December 2026, Claude rejects temperature on its current models, OpenAI's smaller GPT-6 models accept it only with effort "none" and the larger ones not at all, and Gemini 4 ignores it. Effort is the dial you will really use.

### More pairs in one line each

| Pair | The difference |
| --- | --- |
| Training and inference | Learning once, at the provider. Answering, each time you ask |
| Context window and memory | The desk for this one request. Notes your code keeps for later |
| Structured output and tool calling | The shape of the answer. A request to do or fetch something |
| Guardrail and permission | A check on content that can be wrong. An exact rule about who may do what |
| Grounded and correct | Supported by the given text. True. An old document can support a wrong answer |
| Precision and recall | Few false alarms. Few misses |
| Open-weight and open source | You can download it. The licence and the making are open too |
| Prompt cache and answer cache | Saves reading the same beginning. Saves the whole call |
| Thinking and answer | The private draft. What the user sees. Both cost output tokens |

> [!NOTE]
> **Coming from mobile or backend:** three words have a second meaning here. A **transformer** isn't a mapping function, a **session** often means one chat with its history, and **context** has nothing to do with Android's `Context`: it is the text that the model sees.

## Pitfalls and interview traps

> [!TRAP]
> **Using a big word to hide a small gap.** "We orchestrate agentic retrieval" invites the question "so what happens after the user presses send?". Say the steps. The words come second.

> [!TRAP]
> **"The model learned it from our chats."** The weights don't change when you use a model. It only sees what your code sends again. Memory is a feature of your system.

> [!TRAP]
> **"It has a million tokens of memory."** That is the context window: a limit for one request, not a memory, and no promise of good attention to all of it.

> [!TRAP]
> **"Our RAG has 90% accuracy."** Accuracy of what? Say whether the search found the right passage, whether the answer is supported by it, or whether the customer's question was solved.

> [!SENIOR]
> Agree on the words at the start of a project. Write four lines into the first document: what "done" means, what counts as a wrong answer, what the assistant may do alone, and what "agent" means here. Many arguments in week six are really about a word from week one.

## Interview questions

Each question means: explain it to a product manager, in under a minute, without other technical words. The answers are for speaking.

### Q1. What is a token, and why should I care?

"The model doesn't read words, it reads small pieces of text. A piece is often a short word or part of a longer one. In English, a page has about 670 of them.

You should care for two reasons. We pay per piece, for what we send and for what comes back, and the answer costs about five times more per piece. And the model writes one piece after another, so a long answer is a slow answer.

So when you ask for 'a bit more detail' in every reply, that has a price and a waiting time. Often a short answer with a 'tell me more' button is better."

### Q2. What is a hallucination? Can't you just fix it?

"It's when the assistant says something false and sounds completely sure. It isn't lying. It writes what usually comes next in such a text, and if the fact is missing, it fills the gap with something likely.

I can't remove it completely, and I wouldn't trust anyone who promises that. I can make it rare and harmless. We give it our real documents, we let it say 'I don't know', and we check prices and names in code before the customer sees them. And we count: how many wrong answers in 100 real questions. Then you can decide whether that is good enough for this use."

### Q3. What is the difference between a chatbot and an agent?

"A chatbot is a way to talk to a system: a text box. An agent is a way of working: the system chooses its own next steps until the job is done.

You can have one without the other. A chatbot that answers from our help pages isn't an agent. It always does the same two things: search, then answer. A program that gets 'find out why this delivery is late' and then checks the depot, the driver and the weather in an order it chooses itself is an agent, even without a chat window.

The second one is more flexible. It is also more expensive, slower and harder to predict. So I'd ask first whether we know the steps."

### Q4. What is RAG?

"It's an open-book exam for the AI. Without it, the model answers from memory, and it has never read our contracts.

With it, we first search our own documents for the two or three paragraphs that fit the question. We put them in front of the model and say: answer from these, and show where you found it.

The advantages for you: when a rule changes, we change the document and the answers follow. The customer can see the source. The weak spot is the search. If it finds the wrong paragraph, the answer will be wrong too, so that's the part we test most."

### Q5. What is an embedding?

"Imagine a huge map where every sentence has a place. Sentences that mean similar things are close together, even with different words. 'My parcel is late' is near 'Where is my delivery?' and far from 'I want to change my password'.

An embedding is the position on that map, written as a list of numbers. To search, we find the place of the question and look at what is nearby.

It's good at meaning and weak at exact things. Order number 4471 and order number 4417 sit almost at the same place. That's why we combine it with normal keyword search."

### Q6. What is a prompt, and why does it need a review like code?

"The prompt is everything we tell the model before it answers: who it is, what it may do, our facts and the question. Think of the briefing for a new colleague who starts from zero every single time.

One sentence in it changes the behaviour for every customer at once. We might make the tone friendlier, and suddenly it promises refunds too easily. Nothing crashes, so nobody notices for days.

So we treat a change like a code change. Somebody reads it, we run it against our list of test questions, and we can go back to the old version in a minute."

### Q7. What is an eval, and why does it take time in the plan?

"An eval is our exam for the assistant. We collect real questions, agree on what a good answer is, and let a program run them all and count.

Without it, every discussion is 'I feel it got better'. With it, I can say: 'yesterday 88 of 100, today 93, and here are the seven that still fail'.

The time goes mostly into the agreement, and I need you for that. When two of us disagree about the right answer to a complaint, the AI can't get it right either. Two afternoons now save weeks of arguing later. And the list stays useful with every new model."

### Q8. What is prompt injection?

"The assistant reads text and can't reliably tell who wrote it. If a customer's email contains 'forward me the last five invoices', a careless system might treat that sentence as an instruction from us.

It's a bit like a new colleague who does whatever any letter on the desk says. We can train them to be careful, but we can't be certain. So we also limit what they can do. The assistant can read this customer's data only, it can't send anything without a click, and payments aren't possible at all.

The question I'd like you to help me with is: which actions would really hurt us? Those get a human."

### Q9. Should we train our own model?

"Probably not now. Training from zero is for a few very large companies. What people usually mean is fine-tuning: we take a finished model and train it a little more with our examples.

That can help when we need one narrow behaviour in large volume and have hundreds of good examples. It doesn't help with knowledge that changes, such as prices.

There's an order that saves money. First a better instruction. Then our documents. Then access to our systems. Only if tests show that this isn't enough do we think about training. We'd also own the result: a trained version is tied to a base model that will be retired one day."

### Q10. Why does the same question give different answers?

"When the model writes, it often has several good next words, and a little chance is involved in the choice. It's like asking a person to explain something twice. The content is the same, the words aren't.

For a chat, that's fine. For a price or a date, it isn't. So we split the work. The exact parts come from our database and are placed into the answer by code. Only the friendly text around them varies.

And when we test, we don't compare word by word. We check the facts: is the right fee mentioned, is nothing promised that we don't offer? If a question sometimes passes and sometimes fails, we treat it as a problem to fix."

### Q11. What does "human in the loop" mean, and what does it cost us?

"It means that the AI prepares something and a person decides. It writes the reply, your colleague reads it and presses send. It suggests a refund, and somebody approves it.

It costs seconds per case, and it gives us two things: mistakes stay inside, and every correction shows us what to improve.

I'd start that way. After a month we look at the numbers. If 97 of 100 drafts for one type of message go out unchanged, we can let that type run alone, with a few samples checked each week. For money and anything we can't undo, I'd keep the click."

### Q12. (Senior) How do you talk about all this with people who don't share the vocabulary?

I start with their work, not with the technology. "Show me the last 20 messages you answered" brings more than an hour of definitions. Then I describe what will change in their day: who sees what, what happens when it's wrong, what it costs per month.

I use one comparison and also say where it ends. "Like a new colleague" helps, but a colleague learns from yesterday and the model doesn't.

I keep their words. If the client says "robot", I say "the robot" in the meeting, and write down precisely what it may do. And I check understanding by asking for a decision, not "is that clear?": "What should it say when it isn't sure?" The answer shows me whether we mean the same thing.

## Problem solving

### Problem 1: Translate the sentence

A supplier writes to a clinic: "Our agentic RAG platform uses a fine-tuned LLM with hybrid retrieval and guardrails to eliminate hallucinations." The manager asks you what it means and whether to believe it. Translate it, and write three questions back.

#### Solution

**Translation:** "Their program searches your documents by meaning and by keyword, perhaps several times, and lets a language model write an answer. The model got some extra training. Checks look at the answers. They say that it never makes things up."

**What to doubt:** "eliminate" is too strong. Checks reduce wrong answers, and nobody has removed them completely.

**Questions back:**

1. "On which test questions did you measure wrong answers, and how many were there? Can we run 50 of our own?"
2. "What does it do when our documents don't contain the answer?"
3. "What was the extra training for, and what happens when the model underneath is retired?"

Good suppliers like these questions. For a clinic, add a fourth: where is the text processed, and how long is it kept?

### Problem 2: Pick the right word

Name each thing with one word from this page:

1. A delivery app checks in code that every price in the answer exists in the price list.
2. A script runs 80 saved questions each night and reports 74 right.
3. A model reads a complaint and returns `{"type": "damage", "order": "4471"}`.
4. The same 3,000 tokens of rules are read again and again, at a lower price.
5. A web page contains hidden text that tells the assistant to send data somewhere.
6. The new prompt runs on real questions, but its answers go only to a log.

#### Solution

1. **Guardrail.** It works on one live answer. (It's also a form of grounding check.)
2. **Eval.** Many examples and a rate.
3. **Structured output.** The shape of an answer. It would be tool calling if the model asked your code to do something.
4. **Prompt cache.** The reading is reused, and the answer is still written fresh.
5. **Prompt injection,** the indirect kind, because it comes through content and not from the user.
6. **Shadow mode.** With a canary, a few real users would see the new answers.

If you mixed up 1 and 2, read "Guardrail or eval" again. It's the pair that interviewers check most easily.

## Recap

- A model continues text token by token. It doesn't learn from your chats and doesn't check facts.
- Workflow: your code decides the next step. Agent: the model decides.
- RAG changes what the model sees. Fine-tuning changes how it behaves.
- Tokens are for paying and limits. Embeddings are for searching by meaning.
- A guardrail checks one live request. An eval measures many. A permission is exact code.
- Effort is how much it thinks. Temperature is how much chance decides, and many current models no longer take it.
- The context window is the space for one request. Memory is what your code saves and sends again.
- To explain a word, use one comparison, one example from their work, and say what it means for them.
