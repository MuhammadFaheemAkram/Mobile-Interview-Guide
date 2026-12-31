---
title: LoRA and Training Data
summary: "How a small adapter changes a large model, built in numpy, then the part that decides success: dataset format, quality, splits, overfitting, a training config read line by line, and shipping."
level: advanced
tags: [ai, lora, qlora, training-data, overfitting, peft, trl]
checked: 2026-12-23
---

## Overview

A chain of repair shops wants a small model to turn a technician's short notes into a neat report. They have 2,000 good reports from the past. The open model has 8 billion weights. Changing all of them needs several large graphics cards and creates a new 16 GB file for each attempt.

**LoRA** (low-rank adaptation) avoids that. The original weights stay frozen. You train a small set of extra numbers beside them, often less than one percent of the model. The result is an **adapter**: a file of some megabytes that changes the behaviour of the base model.

Picture a printed textbook with a transparent sheet on each page. You write corrections on the sheets. The book stays clean. You can take the sheets off, or use different sheets for another class.

In interviews you should be able to explain three things:

1. Why such a small file can change a large model.
2. Why the data decides more than the settings.
3. How you know that the training worked, and how you ship the result.

Whether you should tune at all is the question of the When to Fine-Tune topic. Here we assume that the answer was yes.

## How it works under the hood

### The idea in one formula

A layer of the model is a large table of numbers, the matrix `W`. Normal fine-tuning changes every number in it. LoRA leaves `W` alone and adds the product of two thin matrices:

```text
new behaviour = W + (alpha / r) x B x A

W:  4096 x 4096   frozen          16,777,216 numbers
A:    16 x 4096   trained             65,536 numbers
B:  4096 x 16     trained             65,536 numbers
```

The inner size `r` is called the **rank**. It limits how complicated the change can be. A rank of 16 means that the change consists of 16 simple patterns.

Why is that enough? The base model already knows language, facts and logic. You only want to move its behaviour a little in one direction. Such a change is much simpler than the model itself.

Two details that interviewers like:

- `B` starts with zeros. So at the first step the model behaves exactly like the original.
- `alpha` scales the effect. With `alpha = r` the factor is 1.

```mermaid
flowchart LR
  X["Input"] --> W["Frozen W"]
  X --> A["A, thin"]
  A --> B["B, thin"]
  W --> S["Sum"]
  B -->|times alpha / r| S
  S --> Y["Output"]
```

### Three ways to train

| Way | What is trained | Memory for an 8B model |
| --- | --- | --- |
| Full fine-tuning | All weights | Far more than the model itself |
| LoRA | The adapter, base in 16 bits | About 22 GB |
| **QLoRA** | The adapter, base in 4 bits | About 6 GB |

The last column shows minimum values from the documentation of Unsloth, a popular training library (December 2026). Longer texts and larger batches need more.

QLoRA is LoRA on a base model that is stored with 4 bits. The adapter itself is trained with higher precision. It makes training possible on one ordinary graphics card. It's somewhat slower and a bit less exact.

### What the trainer does with one example

You give a conversation. The trainer turns it into tokens with the **chat template** of the model, and the model predicts each next token. The difference from the correct token is the **loss**. Small steps then move the adapter in the direction that lowers the loss.

One detail decides much: **which tokens count**. The model shouldn't learn to write the technician's notes. It should learn to write the report. So the loss should cover only the answer. This is called **loss masking**.

With the `prompt` and `completion` format, the TRL library does this by default. With the `messages` format it trains on the whole text, unless you set `assistant_only_loss=True`.

### The dataset: one example per line

The usual format is **JSONL**: a text file with one JSON object per line.

```json
{"prompt": [
   {"role": "system", "content": "Write a repair report."},
   {"role": "user", "content": "ip13 screen repl, touch ok, 45min"}],
 "completion": [
   {"role": "assistant", "content": "Device: iPhone 13\nWork: ..."}]}
```

It's shown on several lines here only for reading. The system prompt and the shape of the input must be **exactly** what you will send in production. A model that was trained with one prompt and used with another loses a part of what it learned.

### Quality rules that matter more than settings

- **Correct.** Every answer is one that you would send to a customer today. The model copies mistakes faithfully.
- **Consistent.** If two people write reports in two styles, the model learns a mixture. Agree on rules first.
- **Complete.** All kinds of cases, including rare ones and those where the right answer is "information is missing".
- **Realistic.** Inputs as they really arrive, with typing errors and abbreviations.
- **Clean.** No duplicates, no personal data, nothing you have no right to use.

Reading 100 random examples yourself is the best hour of the whole project.

### Splits without leaks

You need three separate parts:

| Part | Used for | Typical size |
| --- | --- | --- |
| Training | Learning | 80 percent |
| Validation | Watching the training, choosing the best moment | 10 percent |
| Test | The final judgement, looked at rarely | 10 percent, better labelled by hand |

A **leak** means that the same information is in two parts. A random split over lines is a typical cause: the same customer or the same text template appears on both sides. So split by **group**, for example by shop or customer. If the task changes over time, use the newest weeks as the test set.

### Overfitting, and how to see it

**Overfitting** means that the model learns the examples by heart and not the pattern. You see it in two curves:

- training loss goes down, validation loss goes down: it is learning
- training loss goes down, validation loss goes **up**: it is memorising

Stop at the lowest point of the validation loss. Other signs: whole sentences from the training data in the answers, or the model now writes a repair report when somebody only says hello.

> [!NOTE]
> **Coming from mobile or backend:** the adapter is a build product. Source files are the dataset, the config and the exact version of the base model. Put those three under version control with a checksum, and you can build the adapter again. If you keep only the adapter, you have a binary without source code.

## Code examples

### LoRA from scratch

We take a small frozen matrix `W` and a hidden "true" change. The change has rank 3. Can thin matrices learn it from examples? The factor `alpha / r` is 1 here, so it doesn't appear in the code.

```python
import numpy as np

SIZE = 64
rng = np.random.default_rng(0)
W = rng.normal(0, 0.1, (SIZE, SIZE))                       # the frozen base
change = rng.normal(0, 0.1, (SIZE, 3)) @ rng.normal(0, 0.4, (3, SIZE))

def make_data(n, noise=0.0):
    X = rng.normal(size=(n, SIZE))
    return X, X @ (W + change).T + rng.normal(0, noise, (n, SIZE))

class LoRA:
    def __init__(self, rank):
        self.A = np.random.default_rng(1).normal(0, 0.1, (rank, SIZE))
        self.B = np.zeros((SIZE, rank))                    # no effect at first

    def __call__(self, X):
        return X @ W.T + (X @ self.A.T) @ self.B.T

    def step(self, X, Y, rate=0.3):
        error = (self(X) - Y) / len(X)
        grad_b = error.T @ (X @ self.A.T)
        grad_a = self.B.T @ error.T @ X
        self.B -= rate * grad_b                            # W is never touched
        self.A -= rate * grad_a

def loss(model, X, Y):
    return round(float(np.mean((model(X) - Y) ** 2)), 4)
```

Now we train with different ranks:

```python
X, Y = make_data(500)
print("before training:", loss(LoRA(1), X, Y))
for rank in (1, 2, 3, 8):
    model = LoRA(rank)
    for _ in range(500):
        model.step(X, Y)
    print(f"rank {rank}: {model.A.size + model.B.size} of {W.size} numbers, "
          f"loss {loss(model, X, Y)}")
```

```text
before training: 0.315
rank 1: 128 of 4096 numbers, loss 0.1805
rank 2: 256 of 4096 numbers, loss 0.0744
rank 3: 384 of 4096 numbers, loss 0.0
rank 8: 1024 of 4096 numbers, loss 0.0
```

With rank 3 the loss disappears, because the hidden change has rank 3. A lower rank can't express it. A higher one doesn't help any more. In reality nobody tells you the right rank, so you start with 16 or 32 and compare.

### Merging the adapter

For production you can add the change into the weights once. Then no extra calculation is left.

```python
merged = W + model.B @ model.A
print(np.allclose(X @ merged.T, model(X)))    # -> True
```

### Watching it overfit

The same task, but only 60 examples with some noise, and a rank that is larger than needed:

```python
train, valid = make_data(60, noise=0.3), make_data(500, noise=0.3)
model = LoRA(rank=16)
for step in range(401):
    if step in (0, 10, 40, 100, 400):
        print(f"step {step:3}: train {loss(model, *train):.3f}, "
              f"validation {loss(model, *valid):.3f}")
    model.step(*train, rate=0.1)
```

```text
step   0: train 0.456, validation 0.404
step  10: train 0.104, validation 0.229
step  40: train 0.062, validation 0.185
step 100: train 0.051, validation 0.190
step 400: train 0.039, validation 0.250
```

The best moment is around step 40. After that, the training number still improves, while new examples get worse. If you only watch the training loss, you ship the worst version.

### How big is a real adapter?

The table sizes below are those of an 8B model of the Llama 3 family with 32 layers.

```python
SHAPES = {"q": (4096, 4096), "k": (4096, 1024), "v": (4096, 1024),
          "o": (4096, 4096), "gate": (4096, 14336), "up": (4096, 14336),
          "down": (14336, 4096)}

def adapter_numbers(rank, layers=32):
    return rank * layers * sum(a + b for a, b in SHAPES.values())

for rank in (8, 16, 64):
    n = adapter_numbers(rank)
    print(f"rank {rank}: {n / 1e6:.0f}M = {n / 8.03e9:.2%}, {n * 2 / 1e6:.0f} MB")
```

```text
rank 8: 21M = 0.26%, 42 MB
rank 16: 42M = 0.52%, 84 MB
rank 64: 168M = 2.09%, 336 MB
```

### Check the data before you pay for a GPU

A small program finds most problems in seconds.

```python
import hashlib, json, re

LINES = [json.dumps({"prompt": [{"role": "user", "content": p}],
                     "completion": [{"role": "assistant", "content": c}],
                     "shop": s})
         for p, c, s in [
             ("ip13 screen repl", "Device: iPhone 13\nWork: screen", "north"),
             ("IP13 screen  repl", "Device: iPhone 13\nWork: display", "south"),
             ("battery s22", "", "north"),
             ("call anna@example.com", "Device: unknown\nWork: none", "east"),
         ]]

def problems(lines):
    seen, found = {}, []
    for number, line in enumerate(lines, 1):
        row = json.loads(line)
        prompt = row["prompt"][-1]["content"]
        answer = row["completion"][0]["content"]
        key = re.sub(r"\s+", " ", prompt.lower()).strip()
        if not answer.strip():
            found.append((number, "empty answer"))
        if re.search(r"\S+@\S+\.\w+", prompt + answer):
            found.append((number, "e-mail address"))
        if key in seen:
            found.append((number, f"same input as line {seen[key]}"))
        seen.setdefault(key, number)
    return found

print(*problems(LINES), sep="\n")
```

```text
(2, 'same input as line 1')
(3, 'empty answer')
(4, 'e-mail address')
```

Look at lines 1 and 2 again. The same input has two different answers, "screen" and "display". That isn't only a duplicate. It's a missing rule in your style guide.

### Split by group

A hash of the shop name decides the part. The same shop always lands in the same part, also next month with new data.

```python
def part(group: str) -> str:
    number = int(hashlib.sha256(group.encode()).hexdigest(), 16) % 100
    return "train" if number < 80 else "valid" if number < 90 else "test"

shops = [f"shop-{i}" for i in range(300)]
counts = {}
for shop in shops:
    counts[part(shop)] = counts.get(part(shop), 0) + 1
print(sorted(counts.items()))
```

```text
[('test', 38), ('train', 243), ('valid', 19)]
```

The parts are only roughly 80, 10 and 10 percent, which is fine with 300 groups. With only five shops, a part may even stay empty. Then assign the groups by hand.

### A training config, line by line

This fragment needs a GPU and the libraries `trl`, `peft` and `transformers`. It wasn't run here. The names and defaults were checked against the TRL 1.20 and PEFT documentation in December 2026, except the options for evaluation, saving and the best checkpoint (`eval_...`, `save_...`, `load_best_model_at_end`, `metric_for_best_model`). Look those up in the version you install.

```python
import torch
from peft import LoraConfig
from transformers import BitsAndBytesConfig
from trl import SFTConfig, SFTTrainer

lora = LoraConfig(
    r=16,                          # rank: how complex the change may be
    lora_alpha=16,                 # factor alpha / r, here 1
    target_modules="all-linear",   # all large tables, not only attention
    lora_dropout=0.05,             # a little noise against memorising
    task_type="CAUSAL_LM",         # a model that writes text
)
four_bit = BitsAndBytesConfig(     # this block turns LoRA into QLoRA
    load_in_4bit=True,
    bnb_4bit_quant_type="nf4",
    bnb_4bit_compute_dtype=torch.bfloat16,
)
```

The second half controls the training itself:

```python
config = SFTConfig(
    output_dir="runs/report-v3",
    learning_rate=2e-4,              # about 10x the value for full tuning
    num_train_epochs=3,              # how often it sees every example
    per_device_train_batch_size=2,
    gradient_accumulation_steps=8,   # 2 x 8 = 16 examples for one step
    max_length=2048,                 # longer examples are cut!
    eval_strategy="steps", eval_steps=50,       # default is no evaluation
    save_strategy="steps", save_steps=50,
    load_best_model_at_end=True,     # lowest validation loss, not the last
    metric_for_best_model="eval_loss",
    seed=7,
)
trainer = SFTTrainer(
    model="your-org/base-model-8b", args=config,
    train_dataset=train_rows, eval_dataset=valid_rows,
    peft_config=lora, quantization_config=four_bit,
)
trainer.train()
trainer.save_model("adapters/report-v3")
```

Three lines cause most of the trouble:

- `max_length` has a default of 1,024 tokens. Longer examples lose their **end**, and the end is the answer. Count your tokens first.
- `eval_strategy` is off by default. Then you never see overfitting.
- `learning_rate` too high makes the text strange, too low changes nothing. It's the first setting to vary.

### Shipping it

There are two ways. **Merge** the adapter into the base model and deploy one large file: simple and fast. Or keep it **separate** and let the server load it beside the base model. Then many adapters can share one GPU.

```bash
vllm serve your-org/base-model-8b \
  --enable-lora \
  --lora-modules report-v3=/models/adapters/report-v3 \
  --max-lora-rank 16
```

The client chooses the adapter by using its name as the model: `model="report-v3"`. A rollback is another name in your configuration. vLLM can also load adapters while it runs, but its documentation advises against that in production, for security reasons.

> [!SENIOR]
> An adapter belongs to **one exact base model**. With another version of the base, it loads with an error or, worse, gives strange text. So write the base version, dataset checksum, config and test score into one small file next to the adapter. In a year, that file answers the question "can we still rebuild this?".

## Pitfalls and interview traps

> [!TRAP]
> **Believing the loss.** A low loss says that the model predicts the reference texts well. It doesn't say that the reports are right. Judge with a task metric on the test set: correct device, correct parts, no invented work.

> [!TRAP]
> **A different prompt in production.** Trained with one system text, used with another, or served with another chat template. The effect of the training fades, and everybody blames the data.

> [!TRAP]
> **"Rank 128 is better than 16."** A higher rank gives more room, and also more room to memorise. With few examples it often makes things worse. Compare on the validation set.

> [!TRAP]
> **Only happy examples.** If every example contains a full report, the model invents missing parts. Add inputs with gaps, and answers such as "Parts: not stated".

## Interview questions

### Q1. What is LoRA?

A way to fine-tune a large model by training only a small addition. The original weights stay frozen. Next to each large matrix I put two thin ones. Their product is the change.

For an 8B model with rank 16, that's about 42 million numbers instead of 8 billion, half a percent. The file has about 84 MB.

The advantages: much less memory for training, small files, and several adapters for one base model. I can also remove it and have the original again. It works because the change is much simpler than the model: the base already knows language and only has to move in a few directions. The limit is capacity. For a huge dataset the small addition might not be enough. For typical business tasks it is.

### Q2. What is the difference between LoRA and QLoRA?

In both, only the adapter is trained. In QLoRA, the frozen base model is stored with 4 bits instead of 16. So an 8B model can be trained with around 6 GB of graphics memory and not with more than 20.

It costs some speed and a little precision. For a first experiment I'd take QLoRA, since it runs on a cheap card. If the final quality matters and the budget is there, I compare it with normal LoRA.

One detail for later: an adapter that was trained on the 4-bit base should be tested in exactly the form in which it will run. If I merge it into the 16-bit model and then quantise again, small differences appear.

### Q3. How do you build a good training dataset?

I start with rules: what does a perfect answer look like, and what happens in unclear cases? Then two people label the same 50 inputs. Where they disagree, the rules are improved.

Then I collect real inputs, remove personal data and duplicates, and make sure that all categories and the difficult cases are there. The answers come from experts, or from a strong model with a check by people.

I look at the balance: if 90 percent are screen repairs, the model becomes weak at the rest. And I include cases in which the right answer is to say that something is missing. At the end I read 100 random examples myself. I always find something.

### Q4. How do you notice overfitting, and what do you do?

I watch two curves. If the training loss falls and the validation loss begins to rise, the model is memorising. I also see it in the answers: copied sentences, or it forces the learned format on inputs where it makes no sense.

First I simply take the version from the lowest point of the validation loss. Then I train with fewer passes over the data. More and more varied examples are the best cure. A lower rank, a lower learning rate or a little dropout also help.

I check the split at the same time. If validation loss never rises at all and both numbers are extremely good, I suspect a leak between the parts.

### Q5. Which training settings matter most?

The data comes first, honestly. After that, the learning rate. For LoRA a value around 2e-4 is a common start. Too high, and the model gets damaged. Too low, and nothing happens.

Second, the number of passes, called epochs: one to three. More usually means memorising. Third, the rank, 16 or 32. Fourth, which layers get an adapter. Today the usual advice is all large layers, not only attention.

And two settings that aren't about quality but about bugs: the maximum length, which can cut off the answers, and evaluation during training, which TRL doesn't do by default. I change one setting at a time and log every run.

### Q6. What is wrong with this training plan?

```text
Data: 1,200 tickets, all from one very good technician
Split: shuffle all lines, last 10 percent = test
Training: 15 epochs, rank 128, no evaluation during training
Result: training loss 0.04. "Excellent, we release on Friday."
```

Nearly everything points to memorising. 15 passes over 1,200 examples with a high rank give the model time and room to learn them by heart. The very low training loss confirms it. Nobody looked at a validation loss.

The data shows only one person's inputs. Notes from other technicians, with other abbreviations, will be new to the model.

The split by lines may leak: similar tickets from the same device batch are on both sides. And there is no real quality measure. I'd collect data from several shops, split by shop, use at most three epochs with rank 16, stop at the best validation loss, and count correct fields on a test set checked by hand.

### Q7. What is loss masking, and why does it matter?

It means that only some tokens count for learning. In a conversation I want the model to learn the assistant's answer. The user's text and the system prompt are only the condition.

Without masking, the model also practises writing user messages and repeats of the system prompt. With long prompts and short answers, most of the training effort goes into the wrong part. For a classifier, 500 tokens of prompt stand against 3 tokens of answer.

In TRL, the format with prompt and completion masks the prompt by default. With plain message lists I have to switch on training for assistant turns only. I check it once by printing which tokens are used, because a mistake here gives no error.

### Q8. Merge the adapter or keep it separate?

Merging adds the change to the weights. I get one normal model that every server can run, with no extra calculation. It fits when I have one adapter and simple operations.

Separate adapters fit when I have several: one per task or per customer. They share one base model on the GPU, and each costs only some megabytes. Changing versions is fast. The server must support it, and requests become a little slower.

For a product with one tuned task I'd merge, quantise and run my test set on that final file. For a platform with 30 customers I'd keep them separate. In both cases I store the original adapter, since I can't get it back out of the merged file.

### Q9. How do you evaluate an adapter before release?

With three groups of tests. First the task: a fixed test set from shops that weren't in training, with a real metric, such as the share of reports with all fields correct. I compare with the old system and with the base model plus a good prompt.

Second, side effects: does it still answer normal questions, refuse what it should refuse, and handle empty or strange input?

Third, the way it will really run: same quantisation, same server, same prompt. I measure latency there too.

Then it goes live in small steps. A sample of the real answers is checked each week, because the inputs will change and the adapter won't.

### Q10. (Senior) Each of 50 customers wants a model with their own style. How would you design it?

I first test whether style needs training at all. A style guide and three examples per customer in the prompt might be enough. That is much easier to run for 50 customers.

If not, one base model with an adapter per customer. They share the GPU, and the adapter's name is chosen on the server from the login, never by the client. Otherwise one customer could use the model of another.

Training must be a pipeline: check data, train with fixed settings, compare with the prompt version, and release only if it's better. No hand work for each customer.

I also plan the change of the base model from the start, because then 50 adapters must be built again. So all 50 datasets must be stored, with permission and a rule for deletion when a customer leaves.

### Q11. (Senior) A customer asks you to delete their data. It was used for training. What now?

A trained model has no row that I can delete. That's why I think about it before training: remove personal data first, use only data with permission, and record which dataset version went into which adapter.

With this record I know which adapters are affected. If the data belongs to one customer's own adapter, I delete the adapter and the dataset. If it was part of a common one, the clean answer is to remove the examples and train again. With LoRA that is hours, not months. This is one more argument for a repeatable pipeline.

What the law requires in a certain case is a question for the client's lawyer. My part is to tell them early that "we just train on everything" makes such requests expensive.

### Q12. (Senior) The new adapter is better on average, but worse on one category. Do you release it?

It depends on what a mistake costs there. If battery safety notes got worse, no, even if the average is higher. If it's a rare harmless category, maybe.

First I check whether the difference is real: with 15 cases in that category, two more errors can be chance. If I'm not sure, I label more examples of it.

Then I look for the reason. Often there were few or contradicting examples. Adding 50 good ones and training again takes a day.

As a middle way, I could release and send that category to the old system. But it makes the system more complex, so I'd put an end date on it. I write the decision down with the numbers for each category, so that nobody finds out later by surprise.

## Problem solving

### Problem 1: Will it be cut?

Your examples have a system prompt of 350 tokens, notes of 100 to 600 tokens and reports of 200 to 900 tokens. The colleague left `max_length` at its default of 1,024. What happens, and how do you check it?

#### Solution

The longest example has 350 + 600 + 900 = 1,850 tokens. Everything beyond 1,024 is cut at the end. Prompt and notes already take 950, so only 74 of the 900 report tokens are left. The model learns that reports stop in the middle, and **there is no error message**.

```python
import numpy as np

rng = np.random.default_rng(1)
total = 350 + rng.integers(100, 601, 2000) + rng.integers(200, 901, 2000)
print("cut:", f"{(total > 1024).mean():.0%}")
print("limit that keeps all:", int(total.max()))
```

```text
cut: 80%
limit that keeps all: 1830
```

This uses evenly spread random lengths. With real data, count the tokens with the tokenizer of the base model and look at the longest 5 percent. Then set `max_length` to 2,048, and drop or shorten the few examples above it. If memory gets tight, use a smaller batch with more accumulation steps.

### Problem 2: Read the curves

Three runs with the same data. Validation loss at each evaluation:

| Step | Run A | Run B | Run C |
| --- | --- | --- | --- |
| 50 | 1.20 | 0.90 | 1.31 |
| 100 | 0.95 | 0.78 | 1.30 |
| 150 | 0.84 | 0.85 | 1.29 |
| 200 | 0.79 | 1.02 | 1.29 |

One run has a learning rate of 2e-6, one 1e-4, one 5e-4. Which is which, and what do you do next?

#### Solution

- **Run C** hardly moves: the learning rate is too low, 2e-6.
- **Run B** learns fast, is best at step 100 and then gets worse: 5e-4. It memorises early.
- **Run A** falls steadily and is still falling at step 200: 1e-4.

Next: let run A continue until it stops falling, and save the best point. Take run B at step 100 as a second candidate. Then compare both on the test set with the **task metric**. The difference between 0.78 and 0.79 in loss says nothing about which one writes better reports.

Also repeat the winner with another seed. If two seeds differ more than A and B do, the choice between them doesn't matter, and your time is better spent on data.

## Recap

- LoRA freezes the model and trains two thin matrices beside each large one. Rank 16 on an 8B model is about 0.5 percent of the numbers.
- The rank limits how complex the change can be. Start with 16 and compare.
- QLoRA stores the frozen base in 4 bits, so an ordinary graphics card is enough.
- Data decides: correct, consistent, complete, realistic and clean. Read 100 examples yourself.
- Use the same prompt and chat template in training and production, and train only on the answer.
- Split by group, not by line. A leak gives beautiful numbers that aren't true.
- Rising validation loss means memorising. Keep the best point, not the last one.
- Check `max_length`: cut answers cause no error.
- Merge for one task, keep adapters separate for many. Either way, test the exact version that will run.
- Store base version, data, config and score together. The adapter is a build product.
