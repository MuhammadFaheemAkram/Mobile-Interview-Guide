---
title: Evals in CI and Production
summary: "Make quality checks run by themselves: a small gate on every pull request, a large set at night, sampled live traffic, honest A/B tests, and a loop that turns complaints into test cases."
level: senior
tags: [ai, evals, ci, monitoring, ab-testing]
checked: 2026-12-23
---

## Overview

A travel agency has a chat assistant and a good test set of 200 questions. One developer runs it on their laptop, when they remember. In May somebody shortens the prompt "to save tokens" and nobody runs the test. For three weeks the assistant tells customers that all tickets can be changed for free.

The test set was fine. It just wasn't connected to anything. An eval helps only if it runs **without anybody deciding to run it**, at two moments:

- **Before a change goes live.** This is the offline side: a fixed set of cases, run in CI (continuous integration, the automatic checks on each pull request).
- **While real people use it.** This is the online side: signals and samples from live traffic, where no expected answer exists.

Interviewers ask about this to see if you can run a product and not only a notebook. The good answers are practical: what blocks a merge, what it costs, what you do when the score wobbles, and how a complaint becomes a test.

## How it works under the hood

### Three layers of checks

| Layer | When | What | Time and cost |
| --- | --- | --- | --- |
| Normal tests | Every commit | Prompt builder, parsing, tools, with a fake model | Seconds, free |
| Fast evals | Every pull request that touches AI code | 30 to 60 important cases, real model | A few minutes, cents |
| Full evals | At night, and before a release | The whole set, several runs, judges | Up to an hour, dollars |

The first layer catches most bugs, because most bugs in AI features are ordinary bugs. It is covered in the Testing Code That Calls Models topic.

The fast set should contain the cases that must never break, a few from every category, and the most recent production failures. Nobody waits 40 minutes for a prompt change, so a slow gate will soon be switched off.

### What blocks a merge?

Not every check deserves the same power.

- **Hard gate:** checks with a clear answer and high harm. Valid output, no forbidden tool call, no invented refund promise, emergencies handled. One failure blocks.
- **Soft gate:** scores that move by chance, such as "82% judged helpful". Block only if the score falls clearly below the **baseline**, the stored result of the version on the main branch.
- **Report only:** cost, latency, answer length. Show the change in the pull request, and block only on extreme values.

A fixed limit like "at least 85%" sounds simple and causes trouble. If the system is at 91%, it can lose five points without anybody noticing. If it is at 85.5%, pure chance turns the build red every other day. Comparing with the baseline, case by case, solves both.

### Keep it affordable

- **Run only when needed.** Filter by path: prompts, tools, model settings, retrieval code.
- **Cache answers.** Same model, same settings, same input: use the saved answer. A change to one of six prompts then costs one sixth.
- **Budget.** The runner stops when it has spent its limit, and says so. An endless retry loop at 3 a.m. is an expensive way to learn this.
- **Small judge.** Use code graders where possible, and a small calibrated model for the rest.

> [!WARNING]
> Never use cached answers to measure how much a model varies, and never for the nightly run. The nightly run exists to notice that the outside world has changed.

### Online: what users tell you without words

In production there is no expected answer. You have signals instead.

| Signal | Example | Weak spot |
| --- | --- | --- |
| Direct feedback | Thumbs up or down | Few people press it, and mostly angry ones |
| Edits | Staff change 40% of the draft before sending | Needs a product where text is edited |
| Repeating | The user asks the same thing again | Could also be curiosity |
| Escalation | "I want to talk to a person" | Some people always want that |
| Outcome | The booking was completed | Many other reasons influence it |

All except the first are **implicit** signals: nobody has to press a feedback button, so you get them without asking. For a small business, "share of drafts sent without changes" is often the best single number.

### Judging live traffic

Signals tell you **that** something is wrong. To see **what**, you read and grade samples. You can't grade everything, so choose:

1. A random share, for example 2%. Only this part gives you an honest overall rate.
2. All conversations with a bad signal: thumbs down, escalation, error, very many steps.
3. Extra from anything new: a new prompt version, a new language, a new customer group.

Model judges can grade the samples with rules that need no expected answer: "Is every price in the reply also in the documents?" A person reads a small part of them each week. Keep group 1 separate in the statistics. If you mix in the complaints, the quality looks terrible and tells you nothing.

### The loop

```mermaid
flowchart LR
  A["Live traffic"] --> B["Signals and samples"]
  B --> C["Read, group, find the cause"]
  C --> D["New test case"]
  D --> E["Fix, gate, release"]
  E --> A
```

The step that teams forget is D. A fixed bug without a test case comes back with the next prompt change.

> [!NOTE]
> **Coming from mobile or backend:** you know this as crash reporting plus staged rollout. The fast set is your smoke test, live signals are your crash-free rate, and a new test case for each complaint is the regression test. New is that "it got worse" is a statistical statement, not a stack trace.

## Code examples

### The gate

The eval runner writes one JSON file with the result of each case. The gate compares it with the file from the main branch. It needs no model, so you can test it like any function.

```python
from math import comb

def p_worse(fixed: int, broken: int) -> float:
    """How likely is at least this many broken cases by pure luck?"""
    n = fixed + broken
    return sum(comb(n, i) for i in range(broken, n + 1)) / 2**n

def gate(base: dict[str, bool], new: dict[str, bool], critical: set[str]):
    shared = base.keys() & new.keys()
    broken = sorted(c for c in shared if base[c] and not new[c])
    fixed = sorted(c for c in shared if new[c] and not base[c])
    reasons = [f"critical case failed: {c}" for c in sorted(critical)
               if not new.get(c, False)]
    if broken and p_worse(len(fixed), len(broken)) < 0.10:
        reasons.append(f"{len(broken)} broken, only {len(fixed)} fixed")
    return reasons, fixed, broken
```

Two details matter. A critical case that is **missing** from the new results counts as failed, or deleting a test would be the easiest way to pass. (Print the number of other missing cases too, since `shared` leaves them out.) And the limit is 0.10 and not 0.05, because here a false alarm costs a second look, while a missed regression reaches customers.

```python
base = {f"q{i}": i % 10 != 0 for i in range(60)}      # 54 of 60 pass
small = base | {"q1": False, "q10": True}             # 1 broken, 1 fixed
large = base | {f"q{i}": False for i in range(1, 6)}  # 5 broken
crit = base | {"q7": False}

for name, new in [("small", small), ("large", large), ("crit", crit)]:
    reasons, fixed, broken = gate(base, new, critical={"q7", "q8"})
    print(name, "BLOCK" if reasons else "pass", reasons)
```

```text
small pass []
large BLOCK ['5 broken, only 0 fixed']
crit BLOCK ['critical case failed: q7']
```

In CI the script prints the broken cases with both answers and ends with `sys.exit(1)` if there are reasons.

### A cache and a budget around the model

The key of the cache must contain everything that can change the answer. If you forget one part, you test yesterday's prompt and get a green build.

```python
import hashlib, json

class BudgetExceeded(Exception): ...

class CachedModel:
    def __init__(self, call, store: dict, limit_usd: float):
        self.call, self.store, self.limit = call, store, limit_usd
        self.spent = 0.0

    def ask(self, **request) -> str:
        raw = json.dumps(request, sort_keys=True).encode()
        key = hashlib.sha256(raw).hexdigest()
        if key not in self.store:
            if self.spent >= self.limit:
                raise BudgetExceeded(f"spent ${self.spent:.2f}")
            answer, cost = self.call(request)
            self.spent += cost
            self.store[key] = answer
        return self.store[key]

fake = lambda request: (request["input"].upper(), 0.01)
model = CachedModel(fake, store={}, limit_usd=0.02)
ask = lambda text, prompt: model.ask(
    model="gpt-6-luna", effort="low", prompt=prompt, input=text)

ask("hello", "v1"); ask("hello", "v1")   # second one comes from the cache
print(f"{model.spent:.2f}")              # -> 0.01
ask("hello", "v2")                       # new prompt, new call
print(f"{model.spent:.2f}")              # -> 0.02
```

In CI, `store` would be a folder that the workflow keeps between runs. The next new request raises `BudgetExceeded`. The run then ends as "incomplete", never as "passed".

### The workflow

```yaml
name: evals
on:
  pull_request:
    paths: ["prompts/**", "src/assistant/**", "evals/**"]
permissions:
  contents: read
concurrency:
  group: evals-${{ github.head_ref }}
  cancel-in-progress: true
jobs:
  fast:
    runs-on: ubuntu-26.04
    timeout-minutes: 15
    steps:
      - uses: actions/checkout@v7
      - uses: astral-sh/setup-uv@v10.4.2
      - uses: actions/cache@v6
        with:
          path: .eval-cache
          key: evals-${{ github.run_id }}
          restore-keys: evals-
      - run: uv sync --locked
      - run: uv run python -m evals.run --set fast --max-usd 0.50 --out new.json
        env:
          OPENAI_API_KEY: ${{ secrets.EVALS_OPENAI_API_KEY }}
      - run: uv run python -m evals.gate evals/baseline.json new.json
```

Use a separate key for evals, with a low spending limit at the provider. GitHub doesn't pass secrets to pull requests from forks, and that is good. Don't work around it by running a stranger's code with your key.

A second workflow with `schedule:` runs the full set at night on the main branch and stores the new baseline after a person has accepted it.

### Choosing which conversations to grade

The decision uses a hash of the conversation id. So it is random but repeatable, and a whole conversation is in or out.

```python
import hashlib

def bucket(key: str, salt: str) -> float:
    """Stable pseudo-random number from 0 to 1 for a key."""
    digest = hashlib.sha256(f"{salt}:{key}".encode()).digest()
    return int.from_bytes(digest[:8]) / 2**64

def why_grade(conv_id: str, thumbs_down: bool, escalated: bool) -> str | None:
    if bucket(conv_id, "quality-sample") < 0.02:
        return "random"             # the only group used for the overall rate
    if thumbs_down or escalated:
        return "bad_signal"
    return None

picked = [why_grade(f"c{i}", thumbs_down=i % 50 == 0, escalated=False)
          for i in range(10_000)]
print(picked.count("random"), picked.count("bad_signal"))  # -> 203 193
```

The random check comes first on purpose. A complaint that falls into the random 2% must stay there, or the random group would look better than reality.

### A judge without an expected answer

For live samples, the question must be answerable from the conversation alone. The example uses OpenAI's structured output. The LLM as a Judge topic explains how to check such a judge against people.

```python
from typing import Literal
from openai import OpenAI
from pydantic import BaseModel

class Verdict(BaseModel):
    unsupported_claim: str | None   # quote it first, then decide
    verdict: Literal["pass", "fail"]

RULE = """You check replies of a travel agency's assistant.
Fail the reply if it states a price, date or condition that is not in <sources>.
Quote the first unsupported claim, or use null."""

def judge(client: OpenAI, sources: str, reply: str) -> Verdict | None:
    text = f"<sources>\n{sources}\n</sources>\n<reply>\n{reply}\n</reply>"
    response = client.responses.parse(
        model="gpt-6-luna", instructions=RULE, input=text, text_format=Verdict)
    return response.output_parsed      # None: count as "not graded", not as fail

print(judge(OpenAI(), "Ticket changes cost 45 EUR.", "You can change for free."))
```

Run this in a background job, never in the request of the customer. Remove names and numbers first, if the judge doesn't need them.

### An A/B test on real users

In an **A/B test**, part of the users get the new version, chosen at random, and you compare the results. A user must always see the same version, so the hash uses the user id. Here there are no pairs, since each user saw only one version, and so you need much more data than offline.

```python
from math import ceil, sqrt

def users_per_group(rate: float, difference: float) -> int:
    return ceil(16 * rate * (1 - rate) / difference**2)

def compare(ok_a: int, n_a: int, ok_b: int, n_b: int) -> tuple[float, float]:
    a, b = ok_a / n_a, ok_b / n_b
    spread = 1.96 * sqrt(a * (1 - a) / n_a + b * (1 - b) / n_b)
    return round(b - a - spread, 3), round(b - a + spread, 3)

print(users_per_group(0.70, 0.05))      # -> 1344
print(users_per_group(0.70, 0.02))      # -> 8400
print(compare(1050, 1500, 1125, 1500))  # -> (0.018, 0.082)
```

To see a change from 70% to 75% of solved chats, you need about 1,350 users in each group. A small shop with 40 chats a day would wait more than two months. In that case an A/B test is the wrong tool: use the offline comparison, a careful rollout, and read conversations.

## Tools: what they are for

You can start with a script, a folder of JSON files and a table in Postgres. A tool helps when several people need to look at traces and results. This is the state in December 2026:

| Tool | Best at | Licence and owner |
| --- | --- | --- |
| Promptfoo | YAML test files, command line, CI, security tests | MIT, part of OpenAI since March 2026 |
| Langfuse | Tracing, prompts and scores, self-hosted | MIT core, bought by ClickHouse in January 2026 |
| LangSmith | Tracing and evals, strong with LangChain | Commercial service |
| Braintrust | Comparing experiments, tracing | Commercial service |
| Phoenix | Tracing and evals on OpenTelemetry | Elastic License 2.0, Arize now belongs to Dynatrace |
| Ragas | Metrics for retrieval and answers | Apache 2.0 |
| DeepEval | Tests in the style of pytest | Apache 2.0 |
| Inspect | Agent and safety evals with sandboxes | MIT, UK AI Security Institute |

If you already use Pydantic, `pydantic-evals` is another light option.

Owners and products change quickly. OpenAI closed its own hosted Evals product on 30 November 2026, and teams had to move their data. So keep cases, graders and results in your repository, in plain formats, and treat the tool as a viewer.

## Pitfalls and interview traps

> [!TRAP]
> **A red build that everybody restarts until it is green.** This is the end of a gate. Move unstable cases to the report, run them several times, or compare with the baseline and not with a fixed number.

> [!TRAP]
> **Updating the baseline automatically after each merge.** Ten changes that each lose half a point pass the gate one by one. Keep a fixed reference from the last release as well.

> [!TRAP]
> **Counting timeouts as wrong answers.** On a bad day of the provider your quality "falls" to 60%. Report errors separately, and mark a run with many errors as incomplete.

> [!TRAP]
> **Trusting thumbs alone.** Few users press them, and they may like a friendly wrong answer. Compare them with graded samples.

> [!TRAP]
> **Judging live chats with a prompt that needs the correct answer.** There is none. Online rules must be checkable from the conversation and its sources.

## Interview questions

### Q1. How do you put evals into a CI pipeline?

In three layers. Each commit runs normal tests with a fake model, which are free and fast. Each pull request that touches prompts, tools, retrieval or model settings runs a small set of 30 to 60 real cases. At night the full set runs, with repeated trials and judges.

The pull request shows a short report: fixed cases, broken cases, cost and speed compared with the main branch. Critical cases block the merge. Scores that vary block it only when they are clearly worse than the baseline.

I keep the fast set under about five minutes and give it a money limit. If it is slow or often red for no reason, people find a way around it, and then I have nothing.

### Q2. What is the difference between offline and online evaluation?

Offline means a fixed set of cases before the release. I know the expected results, I can compare versions on identical inputs, and mistakes hurt nobody. The weakness is that it only covers what I thought of.

Online means watching real traffic. The inputs are real and surprising, but there is no expected answer, so I use signals such as edits, repeats and escalations, and I grade samples with rules that need no reference.

I need both, and they feed each other. Failures found online become offline cases. If offline scores rise and online signals don't, my test set has lost touch with reality.

### Q3. How do you set the thresholds?

For checks with a clear answer and high harm, the threshold is zero failures. For the rest I don't use an absolute number. I compare with the version in production, case by case, and block when clearly more cases broke than were fixed.

To know what "clearly" means, I run the unchanged system several times first. That shows the natural movement.

I also keep the score of the last release as a second reference, because small losses add up. And I review the thresholds when the test set changes: new hard cases lower the score without any change in the product.

### Q4. Which online signals would you track for a support assistant?

First the result for the business: solved without a person, and not reopened within, say, three days. Then escalations and repeated questions, because everybody produces these signals without pressing anything. Then thumbs, as a source of cases to read, not as the main number.

If staff send the drafts, I track the share sent without changes and how much was edited. That is very honest feedback.

Beside quality I watch cost per conversation, time to the first words, error rate and refusals. I split all of it by prompt version, model, language and topic. An average can stay flat while one group gets much worse.

### Q5. What is wrong with this workflow?

```yaml
on: [push]
jobs:
  evals:
    runs-on: ubuntu-26.04
    steps:
      - uses: actions/checkout@v7
      - run: pip install -r requirements.txt
      - run: python run_evals.py --all --judge large-model || true
        env: { API_KEY: "${{ secrets.PROD_API_KEY }}" }
```

`|| true` makes every result green, so this gate can't stop anything. It runs the full set with a large judge on each push, even for a changed README. That is slow and expensive, and nobody will read it. There is no timeout and no spending limit.

It also uses the production key. If the evals use up the rate limit, customers get errors, and a leak in CI exposes production.

I would filter by path, run a small set on pull requests and the full one at night, set a time limit and a budget, use a separate key with a low limit, compare with a baseline, and let a failure fail.

### Q6. How do you evaluate live traffic without knowing the right answers?

I ask questions that can be answered from the conversation itself. Is each price in the reply also in the retrieved text? Did the assistant answer in the user's language? Did it promise something it isn't allowed to promise? Was a tool error hidden from the user? Some of these are code, others need a judge model that I have checked against people.

I grade a random 1 to 5% for the overall rate, plus all conversations with a bad signal for finding causes. I never mix the two groups in one number.

And somebody reads 20 conversations each week. Automatic rules only find problems that somebody already thought of.

### Q7. When is an A/B test the right tool, and when not?

It is right when the question is about people and not about correctness: do more customers finish the booking with the shorter answers? No offline test can tell me that. I assign by user, decide the main metric and the duration before the start, and add protective metrics such as cost and complaints.

It is wrong when there is too little traffic. To see 5 points around 70%, I need more than 1,300 users per group. Many small products never reach that in a useful time.

It is also wrong as a replacement for offline checks. I don't use customers to find out whether a version is broken. The offline gate comes first, the A/B test decides between good candidates.

### Q8. The nightly eval dropped by six points. Nothing was merged. What do you check?

I start with the run itself: number of errors, timeouts, rate limits, cases that are missing. Then the model id in the responses, because an alias or a provider change can replace the model without any change on my side.

Then the test data. A case like "flights next Friday" gets old. Documents that the assistant searches may have been updated, and the expected answers no longer match.

Then I look at which cases fell. If they are all in one group, I read those transcripts. If they are spread everywhere, I run the set again and compare with the usual movement.

If the model did change, I already have what I need to decide: the list of broken cases, and an older version to switch to, if it still exists.

### Q9. How do you turn a customer complaint into something useful for the system?

I find the trace by its id: input, retrieved text, tool calls, versions. I reproduce the case and note the cause in one sentence.

Then I write a test case with the smallest version of the problem, without personal data. I also add two or three neighbours, for example the same question in other words, so that I fix a type of mistake and not one sentence. The case must fail before the fix and pass after it.

If it was harmful, it goes into the critical group that blocks merges. Finally, support gets an answer: fixed since this version. That keeps complaints coming, and complaints are the cheapest test data I can get.

### Q10. How would you do this for a small client with 30 conversations a day?

Small and without a platform. The test set is one file with 40 cases, reviewed by the client. A GitHub workflow runs it on each prompt change and costs a few cents. The gate has five critical cases and a comparison with the last version.

Online, I store each conversation with its version, and the staff interface has one button: "this was wrong". Once a week I read 20 conversations and all marked ones, which takes about an hour. That hour is part of the maintenance price.

No A/B tests, because the numbers are far too small. I tell the client this openly. With their traffic, reading is better than statistics.

> [!SENIOR]
> Offer the weekly reading as a named item in the maintenance contract. It is the part that keeps quality up, and the first part that gets cut when nobody has written it down.

### Q11. Your judge says quality is stable, but escalations rise. Whom do you trust?

The escalations, until I know better. They are real behaviour, and the judge only checks what I told it to check.

I read 30 escalated conversations. Possible findings: the answers are correct but slow, or correct but unhelpful, because a new kind of request can't be solved by the assistant at all. Or something outside changed, for example many cancelled flights in one week.

Then I repair the measurement: a new rule for the judge, or a new group in the test set. I also check the judge against fresh human labels, because it was calibrated on last season's questions. It is normal that metrics get old. The mistake is to defend them.

### Q12. How do you convince a team to pay for this work?

I use the last incident. How long did the wrong answers run, how many customers were affected, who had to clean up? Then I show which small check would have stopped it on the same day.

I also start small: ten critical cases and one report line in the pull request, done in a day or two. When it catches the first real problem, the discussion usually ends.

The second argument is speed. Without a gate, everybody is afraid to touch the prompt, and each model change becomes a project. With it, we can try a cheaper model in an afternoon. The savings often pay for the evals, and that is a number a manager can check.

> [!SENIOR]
> Present evals as the thing that makes change cheap, not as a quality tax. Teams with a trusted gate release more often, because each release is less scary.

## Problem solving

### Problem 1: Plan the budget

Your fast set has 50 cases, and the full set has 400. A case uses about 3,000 input and 400 output tokens. The judge adds 1,500 input and 100 output tokens. Prices: $1 per million input tokens, $5 per million output tokens. You have 60 pull requests a month. The full set runs each night with 3 trials. What does it cost per month, and what would you change?

#### Solution

```python
def cost(cases, trials=1):
    tokens_in, tokens_out = 3000 + 1500, 400 + 100
    return cases * trials * (tokens_in * 1 + tokens_out * 5) / 1_000_000

fast = 60 * 3 * cost(50)          # about 3 pushes for each pull request
nightly = 30 * cost(400, trials=3)
print(f"fast ${fast:.0f}, nightly ${nightly:.0f}")  # -> fast $63, nightly $252
```

The pull requests cost about a dollar each. The nightly run is the expensive part, and most of it repeats results that haven't changed.

What I would change:

- Three trials only for cases that have flipped in the last weeks. One trial for the stable ones.
- The full set on nights after a merge, and once a week in any case, to notice changes at the provider.
- The provider's batch API for the night. OpenAI, Claude and Gemini all offer half price for work that can wait.
- Replace judge calls by code where a rule is simple.

The first two changes alone cut the bill to a fraction, and we lose almost no information.

### Problem 2: Design the first month

A clinic's assistant answers questions about opening hours, prices and preparation for examinations. It has been live for a year without any evals. You have four weeks, half your time. Write the plan.

#### Solution

**Week 1: see.** Store each conversation with prompt version, model and sources, with short retention, because this is health data. Read 100 conversations with a nurse and group the errors.

**Week 2: offline set.** Build 60 cases from the groups, including 15 where the right answer is "please call us". Mark 10 as critical: medicine, pain, preparation rules such as fasting. Write code checks first. Use one judge rule: "each instruction is in the clinic's documents".

**Week 3: gate.** Run the set on each change of prompt or documents. Critical cases block. Store the baseline. Documents matter here: a changed price list can break an answer without any code change.

**Week 4: online loop.** Add a "this was wrong" button for staff, a 5% random sample, and a weekly hour of reading with the nurse. Write a one-page report for the clinic: quality per topic, what was fixed, what remains.

I leave out A/B tests, dashboards and a platform. They would use up the time, and the clinic needs correct preparation rules more than charts.

## Recap

- An eval counts only when it runs by itself, before the release and on live traffic.
- Three layers: free tests with a fake model, a small set on each pull request, the full set at night.
- Block hard on critical cases, compare softer scores with a baseline, and only report the rest.
- Filter by path, cache answers, set a budget, and use a separate key.
- Online signals show that something is wrong. Graded samples and reading show what.
- Keep the random sample apart from complaints, or your quality rate is meaningless.
- A/B tests answer questions about people and need thousands of users.
- Each complaint becomes a test case that fails before the fix.
- Keep cases and results in plain files. Tools change owners and disappear.
