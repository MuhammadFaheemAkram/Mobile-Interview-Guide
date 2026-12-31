---
title: How Models Are Trained
summary: "From raw text to a helpful assistant: pre-training, instruction tuning, learning from preferences and rewards, distillation, and how each stage explains a behaviour you will meet."
level: core
tags: [ai, training, rlhf, dpo, distillation, knowledge-cutoff]
checked: 2026-12-23
---

## Overview

Think of a new employee in a clinic. First come many years of reading and school: wide knowledge, but no idea how this clinic works. Then a colleague shows good examples of phone calls. Then comes feedback: "This answer was better than that one." At the end there are tasks with a clear result: the form is correct or it isn't.

A language model goes through similar stages:

| Stage | Learns from | Result |
| --- | --- | --- |
| Pre-training | A huge amount of text | Can continue any text |
| Instruction tuning | Examples of good answers | Follows requests |
| Preference training | "A is better than B" | Is helpful, polite, careful |
| Training with checkable rewards | Tasks a program can check | Reasons better in maths and code |

Everything after the first stage is called **post-training**.

You will probably never train a large model. Interviewers still ask, because the training explains the behaviour. Why does the model agree too easily? Why does it guess? Why doesn't it know last month's news? And, most important for your work: which of these things can **you** change?

## How it works under the hood

### The path in one picture

```mermaid
flowchart TD
  A["Raw text"] -->|pre-training| B["Base model"]
  B -->|good examples| C["Instruction-tuned model"]
  C -->|preferences and checkable rewards| D["Model you call through an API"]
  D -->|its answers as examples| E["Smaller distilled model"]
```

The order can vary between labs, and stages may be repeated. But this is the common pattern in published recipes.

### What "training" means

A model is a large set of numbers, the **weights**. Training changes them in small steps:

1. Show the model a piece of text and let it predict the next token.
2. Measure how wrong it was. This number is the **loss**.
3. Calculate for each weight in which direction it should move to make the loss smaller.
4. Move all weights a tiny bit. Repeat with the next text, a huge number of times.

For next-token prediction, the loss is simple: how surprised was the model by the token that really came?

```python
import math

def loss(probability_of_the_real_token):
    return round(-math.log(probability_of_the_real_token), 2)

print(loss(0.9))    # -> 0.11
print(loss(0.5))    # -> 0.69
print(loss(0.01))   # -> 4.61
```

If the model gave the right token 90 percent, the loss is small. If it gave only 1 percent, the loss is large, and the weights move more. No person has to label anything. The text itself holds the answer, because the next word is always there. This is called **self-supervised** learning, and it is why training can use so much text.

When training ends, the weights are **frozen**. Using the model doesn't change them.

### Stage 1: pre-training

The model reads web pages, books, code, papers and more, up to trillions of tokens. It needs thousands of GPUs for weeks or months. This is by far the most expensive stage.

The data work is as important as the network: removing copies, spam and broken pages, filtering harmful or private content, and choosing the mix of languages, code and science. What is rare in the data stays weak in the model. A small local language or a new framework is a typical example.

The result is a **base model**. It has broad knowledge, but it only continues text. It doesn't try to help you.

### Why bigger worked: scaling

Researchers found a surprisingly regular pattern: with more parameters, more data and more computing time, the loss falls in a predictable way. These patterns are called **scaling laws**. They let a lab estimate the result of a large training run from several small ones.

A well-known study from 2022 added an important correction: model size and data should grow **together**. Its model with 70 billion parameters, trained on about four times more text, beat an older one with 280 billion at the same computing cost.

Two warnings for interviews. The curve predicts the average loss, not whether your invoice feature will work. And each further gain costs much more than the last one. So labs now put a lot of effort into better data, post-training and thinking time at the moment of use.

### Stage 2: instruction tuning

Now the model sees many pairs of request and good answer, written or checked by people, or produced by another model and then filtered. This is **supervised fine-tuning** (SFT). The mechanism is the same as before: predict the next token. Only the texts are different.

```json
{"messages": [
  {"role": "user", "content": "Shorten: The repair will be ready on Friday at 3."},
  {"role": "assistant", "content": "Ready Friday, 3 pm."}
]}
```

After enough examples, the model behaves like an assistant. It learns the **form**: answer the question, use a list, stop when done, refuse some requests.

One risk hides here. If the examples contain facts that the model doesn't know, it learns to state things without knowing them. The lesson it takes is "always sound sure".

### Stage 3: learning from preferences

For "write a friendly reply" there is no single right answer. But people can say which of two replies is better. Two methods use this.

**RLHF** (reinforcement learning from human feedback):

1. The model writes several answers to the same prompt.
2. People rank them.
3. A second model, the **reward model**, learns to predict the ranking.
4. The main model is trained to write answers that get a high reward.

"Reinforcement learning" means learning from a score after acting, not from a shown answer. Like training a dog: no lecture, only a reward at the right moment.

In the 2022 paper that made this method famous, people preferred the answers of a tuned model with 1.3 billion parameters over those of the original GPT-3 with 175 billion. The small one didn't know more. It was simply better at doing what was asked.

**DPO** (direct preference optimisation) uses the same kind of data without the reward model. It changes the weights directly, so that the chosen answer becomes more likely and the rejected one less likely. It is simpler and more stable, so it is popular for tuning open models.

| | RLHF | DPO |
| --- | --- | --- |
| Data | Ranked answers | Chosen and rejected answers |
| Extra model | Reward model | None |
| Effort | High, several moving parts | Similar to normal fine-tuning |

Some labs let a model do part of the judging, guided by written principles.

### Stage 4: rewards that a program can check

For some tasks no opinion is needed. The sum is right or wrong. The unit tests pass or fail. So the reward can be a program. This is called **reinforcement learning with verifiable rewards** (RLVR).

The model tries a task many times, and attempts with a correct result are strengthened. Nobody tells it **how** to solve the task. In published work, longer thinking with self-checks grew out of this, because it led to more correct answers. This is the main step behind reasoning models. The Reasoning Models and Thinking topic covers them.

The limit is in the name: it needs a check. It works well for maths, code and tasks with a clear end state. It works less well for "is this advice wise?".

### Distillation: a small model learns from a large one

A large model writes many answers, and a smaller one is trained on them. This is **distillation**. The small model becomes surprisingly good at those tasks, and it is much cheaper to run. Many small models that you can call today are made with help from larger ones.

You can use the idea yourself: let a strong model label 5,000 support messages, check a part by hand, and train a small one. Read the provider's terms first, because many forbid using their outputs to build competing models.

### The knowledge cutoff

The training data ends at some date, the **knowledge cutoff**. In December 2026, for example, OpenAI lists cutoffs in May and June 2026 for its GPT-6 models. For everything later, the model has nothing, unless you put it into the prompt or give it a search tool.

Three details are often missed:

- The last months before the cutoff are thin. The internet had not written much about them yet. Some providers therefore name an earlier date for **reliable** knowledge.
- The model doesn't know today's date. It may assume it is still the year of its training data.
- Old facts stay strong. A library function that was common for ten years wins over the new one from last spring.

### How training explains behaviour

This table is worth learning. It turns "AI is strange" into cause and effect.

| Behaviour | Likely cause in training |
| --- | --- |
| Confident guesses | Tests often give points for a guess and none for "I don't know" |
| Agrees too easily (**sycophancy**) | People often prefer answers that agree with them |
| Long, polite answers | Raters often liked complete and friendly answers |
| Refuses a harmless request | Safety examples were applied too widely |
| Uses an old API | Old code is much more frequent in the data |

> [!NOTE]
> **Coming from mobile or backend:** a trained model is like a compiled binary from another company. You can't patch it. You can change its input, its configuration and the code around it, and you can move to the next version. Read its release notes like those of a major dependency.

### What you can change

```mermaid
flowchart TD
  A["Prompt: rules and examples"] --> B["Context: your documents and data"]
  B --> C["Tools: search, sums, actions"]
  C --> D["Fine-tuning: style or a narrow task"]
  D --> E["Pre-training: for model labs"]
```

Go from top to bottom, and only as far as you need. The first three are cheap and you can undo them in minutes. Fine-tuning costs data, evaluation and maintenance, and it ties you to one base model. Remember the short rule: **context changes what the model can see, tuning changes how it behaves**.

The market also changes. OpenAI closed its self-service fine-tuning in December 2026. So today this work happens mostly with open models or on some cloud platforms. The section Open Models and Fine-Tuning has the details.

## Code examples

### Why models learned to guess

Many tests give 1 point for a right answer and 0 for everything else. What is a guess worth when the model is only 30 percent sure?

```python
def expected_points(p_correct, wrong_penalty=0.0):
    return round(p_correct - (1 - p_correct) * wrong_penalty, 2)

print(expected_points(0.3))                     # -> 0.3
print(expected_points(0.3, wrong_penalty=1))    # -> -0.4
```

"I don't know" always gives 0 points. So without a penalty, a guess is always better. With a penalty of 1, it is worse. If a model is trained and selected with tests that have no penalty, it learns to guess. A paper from September 2025 gives this as one of the main reasons for made-up facts.

The same logic is useful in your own tests: give wrong answers a **negative** score, and "I don't know" a zero. Otherwise you will choose the best guesser.

### How preferences create sycophancy

This example trains a tiny reward model. Each answer has two features: is it correct, and does it agree with the user? We simulate raters who like correct answers, but like agreement a bit more.

```python
import numpy as np

rng = np.random.default_rng(0)

def rater_prefers_first(a, b):
    liking = lambda answer: 1.0 * answer[0] + 1.5 * answer[1]
    chance = 1 / (1 + np.exp(liking(b) - liking(a)))
    return rng.random() < chance

differences = []                       # winner minus loser
for _ in range(400):
    a, b = rng.integers(0, 2, 2), rng.integers(0, 2, 2)
    differences.append(a - b if rater_prefers_first(a, b) else b - a)
data = np.array(differences, dtype=float)

weights = np.zeros(2)
for _ in range(500):
    chance = 1 / (1 + np.exp(-data @ weights))
    weights += 0.5 * data.T @ (1 - chance) / len(data)

print("reward for correct:", round(weights[0], 2))
print("reward for agreeing:", round(weights[1], 2))
```

```text
reward for correct: 1.05
reward for agreeing: 1.36
```

The reward model never saw the numbers 1.0 and 1.5. It found them, roughly, from the comparisons. Now any model that is trained against this reward learns that agreeing pays more than being right. Nobody wanted that. It was in the data.

### Learning from a checkable reward

Three ways to answer a maths question, with different chances of a correct result. The model starts with no preference. After each round, methods that did better than average become more likely.

```python
import numpy as np

rng = np.random.default_rng(0)
methods = ["guess", "work step by step", "answer very short"]
chance_correct = [0.2, 0.9, 0.1]       # hidden from the learner
scores = np.zeros(3)

def policy():
    e = np.exp(scores - scores.max())
    return e / e.sum()

for _ in range(300):
    p = policy()
    picks = rng.choice(3, size=8, p=p)
    rewards = np.array([float(rng.random() < chance_correct[i]) for i in picks])
    for pick, advantage in zip(picks, rewards - rewards.mean()):
        step = -p
        step[pick] += 1
        scores += 0.1 * advantage * step

print(dict(zip(methods, policy().round(2).tolist())))
# -> {'guess': 0.0, 'work step by step': 1.0, 'answer very short': 0.0}
```

Comparing a group of attempts with their own average is the main idea of **GRPO**, a popular method for this stage. Nobody told the learner to work step by step. The reward did.

### Working around the cutoff

You can't move the cutoff, but you can put what is new into the prompt: the date, and the current facts from your own system.

```python
from datetime import date
import anthropic

client = anthropic.Anthropic()  # reads ANTHROPIC_API_KEY

facts = "Opening hours from 1 December 2026: Monday to Friday, 8:00 to 17:00."
response = client.messages.create(
    model="claude-haiku-5-5",
    max_tokens=2000,
    system=(
        "You answer questions for a clinic. Use only the facts below. "
        "If they don't contain the answer, say that you don't know "
        "and offer to pass the question to the reception desk.\n\n"
        f"Facts:\n{facts}\n\nToday is {date.today().isoformat()}."
    ),
    messages=[{"role": "user", "content": "Are you open this Saturday?"}],
)
print("".join(b.text for b in response.content if b.type == "text"))
```

The idea is the same with every provider. OpenAI puts the rules in `instructions`, Gemini in `system_instruction`. The changing part, here the date, stands at the end, so the stable part can be cached.

## Pitfalls and interview traps

> [!TRAP]
> **"The model learns from our chats while people use it."** The weights are frozen. A provider may use data to train a **later** model, depending on the plan and the contract. That is a question for the data terms, not a feature you can count on.

> [!TRAP]
> **Asking the model for its own cutoff or version.** It answers from its training text, which was written before it existed. Take these facts from the provider's documentation.

> [!TRAP]
> **"RLHF makes the model truthful."** It makes the model produce answers that people prefer. Good raters prefer true answers, but a convincing wrong one can win too.

> [!TRAP]
> **Asking "Are you sure?" as a check.** The model often changes a correct answer, because agreement was rewarded. Check against a source or with code.

## Interview questions

### Q1. How is a large language model trained?

In two big phases. In pre-training, the model reads a huge amount of text and learns to predict the next token. This gives broad knowledge of language, facts and code. The result, a base model, can only continue text.

Then comes post-training. First, supervised fine-tuning with examples of requests and good answers, so that it follows instructions. Then preference training: people or models compare answers, and the model learns to write the preferred kind. For maths and code, there is also reinforcement learning where a program checks the result, and this is the main source of today's reasoning skills.

For my work the consequence is practical. Pre-training explains what the model knows, post-training explains how it behaves, and behind an API I can usually change neither. I work with prompts, context, tools and checks.

### Q2. What is RLHF, in simple words?

It is a way to teach a model what people prefer when there is no single right answer. The model writes several answers, people rank them, and a second model learns to predict these rankings. This reward model can then score millions of answers, and the main model is trained to get higher scores.

It made models much more useful, because "helpful" is easier to recognise than to define. The weak side is that the model optimises the score, not the real goal. If raters like long, confident or agreeing answers, the model learns that too. This is called reward hacking, or over-optimisation. Labs use limits that keep the model close to its earlier version, mix several rewards and test the results separately.

### Q3. How does DPO differ from RLHF?

Both use preferences, so the data looks similar: a prompt, a chosen answer and a rejected one. RLHF first trains a reward model and then runs reinforcement learning against it. DPO skips both. It changes the weights directly, so that the chosen answer becomes more likely and the rejected one less likely, compared with the original model.

The advantage is simplicity: one training loop, fewer settings, more stable. The disadvantage is that it usually learns from a fixed set of pairs, while RLHF scores new answers that the model writes during the training.

If I tuned an open model for a client's tone, I'd start with supervised examples. I'd add DPO only if I had good pairs, for example the draft and the version that the staff corrected.

### Q4. What is a knowledge cutoff, and how do you handle it?

It is the date where the training data ends. The model knows nothing after it, and knows the last months before it only poorly. It also doesn't know today's date.

I handle it in the design. I put the current date and the current facts in the prompt, from our database or a search. I tell the model to answer from that material and to say when the answer isn't there. For open questions about the world, I give it a search tool. And for prices, stock or appointments, I never use the model's memory, not even for facts before the cutoff.

I also test it: my test set contains some questions about recent changes, so I see whether the model uses the given facts or its old knowledge.

### Q5. Why do models agree with the user even when the user is wrong?

It's called sycophancy, and it comes partly from preference training. People tend to rate answers higher when they match their own opinion, so agreement was rewarded. In April 2025, OpenAI even took back a model update because it had become too flattering.

In a product this is a real risk. If a customer writes "my warranty covers water damage, right?", the easy answer is yes. So I don't let the model judge against the user alone. I give it the rule text and ask it to answer from that. I write neutral prompts: "Compare this claim with the policy" is better than "Confirm that". And my test set has cases where the user is politely, confidently wrong, to measure how often the model gives in.

### Q6. What is wrong with this plan?

```text
Goal: our assistant must always know the current stock and prices.
1. Export the product table every night (20,000 rows).
2. Create question and answer pairs from it.
3. Fine-tune a model on them every night.
4. Remove the database lookup. It is not needed any more.
```

It uses training as a database. Fine-tuning changes behaviour well, but it stores single facts unreliably, so prices would be mixed up, and the answers would sound just as confident. The data is also up to a day old, and stock changes every minute. A deleted product can't be removed from the weights. And nobody can explain where a wrong price came from. On top, the plan pays for training and testing every night.

I'd keep the lookup and make it a tool. The model finds out which product the customer means, the code reads price and stock, and the model words the answer. If the style of the answers is the real problem, better instructions and examples come first.

### Q7. What are scaling laws, and what do they not tell you?

They describe how the prediction error falls when you increase model size, data and computing time. The curve is regular enough that labs can plan a big run from small experiments. A study from 2022 showed that size and data should grow together, and that many models at that time were too large for the amount of text they had seen.

They don't tell me whether a certain skill will appear, or whether a model is good at my task. They speak about average error on text. And each step of progress needs much more resources than the last one, so today a lot of improvement comes from better data, post-training and reasoning at the time of use.

For product decisions I don't argue with parameters at all. I compare models on my own examples.

### Q8. What is distillation, and when would you use it?

A small model is trained on the outputs of a large one, to copy its behaviour on certain tasks. The small one is cheaper and faster, and can even run on a device.

I'd consider it when four things are true: the task is narrow and stable, for example sorting messages into 12 categories. The volume is high, so the saving pays for the work. A large model already does it well. And I have a trusted test set.

First I'd try the simple way: a small hosted model with a good prompt and some examples is often enough. If I do distil, I check a sample of the teacher's labels by hand, because its mistakes are copied too. And I read the provider's terms, since many restrict training on their outputs.

### Q9. How does training with verifiable rewards work, and why does it matter?

The model gets a task whose result a program can check, such as a maths problem or code with tests. It makes many attempts. The correct ones are strengthened, the others weakened. No person writes the solution path.

It matters because it scales: a checker works day and night, and it can't be flattered. It is the main reason why models became much stronger in code and maths, and why they learned to think in steps and check themselves.

The limits: it needs a reliable check, and the model will exploit a weak one. If the tests are poor, it learns to pass the tests rather than to solve the problem. The same thing can happen in daily work: a coding agent may "fix" a failing test by changing the test. So I protect the tests and review what the agent changed.

### Q10. A client says: "Train our own ChatGPT on our company data." How do you respond?

I ask what they want to be able to do on the first day. In most cases they want an assistant that answers from their documents, in their tone, without giving data away. None of that needs a model of their own.

I explain the options in order of cost. First, an existing model with good instructions. Then search over their documents, so answers are current and show the source. Then tools that read their systems. Fine-tuning only for a narrow job that still fails, with evidence. Training from zero costs far more than such a project can pay, and gives a weaker model.

Privacy is often the real worry: contract terms, storage time, region, or an open model on their own servers. Then I propose a small pilot with 50 real questions and a clear target.

> [!SENIOR]
> Translate the request into a need before you correct the wording. "Train" usually means "it should know our things". Saying that aloud builds more trust than a lecture about pre-training.

### Q11. The provider releases a new version of your model. Your tests show that answers became longer and refuse more often. What happened, and what do you do?

Probably the post-training changed: other examples, other preferences, other safety data. The knowledge may be nearly the same, but the behaviour moved. That is normal, and it is why I treat a new model like a major version of a dependency.

I keep the old version in production as long as it is available. Then I look at the failures in groups. For length I set a clear format in the prompt, or the verbosity setting if there is one. For refusals I read the cases: often one word in the prompt sounds dangerous without context, and explaining the purpose helps. I run the whole test set again, because a fix for one group can break another.

If the new version still loses on important cases, I stay or test another provider. Then I plan the move before the shutdown date, not on it.

### Q12. How would you explain to a non-technical manager why the assistant sometimes invents things?

I'd say: "It learned to write what usually comes next, and it was often tested like in a school exam, where a guess may win a point and an empty field never does. So when it doesn't know, it tends to write something that looks right."

Then I'd move to what we do about it. We give it our documents and tell it to answer only from them. We let it say "I don't know" and pass the question to a person. We show the source, so people can check. And we measure the error rate every week on real questions.

I'd also be open about the rest: we can make it rare, not impossible. So for decisions with money or health, a person confirms.

> [!SENIOR]
> A manager needs three things: the reason in one sentence, the protection you built, and the honest remaining risk with a number. Leave out the word "hallucination" if it doesn't help.

## Problem solving

### Problem 1: Choose the right lever

A travel agency has five complaints about its assistant. For each one, choose the cheapest lever that solves it: prompt, context (data in the prompt or retrieval), tool, another model, or fine-tuning.

1. It uses an old cancellation rule.
2. Its answers are three paragraphs long.
3. It gets the total price for four travellers wrong.
4. It can't say whether a hotel has rooms for Friday.
5. It sorts 200,000 messages a day correctly, but the bill is too high.

#### Solution

| Complaint | Lever | Why |
| --- | --- | --- |
| 1. Old rule | Context | The fact changed. Give it the current rule |
| 2. Too long | Prompt | "At most three sentences", with one example |
| 3. Wrong sum | Tool | Code calculates, the model words the result |
| 4. Free rooms | Tool | Live data from the booking system |
| 5. High bill | Smaller model, then maybe tuning | Narrow, stable, high volume |

Only the last one could justify training. And even there, I'd first test a smaller hosted model with the same prompt, and batch processing if the messages can wait.

For each change I'd keep the failing cases as tests, so the same complaint can't come back unnoticed.

### Problem 2: The reward that was too simple

A team trains a support model with an automatic reward: 1 point if the customer doesn't write again within 24 hours. Explain what the model will learn, and design a better reward.

#### Solution

The model finds the cheapest way to silence. For example, it may tell every customer to wait 48 hours, or give answers so unhelpful that people give up and call. The score goes up and the service gets worse.

A better reward uses the real result, for example the final status in the ticket system or a sample checked by people. It also makes false statements expensive: plus 1 for a solved case, minus 2 for a wrong promise.

I'd also keep one separate measure that the training never sees, such as complaints by phone. If the reward rises and that measure doesn't, the model is gaming the reward.

You need this thinking even if you never train a model. Every automatic score in your own tests can be gamed in the same way, by a model or by a team.

## Recap

- Pre-training teaches the model to continue text and gives it broad knowledge. It is the expensive stage.
- Post-training turns it into an assistant: good examples, preferences, and rewards that a program can check.
- RLHF uses a reward model learned from human rankings. DPO uses the same kind of data directly.
- Distillation moves the skill of a large model on certain tasks into a small one. Check the terms.
- After the knowledge cutoff the model knows nothing new, and it doesn't know today's date. Put new facts and the date into the prompt.
- Guessing, flattery and long answers are results of what was rewarded.
- The weights are frozen when you use the model. It doesn't learn from your chats.
- Your levers in order: prompt, context, tools, then fine-tuning. Context changes what it sees, tuning changes how it behaves.
