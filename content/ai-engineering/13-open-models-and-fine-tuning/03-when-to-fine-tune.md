---
title: When to Fine-Tune
summary: "The ladder from prompt to tuning, good and bad reasons, SFT, DPO, RFT and distillation in plain words, who still offers it in December 2026, and what a tuned model really costs."
level: senior
tags: [ai, fine-tuning, distillation, sft, dpo, rft, decision]
checked: 2026-12-23
---

## Overview

A travel agency sorts 900,000 messages a month into 40 categories. The prompt has grown to three pages: definitions, exceptions, examples. It works, but every message pays for those three pages again. And a small model still confuses "change my flight" with "cancel my flight".

This is a real case for **fine-tuning**: you continue the training of a finished model with your own examples, so that its behaviour changes. Afterwards the small model knows the categories without three pages of explanation.

An everyday picture: a prompt is a note that you give to a temporary worker every morning. Fine-tuning is training that worker for some weeks. The training makes sense when the job is always the same and there is a lot of it. It makes no sense for a job that changes next month.

Interviewers like this topic, because it separates people who want to do something impressive from people who solve the problem at the lowest cost. The best candidates talk for most of the answer about what they would try **before** tuning.

Why RAG is the better tool for facts is covered in the RAG, Long Context or Fine-Tuning topic. Here we look at the decision, the methods and the total cost. How the training works inside follows in the LoRA and Training Data topic.

## How it works under the hood

### The ladder

Climb one step at a time, and only when your test set shows that the step below isn't enough.

```mermaid
flowchart TD
  A["1. Clear prompt and schema"] --> B["2. Examples in the prompt"]
  B --> C["3. Retrieval and tools"]
  C --> D["4. Better model or more effort"]
  D --> E["5. Fine-tuning"]
```

| Step | Time to try | Undo |
| --- | --- | --- |
| Prompt, schema | Hours | Minutes |
| Examples | Hours | Minutes |
| Retrieval, tools | Days | Hours |
| Another model | Hours, with a test set | Minutes |
| Fine-tuning | Weeks, with data and tests | A new release |

Step 4 surprises many people. A larger model costs more per request, but no training and no upkeep. At a small volume it's the cheapest solution.

### Good reasons

- **A fixed behaviour that is hard to describe.** The tone of a brand, a special report style, 40 categories with fine borders. You can show it with 1,000 examples more easily than explain it.
- **Cost at high volume.** A small tuned model does the narrow job of a large one, with a short prompt.
- **Speed.** Short prompt, small model, short output.
- **It must run in a small place**: on your own server or a device, where a large model doesn't fit.

All good reasons have the same shape: **narrow, stable, frequent, measurable**.

### Bad reasons

| What people say | What usually helps |
| --- | --- |
| "It should know our products" | Retrieval or a tool |
| "It invents things" | Sources, checks, permission to say "I don't know" |
| "The JSON is sometimes broken" | Structured output |
| "Our data makes us special" | First find out which task fails |
| "It should stop saying X" | Prompt, or a check in code |
| "The prompt is too expensive" | Prompt caching, a shorter prompt |

The last one deserves a calculation. If the long part is always the same, prompt caching can take away most of its price in one afternoon.

### The three methods

**SFT, supervised fine-tuning.** You show pairs: this input, this good answer. The model learns to imitate. It's the normal case and the right start.

**DPO, direct preference optimisation.** You show an input with **two** answers, a better and a worse one. The model learns the difference. It fits when "better" is easy to choose but hard to write down, such as tone, length or politeness. Usually it comes after SFT.

**RFT, reinforcement fine-tuning.** You give a task and a **grader**, a program that scores answers. The model tries many answers, and good scores are strengthened. It fits tasks with a checkable result: a sum, a valid query, code that passes tests.

| Method | Data for one example | Main risk |
| --- | --- | --- |
| SFT | Input and ideal answer | It copies your mistakes too |
| DPO | Input, better and worse answer | It learns a side effect, such as "longer wins" |
| RFT | Input and a grader | It finds a hole in the grader |

> [!NOTE]
> **Coming from mobile or backend:** SFT is like onboarding with finished pull requests. DPO is like code review with "this version, not that one". RFT is like giving somebody only the test suite. And as with a test suite, a lazy test will be passed in a way you didn't want.

### Distillation

In **distillation**, a large model (the **teacher**) creates the training answers, and a small model (the **student**) learns from them. Technically it's SFT. Only the source of the data is different.

It's the most useful form for application engineers, because you often have thousands of real inputs but no answers. The steps:

1. Collect real inputs, cleaned of personal data.
2. Let the strong model answer them, with your best long prompt.
3. Filter: check by code, compare several answers, let a person read a sample.
4. Train the small model with a **short** prompt.
5. Compare teacher and student on a test set that people labelled.

Two limits. The student copies the teacher's mistakes. And many providers forbid using their outputs to build competing models. Read the terms before step 2. An open-weight teacher with an open licence such as Apache 2.0 avoids most of the question.

### Who still offers it

The market shrank in 2026. State of **December 2026**:

| Where | What |
| --- | --- |
| OpenAI | Self-serve tuning closed on 15 December 2026. Tuned models run until their base model retires |
| Google Cloud | Supervised tuning for several Gemini 3 models |
| AWS Bedrock | Nova, Llama 3 and a few others. Only one old Claude model, Claude 3 Haiku |
| Together AI, Fireworks | Open models, SFT and DPO |
| Tinker | You write the training loop, they run the GPUs |
| Yourself | TRL, Unsloth or Axolotl on a rented GPU |

Apple also stopped: its toolkit for tuning the on-device model works for the 26 versions of its systems, but not for iOS 27 and later.

This is a strong argument in an interview. If you tune, prefer an **open-weight base model** and keep the data and the training script. Then a closed service costs you a week and not the product.

### The real cost

The training run itself is cheap. A small model with 2,000 examples often costs a few dollars. The rest is not:

- **Data**: collecting, labelling, cleaning. Usually the largest part.
- **Evaluation**: a test set and the time to look at failures.
- **Hosting**: a tuned model may need its own instance, which costs money while idle.
- **Repeating**: new categories, a new base model, drifting inputs. Plan two or three rounds a year.
- **Slower changes**: a new rule was one line in a prompt. Now it's data, training, tests and a release.

> [!SENIOR]
> The most expensive part is a team that can no longer change its mind quickly. As long as the product is still finding out what it needs, a prompt is an advantage. Tune **after** the categories and rules have been stable for some months. By then you also have real data from production.

### Evidence before you start

Ask for these five things. If one is missing, tuning is too early.

1. A test set of real cases with trusted answers, separate from the training data.
2. The score of the best prompt on the best affordable model, **and** on the small model.
3. A list of the failures that shows a **pattern**. Random errors point to bad labels.
4. A volume that pays for the work.
5. A name: who looks after data, tests and the next round?

Then run a small experiment with about 100 to 500 good examples. If the test result doesn't move, more data of the same kind rarely saves the idea.

## Code examples

### Does it pay?

The agency compares two designs. Today: a mid-size model at $1 and $5 per million tokens, with 900 tokens of prompt per message. Later: a tuned small model at $0.40 and $1.60, with 250 tokens.

```python
def monthly(requests, tokens_in, tokens_out, price_in, price_out):
    return requests * (tokens_in * price_in + tokens_out * price_out) / 1_000_000

def pay_back_months(setup, saving, upkeep):
    net = saving - upkeep
    return round(setup / net, 1) if net > 0 else None

for volume in (900_000, 300_000):
    today = monthly(volume, 900, 60, 1.00, 5.00)
    tuned = monthly(volume, 250, 40, 0.40, 1.60)
    months = pay_back_months(setup=4_500, saving=today - tuned, upkeep=350)
    print(f"{volume:,}: saves ${today - tuned:.0f} a month, pays back in {months}")
```

```text
900,000: saves $932 a month, pays back in 7.7
300,000: saves $311 a month, pays back in None
```

The setup of $4,500 is mostly working time for data and tests. The upkeep is the monthly share of the next training rounds. With a third of the volume, the project never pays back, although the model is "seven times cheaper".

Before you believe the first line, calculate a third design: the same prompt with caching, or with a cheaper model that isn't tuned.

### Distillation with a filter

The teacher here is a small fake, so the example runs without a key. In real life it's a call to a strong model. We ask three times and keep only messages with a full agreement.

```python
from collections import Counter

LABELS = {"booking", "refund", "luggage", "other"}

def teacher(text, attempt):                    # stands in for a strong model
    if "bag" in text:
        return "luggage"
    if "money back" in text:
        return "refund" if attempt != 1 else "Refund request"
    if "cancel" in text:
        return ["booking", "refund", "booking"][attempt]
    return "booking" if "flight" in text else "other"

def label(text, attempts=3):
    answers = [teacher(text, a) for a in range(attempts)]
    votes = Counter(a for a in answers if a in LABELS)
    if not votes:
        return None, 0.0
    best, count = votes.most_common(1)[0]
    return best, round(count / attempts, 2)
```

An answer outside the list counts as no vote. So `"Refund request"` lowers the agreement instead of creating a new category.

```python
messages = ["Where is my bag?", "I want my money back",
            "Can I book a flight to Rome?", "Please change or cancel my flight"]

train, review = [], []
for text in messages:
    best, agreement = label(text)
    target = train if agreement == 1 else review
    target.append((text, best, agreement))

print(len(train), "for training")
for row in review:
    print("person decides:", row)
```

```text
2 for training
person decides: ('I want my money back', 'refund', 0.67)
person decides: ('Please change or cancel my flight', 'booking', 0.67)
```

The second message in the review list is the valuable one. It shows a hole in the category definitions: what happens with "change **or** cancel"? Solve that first. Otherwise you train the confusion into the model.

Agreement isn't correctness. A teacher can be wrong three times in the same way. So a person also reads a random sample of the "easy" ones.

### A grader for RFT, and its hole

Task: calculate the refund for a ticket. The model should end with `ANSWER: <number>`.

```python
import re

def grade_naive(answer: str, expected: str) -> float:
    return 1.0 if expected in answer else 0.0

def grade(answer: str, expected: str) -> float:
    found = re.findall(r"^ANSWER: (\d+(?:\.\d{2})?)$", answer, re.MULTILINE)
    return 1.0 if len(found) == 1 and found[0] == expected else 0.0

honest = "The fee is 20 percent of 150.\nANSWER: 120"
cheat = "It could be 100, 110, 120, 130 or 140."
for name, text in (("honest", honest), ("cheat", cheat)):
    print(name, grade_naive(text, "120"), grade(text, "120"))
```

```text
honest 1.0 1.0
cheat 1.0 0.0
```

With the naive grader, listing many numbers is a winning strategy, and training will find it. This is called **reward hacking**. Before every RFT run, try to cheat your own grader for half an hour.

## Pitfalls and interview traps

> [!TRAP]
> **Starting with "we will fine-tune it".** Interviewers wait for this. Name the task, the measured failure and the cheaper steps first. Then tuning sounds like a decision and not like a wish.

> [!TRAP]
> **Training to add knowledge.** Examples teach a manner of answering. Single facts stick badly, can't be updated and come out with full confidence.

> [!TRAP]
> **Comparing the tuned small model with its own weak prompt.** The fair opponent is the best prompt on the best affordable model. Many projects lose their reason in that comparison, and it's better to learn this in week one.

> [!TRAP]
> **Training on chat logs as they are.** Logs contain the mistakes of the old system, personal data and jokes. The model learns all of it. And a tuned model can repeat rare training texts, so personal data must be removed before training.

> [!TRAP]
> **Forgetting safety.** Tuning can also weaken refusals and careful behaviour that the base model had, even with harmless data. Repeat your safety tests after every training run.

## Interview questions

### Q1. What is fine-tuning, in simple words?

Continuing the training of a finished model with my own examples. The weights change a little, so its normal behaviour changes: a format, a tone, or how it sorts messages into our categories.

The difference to a prompt is where the instruction lives. A prompt is sent again with every request, and I can change it in a minute. After tuning, the behaviour is inside the model. Requests can be shorter and cheaper, but a change needs new data, a new training run and new tests.

So I use it for narrow, stable and frequent tasks. For knowledge that changes I use retrieval, because a trained fact can't be updated or cited.

### Q2. What do you try before fine-tuning?

First I look at 50 failures and group them. Then I climb a ladder. A clearer prompt with exact definitions, and structured output for the format. Next, a few good examples, maybe chosen for each request. If information is missing, retrieval or a tool. Then a stronger model or more reasoning effort.

After each step I run the same test set. Very often one of the first two steps is enough.

If a pattern of errors remains and the volume is high, tuning is the next step. By then I also have the things that it needs: a test set, clear definitions and a baseline. So nothing of this work is lost.

### Q3. Explain SFT, DPO and RFT.

SFT learns from pairs of input and ideal answer. It imitates. I start there.

DPO learns from comparisons: for the same input, this answer is better than that one. It's useful for style and politeness, where people can choose more easily than write a perfect answer. It needs no separate reward model.

RFT learns from a score. The model tries, a program grades, and good attempts are strengthened. It needs a result that can be checked, like a number or passing tests.

The risks differ too. SFT copies errors in the data. DPO can learn a side effect, for example that longer is better. RFT finds every weakness in the grader.

### Q4. What is distillation, and when is it worth it?

A strong model produces answers for many real inputs, and a small model is trained on them. The small one then does this one task almost as well, at a fraction of the price and faster.

It's worth it when the task is narrow, the volume is high, and the strong model already does it well. I also need a test set labelled by people, since I can't judge the student only with the teacher's answers.

I filter the data: rule checks, agreement over several answers, and a person reads a sample. And I check the provider's terms first. Many don't allow training a competing model with their outputs. With an open-weight teacher this is easier.

### Q5. How much data do you need?

Less than most people think, but better than most people have. For a narrow task, I start with 100 to 500 examples to see whether the result moves at all. A solid version often has one to a few thousand.

Quality counts more than number. 500 checked examples that cover all categories and the difficult borders beat 20,000 raw log lines.

I find the answer with a learning curve: train with 250, 500 and 1,000 examples and measure each. If the curve still rises, more data helps. If it is flat, the problem is somewhere else: unclear labels, a base model that is too small, or a task that needs information the input doesn't contain.

### Q6. What is wrong with this proposal?

```text
Goal: our support bot should know the current prices and opening hours.
Plan:
1. Export all 80,000 chats and the price list
2. Fine-tune a small model on everything, every Sunday
3. Judge the result by asking it 10 questions
```

The method doesn't fit the goal. Prices and opening hours are facts that change, and training stores them unreliably. On Monday morning a price changes, and the bot gives the old one with full confidence until next Sunday. A tool that reads the price table solves this.

The data is a problem too. 80,000 raw chats contain personal data, wrong answers from the past and old prices that contradict the new ones.

Ten questions aren't a test, and a new model every week needs an automatic one before release. I'd propose a prompt, a search over the help pages and one price tool. That is ready in days, and I'd measure it on 100 real questions.

### Q7. A provider closes its fine-tuning service. What does this mean for you?

It's not theoretical. OpenAI closed its self-serve tuning in December 2026. Existing models still answer, but only until their base model is retired.

If I have such a model in production, I make a list with dates, and test whether a current model with a good prompt already reaches the same score. New small models often do.

If not, I train an open-weight model with my old data. That's possible only if I kept everything: training data, test set, prompts, settings. So my rule is that the **data** is the asset, and the tuned model is a build product that I can create again. It lives in version control with its recipe, like code.

### Q8. When is a larger model better than a tuned small one?

When the volume is low, the task still changes, or the inputs are very mixed. A larger model costs more per request, but nothing up front. For 5,000 requests a month, the difference may be $20. No training project can win against that.

It also handles surprises better. A tuned model is strong in the middle of its training data and weaker at the edges. If customers suddenly write about a new topic, the large model still gives a sensible answer.

My usual path is to launch with the larger model, log real cases and learn where the borders are. If volume grows and the task becomes stable, I distil it. Then I also have the training data already.

### Q9. How do you prove that the tuned model is better?

I compare three candidates on the same test set: the current system, the untuned small model with the best prompt, and the tuned model. The test set was never used for training, and I check for near-duplicates.

I look at the total, and at each category, because an average can hide that a rare but expensive category got worse. I calculate an interval for the difference. With 100 cases, two points are noise.

Then cost and latency per request, measured, and the safety tests again. If all of that looks good, the model runs in shadow mode next to the old one for a week. Then it takes a small part of the real traffic.

### Q10. Can you combine fine-tuning with RAG?

Yes, they solve different problems. Retrieval brings the current facts into the prompt. Tuning teaches the model what to do with them: which format, how to cite, when to say "not in the documents".

If I do this, the training examples must look like the real situation, including the retrieved text, and including cases where the text doesn't contain the answer. Otherwise the model learns to answer from memory.

But I'd build RAG first and measure it. Most errors in such systems come from search. If the right passage wasn't found, a tuned model only makes a nicer wrong answer.

### Q11. (Senior) A client insists on "a model trained on our data". What do you do?

I ask what they expect to be different afterwards. Usually there is a real wish behind it: it should know their documents, sound like them, or keep data inside the company. Each has a different solution, and training is seldom the first.

Then I show it. In a few days I build a prototype with their documents and a good prompt, and measure it on 50 questions that they give me. Most clients are happy at that point.

If they still want training, for marketing for example, I explain cost and upkeep in numbers. I offer a small experiment with a fixed price and a clear condition: we only go on if it beats the prototype on the same test. I'd rather lose the larger order than deliver something that hurts them.

### Q12. (Senior) How do you decide the right moment to move from prompt to tuning?

I look at three curves. Changes: how often did we edit rules or categories in the last three months? If every week, it's too early. Volume and cost: does the saving pay for data, tests and upkeep within about half a year? Quality: do we have a stable group of failures that better prompts no longer reduce?

When all three say yes, I plan a limited experiment of two weeks with a stop condition. The prompt version stays in place as a fallback.

I also check the team. Somebody must own data and the next training round. Without an owner, a tuned model gets worse silently, because the world changes and the model doesn't.

### Q13. (Senior) Your tuned classifier was excellent in spring. In autumn, support complains. What happened?

Probably the inputs changed: new products, a new season, another language. The model learned the world of spring. A large model with a prompt gets definitions that we update. This one doesn't.

I take 200 recent messages, let people label them and compare the score with spring. Then I look at which categories fell, and whether new kinds of message appear.

Short term, I send uncertain messages and the affected categories to a larger model. Then I add new examples and train again, with the old test set **plus** a new one. For the future: a monthly labelled sample, an alert when the distribution of categories moves, and a fixed place for new examples to come in.

## Problem solving

### Problem 1: Tune or not?

Decide for each case, with one reason and the first step.

1. A library wants short book descriptions in its own special style, 200 a month.
2. A delivery company extracts addresses from 3 million messages a month. A large model does it well, a small one misses flat numbers.
3. A school wants the assistant to know the timetable.
4. A shop gets replies that are too long and too formal.

#### Solution

| Case | Decision | First step |
| --- | --- | --- |
| 1 | No, far too few | Six good descriptions as examples in the prompt |
| 2 | Yes, probably | Distil: the large model labels, code checks, people read a sample |
| 3 | No, these are facts that change | A tool that reads the timetable |
| 4 | No, not yet | Say the length and tone in the prompt, with two examples |

Case 2 has all four signs: narrow, stable, frequent, measurable. Still try one thing first: a better schema with a separate field `flat_number` and three examples. If the small model then finds the flat numbers, the project is finished on the first day.

### Problem 2: Plan a two-week experiment

Your team wants to replace a large model with a tuned small one for sorting messages. Write a plan with stop conditions.

#### Solution

1. **Day 1 to 2: baseline.** Test set of 400 real messages, labelled by two people. Measure the large model, and the small one with the best prompt. **Stop** if the small model already reaches the agreed target: no tuning needed.
2. **Day 3 to 5: data.** The large model labels 3,000 other messages. Keep the ones that agree, let people decide on the rest. Fix category definitions that cause arguments.
3. **Day 6 to 7: training.** Three runs with 500, 1,000 and 2,000 examples.
4. **Day 8: test.** Score by category, cost, latency, safety. **Stop** if the best run improves the small model by less than five points (with 400 messages, less can be noise), or if any expensive category gets worse.
5. **Day 9 to 10: shadow run** on live messages without effect for users. Compare the differences by hand.

At the end there is a one-page decision with the numbers, the yearly cost and the name of the owner. "We don't tune" is a good result as well: it cost two weeks and not a year.

## Recap

- Climb the ladder: prompt, examples, retrieval and tools, a better model, then tuning. Measure after every step.
- Good cases are narrow, stable, frequent and measurable. Facts that change are never a reason.
- SFT imitates, DPO learns from comparisons, RFT learns from a grader. Try to cheat your grader before the model does.
- Distillation lets a strong model create training data for a small one. Filter the data and read the provider's terms.
- The training run is cheap. Data, tests, hosting and repeated rounds cost the money.
- Services close: OpenAI's self-serve tuning ended in December 2026. Prefer open-weight bases, and keep data and recipe.
- Compare with the best prompt on the best affordable model, not with a weak baseline.
- Start with 100 to 500 examples. If nothing moves, more of the same rarely helps.
- No owner for data and tests means no fine-tuning.
