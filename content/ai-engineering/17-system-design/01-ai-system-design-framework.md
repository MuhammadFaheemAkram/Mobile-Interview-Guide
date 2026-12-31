---
title: The AI System Design Framework
summary: "Nine steps with timing for the AI system design round: scope, quality target, tokens and money, shape, data, deep dives, evals, safety and rollout, with one example worked from start to end."
level: senior
tags: [ai, system-design, interview, estimation, evals, trade-offs]
checked: 2026-12-23
---

## Overview

> "A group of 120 clinics gets thousands of patient messages every day. Design a system that helps the front desk to answer them."

This is a typical **AI system design** question. You get one sentence and 45 to 60 minutes. The interviewer wants a design that could really run: not a prompt, and not only boxes with arrows.

The round has everything of a normal design round: users, traffic, API, data, failures. The System Design Framework topic in the Python track covers those parts. But one component is new and strange: a model that is **slow, paid per word, and sometimes wrong in a convincing way**.

That changes the conversation. In a normal design you ask "what if this server is down?". Here you also ask "what if the server is up, answers in time, and the answer is wrong?". Most weak answers never reach that question.

This topic gives you nine steps with a clock. The clinic example runs through all of them. The case studies after this topic use the same nine steps.

## How the round works

### What is different from a normal design round

| Normal design | AI design adds |
| --- | --- |
| It works or it fails | It works, fails, or is **wrong** |
| Correct is defined | You must define "good enough" |
| Tests before release | Tests **and** evals, before and after |
| Cost per server | Cost per finished task |
| Latency in milliseconds | Latency in seconds |
| Input is data | Input can contain instructions |

An **eval** is a test for quality: many example inputs, a rule for what counts as good, and a score at the end. The Evals section explains it in detail.

### The steps and the clock

| Step | 45 min | 60 min | You finish with |
| --- | --- | --- | --- |
| 1. Clarify and scope | 4 | 5 | Features in, features out |
| 2. Quality target | 3 | 4 | What "wrong" costs, a number |
| 3. Estimates | 4 | 5 | Traffic, tokens, money, waiting |
| 4. Shape and architecture | 5 | 6 | One diagram, one request traced |
| 5. API and data model | 5 | 6 | Endpoints, tables, versions |
| 6. Deep dives | 12 | 19 | Two hard parts solved |
| 7. Evals | 5 | 7 | Test set, gate, live signal |
| 8. Failures, safety, privacy | 4 | 5 | Fallbacks, limits, data rules |
| 9. Operate, roll out, wrap up | 3 | 3 | First release, trade-offs |

```mermaid
flowchart TD
  A["Scope, quality, estimates: 11 min"] --> B["Shape, API, data: 10 min"]
  B --> C["Two deep dives: 12 min"]
  C --> D["Evals and failures: 9 min"]
  D --> E["Rollout and wrap up: 3 min"]
  C -->|target not reachable| A
```

Say the plan in the first minute, and add one sentence: "I'll reserve five minutes for evals, because that decides if we can ship." Many candidates run out of time exactly there.

### Step 1: Clarify and scope

Ask only what changes the design. For AI features, four questions almost always do:

| Question | Why it changes the design |
| --- | --- |
| How is this done today, by whom? | It is your baseline and your fallback |
| Who sees the output first? | Staff can correct it, patients can't |
| May the system act, or only suggest? | Acting needs confirmation, limits, logs |
| Which data may leave the company? | It decides the provider and what you send |

For the clinics, we agree on this:

- **In:** sort each message by topic and urgency. Write a **draft** reply. A person at the front desk sends it.
- **Out:** medical advice, automatic sending, phone calls.

Now look at what the second question did. A person reads every draft, so a mediocre draft costs a few seconds, not a harmed patient. "Draft first" is often the best scope for a first version.

### Step 2: Set a quality target

This is the step that normal rounds don't have. Do it **before** you draw anything, because it decides how much machinery you need.

Start with the errors, not with "accuracy". What can go wrong, and what does it cost?

| Error | Cost | Rule |
| --- | --- | --- |
| Urgent message sorted as normal | A patient waits too long | Close to never |
| Normal message marked urgent | A nurse looks for 20 seconds | Some are fine |
| Draft with a wrong fact | Staff must notice it | Rare |
| Draft in a clumsy tone | Staff edit it | Fine |

Then write three kinds of numbers:

1. **One main target** in the language of the business: "60% of drafts are sent with no or small changes."
2. **One or two hard limits**: "At least 99% of urgent messages are marked urgent."
3. **Limits that keep you honest**: ready within one minute, under one cent per message.

If nobody can give you a target, use today's process as the reference: "Staff mis-sort about 3% today. I'd aim to be better than that, and measure it first."

### Step 3: Estimate four things

A normal estimate gives requests and storage. Here you need four numbers.

1. **Requests**: how many, and when is the peak?
2. **Tokens**: how much text goes in and out per request? A token is a piece of a word. 1,000 tokens are about 750 English words.
3. **Money**: tokens multiplied by price, per task and per month.
4. **Waiting time**: time to the first word plus the time to write the answer.

For the clinics:

- 120 clinics with 100 messages a day are **12,000 a day**, about 264,000 in a month of 22 working days. That is tiny for a web server.
- Sorting needs about 800 tokens in and 150 out. A draft needs about 3,000 in (rules, clinic facts, appointments, message) and 400 out.
- Suppose a small model costs $0.10 per million input tokens and $0.50 for output. A middle model costs $1 and $5. Then all messages cost about **$1,360 a month**. The code below shows the sum.
- A draft takes about 5 to 10 seconds. Nobody waits for it, so it runs in the background.

Now the conclusion, which matters more than the numbers. Suppose a usable draft saves two minutes. With 60% usable drafts, that is over 5,000 hours a month. So **model price is not the problem here. Quality is.** You would rather pay for a better model than lose five points of usable drafts.

> [!TIP]
> Always compare the model cost with the cost of the work it replaces, or with the income per user. "$1,360" says nothing alone. "$1,360 against 5,000 hours" is an argument.

### Step 4: Choose the shape, then draw

Think of a ladder. Stand on the lowest step that reaches the target:

1. **No model**: a rule, a database query, a form.
2. **A small classic model** for sorting, if you have labelled examples.
3. **One model call**, with the right data in the prompt.
4. **A workflow**: several fixed steps, some with a model.
5. **An agent**: the model itself decides the next step, again and again.

Each step up adds freedom, cost, waiting time and ways to fail. Say why the lower step isn't enough. For the clinics the steps are always the same, so a workflow fits. An agent would add nothing.

```mermaid
flowchart TD
  A["Patient message"] --> B["Save, put job in queue"]
  B --> C["Rules and small model: topic, urgency"]
  C -->|urgent| D["Top of the staff list, alert"]
  C --> E["Load appointment and clinic facts"]
  E --> F["Middle model writes a draft"]
  F --> G["Checks in code"]
  G --> H["Staff screen: edit and send"]
  D --> H
  H --> I["Store what was sent"]
```

Trace one message aloud. "It is saved first, so nothing is lost if the model is down. The small model sorts it in about a second. The draft follows. The staff see the message immediately, and the draft appears when it is ready."

That last sentence is worth a lot. The system is useful even when the AI part fails.

### Step 5: API and data model

The API is short: post a message, list messages for the staff, send a reply, give feedback. If the client waits for text, say whether you stream it or run a job.

The data model has the usual tables plus five things that AI features need:

| Store | Why |
| --- | --- |
| A **run** for each piece of AI work | Status, time, tokens, cost |
| The **version** of prompt, model, settings | "Since when is it worse?" |
| The **evidence**: ids of the data used | Explain an answer later |
| The model's **output** next to the final result | Every edit is free test data |
| Who **approved** what | Audit, and trust |

Name the source of truth. The patient message and the sent reply are the truth. The draft is only a suggestion, and it can be deleted earlier.

### Step 6: Deep dives

Offer two, and let the interviewer choose. Good candidates for AI systems:

- **Finding the right data**: search quality, permissions, fresh documents.
- **Safe actions**: who may trigger what, confirmation, doing it only once.
- **The border between machine and person**: which cases go to a human, and can they handle that many?
- **Cost and speed**: a small model first, caching, shorter context.
- **Long work**: many steps, crashes, resume.

For the clinics, the first deep dive is urgency. A test gives a surprise here. To show with 95% confidence that you miss fewer than 1% of urgent messages, you need about **300 urgent examples without a single miss**. For "fewer than 1 in 1,000" you need 3,000. Few teams have that.

So you can't prove your way to safety with a test. You **design** for it:

- Fixed rules for words such as "chest pain" run beside the model. Either one can raise the alarm.
- The model can only move a message **up** the list. It never hides one.
- Every message is seen by a person on the same day, whatever the label says.

This is the level a deep dive should reach: the problem, a number, a mechanism, and what is left over.

### Step 7: Evals

Answer three questions in this order:

1. **What do we test on?** Real past messages, checked by staff. Start with about 100, with extra urgent ones, all clinics and languages, and some empty or strange messages.
2. **What blocks a release?** Hard rules first: any missed urgent case in the fixed set blocks. Then a comparison with the live version, case by case.
3. **What do we watch live?** The share of drafts sent without changes, how much text staff edit, and a weekly sample that a nurse reads.

If you can say how the live signal turns into a new test case, you have described a system that gets better.

### Step 8: Failures, safety and privacy

Walk along the arrows of the diagram and ask four questions per model call. A normal design asks only the first two.

- What if it is **down**? Staff answer without a draft, as today.
- What if it is **slow**? A deadline, then show the message without a draft.
- What if it is **wrong**? Checks in code, a person, and a way to correct it.
- What if the input is **hostile**? A message can contain "ignore your rules". The draft step has no tools and no other patient's data, so a fooled model can do very little.

Then privacy in two sentences: which personal data goes to the provider, under which contract, and how long each copy lives. For health data, this can decide the whole design.

### Step 9: Operate, roll out, wrap up

- **Watch**: cost per task, waiting time, error rate, and the quality signal from step 7, per version.
- **Roll out**: two clinics, then twenty, then all. Keep an off switch.
- **Wrap up**: the main decision, its price, and what you would do next. "I chose drafts over automatic replies. It costs staff time. I'd allow automatic replies for opening hours first, once 98% of those drafts go out unchanged."

### The trade-off words

| Pair | In plain words |
| --- | --- |
| Precision or recall | Few false alarms, or few misses? |
| Quality or cost | Which error is worth a better model? |
| Speed or checking | Show words now, or verify first? |
| Freedom or control | Agent, or fixed steps? |
| Automatic or assisted | Who carries the mistake? |
| Provider or own model | Speed to market, or data control? |
| Fresh or cheap | Look it up again, or use a cached copy? |

**Precision** is the share of raised alarms that were right. **Recall** is the share of real cases that you found. You can nearly always trade one for the other.

> [!SENIOR]
> Use one sentence shape for each decision: "I choose **X** over **Y** because of **this target**. It costs **Z**. I'd change my mind if the eval shows **W**." In an AI design, the last part can nearly always be a measurement. That is a gift, so use it.

### How a mobile background helps

You bring strengths that many AI candidates lack. One sentence each is enough:

- You know what 8 seconds of waiting feels like on a phone. So you talk about streaming, progress, and what happens when the user locks the screen.
- You never put a key in an app, and you know old versions live for years. So prompts and models stay on the server.
- You know staged rollouts and remote switches. An AI feature needs exactly those.
- You have designed for "no network". A model that doesn't answer is the same problem with another name.

> [!NOTE]
> **Coming from mobile or backend:** treat the quality target like a crash-free rate. You never promised zero crashes. You agreed on a number, watched it for each release, and stopped the rollout when it fell. Do the same with wrong answers.

## Code examples

You rarely write code in this round, but these small sums stand behind the sentences above. Practise them until you can do them roughly in your head.

### The monthly bill, and what it is worth

```python
from dataclasses import dataclass

@dataclass(frozen=True)
class Call:
    tokens_in: int
    tokens_out: int      # includes hidden thinking tokens
    price_in: float      # dollars per million tokens
    price_out: float

    def dollars(self) -> float:
        return (self.tokens_in * self.price_in
                + self.tokens_out * self.price_out) / 1e6

sort = Call(800, 150, 0.10, 0.50)
draft = Call(3_000, 400, 1.00, 5.00)
messages = 120 * 100 * 22                        # one month
bill = messages * (sort.dollars() + draft.dollars())

print(messages)                                  # -> 264000
print(f"sort ${sort.dollars():.6f}, draft ${draft.dollars():.4f}")
# -> sort $0.000155, draft $0.0050
print(f"${bill:,.0f} a month")                   # -> $1,361 a month
usable = messages * 0.60
print(f"${bill / usable:.4f} per usable draft")  # -> $0.0086 per usable draft
print(f"{usable * 2 / 60:,.0f} hours saved")     # -> 5,280 hours saved
```

Sorting is 3% of the bill. So a cheaper sorter saves nothing, and a better one is affordable.

### Will the provider let you?

Providers limit **tokens per minute**. Suppose half of all messages arrive between 8 and 10 in the morning:

```python
per_minute = 12_000 * 0.5 / 120
tokens = sum(c.tokens_in + c.tokens_out for c in (sort, draft))
print(per_minute, f"{per_minute * tokens:,.0f} tokens a minute")
# -> 50.0 217,500 tokens a minute
```

Compare this with the limit of your account. If it is too much, the queue helps: sorting goes first, drafts may wait ten minutes.

### How many examples prove a rare error?

If the true miss rate were 1%, how likely are 300 correct answers in a row, just by luck?

```python
import math

print(f"{0.99 ** 300:.3f}")                      # -> 0.049

def cases_needed(max_error: float, confidence: float = 0.95) -> int:
    return math.ceil(math.log(1 - confidence) / math.log(1 - max_error))

for limit in (0.05, 0.01, 0.001):
    print(limit, cases_needed(limit))
# -> 0.05 59
# -> 0.01 299
# -> 0.001 2995
```

The shortcut to remember is the **rule of three**: with no errors in *n* cases, the true rate is probably below 3 divided by *n*.

### Can people handle the alarms?

Suppose 1% of the messages are really urgent. The sorter finds 98% of them, and wrongly marks 5% of the normal ones:

```python
def alarms(per_day: int, share: float, found: float, false_alarm: float):
    real = per_day * share
    right = real * found
    wrong = (per_day - real) * false_alarm
    return round(right), round(wrong), right / (right + wrong)

for false_alarm in (0.05, 0.01):
    right, wrong, precision = alarms(12_000, 0.01, 0.98, false_alarm)
    print(f"{right} real, {wrong} false, {precision:.0%} of alarms are real")
# -> 118 real, 594 false, 17% of alarms are real
# -> 118 real, 119 false, 50% of alarms are real
```

"5% false alarms" sounded fine. But urgent cases are rare, so five of six alarms are false, and people stop looking. This surprise appears in almost every design where a model looks for something rare. Do this sum aloud, and you will stand out.

## Pitfalls and interview traps

> [!TRAP]
> **Starting with the agent.** "The agent decides everything" in minute two hides every hard question. Start from the lowest step of the ladder and climb only with a reason.

> [!TRAP]
> **"Accuracy will be 95%."** Of what, measured how, and which 5% is wrong? Name the errors and their cost first. A single number without that is decoration.

> [!TRAP]
> **Evals in the last thirty seconds.** "And then we'd evaluate it" sounds like someone who has never shipped. Reserve the time at the start.

> [!TRAP]
> **Safety by prompt.** "We tell the model not to do it" isn't a control. Say what the code allows, whatever the model writes.

> [!TRAP]
> **Naming tools instead of mechanisms.** "LangGraph, Pinecone and a guardrail library" invites the question "what do they do for you here?". Describe the step first, then name a tool if it helps.

> [!WARNING]
> **Model gossip.** Five minutes about which provider is best this week costs you a deep dive. Say "a middle-sized model, chosen by our own test set", and go on.

## Interview questions

### Q1. How do you start an AI system design question?

I repeat the task in one sentence and ask how it is done today. That one question gives me the baseline, the fallback and often the first users.

Then I ask who sees the output, whether the system may act or only suggest, and which data may leave the company. I write down what is in scope and what isn't.

Before I draw, I set a quality target with the interviewer. I ask what a wrong answer costs. If a wrong answer is annoying, I can move fast. If it costs money or health, I need checks, people and a slower rollout. After about ten minutes I have the scope, the target and the estimate, and every later choice can point back to them.

### Q2. What do you do differently from a normal system design round?

I add three things. First, a quality target, because the component in the middle can be up, fast and wrong. I need a definition of good enough and a price for each error.

Second, evals as part of the architecture. I plan the test set, the gate before a release, and the live signal, as I would plan monitoring.

Third, cost and time per finished task. A model call costs real money and takes seconds, so I estimate tokens as I would estimate queries per second.

The rest stays the same: API, data model, queues, permissions, failure cases. In fact most of the boxes in my diagram are ordinary backend parts. That is where a good AI feature is won or lost.

### Q3. How do you set a quality target when nobody can give you one?

I start from the current process. If people do the work today, I take a few hundred past cases and look at how often they are right. That is the baseline, and it is usually lower than everyone thinks.

Then I list the errors with their cost. For each error I ask: how many per month would you accept before you switch it off? Business people find that easier to answer than "which accuracy do you need?".

From this I write one main number, one or two hard limits, and I say how each will be measured. I also name it as a first version. After two weeks of real use, we adjust it together, and I keep the date and the reason.

### Q4. When would you use an agent in such a design?

When the steps can't be known in advance, the result can be checked, and the value pays for the extra calls. Investigating a rare technical problem across several systems is an example. The next query depends on what the last one showed.

Most business tasks aren't like that. Reading an invoice or answering a delivery question has the same steps every time. A fixed workflow is cheaper, faster and much easier to test.

If I use an agent, I give it a small set of tools, limits on steps, time and money, and a person before any action that can't be undone. In an interview I start with the workflow and say what would push me to an agent. That order shows judgement.

### Q5. How do you estimate cost before there is any traffic?

I build one realistic request by hand. I count instructions, data, history and answer in tokens, and I add hidden thinking to the output. Then I multiply by price and volume.

The parts people forget are the second call of a tool loop, the history that is sent again on each turn, and retries. So I ask how many calls one finished task needs, not one request.

Then I compare the result with something: the staff time it saves, or the income per user. If the model costs one cent and the task is worth two dollars, I stop optimising. If it is a free consumer app, the same cent can kill the product. I say my assumptions aloud, so they can be corrected.

### Q6. What is wrong with this design?

> "The user's question goes to an agent on the largest model. It has a tool that can run any SQL on our database. The system prompt says that it must be careful with private data. We test it by trying some questions, and then we launch."

Almost everything that matters is missing. The tool has far too many rights. Any user can reach any row, because the only protection is a sentence in the prompt. I'd replace it with a few narrow tools that take the user's identity from the session.

There is no quality target and no test set, so nobody can say whether it works or whether tomorrow's change makes it worse. There is no limit on steps or cost. The largest model for every question is slow and expensive, and perhaps not needed. And there is no plan for an outage or a wrong answer.

I'd start with the five most common questions, one narrow tool for each, 50 real test questions, and internal users.

### Q7. How do you choose which parts to dive into?

I pick the parts where the design can fail in a way that hurts, and where there is a real mechanism to explain. In a document assistant that is permissions and search quality. In a support assistant it is actions with money and the handover to a person.

I offer two and let the interviewer choose: "I think the hardest parts are safe refunds and handover. Which one first?" If they want something else, I follow.

I avoid two areas unless asked: the inside of the model, because we don't build it, and prompt wording, because it can't be judged on a whiteboard. In the deep dive I go down to a table, a lock, a check or a number, and I say what my solution still doesn't cover.

### Q8. How do you know that the system works?

At three moments. Before the release, it runs on a fixed set of real cases. Hard rules must pass every time. For the rest I compare the new version with the live one, case by case, and look at the interval, not only at the average.

During the rollout, a small group gets it, and I compare their signals with the others.

After that, I watch what people do: do they send the draft, edit it, ask again, or call a person? These signals are free and honest. In addition, someone reads a small random sample each week, because signals tell me that something is wrong but not what. Every real failure becomes a new test case, so the set grows with the product.

### Q9. Which model would you pick?

I'd name a size and a method, not a favourite. For sorting short messages, a small model. For drafts that people read, a middle one. Then I'd run both on our own test set and compare quality, waiting time and cost per successful task.

Some limits come before quality: where the data may be processed, the contract terms, the languages, whether it reads images, and the context size.

I also say what I'd do about change. The model id is part of a versioned bundle with the prompt and settings. The model sits behind a small interface. When the provider retires it, and that will happen, I run the test set on the next one. That answer stays true next year, and a favourite model name doesn't.

### Q10. The model provider has an outage for two hours. What happens in your design?

That depends on what I decided in step 8, so I'd rather plan it than improvise. First, nothing is lost: the message is saved before any model call.

Then the feature falls back to a simpler form. Staff see messages without drafts. A search shows the matching documents without a summary. A chat offers a contact form and says honestly what is wrong.

A second provider is possible, but not free. The prompt must be tested on it, the contract must allow it, and its limits must be high enough for my full load. For the clinics I wouldn't do it at first, because two hours without drafts is a normal day from last year. For a voice line that takes emergency calls, I would.

### Q11. How do you cover safety without reading out a long list?

I ask three questions about the design in front of me. Does it see private data? Does it read text from strangers? Can it send something out or change something? If all three are true at once, one fooled model can leak data. So I try to remove one of them, or put a person in between.

Then I point at the place where each rule is enforced. Permissions are in the query. Amount limits are in the tool. Confirmation is in the app. None of them is in the prompt.

Last, I say what stays. Prompt injection has no complete solution today, so I limit what a fooled model can do, I log refused actions, and I test with harmless attack samples. That is concrete and takes two minutes.

### Q12. Traffic grows a hundred times. What breaks first?

Usually not the servers. The first limit is the provider's tokens per minute. I'd ask for higher limits early, use a queue with priorities, and send work that can wait through the cheaper batch service.

The second is money. At a hundred times the volume, a prompt that is twice as long as needed is a real budget. Now caching, trimming and a small-model-first cascade are worth the effort.

The third is people. If 10% of the cases go to a human, then a hundred times more cases need a hundred times more humans. So the share that goes to people is the number to improve, and it often decides if the product can grow at all. The database is normally the last thing I worry about here.

### Q13. The CEO wants full automation in the first release. What do you say?

I don't start with no. I ask which cases matter most, and I show what an error looks like with real examples from the test set. That moves the talk from belief to numbers.

Then I offer a path with dates. Release one writes drafts, and every edit gives us data. Release two sends automatically in the two safest categories, once we can show the numbers there. Each further category has the same rule.

This usually works, because it gives the CEO automation sooner than a perfect system would. If the answer is still "everything now", I write down the risk, the expected number of wrong replies per month, and who decided. For anything with health or money, I'd insist on a person in the loop.

### Q14. What separates a senior answer in this round?

Three things. A senior candidate connects quality to money: this error costs two dollars, that one can cost a customer, so I spend my effort there.

They are honest about what isn't proven. "I assume 60% usable drafts. I'd test this in one week with 100 old messages before building anything." Cheap experiments before expensive systems are a strong sign.

And they think about who lives with the system. Who labels the examples, who reads the samples, who gets the alarm, and who may change the prompt? An AI feature without an owner gets worse slowly, and nobody notices. I also leave things out on purpose and say so. A small design that ships and learns beats a complete one on the whiteboard.

## Problem solving

### Problem 1: Estimate a photo feature

An app for second-hand clothes has 40,000 new listings a day. A seller takes three photos, and a model suggests title, category and description. The seller waits on the phone. One photo costs about 1,120 tokens at the default resolution and 560 at the medium one (Gemini models, December 2026). Instructions are 800 tokens, and the output is 300.

Use the example prices from above: small model $0.10 and $0.50, middle model $1 and $5. What do you calculate, and what do you conclude?

#### Solution

```python
def month(photo: int, price_in: float, price_out: float) -> float:
    tokens_in = 3 * photo + 800
    one = (tokens_in * price_in + 300 * price_out) / 1e6
    return one * 40_000 * 30

for name, price_in, price_out in (("small", 0.10, 0.50), ("middle", 1.0, 5.0)):
    for photo in (1_120, 560):
        print(f"{name:6} {photo:5} ${month(photo, price_in, price_out):,.0f}")
print(f"{40_000 / 86_400 * 4:.1f} per second at peak")
```

```text
small   1120 $679
small    560 $478
middle  1120 $6,792
middle   560 $4,776
1.9 per second at peak
```

- The middle model costs ten times as much. The lower resolution saves only about 30%. So first find out if the small model is good enough.
- The seller sees and edits the text, so the errors are cheap. That speaks for the small model.
- The seller waits, so the target is a few seconds. Upload each photo as soon as it is taken, and start the call after the third one, while the seller types the price.
- Measure "published without changes" per category. If shoes are fine and jackets are not, send only jackets to the middle model.

Also mention that prices, sizes and brands on a photo can be misread. Show them as suggestions that the seller confirms.

### Problem 2: Score this mock answer

The question was "design an assistant for a city library". The candidate says: "I'd use a multi-agent system: a planner, a search agent and an answer agent, on the best model. All books go into a vector database. For safety we add guardrails. We use an LLM judge for evals, and target 95% accuracy. It streams the answer." It took 15 minutes. Score it and name the first fix.

#### Solution

Give 0 (missing), 1 (mentioned) or 2 (reasoned):

| Area | Score | Why |
| --- | --- | --- |
| Scope and today's process | 0 | No question asked |
| Quality target | 0 | 95% of what? |
| Estimates | 0 | No traffic, tokens, money |
| Shape and diagram | 0 | Agents without a reason |
| API and data | 0 | "Is this book free?" needs the live catalogue |
| Depth | 0 | No mechanism |
| Evals | 1 | A judge, but no cases, no gate |
| Failures and safety | 1 | "Guardrails" without saying which |
| Rollout and trade-offs | 0 | Nothing chosen against something |

That is 2 of 18. For practice, treat 12 as a pass at senior level, with a 2 in depth and in evals. It is a private scale, not an official one.

The first fix is one question: "What do visitors ask today?" The answer is probably "Is this book available?", "When are you open?" and "Something like this one?". The first is a database query, the second is a fixed text, and only the third needs a model. Suddenly the design is small, cheap and testable.

Practise with a timer, aloud, and record it. Fill in this table while you listen. Then repeat the **same** question a few days later.

## Recap

- Nine steps: scope, quality target, estimates, shape, API and data, deep dives, evals, failures and safety, rollout.
- Ask how the work is done today. It gives you the baseline and the fallback.
- Set the quality target before you draw. Start from the errors and their cost.
- Estimate four things: requests, tokens, money, waiting time. Compare the money with the value.
- Use the lowest step of the ladder that reaches the target: no model, one call, workflow, agent.
- Store runs, versions, evidence, and the model's output next to the final result.
- Rare events need two sums: about 3 divided by *n* for proof, and the share of alarms that are real.
- For each model call ask: down, slow, wrong, or hostile input?
- Controls live in code, not in the prompt.
- Reserve time for evals, and say how a live failure becomes a test case.
