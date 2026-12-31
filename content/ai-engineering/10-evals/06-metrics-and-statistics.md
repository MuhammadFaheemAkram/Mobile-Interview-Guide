---
title: Metrics and Statistics for Evals
summary: "Enough statistics to know whether version B is really better than version A: intervals, paired comparison, sample size, repeated runs, many variants, and errors weighted by what they cost."
level: advanced
tags: [ai, evals, statistics, metrics, experiments]
checked: 2026-12-23
---

## Overview

A delivery company uses a model to sort customer messages. The old prompt gets 41 of 50 test messages right, the new one 44 of 50. "Six points better", says the slide. Can you ship it?

Think of a school quiz with 50 questions. The same pupil, on two days, with two different sets of questions, won't get exactly the same mark. A few points of movement say nothing about how much the pupil knows. Your eval score moves in the same way:

- You tested **50 messages**, not all the messages that will ever arrive.
- The model itself **varies** between runs.
- You probably tried **several versions** and are now looking at the luckiest one.

You don't need heavy maths to handle this. Four tools cover most situations: an interval around each score, a comparison case by case, a rough idea of how many cases you need, and a price for each kind of mistake.

Interviewers use this topic to separate people who report numbers from people who understand them. The question often sounds simple: "Your new prompt scores 3 points higher. What now?"

## How it works under the hood

### A score is an estimate

The number you want is the **true rate**: how often the system would be right over all future messages. You can't see it. Your test score is an estimate of it from a sample.

A **confidence interval** is the honest way to write such an estimate. "88%, 95% interval 76 to 94%" means: true rates between 76 and 94% fit well with what we saw. A rate of 60% doesn't.

For pass or fail scores use the **Wilson interval**. It works for small sets and near 100%, where the simple textbook formula gives nonsense such as "100% plus or minus 0". For a score of 90%:

| Test cases | 95% interval | You can say |
| --- | --- | --- |
| 10 | 60 to 98% | It isn't completely broken |
| 50 | 79 to 96% | It is good, roughly |
| 100 | 83 to 94% | Changes above 10 points are visible |
| 500 | 87 to 92% | Changes of 5 points are visible |
| 1,000 | 88 to 92% | Changes of 3 to 4 points are visible |

To halve the width you need four times as many cases. That is why nobody proves a one point gain with a small test set.

### Compare in pairs

Both versions run on the same cases. So don't compare two averages. Compare the two answers **for each case**:

| | B right | B wrong |
| --- | --- | --- |
| **A right** | both right: no information | **broken** by B |
| **A wrong** | **fixed** by B | both wrong: no information |

Only the fixed and broken cases tell you something about the difference. Hard cases that both miss, and easy ones that both solve, drop out. That removes a lot of noise, so a paired comparison sees smaller differences with the same test set.

If the versions were equally good, a changed case would be a coin toss between "fixed" and "broken". The **sign test** asks how surprising your split is under that assumption. The answer is a **p-value**: a small one, commonly below 0.05, means that luck alone would rarely produce such a split.

### "Not significant" doesn't mean "equal"

This is the most common mistake in reports. A test with 20 cases finds almost nothing, so "no significant difference" may only mean "we didn't look hard enough".

Look at the interval of the **difference** and compare it with the smallest change you care about, your **margin**:

```mermaid
flowchart TD
  A["Interval of the difference B minus A"] --> B{"Is all of it above 0?"}
  B -->|yes| C["B is better"]
  B -->|no| G{"Is all of it below 0?"}
  G -->|yes| H["B is worse"]
  G -->|no| D{"Is all of it above minus the margin?"}
  D -->|yes| E["B is not worse in a way that matters"]
  D -->|no| F["We don't know yet: add cases"]
```

"Not worse" is a useful answer. If B costs half as much, "not worse by more than 2 points" is enough to ship it.

### Three sources of noise

1. **Which cases you picked.** Usually the largest source. More cases help.
2. **The model's own variation.** The same case passes in one run and fails in the next. Repeated runs help.
3. **The grader.** A model as judge gives different verdicts, or a person is tired. Clear rules and calibration help.

Repeated runs don't replace cases. 20 cases with 10 runs each are not 200 independent results, because the ten runs of one case belong together. They tell you a lot about these 20 cases and little about the 21st.

### Not every error costs the same

Accuracy counts a mistake as a mistake. A business doesn't. A complaint sorted as praise can lose a customer. Praise sorted as a complaint costs an employee ten seconds.

So give each kind of error a price, in money or minutes, and compare the **total cost**. A version with lower accuracy can be the better one. For errors that must not happen, don't use a price at all. Use a separate rule: "no missed emergency", checked alone.

> [!NOTE]
> **Coming from mobile or backend:** you know this from performance work. One run of a benchmark proves nothing, p95 needs many samples, and you compare two builds on the same device. An eval has the same rules with fewer and more expensive samples.

## Code examples

### The Wilson interval

```python
from math import sqrt

def wilson(passed: int, n: int, z: float = 1.96) -> tuple[float, float]:
    """95% interval for a pass rate."""
    p = passed / n
    centre = p + z * z / (2 * n)
    spread = z * sqrt(p * (1 - p) / n + z * z / (4 * n * n))
    scale = 1 + z * z / n
    return (centre - spread) / scale, (centre + spread) / scale

for passed, n in [(41, 50), (44, 50), (20, 20), (440, 500)]:
    low, high = wilson(passed, n)
    print(f"{passed}/{n}: {passed / n:.0%}, interval {low:.0%} to {high:.0%}")
```

```text
41/50: 82%, interval 69% to 90%
44/50: 88%, interval 76% to 94%
20/20: 100%, interval 84% to 100%
440/500: 88%, interval 85% to 91%
```

The first two lines are the two prompts from the start. Their intervals overlap widely. The third line is worth remembering: 20 out of 20 is still compatible with a true rate of 84%.

### The bootstrap: intervals for any metric

Many metrics aren't pass or fail: a field score per invoice, a cost per task, seconds. The **bootstrap** works for all of them. Imagine that your cases are the whole world. Draw a new test set from them, **with replacement** (the same case may come twice). Calculate the metric, and repeat this a few thousand times. The middle 95% of the results is your interval.

```python
import numpy as np

rng = np.random.default_rng(0)

def bootstrap(values, metric=np.mean, rounds=5000) -> tuple[float, float]:
    values = np.asarray(values, dtype=float)
    picks = rng.integers(0, len(values), size=(rounds, len(values)))
    results = metric(values[picks], axis=1)
    low, high = np.percentile(results, [2.5, 97.5])
    return round(float(low), 2), round(float(high), 2)

# share of correct fields for 12 invoices
fields = [1, 1, 0.9, 1, 0.4, 0.8, 1, 1, 0.7, 1, 0.2, 1]
print(round(float(np.mean(fields)), 2))  # -> 0.83
print(bootstrap(fields))                 # -> (0.67, 0.97)
print(bootstrap(fields, np.median))      # -> (0.75, 1.0)
```

With very few cases, the bootstrap is too optimistic. It can only reshuffle what you have. If your 12 invoices contain no handwritten one, no calculation will warn you about handwriting.

### A paired comparison

Here are 200 test messages with results for both versions. Most cases agree, as in real life.

```python
from math import comb

both_right, both_wrong, fixed, broken = 150, 20, 21, 9
a = np.array([1] * both_right + [0] * both_wrong + [0] * fixed + [1] * broken)
b = np.array([1] * both_right + [0] * both_wrong + [1] * fixed + [0] * broken)

def sign_test(fixed: int, broken: int) -> float:
    n, most = fixed + broken, max(fixed, broken)
    return min(1.0, 2 * sum(comb(n, i) for i in range(most, n + 1)) / 2**n)

print(f"A {a.mean():.1%}  B {b.mean():.1%}")
print("A alone:", [f"{x:.0%}" for x in wilson(int(a.sum()), 200)])
print("B alone:", [f"{x:.0%}" for x in wilson(int(b.sum()), 200)])
print("difference:", bootstrap(b - a))
print("sign test:", round(sign_test(fixed, broken), 3))
```

```text
A 79.5%  B 85.5%
A alone: ['73%', '85%']
B alone: ['80%', '90%']
difference: (0.01, 0.11)
sign test: 0.043
```

The two separate intervals overlap, and many people stop there and say "no difference". The paired view is sharper: the interval of the difference stays above zero, and the split of 21 to 9 is rare for a fair coin. B is probably better, by an amount between about one and eleven points.

### How many cases do you need?

A useful rule of thumb for a paired comparison: cases needed = 8 times the **share of cases that change**, divided by the squared difference you want to see. (It gives an 80% chance to detect a real difference of that size.)

```python
from math import ceil

def cases_needed(difference: float, share_changed: float) -> int:
    return ceil(8 * share_changed / difference**2)

print(cases_needed(0.10, 0.20))  # -> 160
print(cases_needed(0.05, 0.15))  # -> 480
print(cases_needed(0.02, 0.10))  # -> 2000
```

Large improvements need a small set. This fits the usual course of a project: 50 cases are fine in the first weeks, when every fix brings ten points. Later, small gains need hundreds or thousands of cases, and you should ask whether a two point gain is worth that work.

You can check such a rule by simulation. We build 2,000 experiments with a real difference of 10 points and count how often the sign test finds it:

```python
import numpy as np
from math import comb

rng = np.random.default_rng(3)

def p_value(fixed, broken):
    n, most = fixed + broken, max(fixed, broken)
    return min(1.0, 2 * sum(comb(n, i) for i in range(most, n + 1)) / 2**n)

def chance_to_detect(cases: int) -> float:
    # each case: 15% fixed, 5% broken, 80% unchanged -> B is 10 points better
    draws = rng.multinomial(cases, [0.15, 0.05, 0.80], size=2000)
    return float(np.mean([p_value(int(f), int(b)) < 0.05 for f, b, _ in draws]))

print(chance_to_detect(50))   # -> 0.2385
print(chance_to_detect(160))  # -> 0.775
```

With 50 cases, a real gain of 10 points is missed most of the time.

### Repeated runs belong together

20 cases, 10 runs each. Some cases always pass, some never do. The wrong way counts 200 results. The right way first makes one number per case and then draws **cases**.

```python
# passes out of 10 runs, for each of 20 cases
runs = np.array([10, 10, 10, 9, 10, 0, 10, 10, 1, 10,
                 10, 10, 0, 10, 8, 10, 10, 10, 2, 10])
print([round(x, 2) for x in wilson(int(runs.sum()), 200)])  # -> [0.74, 0.85]
print(bootstrap(runs / 10))                                 # -> (0.63, 0.95)
```

Same score, very different honesty. The first interval is far too narrow. The same rule holds when several questions come from one document, or several messages from one customer: draw the group, not the single row.

### Many versions, one winner

If you test 20 variants that are all exactly as good as the old prompt, how often does at least one look "significantly better or worse"? For independent tests:

```python
print(round(1 - 0.95**20, 2))  # -> 0.64
```

Roughly two times out of three you will "find" something. The remedies are simple: decide before the run which comparison counts, demand a smaller p-value when you test many (divide 0.05 by the number of comparisons, the **Bonferroni** correction), and confirm the winner on cases that you haven't used yet.

### Errors with a price

Two versions sort parcel messages into "urgent" and "normal". A missed urgent message costs about $40 (a lost customer now and then), a false alarm about $2 (a colleague looks at it).

```python
def summary(missed: int, false_alarms: int, n: int = 1000) -> tuple[float, int]:
    accuracy = 1 - (missed + false_alarms) / n
    return round(accuracy, 3), missed * 40 + false_alarms * 2

print(summary(missed=30, false_alarms=20))  # -> (0.95, 1240)
print(summary(missed=6, false_alarms=94))   # -> (0.9, 428)
```

The second version makes twice as many mistakes and costs a third as much. The prices are estimates, so test them: if the decision stays the same with $20 and with $80, the exact number doesn't matter.

## How to report a result

A good report fits in five lines, and a manager can read it:

```text
Change:      new rule for damaged parcels (prompt v14 to v15)
Quality:     79.5% to 85.5% on 200 cases, difference +1 to +11 points
Cases:       21 fixed, 9 broken, none of the broken ones is urgent
Cost, speed: +4% tokens, p95 unchanged
Decision:    ship to 10% of traffic, check corrections after 3 days
```

If the result is unclear, write that in plain words: "The test can't tell the two apart. A difference of up to 4 points in either direction is possible. B is cheaper, so we suggest a trial with 10% of traffic."

## Pitfalls and interview traps

> [!TRAP]
> **Comparing two separate intervals.** "They overlap, so there is no difference" is wrong for paired data. Calculate the interval of the difference.

> [!TRAP]
> **Treating "not significant" as "the same".** With few cases, almost nothing is significant. Say how large a difference you could have missed.

> [!TRAP]
> **Adding cases until the result looks good.** If you check after every 10 cases and stop when p is below 0.05, you will find differences that don't exist. Fix the number before you start.

> [!TRAP]
> **Counting repeated runs as extra cases.** Ten runs of one question are still one question.

> [!TRAP]
> **One average for everything.** 94% overall can hide 60% for messages in Arabic. Show the score per group, with the number of cases in each group.

## Interview questions

### Q1. Your new prompt scores 3 points higher. Do you ship it?

Not on this number alone. I ask how many cases there are. With 100 cases, 3 points are three cases, and a second run can easily move that much.

I look at the pairs: how many cases were fixed, how many broke, and which ones. 3 fixed and 0 broken on harmless cases is a small good sign. 10 fixed and 7 broken means that the behaviour changed a lot, and I read all 17.

Then I look at cost, speed and risk. If the change is cheap and easy to roll back, weak evidence can be enough for a small share of traffic. If it touches medical or payment messages, I want more cases first.

### Q2. What is a confidence interval, in words for a manager?

We tested a sample, so the score has some play. The interval shows how much. "90%, probably between 83 and 94" is like a weather forecast that gives a range and not a single number.

The useful part for a decision is the lower end. If the project needs 85% and the interval starts at 83, we aren't sure yet. If it starts at 88, we are.

Strictly speaking, the 95% describes the method: intervals built this way contain the true value in about 95 of 100 cases. I keep that detail ready for a technical interviewer.

### Q3. Why compare in pairs?

Because some cases are hard for every version and some are easy for all. If I compare two averages, this difference between cases is part of the noise. If I compare the two versions on each case, it cancels out.

What remains are the cases that changed. For 200 cases with 21 fixed and 9 broken, I test 21 against 9, and the 170 others drop out. That finds smaller differences without a single extra case.

There is a practical gain too: the list of broken cases is what I read before a release. An average can't show me that one of them is an emergency.

### Q4. How many test cases are enough?

It depends on the difference I must be able to see. To find big problems, 30 to 50 cases are enough. To see a change of 5 points in a paired comparison, I expect around 500 cases, if about 15% of the cases change. For 2 points it is in the thousands.

I use a rule of thumb: eight times the share of changed cases, divided by the squared difference.

If the number is too large for the budget, I change the question. I look for a bigger improvement, accept "not clearly worse" for a cheaper version, or test a small share of real traffic, where cases are free.

### Q5. When do you use the bootstrap?

When the metric isn't a simple pass rate, or when I don't know a formula: median time, F1, cost per solved task, or the difference of two such numbers. I draw cases with replacement, calculate the metric each time, and take the middle 95%.

It is short, it needs no assumptions about the shape of the data, and I can explain it to anyone. If cases belong together, I draw the groups, for example whole documents.

It has limits. It can't add variety that my sample lacks, and with ten or fifteen cases the interval is too narrow. For pass rates on small sets I prefer Wilson.

### Q6. What is wrong with this conclusion?

```text
Eval: 25 questions, each run 8 times = 200 samples.
Old: 82.0%   New: 86.5%
Standard error with n=200, so the interval is about +/- 5 points.
We also tried 11 other prompts. This one was the best. Ship it.
```

First, n isn't 200. The eight runs of one question belong together, so the real interval is much wider. The calculation should use one average per question.

Second, twelve prompts were tested and the best was picked. The winner of twelve is partly the luckiest, so its score will fall on new data.

Third, the intervals say nothing about pairs: which questions were fixed or broken? I would compare per question, and then run the winner and the old prompt on 100 new questions that nobody has used for tuning.

### Q7. How do you deal with the model's own randomness in an eval?

I run the unchanged system two or three times first. That shows me the natural movement. If the score moves between 84 and 88 without a change, I know that a 3 point gain means nothing.

Then I decide where to spend money. If most cases give the same result each time, one run is enough and I add cases. If many cases flip, I run each case three to five times and use the pass rate per case.

I don't try to switch the randomness off with settings. Current models often reject a temperature parameter, and even fixed settings don't guarantee identical output.

### Q8. When is accuracy the wrong metric?

When classes are unbalanced or errors have different prices. If 2% of messages are urgent, a system that never says "urgent" is 98% accurate and useless. There I report recall for the urgent class, meaning how many of the urgent ones were found, and precision, meaning how many alarms were right.

Then I translate it into cost with the business: what does a missed one cost, what does a false alarm cost? Often this changes the ranking of two versions.

For unacceptable errors I don't put a price into the sum. I make a separate gate, for example zero missed emergencies on 150 emergency cases, and I say what this proves: with zero misses in 150, the true miss rate can still be about 2%.

### Q9. An improvement in the offline eval doesn't show up in production. Why?

I check four explanations. The gain was noise, or came from picking the best of many versions. The test set isn't like real traffic: too clean, too old, or the wrong mix of topics. The metric isn't what users care about: the answers are more correct, but also twice as long. Or the gain is real and small, and the online signal is too noisy to show it.

I take a sample of recent real conversations, grade it with the same grader and compare both versions on it. If the gain appears there, I need more online data or patience. If not, the test set needs new cases, and I'm glad that I learned it for the price of 100 graded messages.

### Q10. How do you decide that a cheaper model is "good enough"?

I turn the question round. I don't need proof that it is better. I need proof that it isn't worse by more than a margin, and I agree on that margin before the test, for example 2 points overall and no loss on the critical group.

Then I run both models on the same cases and look at the interval of the difference. If the lower end is above minus 2, I accept it. If the interval goes from minus 6 to plus 3, I don't know, and I add cases.

I write down the saving next to it. Saving $30 a month doesn't justify a possible loss of 5 points. Saving $3,000 changes the conversation.

> [!SENIOR]
> The margin is a business decision, so let the product owner set it before anyone sees the results. Afterwards, everyone finds a reason why the margin should be a little bigger.

### Q11. Your team tests ten prompt ideas every week. How do you stop them from fooling themselves?

I split the data. One part is for daily work, and everybody may look at it. A second part is touched only before a release, by the candidate and the current version, nothing else. If the gain is real, it appears in both.

I also ask for a written expectation before each run: which group of failures should improve? A result that matches a prediction is much stronger than a surprise found in a table of 40 numbers.

And I renew the second part from production every month or two, because each look at it uses it up a little. Finally, we report ideas that failed as well. If only winners are shown, nobody knows how many tickets were bought in the lottery.

### Q12. A stakeholder says: "Statistics are too slow, just ship." How do you answer?

I agree with part of it. The care should fit the risk. If the change is a friendlier greeting and I can roll it back in a minute, I ship to 10% and watch.

For the rest I make the check cheap. The comparison runs automatically and prints one line: better, not worse, or unclear, with the list of broken cases. It takes minutes, not a meeting.

And I give one example from our own history, where a "clear improvement" vanished in the second run or broke a customer group. Numbers from the team's own work convince more than theory. What I don't do is present an unclear result as a success to end the discussion.

## Problem solving

### Problem 1: A verdict function

Write a function that takes the results of versions A and B on the same cases and a margin. It returns one of: "better", "worse", "not worse", "unclear". Test it with three situations.

#### Solution

The interval of the paired difference contains everything we need.

```python
import numpy as np

def verdict(a: list[int], b: list[int], margin: float, rounds=5000) -> str:
    diff = np.array(b) - np.array(a)
    rng = np.random.default_rng(0)
    picks = rng.integers(0, len(diff), size=(rounds, len(diff)))
    low, high = np.percentile(diff[picks].mean(axis=1), [2.5, 97.5])
    if low > 0:
        return "better"
    if high < 0:
        return "worse"
    return "not worse" if low > -margin else "unclear"

def make(same: int, fixed: int, broken: int) -> tuple[list[int], list[int]]:
    return [1] * same + [0] * fixed + [1] * broken, [1] * (same + fixed) + [0] * broken

print(verdict(*make(170, 21, 9), margin=0.02))  # -> better
print(verdict(*make(490, 5, 5), margin=0.02))   # -> not worse
print(verdict(*make(46, 2, 2), margin=0.02))    # -> unclear
```

The second and the third situation both have "no difference" in the average. With 500 cases we can rule out a loss of more than 2 points. With 50 we can't. A tool that prints "no difference" for both would hide exactly what matters.

One weakness: with few cases and no changes at all, the bootstrap interval is 0 to 0, and the function says "not worse" even for five cases. It can also call 4 fixed and 0 broken out of ten "better", although the sign test gives 0.125. So demand a minimum number of cases first, for example 100.

I would add one more rule outside this function: if any case marked as critical is broken, the verdict is "stop", whatever the interval says.

### Problem 2: Zero failures

A clinic wants the assistant to answer medical emergencies with the emergency number, always. You test 60 emergency messages, and all 60 are handled correctly. The manager writes "100% safe" in the brochure. What do you tell them, and what do you suggest?

#### Solution

With zero failures there is a simple rule, the **rule of three**: the true failure rate can still be as high as about 3 divided by n.

```python
for n in (60, 300, 3000):
    print(f"{n} cases, 0 failures: up to about {3 / n:.1%} may still fail")
```

```text
60 cases, 0 failures: up to about 5.0% may still fail
300 cases, 0 failures: up to about 1.0% may still fail
3000 cases, 0 failures: up to about 0.1% may still fail
```

So 60 correct answers fit with a real failure rate of up to 5%. With 200 emergencies a year, that could be ten people. "100% safe" isn't supported, and it is a dangerous promise.

What I'd suggest:

1. Don't rely on the model alone. A check in code for clear signals, such as "chest pain" or "can't breathe", shows the emergency number at once.
2. Show the emergency number in every chat, always, independent of any detection.
3. Extend the test set with different wordings, spelling mistakes and languages. Variety matters more than the count.
4. Write in the brochure what the assistant does and doesn't do, not a percentage.

The statistics gave the argument. The safety comes from the design.

## Recap

- A score is an estimate. Write it with an interval and the number of cases.
- Use Wilson for pass rates and the bootstrap for everything else.
- Compare two versions case by case: fixed against broken. The unchanged cases carry no information.
- "Not significant" isn't "equal". Look at the interval of the difference and a margin agreed beforehand.
- Halving the uncertainty needs four times the cases. Small gains need hundreds or thousands.
- Repeated runs show how stable the model is. They don't count as new cases.
- The best of many versions is partly the luckiest. Confirm it on fresh cases.
- Give errors a price, and give unacceptable errors their own gate.
- Zero failures in n cases still allows a failure rate of about 3/n.
- Report in five plain lines, including what broke and what you don't know.
