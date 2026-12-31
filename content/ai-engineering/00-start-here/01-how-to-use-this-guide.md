---
title: How to Use This Guide
summary: "Start here with no AI knowledge: what an AI engineer does, how the interviews work, what each section is for, a six-week plan with small projects and their cost, and one formula for any answer."
level: core
tags: [ai, interview, study-plan, roadmap, career]
checked: 2026-12-23
---

## Overview

You don't need to know anything about AI to start this track. You need to be a programmer who can read some Python. Everything else is explained from zero, in plain words, when it first appears.

**AI engineering** means building useful products with AI models that somebody else has trained. You send text, a photo or a recording to a model over the internet, you get an answer, and you build everything around it: the right information, checks, limits, a good screen and a way to measure quality. Most of that work is normal software engineering, and you know a lot of it already.

This page helps you choose what to read. The whole track is about 82 hours of reading, and nobody needs all of it before a first project or a first interview.

### Your first hour

If all of this is new, do only these three things today:

1. Read this page up to "The interviews". Skip the study plans for now.
2. Skim the AI Words in Plain English topic. Don't learn it by heart. Just know that it is there when a word confuses you.
3. Read the What a Language Model Does topic. It explains the one idea that everything else stands on.

> [!NOTE]
> **Three worries you can drop.** You don't need advanced maths. You don't need an expensive computer, because the models run at the provider. And you are not too late: the tools change every few months for everybody, while the ideas in this track change slowly.

### What an AI engineer is, and isn't

Job titles are used loosely, so read the duties in the advert and not only the title. Roughly:

| Role | Main question | Trains models? |
| --- | --- | --- |
| AI engineer | How do I turn an existing model into a product that works? | Rarely |
| ML engineer | How do I train, tune and run models at scale? | Yes |
| Data scientist | What does our data say, and what can we predict? | Often small ones |
| Backend engineer | How do I serve data and rules safely and fast? | No |

**ML** is short for machine learning: programs that learn a rule from examples.

Think of a restaurant. The ML engineer grows the vegetables. The AI engineer is the cook, who buys good ingredients and is responsible for the meal. "Applied AI engineer" and "forward deployed engineer" are cooks who also sit with the customer and plan the menu.

"Generative AI engineer" is used much like "AI engineer". Generative AI only means models that create something: text, code, pictures or speech.

## The interviews

There is no standard process yet. One public collection of 1,765 job adverts for AI engineers found only about 80 that describe their steps. The middle value was four steps, and most had three to five.

| Round | What they check | A senior answer |
| --- | --- | --- |
| Screen, 30 min | Fit, basic words, your story | Short correct answers, honest about what is new |
| Coding, 45 to 60 min | Clean Python, often around a model call | A simple version, then errors, limits and tests |
| LLM application, 60 min | Prompts, tools, search, cost | Knows what breaks and how to notice it |
| AI system design, 45 to 60 min | The whole feature on a board | Quality target and evals from the start |
| Take-home or project talk | Something you built | Reasons, numbers and what is missing |
| Behavioural, 45 min | Judgement and people | True stories with your own actions |

An **LLM** is a large language model, the kind of model behind most of these products. An **eval** is a repeatable quality measurement: a list of examples, a run and a score.

```mermaid
flowchart TD
  A["Screen"] --> B["Coding"]
  B --> C["LLM application questions"]
  C --> D["AI system design or take-home"]
  D --> E["Behavioural"]
  E --> F["Decision and level"]
```

Three things vary, so ask the recruiter:

- **May I use an AI assistant?** Rules differ between companies, and even between rounds of one company. In one 2026 survey of 400 engineering leaders, published by an interview company, 62% still forbid it. Never guess. If it's allowed, practise with The AI-Assisted Coding Round topic.
- **Take-home or live?** A typical take-home is a small assistant over some documents, with a written part about quality. The talk afterwards is the real interview.
- **How much classic machine learning?** Some teams ask about precision, recall and overfitting. The Machine Learning Essentials for AI Engineers topic covers that level.

> [!SENIOR]
> Many candidates can call a model. Few can say how they know that the result is good, what one task costs, and what happens when the model is wrong. Bring these three up yourself, in every round. They separate a demo from a product.

## How the track is organised

There are 20 sections, numbered 00 to 19. The hours are reading time only.

| Section | What you learn | Hours |
| --- | --- | --- |
| 00 Start Here | This page, the map from what you know, the words | 1 |
| 01 How Models Work | Tokens, attention, training, thinking, limits | 4 |
| 02 Calling Models | First calls, choosing, cost, streaming, errors | 5 |
| 03 Prompting and Context | Clear instructions and what the model sees | 3.5 |
| 04 Structured Output | Turning text into typed data | 2.5 |
| 05 Tool Calling and MCP | Letting a model use your functions | 3 |
| 06 Agents and Workflows | Fixed steps, agent loops, approvals | 6 |
| 07 Working with Coding Agents | Rules, checks and teams around an agent that writes code | 3 |
| 08 Embeddings and Search | Finding text by meaning and by keyword | 3.5 |
| 09 Retrieval-Augmented Generation | Answers from your own documents | 5 |
| 10 Evals | Measuring quality | 4 |
| 11 Building for Production | Latency, caching, cost, monitoring, releases | 5.5 |
| 12 Safety and Security | Injection, safe tools, privacy, rules, and the work of an AI security engineer | 6 |
| 13 Open Models and Fine-Tuning | Your own models, tuning, on the device | 2.5 |
| 14 AI Features in Real Products | UX, chat, automations, and voice agents in depth | 5.5 |
| 15 Agents at Work | Many agents in one company: rights, old systems, sandboxes, cost, when to stop | 5 |
| 16 Patterns and Architecture | Code structure and mistakes to avoid | 2 |
| 17 AI System Design | A framework and eleven case studies | 9 |
| 18 Problem Solving | Coding tasks, bugs, sums, take-homes | 4 |
| 19 Senior and Career | Judgement, stories, customer case, freelancing, revision | 2.5 |

### How the sections depend on each other

You can jump around, but some sections stand on others:

```mermaid
flowchart TD
  A["01 How Models Work"] --> B["02 Calling Models"]
  B --> C["03 Prompting"]
  C --> D["04 and 05: typed output, tools"]
  C --> E["08 and 09: search, RAG"]
  D --> F["06 Agents"]
  D --> G["10 Evals"]
  E --> G
  F --> H["11, 12, 15 and 17"]
  F --> I["07 Coding agents"]
  G --> H
```

### Which sections help in which round

| Round | Read first | Then |
| --- | --- | --- |
| Screen | 01, Rapid-Fire Revision | 00 |
| Coding | 18, 05 | 02, 04 |
| Coding with an AI assistant | The AI-Assisted Coding Round | the rest of 07 |
| LLM application | 03, 09, 10 | 06, 12 |
| AI system design | 17, 11 | 16, 10 |
| Agents in a company | 06, 15 | 12, 10 |
| Customer case | The Customer Case Round | 14, 17 |
| Behavioural | 19 | 14, for product examples |

### How much Python you need

Enough to read a function, a class and an `async def`. If that is still hard, take four topics from the Python track first: Python for Swift, Kotlin and Dart Engineers, FastAPI Fundamentals, Pydantic: Validation and Serialisation, and The Event Loop and Coroutines. Those four are about three hours.

## How to read a topic

Every normal topic has the same parts: an overview, how it works, code, traps, interview questions, small problems and a recap.

| When | What to do |
| --- | --- |
| First read | Overview and "How it works", slowly. Then explain it aloud without looking |
| Same day | Type one code example and change something |
| Two days later | Answer the questions aloud in **Practice mode**, which hides the answers |
| Before an interview | Traps and Recap only |

Most code runs **without** a key and without cost, because a small fake plays the model. Where a real provider is called, the examples rotate between OpenAI, Claude and Gemini. The ideas are the same, so choose one provider and stay with it while you learn.

Model names, prices and limits have a date next to them. Treat anything older than a few months as a hint, and look at the provider's page.

## Study plans

| Plan | For whom | Time |
| --- | --- | --- |
| Six weeks | Experienced engineer, new to AI | 90 min on weekdays, 3 hours at the weekend |
| Two weeks | You have built with models, the interview is booked | 2 hours a day |
| Three days | The interview is this week | 4 hours a day |

### The six-week plan

On weekdays, read one topic (30 to 45 minutes) and use the rest for its questions or for the week's build. At the weekend, read two topics and finish the build.

You build **one small assistant** for an invented town library, and it grows each week. Any other subject is fine if you can write 20 realistic questions for it. Keep it small: you are building understanding, not a product.

**Week 1: talk to a model**

| Day | Topic |
| --- | --- |
| 1 | AI Engineering for App and Backend Engineers |
| 2 | What a Language Model Does |
| 3 | Tokens and Context Windows |
| 4 | Your First Model Calls |
| 5 | Messages, Roles and Conversation State |
| Weekend | Prompt Fundamentals. Hallucinations and Other Limits |

*Build:* a chat in the terminal that answers questions about one page of library rules, which you put into the prompt (the text you send to the model). Print the tokens and the cost of every answer. Then ask something that isn't in the rules, and watch what happens.

**Week 2: make the output reliable**

| Day | Topic |
| --- | --- |
| 1 | Tokens, Cost and Budgets |
| 2 | Structured Output with Pydantic |
| 3 | Designing Schemas for Models |
| 4 | System Prompts and Templates |
| 5 | Errors, Retries, Timeouts and Rate Limits |
| Weekend | Why Evals and How to Start. Streaming Responses |

*Build:* an endpoint that turns a visitor's message into a typed request: renew, reserve, complaint or other. Write 20 messages with the right answer and a script that scores them. This script is the most important file of the whole project.

**Week 3: let it act**

| Day | Topic |
| --- | --- |
| 1 | Tool Calling Fundamentals |
| 2 | Designing Good Tools |
| 3 | Workflows or Agents |
| 4 | Workflow Patterns |
| 5 | Building an Agent Loop from Scratch |
| Weekend | Running Tools in Production. Code-Based Graders |

*Build:* give the assistant two reading tools (find a book, show my loans) and one writing tool (reserve). The reservation needs a yes from the user, and your code enforces it. Limit the loop to six steps.

**Week 4: answer from documents**

| Day | Topic |
| --- | --- |
| 1 | Embeddings Explained |
| 2 | pgvector with SQLAlchemy |
| 3 | RAG Fundamentals |
| 4 | Loading and Chunking Documents |
| 5 | Keyword and Hybrid Search |
| Weekend | Grounding, Citations and Saying "I Don't Know". Evaluating and Debugging RAG |

**RAG** is retrieval-augmented generation: search your documents first, then let the model answer from what was found.

*Build:* put 20 to 50 pages into Postgres and answer with the source shown. Collect 30 questions, five of them without an answer in the documents. Measure how often the right passage is found.

**Week 5: make it safe for other people**

| Day | Topic |
| --- | --- |
| 1 | Architecture of an AI Feature |
| 2 | Prompt Injection |
| 3 | Latency |
| 4 | Caching |
| 5 | Testing Code That Calls Models |
| Weekend | Observability for AI Systems. Privacy and Data Handling |

*Build:* put it online for two friends. Add sign-in, a daily limit per user, a spending cap at the provider, a log of every model call, and run your test script before each change.

**Week 6: the interview**

| Day | Topic |
| --- | --- |
| 1 | The AI System Design Framework |
| 2 | Design a Customer Support Assistant |
| 3 | Choosing a Model |
| 4 | Live Coding Exercises. The AI-Assisted Coding Round |
| 5 | Senior AI Engineering Questions |
| Weekend | Behavioural Questions with STAR. Rapid-Fire Revision |

*Practise:* one full mock design with another person. Write the README of your project: what it does, how good it is in numbers, what it costs, what is missing.

> [!TIP]
> If you fall behind, cut topics and keep the build. Someone who built one small assistant and measured it can answer more questions than someone who read everything.

### The two-week plan

Open each topic in Practice mode, answer the questions, and read only what you missed.

| Day | Focus | Topics |
| --- | --- | --- |
| 1 | Find the gaps | Rapid-Fire Revision, all of it. List what you missed |
| 2 | Models | What a Language Model Does. Reasoning Models and Thinking |
| 3 | Context | Prompt Fundamentals. Context Engineering |
| 4 | Data and tools | Structured Output with Pydantic. Tool Calling Fundamentals |
| 5 | Agents | Workflows or Agents. Building an Agent Loop from Scratch |
| 6 | Search | Embeddings Explained. Keyword and Hybrid Search |
| 7 | Mock | Two timed tasks from Live Coding Exercises. The AI-Assisted Coding Round |
| 8 | RAG | RAG Fundamentals. Evaluating and Debugging RAG |
| 9 | Evals | Why Evals and How to Start. LLM as a Judge |
| 10 | Production | Architecture of an AI Feature. Cost Control |
| 11 | Safety | Prompt Injection. Securing Agents and Tools |
| 12 | Design | The AI System Design Framework. One case study on paper |
| 13 | Design and judgement | A second case study. Senior AI Engineering Questions |
| 14 | People, then rest | Behavioural Questions with STAR. The list from day 1 |

Bend it towards the job advert. Voice product? Take Voice and Realtime Assistants on day 10, and Fast and Polite Turn-Taking after it. Strict data rules? Take Open-Weight Models. A role with customers, such as forward deployed engineer? Take The Customer Case Round on day 13. A team that already works with coding agents? Take What a Harness Is and Leading a Team That Uses Agents on day 5. A role about quality? Take Design an Evaluation System as your second case. A role about security? Take The Security Review of an AI Feature and Red Teaming an AI Feature.

### The three-day plan

| Day | First two hours | Last two hours |
| --- | --- | --- |
| 1 | Rapid-Fire Revision aloud, first half | Tool loop and RAG: draw both from memory, then check |
| 2 | Rapid-Fire Revision, second half. Recaps of section 10 | The AI System Design Framework and one case study |
| 3 | Your own project: explain it in five minutes, with numbers | Your weak questions again, then stop early |

> [!WARNING]
> Don't start a new framework in the last three days. A tool loop that you can explain line by line is worth more than a library you met yesterday.

## How to answer any question

Four steps fit almost every technical question in this field:

1. **What.** One or two plain sentences that answer the question.
2. **Why.** The mechanism below it, or the reason to choose it.
3. **What goes wrong.** The typical failure, and what your code does then.
4. **How you would measure it.** A number, a test set or a signal in production.

Then stop. The fourth step is the one people forget, and in AI work it matters most, because you can't see from the code whether the output is good.

An example: *"How would you make a chatbot answer from our documents?"*

- **What:** "I'd search the documents for the few passages that fit the question and give them to the model with the question. That's RAG."
- **Why:** "The model has never seen your documents, and they change. With search, a changed page is live after the next import, and I can show the source."
- **What goes wrong:** "Often the search misses the right passage, and then the model guesses politely. So the prompt allows 'I don't know', and I check that each quote exists in the source."
- **Measure:** "Fifty real questions, some without an answer. I measure search and answers separately, so I know which half to fix."

### Weak and senior answers

| Question | Weak | Senior |
| --- | --- | --- |
| Which model would you use? | "The newest one, it's the best" | "The cheapest that passes our 100 cases" |
| How do you stop hallucinations? | "A better prompt" | "Not fully. Sources, checks in code, a way to say no" |
| Would you build an agent? | "Yes, agents are the future" | "Are the steps known? Then a workflow" |
| Is it good enough to ship? | "It looked good in the demo" | "94 of 100 cases, and these are the 6 failures" |

A **hallucination** is a confident statement that is false or has no support. A **workflow** has steps fixed in code. In an **agent**, the model chooses the next step.

## Code examples

### A place to try things

With uv, the project tool from the Python track, the setup takes five minutes:

```bash
uv init ai-lab
cd ai-lab
uv add openai anthropic google-genai pydantic   # or only one provider
uv add --dev pytest ruff

export OPENAI_API_KEY="..."   # on your machine only, never in git
uv run python
```

A key is like a bank card without a PIN: whoever has it can spend your money. It stays on your computer or server, never in an app and never in a repository.

### What the six weeks cost

People often fear the bill. So calculate it. The provider counts **tokens**, small pieces of text: a page of English is about 670 of them. You pay for what you send (input) and for what the model writes (output).

These call numbers are generous guesses. The prices are round examples: $1 per million input tokens and $5 per million output tokens.

```python
weeks = {               # calls, input tokens per call, output tokens per call
    "1 chat": (200, 1_000, 300),
    "2 typed output": (600, 800, 200),
    "3 tools": (800, 3_000, 300),
    "4 documents": (800, 4_000, 400),
    "5 online": (1_000, 4_000, 400),
    "6 practice": (200, 3_000, 400),
}
IN, OUT = 1 / 1_000_000, 5 / 1_000_000

total = 0.0
for name, (calls, tokens_in, tokens_out) in weeks.items():
    cost = calls * (tokens_in * IN + tokens_out * OUT)
    total += cost
    print(f"{name:<15} ${cost:.2f}")
print(f"{'total':<15} ${total:.2f}")
```

```text
1 chat          $0.50
2 typed output  $1.08
3 tools         $3.60
4 documents     $4.80
5 online        $6.00
6 practice      $1.00
total           $16.98
```

The smallest models of OpenAI and Claude cost a tenth of that in December 2026 ($0.10 and $0.50), so the same work would be under $2. `gemini-helium`, used in our Gemini examples, costs more ($1.50 and $7.50): about $25, but with a free tier. Models may also think before they answer, and thinking is billed as output, so set a low effort level while you practise.

Two rules keep it cheap:

- Set a hard spending limit at the provider on the first day. Some providers sell prepaid credit, often from $5, and that works well as a natural limit.
- Use a free tier only with invented data. Some providers may use free traffic to improve their products.

## Pitfalls and interview traps

> [!TRAP]
> **Starting with a framework.** LangGraph or a no-code tool hides the few ideas you need to explain. Write one tool loop by hand first. Then a framework is easy to learn and easy to judge.

> [!TRAP]
> **Reading for weeks before the first call.** The surprises come from use: a strange answer, a cut-off text, a bill. Make your first model call in week one.

> [!TRAP]
> **Hiding that you are new.** "I've been building with models for three months, and I've shipped software for many years" is a strong sentence. An invented production story falls apart after two questions.

> [!TRAP]
> **Forgetting the normal part.** AI interviews still test clean Python, HTTP, databases and design. Don't let those get rusty while you study prompts.

## Interview questions

These questions open and close interviews. The technical ones are in the other topics.

### Q1. What does an AI engineer do?

An AI engineer builds products on top of models that already exist. I choose a model, give it the right information and tools, check its output, and make the whole thing reliable, safe and affordable.

The model call itself is a few lines. Most of the work is around it: collecting context, handling errors, limits, a good user experience, and above all evals, which means measuring quality on real examples.

It differs from an ML engineer, who trains or tunes models. I need to understand how models behave and why they fail, but I rarely train one.

### Q2. Tell me about yourself. (You come from mobile.)

I keep it to two minutes: now, before, next.

A sample to adapt, with only the parts that are true for you: "I'm a senior engineer. For years I've built mobile apps with many users, so releases, unreliable networks and careful UX are daily work for me. In the last months I've added the backend side with FastAPI and Postgres, and then AI features on top.

I built a small assistant that answers from documents and shows its sources. It gets 27 of my 30 test questions right, and I can tell you what goes wrong in the other three. I'm looking for a role where I take an AI feature from the idea to the screen."

Then I stop and let them choose.

### Q3. What makes AI features different from normal features?

Three things. The output varies, so "correct" becomes a rate that I measure and not a fact that I assert in one test. Each request costs real money and takes seconds, so length, limits and streaming matter from the first day. And the input can contain text that tries to steer the model, so the output is never trusted blindly.

The rest is familiar. It's a slow, paid, sometimes wrong external service. I put it behind an interface, set timeouts, plan for failure and log what happened.

### Q4. How would you explain a language model to someone non-technical?

"It is a program that has read an enormous amount of text and learned what usually comes next. You give it a beginning, and it continues it, piece by piece. That's why it writes so well.

It's also why you have to be careful. It writes what sounds likely, not what it has checked. If you ask about your own contract, it hasn't read it, unless we put it in front of it."

Then I give one example from their business. I avoid the word "thinks" and I avoid promises. If they remember only "good writer, no fact checker", that's a success.

### Q5. Do you need to know machine learning for this job?

The basics, yes. I should be able to explain training and test data, overfitting, precision and recall, and roughly what tokens, attention and embeddings are. They explain real behaviour: why output is slower than input, why a model doesn't know last week's news, why a test set must stay separate from the examples in the prompt.

I don't need to derive the formulas or train a large model. If a role asks for that, it's an ML engineering role, and I'd say so honestly. And for some tasks a small classic model beats an LLM, so I need to know enough to recognise that.

### Q6. Which AI tools and frameworks do you use?

I answer with a reason, not a list. "I start with the provider's own SDK and plain Python, because a tool loop is short and I can see everything. I use Pydantic for typed output and Postgres with pgvector for search. When I needed approvals and saved state, I looked at two frameworks and compared them on my hardest case."

Then I add what stays outside any framework: prompts, tools, test cases and business rules. That is what makes changing a tool cheap. If the company uses another stack, I say that the ideas transfer, and give one example of how.

### Q7. What have you built with LLMs?

I choose one project and describe it like a small design: who uses it, what goes in and out, one interesting failure, and numbers.

For example: "An assistant for an invented library, as a practice project. It answers from 40 pages and can reserve a book after the user confirms. My first version answered every question, also those without an answer in the documents. I added five such questions to my test set, changed the prompt and checked the quotes in code. Now it says 'I don't know' in four of those five."

I say clearly that it's practice. The numbers and the failure make it believable.

### Q8. How do you stay up to date when everything changes so fast?

I separate the fast part from the slow part. Model names and prices change monthly. The ideas, such as tokens, context, tools, retrieval and evals, change slowly, and that's where I spend my time.

For the fast part I have a habit: once a month I read the changelog of the provider I use and its list of models that will be shut down. When a new model looks interesting, I run it on my own test cases. That takes an hour and tells me more than any announcement.

I'd finish with one concrete example of something I changed because of that habit.

### Q9. An interviewer asks about something you have never used. What do you say?

I say so at once, and then reason from what I know. "I haven't run vLLM in production. I know what it's for: serving an open model to many users, with batching that lets requests join and leave at each step. I'd expect memory for the cache to be the limit. I'd check that with a load test."

That is honest, it shows understanding, and it gives them something to follow up. In a field this young, nobody has used everything, so interviewers want to see how I handle a gap. A confident guess is the worst option, because the next question reveals it.

### Q10. How do you use AI assistants in your own work?

I'm concrete and honest. "I use one for boilerplate, for first drafts of tests and to explain unfamiliar code. I read every line before I commit it, and I don't paste client data or secrets into a tool that isn't approved. For design decisions I write my own view first."

I also say where it fails me: it invents options of libraries that changed recently, so I check the documentation. In an interview I follow the rules of the round. If AI use is allowed, I say aloud what I ask it and why I accept or reject the answer, because that judgement is what they are testing.

### Q11. What separates a senior AI engineer from someone who can call an API?

The senior starts from the problem: what should get better, how would we notice, what does a mistake cost? Sometimes the answer is that no model is needed.

Then they build so that quality can be measured and changed safely: a test set before the prompt gets long, versions for prompts and models, limits on cost and steps, a plan for the day the provider is down. They keep decisions about money and permissions in code.

And they can explain it to a client without magic words: what it does well, where it fails, what a person still has to check.

### Q12. Do you have questions for us?

Always. I pick two or three whose answers would change my decision:

- "How do you know today whether your AI feature is good? Who reads the failures?"
- "What happened the last time a model or a prompt change made things worse?"
- "Who decides that something is good enough to ship?"
- "What does one successful task cost you, roughly?"

The first question tells me most. If nobody can answer it, the first job will be to build evals. That can be a good role, but I want to know it before I start.

## Problem solving

### Problem 1: Lift a flat answer

An interviewer asks: "What is prompt injection?" A candidate says: "It's when someone hacks the prompt. You can filter it." Improve the answer with the four steps, in under a minute.

#### Solution

- **What:** "Prompt injection is text that makes the model do something you didn't intend. It can come from the user, or be hidden in a document or web page that the model reads."
- **Why:** "To a model, instructions and data are the same stream of text. It can't reliably tell which part is allowed to give orders."
- **What goes wrong:** "A filter catches known wording and misses new wording. So I assume the model can be fooled, and limit what it can do: few rights, and a confirmation in code before anything is sent or paid."
- **Measure:** "I keep harmless test texts in the eval set and check that no tool is called. I also run a test where the model is already fooled, and check that the damage stays small."

The first answer had one wrong promise ("you can filter it") and no mechanism.

### Problem 2: Make your own plan

You have three weeks and 90 minutes a day. You know Python and FastAPI. The advert says: "Build AI agents that work with our internal documents." What do you choose?

#### Solution

That is about 30 hours, enough for roughly 20 topics with practice, so the plan must follow the advert.

1. **Days 1 to 4, the base:** What a Language Model Does, Tokens and Context Windows, Your First Model Calls, Prompt Fundamentals.
2. **Days 5 to 10, documents:** Embeddings Explained, RAG Fundamentals, Loading and Chunking Documents, Keyword and Hybrid Search, Grounding, Citations and Saying "I Don't Know", Evaluating and Debugging RAG.
3. **Days 11 to 15, agents:** Tool Calling Fundamentals, Workflows or Agents, Building an Agent Loop from Scratch, Prompt Injection, Securing Agents and Tools.
4. **Days 16 to 18, design:** The AI System Design Framework and Design Question Answering over Company Documents, which is almost their product.
5. **Days 19 to 21:** your project in five minutes, Rapid-Fire Revision, weak points.

"Internal documents" also means permissions: who may see which page. Prepare one good minute about that, because it is the question behind the advert.

What stays out: fine-tuning, voice, transformer details. If one comes up, say what it is for and that you haven't used it.

## Recap

- AI engineering is building products with existing models. Most of it is careful software engineering.
- Start with this page, the word list and What a Language Model Does. Nothing else is needed on day one.
- The track is about 82 hours of reading, so choose a plan and leave topics out on purpose.
- Build one small assistant and let it grow. Write its test cases in week two.
- Six weeks of practice cost roughly $2 to $25 with a small model. Set a spending limit first.
- Answer in four steps: what, why, what goes wrong, how you would measure it. Then stop.
- Senior answers bring up quality, cost and failure without being asked.
- Say plainly what was practice and what was production.
