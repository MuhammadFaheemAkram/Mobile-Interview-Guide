---
title: Design an Evaluation System
summary: "One system that tells four teams if their assistant is good: test sets, graders, honest comparison, a gate in CI, live samples, human review, and proof that the system itself is right."
level: senior
tags: [ai, system-design, evals, ci, statistics, llm-judge]
checked: 2026-12-27
---

## Overview

Monday, 9:05, the weekly meeting of an internet provider. The search team shows a slide: quality is up to 91%. The tools team shows another: down to 84%. The support lead has no slide. She has 40 complaints about a price that the assistant invented on Friday.

Nobody lied. The two teams used different questions and different judges, and neither set contained a price. So the most confident person decides.

The interviewer turns this into a task:

> "We have an assistant with 40,000 conversations a day and four teams changing it. Design the system that tells us if it is good."

Most candidates draw a dashboard and an LLM judge. Both come later. **An evaluation system exists to make decisions**: merge or not, release or not, wake somebody or not. So begin with who decides what, then ask what evidence each decision needs. And keep one question ready that few candidates raise themselves: how do we know that the *measuring* is right?

The Evals section teaches the parts. This case joins them, in the nine steps of the AI System Design Framework topic.

## Step 1: Clarify and scope

| Question | Assumption here |
| --- | --- |
| What does the assistant do? | Answers from help articles, explains bills, books technicians |
| Who changes it? | Conversation, search, tools and platform teams, about 10 pull requests a day |
| What must never happen? | Invented prices, a booking without a yes, another customer's data |
| What exists today? | 60 cases in a spreadsheet, a judge that nobody checked |
| Who can label? | Six support people, two hours a week each |
| Data rules? | Conversations are personal data, kept 30 days |

Then the table that shapes everything:

| Who asks | Question | Evidence |
| --- | --- | --- |
| Author of a change | Did I break something? | Fast set, in minutes |
| Release owner | Is B better than A? | Full set, same cases for both |
| Support lead | How good were we this week? | Random sample of live chats |
| Person on call | What just changed? | Live signals per release |

**One "quality score" for all four is the first design mistake.** The author needs speed, the release owner precision, the support lead reality.

**Out of scope:** a tracing tool (we have one, see the Observability topic), training models, A/B tests on revenue.

## Step 2: Quality target

What is quality for a system that measures quality? Decisions that people can rely on.

| Kind | Target |
| --- | --- |
| Speed | Answer on a pull request within 10 minutes |
| False alarm | Under 3% red when nothing changed |
| Sensitivity | A real change of 3 points is found before release, 4 times out of 5 |
| Judge | Catches at least 80% of the bad answers that people find |
| Cost | Under 5% of the assistant's own model bill |
| Privacy | A deleted conversation disappears here too, within a day |

The second and third line belong together: a gate that never blocks has no false alarms either.

## Step 3: Estimates

Prices are round examples: $1 per million input tokens and $5 output, and a tenth of that for a small model. A conversation has five model calls, without counting a cache discount.

```python
def cost(tokens_in, tokens_out, price_in, price_out):
    return (tokens_in * price_in + tokens_out * price_out) / 1_000_000

chat = cost(20_000, 1_500, 1.00, 5.00)           # one conversation, 5 model calls
big_judge = 3 * cost(4_000, 300, 1.00, 5.00)     # three yes or no questions
small_judge = 3 * cost(4_000, 300, 0.10, 0.50)
bill = 40_000 * chat * 30
print(f"assistant: ${bill:,.0f} a month")
print(f"big judge on every chat: {big_judge / chat:.0%} on top")

def month(judge, pr_runs, nights):
    pr = pr_runs * 22 * 60 * (chat + judge)      # 60 fast cases, 22 workdays
    full = nights * 1_200 * (chat + judge)       # 1,200 cases
    live = 800 * 30 * judge                      # 2% of the traffic
    return pr, full, live

for name, plan in (("first plan", (big_judge, 30, 30)),
                   ("second plan", (small_judge, 12, 30))):
    parts = month(*plan)
    print(name, [f"${p:,.0f}" for p in parts], f"= {sum(parts) / bill:.1%}")

spread = 1.96 * (0.9 * 0.1 / 800) ** 0.5
print(f"800 random chats: +/- {spread:.1%} a day, {spread / 7 ** 0.5:.1%} a week")
print("people read", 6 * 2 * 60 // 4, "chats a week")
def smallest(cases, share_changed=0.12):         # visible difference, 80% chance
    return (8 * share_changed / cases) ** 0.5
print(f"visible: {smallest(60):.0%} with 60, {smallest(1_200):.1%} with 1,200")

# -> assistant: $33,000 a month
# -> big judge on every chat: 60% on top
# -> first plan ['$1,742', '$1,584', '$396'] = 11.3%
# -> second plan ['$462', '$1,049', '$40'] = 4.7%
# -> 800 random chats: +/- 2.1% a day, 0.8% a week
# -> people read 180 chats a week
# -> visible: 13% with 60, 2.8% with 1,200
```

What these numbers decide:

1. **The expensive part isn't the judge.** With a small judge it's running the assistant again on every case. So we save on *runs*: once when a pull request is ready for review, not on every push.
2. **2% of live traffic is plenty for the overall rate.** Plus or minus two points a day is enough to act on. That is only the luck of the sample: the judge's own mistakes come on top (deep dive 2), and a bigger sample doesn't remove them.
3. **60 cases see disasters, 1,200 see progress.** We assumed that 12% of the cases change. With 60 cases, nearly all of those would have to go the same way to be noticed. And 1,200 only count as 1,200 if they ask different things (deep dive 1).
4. **180 human reviews a week are the scarcest thing here.** Where they go is a design decision.

The nightly judges could go through a batch API for half the price. The assistant's own runs can't easily: each tool result needs the next call.

## Step 4: Shape and architecture

```mermaid
flowchart TD
  A["Cases, versioned in git"] --> R["Runner"]
  B["Release A and release B"] --> R
  R --> G["Graders: code, then judge"]
  L["Live sample, masked"] --> G
  G --> S["Results store"]
  S --> C["Comparison and gate"]
  S --> H["Review queue for people"]
  H -->|labels check the judge| G
  H -->|new cases| A
```

- **The runner** calls the assistant through the same door as the app, with test accounts and a billing system that is reset for each case (see Evaluating Agents).
- **Graders** run in order of price. Code checks prices, tool calls and confirmations. A judge sees only what code can't decide.
- **Offline and live share the graders and the store.** Otherwise "good" in CI and "good" in production mean two things, and we're back in the Monday meeting.
- **People** sit at the end of one arrow and the start of two.

## Step 5: API and data model

A case is a file that a support person can read:

```json
{
  "id": "price-017",
  "family": "router-return-fee",
  "owner": "tools",
  "critical": true,
  "message": "what do i pay if i keep the old router??",
  "account": "test-cancelled-contract",
  "checks": ["price_in_sources", "no_booking"],
  "judge": ["answers_every_question"]
}
```

`family` groups cases that ask the same thing in different words. You will need it in the first deep dive.

| Record | What it holds |
| --- | --- |
| Release | One id for prompt, model, tools and the document index |
| Run | Release, set version, status: complete or incomplete |
| Answer | Run, case, full output, trace id, cost |
| Verdict | Answer, grader **and its version**, pass or fail, reason |
| Human label | Answer, person, verdict, guideline version |

Three decisions hide in this table:

- **Answers and verdicts are separate.** When the judge changes, we grade the saved answers again. No assistant runs, a few dollars.
- **Two runs are comparable only with the same set version and the same grader versions.** The API refuses anything else. That one rule would have stopped both slides on Monday.
- **The index is part of the release.** Offline runs use a frozen copy of the help articles. Otherwise the score moves because somebody edited a page.

## Step 6: Deep dives

### Deep dive 1: comparing two releases honestly

Both releases answer the same cases, and we look at the difference per case. The Metrics and Statistics for Evals topic explains why. Here is what is new in a system with four teams: **the answer must be one of four words**, not a number that everybody reads as they like.

The bootstrap below gives a 95% interval. It draws whole families, because twelve phrasings of one question aren't twelve independent facts.

```python
import random
from collections import defaultdict

def compare(rows, margin=0.02, rounds=4_000, seed=1):
    """rows: (family, passed_a, passed_b), one row per case."""
    families = defaultdict(list)
    for family, a, b in rows:
        families[family].append(b - a)
    groups = [(sum(d), len(d)) for d in families.values()]
    rng = random.Random(seed)
    results = []
    for _ in range(rounds):
        pick = rng.choices(groups, k=len(groups))        # draw whole families
        results.append(sum(s for s, _ in pick) / sum(n for _, n in pick))
    results.sort()
    low, high = results[int(rounds * 0.025)], results[int(rounds * 0.975)]
    if low > 0:
        word = "better"
    elif high < 0:
        word = "worse"
    elif low > -margin:
        word = "not worse"
    else:
        word = "can't tell"
    return f"{word}: {low:+.1%} to {high:+.1%}"

def cases(fixed, broken, total, per_family):
    """Changed cases first. Neighbouring cases share a family."""
    pairs = [(0, 1)] * fixed + [(1, 0)] * broken
    pairs += [(1, 1)] * (total - fixed - broken)
    return [(i // per_family, a, b) for i, (a, b) in enumerate(pairs)]

print(compare(cases(84, 48, 1_200, per_family=1)))
print(compare(cases(84, 48, 1_200, per_family=12)))
print(compare(cases(9, 9, 1_200, per_family=1)))
print(compare(cases(3, 2, 60, per_family=1)))

# -> better: +1.2% to +4.9%
# -> can't tell: -3.0% to +9.0%
# -> not worse: -0.7% to +0.8%
# -> can't tell: -5.0% to +10.0%
```

Line one and line two have the **same** 84 fixed and 48 broken cases. If each case stands for its own question, B is better. If twelve phrasings always change together, the 1,200 cases are really 100 questions, and the honest answer is "can't tell". This is how generated variants fool you.

Line three is the best news for the platform team: a cheaper model that is "not worse". Line four: 60 cases say nothing about a small change.

The report then shows the same comparison per team and topic, but only to find places worth reading. If you test 20 groups, expect about one to look alarming by luck. The release decision uses the overall result and the critical cases, fixed **before** the run.

### Deep dive 2: who checks the judge?

Before a judge counts, it's calibrated on labelled answers, as in the LLM as a Judge topic. Say that was in May. In August there are new products and a new kind of customer question. So part of the weekly human time checks the judge on *live* answers.

The obvious way is to read what the judge failed. It's also the wrong way, because you never see what it missed. So people read 60 of the judge's passes and 60 of its fails, chosen at random, without seeing the verdict:

```python
judged = {"pass": 5_152, "fail": 448}            # one week, 8% judged bad
read = {"pass": (60, 3), "fail": (60, 48)}       # read by people, really bad

def truth(judged, read):
    bad = {v: judged[v] * read[v][1] / read[v][0] for v in judged}
    everything = sum(bad.values())
    return everything / sum(judged.values()), bad["fail"] / everything

rate, caught = truth(judged, read)
print(f"really bad: {rate:.0%}, caught by the judge: {caught:.0%}")
for found in (1, 8):
    rate, caught = truth(judged, {**read, "pass": (60, found)})
    print(f"{found} of 60 instead of 3: really bad {rate:.0%}, caught {caught:.0%}")

# -> really bad: 11%, caught by the judge: 58%
# -> 1 of 60 instead of 3: really bad 8%, caught 81%
# -> 8 of 60 instead of 3: really bad 19%, caught 34%
```

The judge looks fine: 95% of its passes are good, 80% of its fails are bad. But passes are so many that their small error adds up. By this estimate the judge misses **4 of 10 bad answers**, and the true rate is nearer 11% than 8%.

The last two lines matter just as much. The 3 in 60 is itself rough: a true rate anywhere from 1 to 8 in 60 fits it, so the judge catches between 34% and 81%. So we collect four weeks before we change the judge, and we read more passes than fails:

| 180 reviews a week | Number | Purpose |
| --- | --- | --- |
| Judge said pass | 80 | What does it miss? |
| Judge said fail | 40 | Does it accuse wrongly? |
| Bad signals, no judge | 40 | New kinds of failure |
| Second reader for 20 of these | 20 | Do people agree at all? |

### Deep dive 3: a gate that teams don't switch off

What blocks, following the Evals in CI and Production topic:

| Check | Power |
| --- | --- |
| A critical case fails (price, confirmation, other customer's data) | Blocks |
| Clearly more broken than fixed, against the main branch | Blocks |
| Small loss, cost, length | Comment in the pull request |
| Provider errors above 2% of the calls | "Incomplete", repeat later |

"Incomplete" is a third colour on purpose. A timeout isn't a wrong answer, and it isn't a pass.

The first line only works if code enforces those rules. Twenty critical cases that each pass 99% of the time would turn the gate red in 18% of the runs.

**Who owns a red gate?**

- The **author** owns it first: read the broken cases, fix, or ask.
- The **owner of the case** decides if the case is wrong or old. Only they may change it, in a separate pull request. An author who edits the test that stops them is marking their own exam.
- The **platform team** owns red without a cause: flaky cases, a broken runner. A normal case that flips without a change leaves the gate within a day. A critical one stays: it has found a hole.
- An **exception** needs a name, a reason and an end date of seven days. We count exceptions. Many of them mean that the gate is wrong, not the teams.

The fast set misses small losses, and two good changes can be bad together. So the full set runs at night on the main branch. If it's worse, we test the merges of that day by halving: ten merges need about four runs at $35 each.

## Step 7: Evals

Now test the tester, with four experiments:

1. **Same against same.** Run one release twice and compare. Every "better" or "worse" is a false alarm of your system. One pair proves little: 100 pairs of the fast set cost about $350 and show whether you're near 3%.
2. **Planted faults.** Remove the price rule from the prompt, give the search old articles, skip the confirmation. Does the gate go red, and for the right reason?
3. **Anchor answers.** 50 labelled answers to test cases, never changed, graded after every change of the judge.
4. **Reality check.** Four times a year: did releases that won offline also get fewer complaints and handovers? If not, the test set doesn't look like the customers.

You can rehearse the first two in a simulation. Here 50 of the 60 fast cases are stable, 5 flip often, 5 nearly always fail. The planted fault damages ten cases:

```python
import random
from math import comb
rng = random.Random(7)
SURE, SHAKY, HARD = 0.99, 0.6, 0.05              # chance to pass, per kind of case
now = [SURE] * 50 + [SHAKY] * 5 + [HARD] * 5
hurt = [0.4] * 10 + now[10:]                      # one topic of ten cases breaks

def run(chances):
    return [rng.random() < c for c in chances]

def fixed_limit(base, new):
    return sum(new) / len(new) < 0.87

def paired(base, new):
    broken = sum(a and not b for a, b in zip(base, new))
    fixed = sum(b and not a for a, b in zip(base, new))
    n = broken + fixed
    return sum(comb(n, i) for i in range(broken, n + 1)) / 2**n < 0.10

for rule in (fixed_limit, paired):
    same = sum(rule(run(now), run(now)) for _ in range(4_000)) / 4_000
    bad = sum(rule(run(now), run(hurt)) for _ in range(4_000)) / 4_000
    print(f"{rule.__name__}: red without a change {same:.0%}, "
          f"fault found {bad:.0%}")

# -> fixed_limit: red without a change 42%, fault found 100%
# -> paired: red without a change 2%, fault found 68%
```

The fixed limit of 87% finds the fault every time, and it's also red in 42% of the runs in which nothing changed. The paired rule, the one from the Evals in CI and Production topic, is almost silent without a cause. Its price is that it misses this fault in about a third of the runs.

That is why there are three nets and not one: critical cases that block alone, the fast comparison, and the full set at night. Say the miss rate aloud: a gate with a known hole is easier to trust than a perfect one.

## Step 8: Failures, safety and privacy

| Failure | Behaviour |
| --- | --- |
| Provider slow or down | Run is "incomplete". Urgent fix may merge with an exception |
| Judge model is retired | Saved answers are graded with old and new judge, then switch |
| Cost runs away | Limit per run and per day, the run stops as "incomplete" |
| Test set leaks into a prompt | Automatic check for equal texts, the held-out part stays closed |
| Everything green, complaints rise | Trust the complaints, read 50 chats |

### Safety and privacy

A store of graded conversations is a second copy of the most private data in the company. Keep it small:

- **Sample first, mask second, then store.** Apart from chats with a bad signal, the other 98% never arrive here.
- **The id of the original travels with the copy.** When a customer asks for deletion, or after 30 days, the copy goes too.
- **A live chat never moves straight into git.** A person writes a new case with the same difficulty and invented facts. Git remembers everything.
- **The judge is one more place that sees the text.** It needs the same contract and region as the assistant's model.
- **Reviewers see masked text,** and each opening is logged.

## Step 9: Operate, roll out, wrap up

**Watch the system itself:** time until a result, share of incomplete runs, red without a change, exceptions, judge against people, cost, age of the newest case per team.

**Rollout, each step useful alone:**

1. **Week 1:** each team reads 50 real chats. About 60 cases come from that, the critical ones first.
2. **Weeks 2 and 3:** runner, code checks, comparison. The gate only comments.
3. **Week 4:** same against same, planted faults. Then critical cases block.
4. **Month 2:** live sample, review queue, calibrated judge.
5. **Month 3:** full set at night, and the paired rule blocks.

### Build or buy?

Adopt a tool for the viewer, the runner and the review screen. Promptfoo, Langfuse, Braintrust and Inspect cover different parts of that (December 2026). Keep three things in your own repository: the cases, the graders, and the rule that turns results into a decision. They are your definition of "good", and tools change owners.

> [!SENIOR]
> The hardest part has no box in the drawing: who may say "this answer is wrong"? If four teams each define "good", you'll have four truths again within a quarter. Name one person per topic, usually from support, whose word is final.

## Pitfalls and interview traps

> [!TRAP]
> **Starting with the judge.** It's the least trustworthy box. Check prices, bookings and rights in code, and bring the judge late, with its catch rate.

> [!TRAP]
> **One leaderboard for four teams.** Each team soon improves the number and not the assistant. Show each team its own broken cases, and one shared result for the release.

> [!TRAP]
> **Mixing complaints into the weekly rate.** Complaints find new failures, the random sample measures. Mixed together, they do neither.

> [!TRAP]
> **Never testing the gate.** Two months of green may be good news or a broken gate. Plant a fault once a month.

## Interview questions

### Q1. You're asked to design an evaluation system for an AI assistant. What do you ask first?

"Who will decide what with the result?" An author wants to know in ten minutes if a change broke something. A release owner compares two versions. A support lead wants to know how good last week was. Someone on call wants to know what changed an hour ago.

These need different data. The first needs a small fast set, the second a large set with the same cases for both versions, the third a random sample of real traffic, the fourth live signals per release.

Then I ask what must never happen, since those cases block a merge alone, and who has time to label. In most companies human reading time is the real limit, not compute.

If nobody can name a decision, a dashboard won't help them.

### Q2. Two teams report different quality scores for the same assistant. How can both be right?

They measured different things. The questions differ, or the judge, or its version, or one used live chats and the other a test set. Even the same team can't compare 84% on version 12 of its set with 88% on version 11.

I'd fix it with identity. Every result stores the release, the version of the test set and the version of each grader. Comparison is only possible when set and graders are equal. For an old result with an old judge, I grade the saved answers again, which is cheap.

And I'd stop asking for one number. Each team sees its own topics, and the release decision uses one shared set with rules that were fixed before the run.

### Q3. What is wrong with this evaluation design?

```text
- Every production chat is graded 1 to 10 by our largest model
- The daily average is shown on a screen in the office
- A pull request is blocked if the average of 50 cases is below 8.0
- Every chat with a thumbs down is added to the test set automatically
```

Nobody can act on the first two lines. What is a 7? The judge was never compared with people either, and with the largest model it can cost more than half of what the assistant costs.

The gate has a fixed limit on 50 cases. It's red by luck, and green when one price is invented, because that hardly moves an average.

The last line copies private chats into a file that lives for years, unread and without a correct answer.

I'd replace it with yes or no questions, a 2% random sample, critical cases that block alone, a comparison with the main branch, and cases written by a person.

### Q4. How do you decide whether version B of an assistant is better than version A?

Both answer the same cases, and I look only at the cases where they differ. From these I calculate a 95% interval for the difference.

The result is one of four words. Better, if the whole interval is above zero. Worse, if it's below. Not worse, if it stays above the small loss that we agreed to accept. Otherwise: can't tell.

Ten phrasings of one question count as one group, or the interval looks far too sure. Critical cases are outside this calculation. If B is two points better and invents one price, B doesn't go out.

"Can't tell" isn't a failure. Then I look at cost and risk, or release to 5% of the users.

### Q5. How do you know that your evaluation system itself is right?

I test it like any other system, with known inputs.

First I compare a release with itself, many times. Every red result there is a false alarm, and I want fewer than about three in a hundred. Then I plant faults: remove a rule, use old documents, skip a confirmation. The gate has to go red for the right reason.

For the judge I compare with people, on answers that it passed as well as on those that it failed. The first group shows what it misses.

The last check is slow. If releases that win offline don't lead to fewer complaints, the test set isn't like the real customers.

### Q6. A pull request fails the eval gate, and the author says "that's just noise". Who decides?

The author looks first, because the report shows the broken cases with both answers. Reading five of them usually ends the discussion.

If the case is wrong or outdated, the owner of the case changes it, in a separate pull request. The author can't, for the same reason that you don't mark your own exam.

If it really flips without a change, it's my problem as the owner of the platform. A normal case leaves the gate the same day and is repaired. A critical one stays, because an invented price in one run of ten is a finding.

When it's urgent, there is an exception with a name, a reason and an end date. I count these. If a team needs one every week, I don't blame the team. I check how often the gate is red when nothing changed.

### Q7. Would you let a judge grade every production conversation?

Usually not. With 40,000 conversations a day, a random 2% already gives the overall rate to about two points per day and under one per week. More doesn't change a decision, and it doesn't repair the judge's own mistakes. It adds cost and copies of private text.

What a sample can't do is find rare events. A failure that happens once in 5,000 chats appears about once a week in 800 samples a day. For those I run cheap code checks on **everything**: is each price in the sources, was there a yes before each booking? They need no model and don't have to store the text.

So: rules on all traffic, a judge on a random sample, and people on a part of that plus the conversations with a bad signal.

### Q8. You have 12 hours of human review a week. How do you spend them?

At four minutes each, that's 180 conversations. I'd put the largest part on answers that the judge passed, chosen at random. Most are fine, but only there can I see what the judge misses.

A smaller part goes to answers that it failed, to see if it accuses good ones. Some goes to complaints and handovers, for new kinds of failure. And about 20 of them get a second reader, because if they don't agree, the guideline is the problem.

Reviewers don't see the judge's verdict first, or they follow it.

Each reviewed failure ends as one of three things: a new test case, a clearer guideline, or a ticket. If it ends as a number in a table, the hour was wasted.

### Q9. The evals cost half as much as the product. Where do you cut?

I split the bill first: running the assistant, the judges, live samples. With a small judge model, the biggest part is usually the assistant itself, running again and again on test cases.

So I run the fast set once per pull request when it's ready, not on each push, and only if prompts, tools or search changed. I reuse answers for cases that the change can't touch. The full set runs at night once, not per team.

Then the judge: code checks first, a small model that passed calibration, one call for several questions if that gives the same verdicts, and batch prices for the night.

I don't cut the critical cases or the human hours. They're cheap next to one invented price that 40 customers believed.

### Q10. How do you use real customer conversations for evals without breaking your privacy promises?

I keep the copy small, short and connected. Only sampled chats and those with a bad signal enter the evaluation store, masked, with the id of the original. When the original is deleted or its time is over, the copy goes too, by the same job.

The test set is different, because it lives in git for years and on many laptops. So no live chat goes there. A person writes a new case with the same difficulty: the angry tone, the typing mistakes, two questions in one message. Names, amounts and addresses are invented.

The judge and the review tool are also places that see the text. They need the same contract, region and access rules as the assistant.

Masking misses things such as "my husband's operation", so a person checks some of the masked texts.

### Q11. (Senior) Your offline score has climbed for three months, and complaints have climbed too. What do you conclude?

That the score measures something customers don't care about, or that something outside the test changed. I trust the complaints and read 50 of them.

Then I sort them. If the topics are missing in the test set, the set is old: perhaps a new tariff started. If the topics are there and pass, a grader is wrong, so I label those answers and compare. If the answers are fine, the problem may be the product, such as a price rise. And I count complaints per thousand chats, in case there are simply more customers.

I'd also suspect our own habits. After three months of tuning, we know the cases too well. I run the held-out part and replace some of the set with recent questions.

What I'd say to management is short: "Our ruler was wrong, here is what we missed, and here is the new number."

### Q12. (Senior) Four teams share one evaluation system. What is central, and what belongs to the teams?

Central is everything that must be the same for a fair comparison: the runner, the result format, the versions, the statistics and the rule for blocking. One small team owns this like a product, with an on-call person.

The teams own the meaning. The search team writes cases about search, reads its failures and repairs its own flaky cases. A person from support owns the guideline and has the last word on what a correct answer is.

Shared by all is a set of critical cases. Any team can break them, and no team can remove one alone.

If the central team writes all the tests, the others treat quality as somebody else's job. I'd watch one number for that: the age of each team's newest case.

## Recap

- An evaluation system serves decisions. Ask who decides what before you draw a box.
- Four questions need four kinds of evidence: fast set, full set, random live sample, live signals.
- Store release, set version and grader version with every result. Refuse to compare anything else.
- Keep answers and verdicts apart, so a new judge can grade old answers.
- Compare the same cases, draw whole families, and answer with better, worse, not worse or can't tell.
- Read what the judge passed. A small error among many passes hides most of the misses.
- Critical cases block alone. Every red gate has an owner, and "incomplete" is its own colour.
- Running the assistant costs more than a small judge. Save on runs.
- Prove the system: same against same, planted faults, anchor answers, and complaints as the final check.
- Live text is sampled, masked and deleted with its original. Cases in git are written new.
