---
title: Debugging and Improving Prompts
summary: "A repeatable way to fix prompts: reproduce, group failures, change one thing, compare on a test set, use optimisers with care, and move a prompt to a new model without surprises."
level: senior
tags: [ai, prompting, debugging, evals, optimisation]
checked: 2026-12-23
---

## Overview

A customer sends a screenshot: the assistant of a small online shop approved a return that the rules don't allow. A developer opens the prompt, adds "IMPORTANT: always check the return period!", tries the message once, sees a good answer and deploys. A week later, valid returns are refused.

This is the normal way prompts get worse. Each fix is tested on one example, and nobody sees what it broke. After thirty fixes the prompt is long, contradicts itself, and people are afraid to touch it.

Prompts can be debugged like software, with one important difference: **the same input can give different outputs**. One good answer proves little. So the method has two habits at its centre:

- Look at many failures before changing anything.
- Compare versions on a fixed set of examples, not on a feeling.

Interviewers love this topic, because the question "your prompt gives bad answers, what do you do?" quickly shows who has run such a system. The weak answer is a list of prompt tricks. The strong answer is a process.

## How it works under the hood

### The loop

```mermaid
flowchart TD
  A["Reproduce the exact call"] --> B["Collect 30 to 100 cases"]
  B --> C["Group the failures by cause"]
  C --> D["Fix the largest group with one change"]
  D --> E{"Better on the test set, nothing important broken?"}
  E -->|yes| F["Release and watch"]
  E -->|no| C
  F --> B
```

A **test set** here is a list of real inputs, each with the expected answer or with checks that a good answer must pass. The Evals section covers how to build one properly. For this work, 30 honest examples are far better than none.

### Step 1: Reproduce the exact call

You can't debug "the assistant said something strange". You need the complete request that was sent:

- the final text after all variables were filled in, not the template
- prompt version, model id and settings (effort, output limit)
- history, retrieved documents and tool results
- the full response, including the **stop reason** (why the model stopped)

Then send it again, five or ten times. If it fails every time, you have a clear bug. If it fails 2 times in 10, you have a **rate**, and you need repeated runs to see an improvement.

Read the filled-in text slowly before anything else. Very often the answer is there: an empty variable, a document cut in half, two rules that disagree.

### Step 2: Find out whose fault it is

Many "prompt problems" are not in the prompt.

| What you see | Likely cause | First check |
| --- | --- | --- |
| Confident but wrong fact | The fact was not in the context | Search the sent text for it |
| Answer stops in the middle, or is empty | Output limit reached | Stop reason |
| Right idea, wrong format | Format only described in words | Use structured output |
| Rule ignored | Contradiction, or buried in long text | Search for the opposite rule |
| Good yesterday, bad today | Model, data or template changed | Compare two logged requests |
| Wrong only sometimes | Unclear border case | Would two people agree? |

The last row matters most. If two colleagues give different answers, the model isn't broken. Your definition is.

### Step 3: Group failures, then count

Read each failure and write one plain sentence about what went wrong. Don't use fixed categories yet. After 30 to 50 notes, similar ones form groups. This is called **error analysis**.

Counting changes your priorities. The case that a manager complained about may be a group of one, while a boring date problem causes 40% of all failures.

### Step 4: Change one thing

Write the expected effect down first: "adding a rule for sale items should fix group A and change nothing else". Then change only that. If you change the rule, the example and the model together, a better score teaches you nothing about which one helped.

Prefer the kind of change that fits the cause:

1. **Missing information:** add it to the context.
2. **Unclear rule:** rewrite the rule and give the reason.
3. **Contradiction:** delete one side.
4. **Hard border case:** add one example of that border.
5. **Must never happen:** move it into code.

Number 3 is the most neglected. Prompts grow because adding feels safe. Try deleting too: remove a rule and see if the score changes.

### Step 5: Compare in pairs

Run the old and the new version on the same examples. The average hides the important part, so list what was **fixed** and what **broke**. "82% to 86%" may mean 4 fixed and 0 broken, or 14 fixed and 10 broken. The second version needs a much closer look.

> [!NOTE]
> **Coming from mobile or backend:** think of a crash report. You want the exact state (reproduce), you group crashes by cause and not by user (group), you fix the top one, and a regression test stays behind. The new part is that a test is no longer simply green or red. It passes 9 times out of 10, so you compare rates.

## Code examples

### A fake model that is wrong in a planned way

The harness must be tested too, so we use a scripted fake. It imitates a model that improves on some inputs with prompt v2 and gets one worse. The task is a shop that sorts return requests.

```python
CASES = [  # (input, expected)
    ("Shoes too small, bought 5 days ago", "accept"),
    ("Sale shirt, changed my mind", "reject"),
    ("Sale jacket, wrong colour ordered", "reject"),
    ("Broken zip on a sale bag", "accept"),
    ("Bought it in spring, want money back", "reject"),
    ("Where do I send the parcel?", "ask_person"),
]
SCRIPT = {
    "v1": ["accept", "accept", "accept", "accept", "reject", "ask_person"],
    "v2": ["accept", "reject", "reject", "reject", "reject", "ask_person"],
}

def fake_model(version: str, text: str) -> str:
    return SCRIPT[version][[c[0] for c in CASES].index(text)]
```

### Compare two versions

```python
def compare(old: str, new: str, model) -> dict:
    result = {"old": 0, "new": 0, "fixed": [], "broken": []}
    for text, expected in CASES:
        before = model(old, text) == expected
        after = model(new, text) == expected
        result["old"] += before
        result["new"] += after
        if after and not before:
            result["fixed"].append(text)
        if before and not after:
            result["broken"].append(text)
    return result

report = compare("v1", "v2", fake_model)
print(report["old"], "->", report["new"], "of", len(CASES))
print("fixed: ", *report["fixed"], sep="\n  ")
print("broken:", *report["broken"], sep="\n  ")
```

```text
4 -> 5 of 6
fixed:
  Sale shirt, changed my mind
  Sale jacket, wrong colour ordered
broken:
  Broken zip on a sale bag
```

The score went up, and still this version should not ship. The new sale rule is so strong that it refuses a broken product, which in many countries is a legal problem. Only the list of broken cases shows this.

### Is the difference real or luck?

Cases that both versions get right say nothing about the difference. Look only at those that changed. If the versions were equally good, each change would be a coin toss. How surprising is the result then?

```python
from math import comb

def chance_of_luck(fixed: int, broken: int) -> float:
    """Two-sided sign test on the cases that changed."""
    n, k = fixed + broken, max(fixed, broken)
    tail = sum(comb(n, i) for i in range(k, n + 1)) / 2**n
    return min(1.0, 2 * tail)

print(chance_of_luck(4, 1))            # -> 0.375
print(round(chance_of_luck(9, 1), 3))  # -> 0.021
```

With 4 fixed and 1 broken, pure luck explains the result easily. With 9 and 1, it hardly does. You don't need this number for every small edit, but it stops you from celebrating noise. The Metrics and Statistics for Evals topic goes further.

### When a prompt fails only sometimes

Run each case several times and compare rates. The scripted fake below fails 3 times in 10:

```python
from itertools import cycle

answers = cycle(["ok", "ok", "bad", "ok", "ok", "bad", "ok", "ok", "ok", "bad"])

def pass_rate(ask, times: int) -> float:
    return sum(ask() == "ok" for _ in range(times)) / times

ask = lambda: next(answers)
print(pass_rate(ask, 2))   # -> 1.0
print(pass_rate(ask, 20))  # -> 0.7
```

Two tries said "perfect". This is why "I tested it, it works" is not enough. A prompt that fails 30% of the time passes a two-try test about half of the time.

### A worked case, from complaint to fix

The shop's assistant gets 24 of 40 test cases wrong or half wrong. Someone suggests a larger model. Instead, you read the 24 failures:

| Group | Count | Real cause |
| --- | --- | --- |
| A. Accepts sale items | 9 | The prompt never mentions sale items |
| B. Wrong about the 30 days | 8 | The delivery date is not in the context |
| C. Expected answer was wrong | 4 | The test set needs fixing |
| D. Different errors | 3 | Nothing in common yet |

Only group A is a wording problem. The first change to the prompt:

```diff
- Accept returns within 30 days.
+ Returns are possible within 30 days of delivery.
+ Sale items can't be returned for a change of mind, because they are sold
+ at a final price. Damaged items, and items that we sent by mistake, can
+ always be returned, sale or not.
```

The reason ("because they are sold at a final price") helps the model with cases that the rule doesn't name. The last sentence prevents the bug from the comparison above.

Group B is fixed in code. The backend adds one line, already calculated, since date arithmetic belongs in code:

```text
<order id="A-311" delivered="2026-11-02" days_since_delivery="51" sale="false"/>
```

Group C is corrected in the test set, with a second person. Group D waits. Then the comparison runs again: once after each change, so the effect of each one is known. No larger model was needed.

## Making it work in a team

### Prompts in review

A prompt change is a behaviour change, even if it is one word. Keep prompts in git, and ask for three things in the pull request:

1. The diff of the prompt.
2. The reason: which group of failures it should fix.
3. The comparison: old score, new score, fixed, broken, cost and speed.

A reviewer can't judge a prompt by reading it. The table is what they review.

### Prompt optimisers

An **optimiser** is a program that improves the prompt for you. You give it examples, a **metric** (a function that scores an answer) and a starting prompt. It tries variations, scores them and keeps the best.

The best-known tool is **DSPy**, an open-source Python library (version 3.5.1 in December 2026). You describe the task as inputs and outputs, and the library builds the prompt. Its optimisers work in different ways:

- **Choose examples:** test which solved cases, placed in the prompt, help most.
- **Rewrite instructions:** a model proposes new wordings and the scores decide.
- **Learn from written feedback (GEPA):** a model reads the failures with a comment such as "refused a damaged item", and suggests a better instruction.

They help when you have a reliable metric, enough examples and a narrow task. They can't help if the metric is wrong: they will find a prompt that satisfies your mistake. A run also makes hundreds or thousands of model calls, so set a budget first.

> [!WARNING]
> Tools in this area come and go. OpenAI closed its hosted prompt optimiser on 30 November 2026, together with its Evals product. Keep prompts, examples and metrics in your own repository, in plain files.

### Overfitting: when the test set stops telling the truth

**Overfitting** means that a prompt fits your examples and not the real world. It happens by hand too: after 40 small edits against the same 20 cases, you have tuned the prompt to those cases.

This simulation takes 30 prompts that are all **equally good** (80% correct), tests each on 20 examples and picks the winner:

```python
import random

random.seed(7)
TRUE_QUALITY = 0.80

def score(examples: int) -> float:
    return sum(random.random() < TRUE_QUALITY for _ in range(examples)) / examples

best_of_30 = max(score(20) for _ in range(30))
print(best_of_30)               # -> 1.0
print(round(score(2000), 2))    # -> 0.8
```

The "winner" looks perfect. It was only lucky. On fresh data it falls back to about 80%.

So split your examples: one part to work with, and one part that you look at only before a release (a **held-out** set). If the first improves and the second doesn't, you are overfitting. Another sign is a prompt full of special cases that sound like single customers.

### Moving a prompt to a new model

A prompt is tuned to one model, often without anyone noticing. A newer model may follow instructions more literally. Then old "ALWAYS!!!" warnings, written to push a weaker model, cause exaggerated behaviour.

A safe order:

1. **Run the old prompt unchanged** on the new model with your test set. That is the baseline.
2. **Fix the request, not the words.** Settings differ. In December 2026, current Claude models and GPT-6 (except with reasoning switched off) reject `temperature`, and Claude also rejects a pre-written start of the answer.
3. **Remove before you add.** Delete old workarounds, "think step by step" and shouting, one group at a time.
4. **Read the failures** and fix the largest group.
5. **Compare the whole package:** quality, cost, speed, refusals and answer length.
6. **Release to a small share of traffic**, with a quick way back.

Keep the old prompt for the old model. One text for two models is usually a compromise for both.

## Pitfalls and interview traps

> [!TRAP]
> **Fixing the example from the complaint and nothing else.** Find its group first. One new rule for one customer adds text that every other request must carry.

> [!TRAP]
> **Reading the template instead of the final text.** The template looks perfect. The request that was sent has `None` where the policy should be.

> [!TRAP]
> **"The new version scores 3 points higher."** On 40 examples that is about one case. Ask what was fixed and what broke, and how much the score moves when you run the same version twice.

> [!TRAP]
> **Asking the model why it made the mistake, and believing it.** It writes a plausible explanation, not a report of what happened inside. Use the answer as an idea for an experiment, never as proof.

> [!TRAP]
> **Adding capital letters.** "NEVER" and "CRITICAL" in five places cancel each other out. A reason works better: "because the clinic can't change a booking after 18:00".

## Interview questions

### Q1. A prompt gives bad answers. What do you do first?

I get the exact request of a bad answer: the final text, model, settings, history, documents and the stop reason. I read it as if I were the model and ask if a careful person could give the right answer with only this text. Often they couldn't, because a fact is missing. Then it isn't a wording problem.

Next I run it several times to see if it always fails or only sometimes. Then I collect more failures, 30 or more, and group them by cause. I fix the largest group with one change and compare the old and new version on the same examples.

What I don't do is edit the prompt after one screenshot. That fixes one case and can quietly break others.

### Q2. How do you know that a prompt change is an improvement?

I run both versions on the same examples and compare them case by case. I look at three things: how many were fixed, how many broke, and which ones broke. One broken safety case is worse than five fixed cosmetic ones.

Because outputs vary, I run the same version twice to see the natural noise. If the score moves by 3 points without any change, then a 3 point improvement means nothing. I also check cost, speed and length, as a better score may simply come from answers that are twice as long.

After release I watch real signals, such as how often staff correct the answer. The test set tells me it is probably better, and production tells me if it is.

### Q3. What is error analysis?

It is reading failures one by one and writing down what went wrong, then grouping the notes until patterns appear. The groups are counted, and the largest or most harmful one is worked on first.

It sounds simple, and teams skip it because it feels slow. But 50 cases take perhaps two hours, and they usually change the plan. Typical surprises are that a third of the failures come from missing data, that some expected answers are wrong, or that the case everyone talks about happened once.

I do it by hand first. A model can help to sort hundreds of cases afterwards, once I know the groups. If I start with automatic grouping, I miss the unexpected ones.

### Q4. How do you decide whether to fix the prompt, the context or the code?

I ask what was missing. If the model did not have the fact, it is a context problem: add the data, or fix the search. If it had everything and misread the rule, it is the prompt: clearer wording, the reason, or one example. If the rule must hold every time, it is code.

For example, "never refund more than 200 euros" doesn't belong only in a prompt. A prompt makes it likely, and the refund function makes it certain. Arithmetic, dates and permissions are the same.

Sometimes it is none of them. If two people in the shop disagree about the right answer, then the business rule is unclear, and I need a decision and not a better sentence.

### Q5. What is wrong with this development process?

```text
1. Customer reports a bad answer
2. Developer edits the prompt in the admin panel
3. Developer tests with the reported message
4. If it looks good, save (goes live immediately)
5. Close the ticket
```

There is no reproduction, because the original request with its data was not saved. The change is tested on one message, once, although outputs vary. Nobody checks what else changed.

Editing live in an admin panel means no version, no review and no way back. If quality falls next week, nobody can say which edit did it. And the reported case is lost, so the same bug can return.

I would log full requests, keep prompts in git or in a registry with versions, add the reported case to the test set, and run the comparison automatically on each change. Release goes to a small share first. The admin panel can stay, if saving creates a new version and starts the tests.

### Q6. How many test examples do you need?

It depends on the size of the effect I want to see. With 30 to 50 good cases I can find large problems and clear improvements, and that is enough to start. To prove a difference of two or three points, I need hundreds, because one case out of 50 is already two points.

Quality matters more than number. I want real inputs, all important groups, the difficult borders, and cases where the right answer is "I don't know" or "ask a person".

It also grows. Each real failure becomes a new case. After some months the set describes what the product must do better than any document. I check from time to time that it still looks like today's traffic.

### Q7. What does a prompt optimiser do, and when would you use one?

It searches for a better prompt automatically. I provide examples, a scoring function and a start. It tries different instructions or different examples in the prompt, scores them, and keeps the best. DSPy is the common open-source tool. Some of its methods let a model read the failures and suggest changes.

I'd use it for a narrow, stable task with a metric I trust, such as classification or extraction with a few hundred labelled cases. I'd also consider it when I move many prompts to a new model.

I would not start with it. Without error analysis I don't know if the metric is right, and the optimiser will use every weakness in it. I also read the result before release, because it can contain odd rules copied from the examples.

### Q8. Your score is 95% on the test set, but users complain. Why?

The test set and reality are different. I check several reasons. The set may be old, or written by the team with clean sentences, while users send photos, typing errors and three questions at once. It may be overfitted, because we tuned on it for months. The metric may measure the wrong thing, for example correct but cold or far too long answers. Or the failure is outside the model: slow answers, or a wrong document.

I take 50 recent real conversations, including those with complaints, and grade them by hand. If the score there is 75%, the test set needs new data. I'd replace part of it with production cases, keep a held-out part, and look at each group separately, since 95% on average can hide 40% for one type of customer.

> [!SENIOR]
> The useful sentence is: "Then I trust the users and debug the eval." A team that defends its metric against real complaints has stopped measuring.

### Q9. How do you move twenty prompts to a new model before the old one is switched off?

I sort them by risk: how many users, and what a mistake costs. For each prompt I need a test set. If one has none, I build a small one from logged requests, with the old model's approved answers as a start.

Then I run all prompts unchanged on the new model. Usually many are fine, and I don't touch them. I check technical differences first, such as rejected settings, output limits and thinking tokens. For those that got worse, I remove old workarounds and fix the largest failure group.

Release is one prompt at a time, with a flag and a small share of traffic. I plan for the old model's end date with weeks to spare, because the last few prompts take most of the time.

> [!SENIOR]
> Mention the cost of not being ready: models are retired on a fixed date, so a prompt without a test set is a debt with a deadline. That is an argument managers understand when you ask for time to build evals.

### Q10. A prompt has grown to 4,000 words. How do you clean it up?

I don't rewrite it in one go. First I make sure there is a test set, and I go through the git history to connect rules with the cases that caused them. Rules without a case are candidates for deletion.

Then I sort the text. Some rules are duplicates or contradict each other. Some should be code. Some concern one kind of request, so they move to a separate prompt, loaded only when needed. Data, such as opening hours, moves to variables.

I remove one group at a time and run the comparison. Often the score stays the same or improves, and the requests become cheaper. If a deletion breaks something, I put the rule back with a comment about why it exists. The result matters, but the comments matter as well, because they stop the growth from starting again.

### Q11. How do you debug a multi-step pipeline, for example search, answer and check?

I look at the steps separately, from the beginning, and find the **first** wrong output. If the search did not find the right document, no answer prompt can save it.

For each step I save input and output with one run id. Then I replace a step's input with a perfect one, written by hand. If the answer is good with the right document, the search is the problem. If it is still bad, the answer prompt is.

I also count, because errors multiply: three steps with 90% each give about 73% together. So I improve the weakest step, and I ask if a step is needed at all. After a fix I test the step alone, and then the whole chain, since a better step can still disturb the next one.

### Q12. A client asks: "Can you just make the prompt better by Friday?" What do you answer?

I ask what "better" means, with examples. I'd request 20 to 30 real cases, both good and bad, and one person who decides what the right answer is. That is a task for one afternoon on their side.

Then I offer something honest for Friday: a list of failure groups with counts, fixes for the largest one or two, and a before and after table on their own cases. I don't promise a percentage, because I haven't seen the causes. Some may be missing data on their side, which no prompt can fix.

I also leave the test set and the comparison script with them. For a small client this is worth more than the new prompt: they can check the next change, with or without me.

## Problem solving

### Problem 1: Find the cause from the evidence

A travel agency's assistant answers "What time does my bus leave?" wrongly about 1 time in 5. You have this log of the final request, shortened. Find at least three problems and order the fixes.

```text
You are a travel assistant. ALWAYS answer. NEVER say you don't know.
Use local times. Use the times exactly as in the booking data.
Be brief. Explain your answer in detail.

Booking: {"id": 9931, "dep": "2027-01-08T07:30:00Z", "from": "Fes",
"bus_changed": true, "notes": None

User: what time does my bus leave?
Stop reason: max_output_tokens
```

#### Solution

What the evidence shows:

1. **The data is cut off.** The booking ends in the middle of `notes`, and `None` shows that it was printed from Python and not written as JSON. The new time after the change (`bus_changed` is true) is probably in the lost part. This is the main cause.
2. **Contradiction about time.** "Local times" and "exactly as in the data" can't both be followed, because the data is in UTC.
3. **No way out.** "NEVER say you don't know" forces a guess when the data is incomplete.
4. **Brief and detailed** at the same time.
5. **The output limit was reached.** The answer itself may be cut off as well.

Order of fixes:

- **Code first:** find why the booking is cut, send valid JSON, convert the time to local time in the backend, and send only the needed fields: `departure_local: "08:30, Fri 8 January"`, `changed_from`.
- **Then the prompt:** delete "ALWAYS" and "NEVER", and say: "If the departure time is missing or marked as changed without a new time, say so and offer the phone number of the agency."
- **Then the settings:** raise the output limit, or lower the effort if hidden thinking uses it up.

Finally, add this case and one with a missing time to the test set. Notice that only one of the three steps touches the prompt.

### Problem 2: Ship or not?

Version B of a clinic's message sorter is compared with version A on 60 cases. A: 48 correct. B: 52 correct. B fixed 7 cases and broke 3. Two of the broken ones are messages about chest pain, sorted as "appointment" and not "urgent". Decide, and explain it to the product manager.

#### Solution

Don't ship B as it is.

**The average is weak evidence.** Ten cases changed, 7 for the better and 3 for the worse. The sign test from this topic gives:

```python
from math import comb
print(round(2 * sum(comb(10, i) for i in range(7, 11)) / 2**10, 2))  # -> 0.34
```

A result like this appears by luck in about a third of all comparisons between two equal versions.

**The broken cases are not equal.** An urgent message that waits until Monday can harm a patient. An appointment message marked as urgent costs a nurse one minute. So the score needs weights, or a hard rule: **no urgent case may be missed**, whatever the average says.

What I'd do next:

1. See which change in B caused the two misses. If B contains several changes, test them alone and keep the good ones.
2. Add 20 more urgent messages to the test set, since a group with only a few cases can't prove safety.
3. Add protection outside the model: words such as "chest pain" always go to a person, in code.

To the product manager: "B is a bit better on normal messages, but it missed two urgent ones. I will keep the improvement, fix that, and show you a new comparison where urgent messages are counted separately."

## Recap

- Work from the exact request that was sent, not from the template or a screenshot.
- Outputs vary: run a case several times and think in rates.
- Read 30 to 50 failures, group them by cause, and fix the largest or most harmful group first.
- Many "prompt problems" are missing data, unclear business rules, or output limits.
- Change one thing, then compare in pairs: what was fixed, what broke, and is it more than luck?
- Deleting old rules is often the best improvement. Rules that must always hold belong in code.
- Optimisers need a metric you trust, and a held-out set to catch overfitting.
- On a new model, run the old prompt first, remove old workarounds, and release step by step.
- Every real failure becomes a test case, so that the same bug can't return unseen.
