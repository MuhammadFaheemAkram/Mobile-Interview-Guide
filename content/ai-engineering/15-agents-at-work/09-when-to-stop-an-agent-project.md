---
title: When to Stop an Agent Project
summary: "Written stop rules with a number and a date, a pilot that can fail, value counted without wishful thinking, and how to shrink or switch off an agent and tell the sponsor."
level: senior
tags: [ai, agents, strategy, pilot, value, leadership]
checked: 2026-12-31
---

## Overview

A removal company builds an agent for damage claims: scratched tables, broken lamps. These are the goals from its status mails:

```text
Mar   goal: close 80% of all claims alone
Jun   goal: close 80% of the simple claims       measured: 31%
Aug   goal: 80% of simple claims, with review    measured: 38%
Oct   goal: 60% of simple claims, with review    measured: 44%
Dec   "the next model will help a lot"           measured: not reported
```

Every mail was green, and each one sounds reasonable. The agent got better, too. But the goal walked towards the agent faster than the agent walked towards the goal. By December the project had cost 230,000 euros, and nobody could say which result would end it, because nobody had written that down in March.

That's the question of this page: **what must be true, on which date, for this project to go on?** Agent projects need the answer more than others. A demo works in a week, progress is always visible, and the hard part comes last.

Interviewers for senior and lead roles ask it as "Tell me about a project you stopped", "How do you know that an agent is worth it?" or "Why do so many of these get cancelled?" They listen for a rule, a number and a calm way to say no.

## What the famous numbers really say

Know how each figure was counted before you quote it.

| Source | Figure | How it was made | Weak point |
| --- | --- | --- | --- |
| Gartner, June 2025 | Over 40% of agentic projects cancelled by the end of 2027 | A **forecast** by analysts | No method shown, end date still ahead |
| MIT NANDA, July 2025 | "95% fail" | Interviews in 52 organisations, 153 leaders asked at conferences, public cases | See below |
| S&P Global, March 2025 | 42% dropped most of their AI initiatives | Survey, over 1,000 people | They judge themselves; all AI, not agents |

The 95% deserves a second look, because it's the one that people quote. In that report, 60% of the organisations looked at tools built for their business, 20% ran a pilot and 5% reached production. So the 95% includes everyone who **never tried**. Of those that ran a pilot, about one in four got there. For ready-made chat tools, the same report has 40% in use. It calls its own figures "directionally accurate", the groups are small, and there was no peer review.

What can you honestly take from this? Many projects stop, and nobody has counted well how many. Gartner's three reasons are worth remembering: rising cost, unclear value, weak control of risk. All three can be checked before the start. The same release also said that the models of mid-2025 weren't mature enough to reach complex business goals alone, so the models had a part in it too.

> [!NOTE]
> A pilot that ends on its written date, for its written reason, hasn't failed. It answered the question it was built for. The expensive kind is the pilot that never ends.

## How to decide

### Before the first line of code

Four questions, in this order. Each can end the project for the price of a meeting.

1. **What happens if we do nothing?** If the answer is "not much", stop here.
2. **What would we do without AI?** A better form, a rule, one more person, a report. This is the real competitor.
3. **What would a perfect agent be worth?** Never wrong, never slow. If even that doesn't pay, no model will rescue the idea.
4. **Which result ends it, and who says so?** A name, not a committee.

Question 3 is the cheapest filter of all. It takes ten minutes, and you need no model for it.

### Count value like an accountant

The slide for the claims agent says: "It takes 60% of the claims, so it saves 60% of the work." Look at the kinds of claims first.

```python
CLAIMS, HOUR = 1_200, 35                  # claims a month, euros per staff hour
KINDS = {"simple": (0.60, 10), "photos missing": (0.30, 25), "disputed": (0.10, 90)}
RUNNING = 216 + 3 * 700                   # model calls, and 3 engineer days a month

work = {kind: CLAIMS * share * minutes / 60 for kind, (share, minutes) in KINDS.items()}
total = sum(work.values())
print({kind: f"{h:.0f} h" for kind, h in work.items()}, f"= {total:.0f} h")
print(f"slide: 60% of {total:.0f} h = {0.60 * total * HOUR:,.0f} euros")

def month(right):                         # the agent takes the 720 simple claims
    taken = CLAIMS * 0.60
    saved = taken * 10 / 60
    glance = taken * 2 / 60               # a person looks at each result
    repair = taken * (1 - right) * 40 / 60       # 40 minutes to put one right
    return (saved - glance - repair) * HOUR - RUNNING

for right in (0.90, 0.94, 0.95, 1.00):
    print(f"{right:.0%} right: {month(right):7,.0f} euros a month")
```

```text
{'simple': '120 h', 'photos missing': '150 h', 'disputed': '180 h'} = 450 h
slide: 60% of 450 h = 9,450 euros
90% right:    -636 euros a month
94% right:      36 euros a month
95% right:     204 euros a month
100% right:   1,044 euros a month
```

Three things fall out of this small table:

- **60% of the cases are 27% of the work.** An agent takes the easy cases first, and the easy cases were never the expensive ones.
- **The needed quality isn't a matter of taste.** Below 94% right, this agent loses money. 80% would have sounded fine in a meeting.
- **The perfect agent earns about 12,500 euros a year**, and 22,600 if nobody looked at its results at all. The project cost 230,000. This was visible in March.

### Time that nobody gets back

At 95% the agent saves 72 hours a month. Nine people do this work, so that's eight hours each, or about 22 minutes a day. Nobody goes home earlier, and no invoice gets smaller. Sort saved time into three piles:

| Kind | Example | Count it as |
| --- | --- | --- |
| **Cash** | Overtime ends, an outside service is cancelled, a planned hire isn't made | Money |
| **Capacity** | Freed days go to named work, and that work gets done | The value of that work |
| **Air** | A few minutes here and there | A nicer day. Say so, don't price it |

A business case made of air won't survive the first budget round. Ask the head of the team one question: "If this works, what will you do differently in May?" No answer means air.

### The last ten percent

The first cases come fast. The remaining ones aren't the same work with more effort. They're other work: the customer who claims twice, the form in Polish, the antique without a price.

So look at the steps, not the level. 31, 38, 44 is seven points, then six, for two months of money each. At that pace the old goal of 80% is another year away, and steps usually get smaller. A better model doesn't bring in a missing photo.

Decide early that the tail belongs to people, and price it. What does it cost to *recognise* a case that the agent shouldn't touch? If you can recognise them, stop improving and hand them over. If you can't, the good 80% isn't safe either, because nobody knows which 80% it is.

### Write the stop card

One page, signed before the build by the person who pays. It holds three endings, not two:

```text
Question   Can the agent close simple claims without a person?
Baseline   10 min a claim, 3% come back (200 claims, measured by hand)
Pilot      two branches, 300 simple claims, ends 24 April
Go on      right in 94% or more, and not more than 3% come back
Shrink     below that, but reading the claim works: keep it as a workflow
Stop       nothing above reached, or 60,000 euros spent, or clerks
           override more than 1 result in 5
At once    one payment to the wrong customer
Decides    Ines Moreau, on 28 April. One extension, 4 weeks, once.
```

It limits quality, money, harm and **use**. The last one is easy to forget. An agent that people quietly work around is finished, whatever its test score says.

The baseline is measured **before** the agent exists. Afterwards everyone remembers the old way as slower than it was.

```mermaid
flowchart TD
  A["The date has come"] --> B{"Harm, or budget gone?"}
  B -->|no| C{"Quality reached?"}
  C -->|yes| D["Go on"]
  C -->|no| F{"Does a part work?"}
  F -->|yes| G["Shrink"]
  F -->|no| X["Stop"]
  B -->|yes| X
```

### A pilot that can fail

Many pilots are built so that they can't. The branch with the friendliest team, the cleanest cases, two engineers next to the screen. Then the result says nothing about the rest.

A useful pilot has **normal cases in the order they arrive**, a group without the agent for comparison, nobody from the project repairing results at night, and an end date. And it needs enough cases for a verdict. The interval below is the Wilson interval from the Metrics and Statistics for Evals topic: the range in which the true rate probably lies.

```python
def verdict(right, total, needed, z=1.96):
    p, zz = right / total, z * z
    middle = (p + zz / (2 * total)) / (1 + zz / total)
    half = z * (p * (1 - p) / total + zz / (4 * total**2)) ** 0.5 / (1 + zz / total)
    low, high = middle - half, middle + half
    word = "go on" if low >= needed else "stop" if high < needed else "can't tell"
    return f"{right} of {total}: {low:.0%} to {high:.0%}, {word}"

for right in (292, 285, 268):
    print(verdict(right, 300, needed=0.94))
```

```text
292 of 300: 95% to 99%, go on
285 of 300: 92% to 97%, can't tell
268 of 300: 85% to 92%, stop
```

To be sure of 94%, you have to measure about 97. "Can't tell" is an honest result, and it may be used once. Why so strict? Look at a team that checks every week and celebrates the first good one. Suppose the agent is really right in 90%, so it's too weak:

```python
import random
rng = random.Random(3)

def passes(quality, any_week):            # 12 weeks with 25 claims each
    weeks = [sum(rng.random() < quality for _ in range(25)) / 25 for _ in range(12)]
    return (max(weeks) if any_week else sum(weeks) / 12) >= 0.94

for name, any_week in (("all 300 claims, on the date", False),
                       ("the first good week counts", True)):
    lucky = sum(passes(0.90, any_week) for _ in range(20_000)) / 20_000
    print(f"{name}: {lucky:.0%} of the weak agents pass")
```

```text
all 300 claims, on the date: 1% of the weak agents pass
the first good week counts: 98% of the weak agents pass
```

Same agent, same claims. A moving date turns almost every weak agent into a success story, and nobody has to lie for it.

### Money already spent

230,000 euros are gone in every version of the future, so they can't be a reason for one of them. This is **sunk cost**: money that no decision brings back. Compare only what's ahead:

| From today | Still to pay | Brings per month |
| --- | --- | --- |
| Go on | 60,000 for three months | 1,044, if perfect |
| Shrink to reading and sorting | 8,000 | Less typing, no payment risk |
| No AI: the form demands photos | 5,000 | About 75 hours, 2,625 euros |

Look at the last line. "Photos missing" is 150 hours a month. If a better form halves that, it beats the perfect agent, and it can't pay the wrong customer. Its 75 hours must pass the same test, though: cash, capacity or air?

Ask the room: "If somebody offered us this project today, for the remaining price, would we buy it?"

## Stopping well

### Shrink before you switch off

Often one part works. Read the **traces**, the records of what each run did, and count the paths. If four orders of steps cover nine runs in ten, the agent has shown you a flowchart. Write it as code, keep the model for the step that reads free text, and give the rest to people. On the ladder of the Workflows or Agents topic, this is a step down.

### The switch-off list

- **People first.** Tell the users a date and the way back. Check that somebody still knows the old way and that its form still exists.
- **Runs in the middle.** Accept no new ones, let the open ones finish or hand each to a named person.
- **Rights and keys.** Switch off the agent's identity, its rights at each service, its schedules and webhooks. Tokens already given out work until they expire. A forgotten agent with rights is worse than a working one.
- **Data.** Delete prompts, traces and copies on a date. Keep what the law or an audit asks for, and write down where.
- **Contracts.** Licences and reserved capacity often renew by themselves.
- **One page of lessons.** The question, the numbers, the reason, the test set, and "open again if ...".

### Tell the sponsor

The sponsor may have announced this agent to the board. So they need three things from you: the fact early, words they can repeat, and something to decide. The Customer Case Round topic has the method for bad news. Here is the version for a stop:

```text
We should stop the claims agent on the 28th.
It's right in 89% of the claims it closes. We need 94 to break even.
Even a perfect one would bring about 12,500 euros a year.
What we learned is worth more: a third of the hours go into missing
photos. A new form fixes much of that. It costs 5,000 and could be
live in May. I'd move two people to it on Monday.
Do you agree, or do you see a value that we haven't counted?
```

The last line isn't politeness. Sometimes there is one, such as a law that asks for an answer within a day. Then you calculate again, in the open.

### Two public cases, read with care

**Commonwealth Bank of Australia, 2025.** In July the bank announced the end of 45 service jobs and pointed to a bot that had lowered the calls by 2,000 a week. The union said that calls were in fact rising. In August the bank took the cuts back, apologised and said that its assessment had missed relevant points. It kept investing in AI. The lesson is about the **value number**: ask the people who answer the calls before you use it.

**Klarna, 2025.** The company had said that its assistant did the work of 700 agents. In May its chief executive told Bloomberg that cost had weighed too much and that the result was lower quality. It began to hire people for service again. The assistant stayed, and he said later that month that its share of the work was growing. The lesson: never report the saving without the quality next to it.

Neither proves that "AI doesn't work", and the press reports don't say that either company switched its assistant off.

> [!SENIOR]
> Offer the stop rule yourself, at the start, when it costs you nothing. "If we aren't at 94% by the 24th, I'll be the one who suggests stopping." People give budget and freedom to the engineer who has already said when they'd give it back.

## Pitfalls and interview traps

> [!TRAP]
> **"95% of AI projects fail."** Quoting it without its count shows that you read headlines. Say who asked whom, what was counted as a failure, and that Gartner's 40% is a forecast.

> [!TRAP]
> **Percent of cases as percent of work.** "It handles 60%" sounds like 60% fewer hours. Ask for minutes per kind of case before you calculate anything.

> [!TRAP]
> **The goal that shrinks in small steps.** Each change has a good reason. Keep the first goal in every report, next to today's, so that the walk is visible.

> [!TRAP]
> **Switching off the screen and forgetting the rest.** The window is gone, but the identity, the nightly job and the copied data are still there. A stop is finished when the list is empty.

## Interview questions

### Q1. When do you stop an agent project?

When it reaches the result that we agreed would end it. So the real work is done before the start: one page with the question, the measured baseline, the pilot's size and end date, and who decides.

I write four kinds of limits. Quality, at the level where it earns more than it costs. Money and time spent. Use: if people override or avoid it, it's over. And harm: one event, such as a payment to the wrong person, stops it the same day.

There's a third ending besides go on and stop: shrink. Often one part works, for example reading the request, and it can live on as a fixed workflow.

Without that page, a project ends by exhaustion. There's always some progress, so there's always a reason for one more month.

### Q2. Why are so many agent projects cancelled?

Nobody has counted this well. The figure that people quote, over 40% by the end of 2027, is a Gartner forecast from June 2025. I find its reasons believable, though: rising cost, unclear value, weak control of risk.

From the engineering side I'd add how the work is shaped. A demo works after a week, because it shows the easy cases. The value is in the messy ones, and those need clean data, access to old systems and a person who owns the process. That part comes last, when the budget is half gone.

And many started with "we need an agent" and not with a problem. Then no result can prove them right or wrong, and they end in the first budget round.

### Q3. An executive says "95% of AI projects fail, so why should we start?" What do you answer?

I'd say the number is weaker than it sounds. It comes from a 2025 report with interviews in 52 organisations and 153 survey answers. Of all organisations, 5% had brought a tool built for their business into production. But only 20% had run a pilot at all. So among those that tried, it was about one in four, and the groups were small.

Then I'd take the worry seriously, because it's a fair one. "One in four" is still a bet, so let's make it a cheap bet. One question, one team, 300 cases, six weeks, and a written result that ends it.

So I don't defend AI. I offer a small loss if we're wrong.

### Q4. What do you settle before the first line of code of an agent?

Four things. First, what happens if we do nothing. If nobody can name a cost, I stop there.

Second, the best solution without AI: a rule, a better form, a search page. The agent has to beat that, not today's process.

Third, the value of a perfect agent. I take the cases it could handle, the minutes a person needs, and subtract checking and running costs. If a flawless one brings 12,000 a year, I don't need a pilot to say no.

Fourth, the stop card: baseline, needed quality, date, budget, the event that ends it at once, and one name who decides.

### Q5. What is wrong with this success report?

```text
Claims agent, results after 6 months
- 60% of the claims handled automatically
- 270 hours saved per month (60% of 450)
- Value: 113,000 euros a year
- Quality: users are satisfied. Next step: rollout to all branches
```

The second line assumes that every claim takes the same time. Agents get the short ones. If simple claims take 10 minutes and disputed ones 90, then 60% of the cases can be about a quarter of the hours.

Then the costs are missing: people who check the results, repairs of wrong ones, engineers, the model. "Saved" isn't defined either. Did overtime fall, or did nine people win 20 minutes a day? I'd ask the head of the department: "Would you lower next year's budget by 113,000?"

"Satisfied" is no quality figure. I want the share that was right, the share that came back, and how often clerks overrode it. And what was the goal six months ago? A report without the promise hides something, often without meaning to.

### Q6. How do you design a pilot that proves something?

I begin with the decision it serves: which result means go, and which means stop? If both answers lead to a rollout, it's a demo.

The cases arrive as in real life, unsorted, in a normal team and not in the most enthusiastic one. A similar group works without the agent, because volumes change with the season. The project team doesn't repair results by hand, or at least counts every repair.

Size matters. With 300 cases and 95% right, the true rate is somewhere between 92 and 97%. If I need 94, that's undecided, and I say so.

The end date is fixed, and I judge all cases on that date. If we checked each week and took the first good one, nearly every weak agent would pass by luck.

### Q7. We've spent 230,000 and the team says it needs two more months. How do you decide?

I leave the 230,000 out. It's gone whether we go on or not. I compare what's ahead: the remaining cost, the chance that it works, and what it brings if it does, against stopping, shrinking and the best option without AI.

Then I ask what exactly is missing. "Quality" isn't an answer. "Half of the wrong ones had no photo" is one, and it tells me that two more months of prompt work won't help.

I look at the curve as well. If each month brought less than the one before, two months won't bring the rest.

If there's a concrete gap and a cheap test for it, I'd give two weeks for that test, with the result written down in advance. Two months for hope, no.

And I'd ask the room: would we buy this project today for the remaining price?

### Q8. The team wants to wait, because the next model will solve it. What do you say?

They may be right, so I'd make it cheap to find out, without a team and a running system that wait. We keep the test cases, the runner and the stop card. When a new model comes out, one person runs the cases in a day. If it passes, we open the project again.

I'd also sort today's errors. A better model helps with misunderstandings and weak plans. It doesn't help when the photo is missing, the price list is from 2019 or nobody has the right to approve a payment. If most errors are of that kind, I can already say that the new model won't change the result.

In writing, it's one line in the final report: "Open again if a model passes 94% on these 300 cases."

### Q9. How do you turn a failing agent into something useful?

I read the traces and count the paths. Very often a few orders of steps cover most of the runs. Then the agent has shown me the process, and I can write it as ordinary code.

The model keeps the step where it's strong, for example reading a letter and returning typed fields. Code loads the data, checks the rules and prepares the case. A person decides. That's cheaper, faster and testable step by step.

I also take away the rights that the smaller version doesn't need. An agent that could pay becomes a tool that prepares a payment.

The sponsor can say "we changed the shape" without spin. But I calculate the small version from zero too. Shrinking mustn't become a way to avoid the stop.

### Q10. (Senior) The sponsor announced the agent to the board. How do you tell them that it should stop?

Soon, alone and before the next status report. They mustn't hear it in a meeting.

I start with the recommendation and the two numbers behind it: "We should stop on the 28th. We're at 89%, and we need 94 to break even. Even a perfect agent would bring 12,500 a year." Then what we found on the way, because that's what they can carry upstairs: a third of the hours are missing photos, and a form for 5,000 fixes much of it.

I say my part once. If there was no written limit at the start, that's partly mine.

I ask whether there's a value that I haven't counted, and I mean it. If they still want to go on, I ask for a number and a date for the next decision, in writing. It's their budget and their right. What I won't do is report green.

### Q11. (Senior) You take over eight agent projects and half the budget. Which ones do you stop?

I ask each team for one page within a week: which problem, today's baseline, value if it were perfect, what's measured now, monthly cost, which rights it has, who uses it.

Some stop themselves. No owner in the business, no baseline, or a perfect agent that wouldn't pay. I'd expect several of eight.

Then risk: anything that acts with broad rights and that nobody watches is paused now, whatever its value is.

For the rest I'd rather fund three properly than eight at half speed. I pick by proven use and by what is reusable, such as a connection to an old system that others need too.

I talk to every team myself, and people move to the remaining projects before anything is announced. If stopping a project hurts careers here, nobody will ever tell me again that one should stop.

### Q12. (Senior) An agent that 200 people use will be switched off. What's your plan?

First I check who depends on it, from the logs and not from a list. Sometimes another team has built a report on top of it.

People get a date, about four weeks ahead, the reason in two sentences and the way to do the work afterwards. I try that old way myself. Forms disappear, and the colleague who knew the process may have left.

Then no new tasks, and the open runs finish or go to a named person. On the day, I switch off the identity, its rights, schedules and webhooks. When the last token has expired, nothing can act any more, even if I've missed a server. Two weeks later I look in the target systems' logs: is there still a call under that name?

Data is deleted by a written date, except what an audit needs. At the end there's one page with the numbers, and the test set goes into a repository where the next team will find it.

## Problem solving

### Problem 1: The green pilot

A library network tests an agent that answers emails about lost books. After eight weeks the team reports: 420 emails, 388 answered right (92%), "clearly above our goal of 90%". The goal in the plan was "at least 90%, and fewer calls at the desk". In weeks 3 and 5 the agent was changed. Emails with attachments were left out, about one in four. Calls at the desk didn't change. The team asks for a rollout to all 30 libraries. What do you say?

#### Solution

**Not yet, and probably smaller.** Four holes, in order of weight:

1. **The second half of the goal was missed.** Fewer calls was the value, and the calls didn't change. A right answer that doesn't save a call or a visit may answer something nobody needed.
2. **A quarter of the cases is missing.** With attachments in, 420 emails would have been about 560. If the agent handles none of those, it's right in 388 of 560, or 69% of the real mail.
3. **92% is less sure than it sounds.** For 388 of 420, the interval is about 89 to 95%. "Clearly above 90" isn't true.
4. **It isn't one agent.** Weeks 1 to 8 mix three versions. Only the cases since week 5 say something about the current one.

**What I'd propose.** Ask 20 people who called at the desk whether they had written an email before. If most calls are about something else, such as opening times or fines, then this agent can't reach its goal, and we stop with a good reason.

If the calls do belong to these emails, one extension: four weeks, one version, all emails in the order they arrive, desk calls counted in two libraries with and two without the agent. The date and the needed fall in calls are written down today.

## Recap

- Write down before the start which result, on which date, ends the project, and who decides.
- Calculate the perfect agent first. If even that doesn't pay, you need no pilot.
- The competitor is the best cheap solution without AI, not today's process.
- 60% of the cases can be a quarter of the work. Count minutes per kind of case.
- Saved time is cash, capacity or air. Only the first two belong in a business case.
- Judge all cases on the fixed date. The first good week proves nothing.
- Money already spent doesn't count. Compare what's ahead: go on, shrink, stop, no AI.
- Quote studies with their method: Gartner's 40% is a forecast, and the 95% counts those who never tried.
- A good stop covers people, open runs, rights, data, contracts and one page of lessons.
- Tell the sponsor early, with two numbers, what was learned and a decision to make.
