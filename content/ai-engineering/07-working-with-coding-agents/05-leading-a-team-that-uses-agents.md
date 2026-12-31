---
title: Leading a Team That Uses Agents
summary: "For leads: who owns code that nobody typed, a review budget, what the studies really found, costs, team rules on one page, juniors, client contracts and a four week start."
level: senior
tags: [ai, leadership, code-review, metrics, coding-agents]
checked: 2026-12-27
---

## Overview

Friday, 17:40. A pull request opens: 1,900 changed lines, "New address form, plus some clean-up". The author has a good name in the team, and the checks are green. Two colleagues approve it within six minutes. On Wednesday the checkout crashes for customers without a house number.

In the meeting afterwards you ask why the form deletes empty fields. The author looks at the code and says: "I think the agent added that."

This sentence is the subject of the page. Nobody was lazy. Writing 1,900 lines used to take a week, and in that week at least one person understood them. Now it takes an afternoon, and perhaps nobody does.

**Writing became cheap. Reading didn't.** So a lead protects the reading: small changes, an owner for each line, honest numbers, and rules short enough to remember. Interviewers for lead roles ask about this directly: "Your team uses coding agents. What changed, and how do you know it's better?"

## How it works in a team

### The author owns every line

"The agent wrote it" explains how a line was typed. It doesn't say who is responsible. The person who opens the pull request is the author, and that means three things:

- They have read the whole diff before anybody else gets it.
- They can explain each part without asking the agent.
- If it breaks at night, it is their change.

This isn't about blame. It moves the first review to the place where it's cheapest: the person who knows what was asked for.

The habit is weaker than teams think. A study of public GitHub projects (January 2026) compared merged pull requests from agents and from people. In the agent group, 78% were merged by the same account that had opened them, against 58% in the human group. So a second pair of eyes is often missing. That is a warning from open projects, not a number about your team.

### What to read first

A reviewer has perhaps 30 good minutes. Spend them in this order:

1. **The description.** What should change, and what shouldn't? If you can't tell, send it back without reading the code.
2. **The tests.** Were old tests changed or removed? Would the new ones fail without the change?
3. **The borders.** Public functions, network models, database migrations, permissions, new packages.
4. **State and time.** What is saved, what can run twice, what happens without a network.
5. **The rest**, quickly. Names and style belong to tools.

Agent code needs this order more than human code does. It is tidy, has comments and follows the usual pattern, so your eyes slide over it. The signs that used to warn you, like clumsy names, are missing.

### A review budget

Count reading time like money. Six people with five hours each make 30 hours a week. If the changes need 38 hours, the queue grows, and then people do what people do: they approve faster.

So set limits **on the way in**:

- A normal pull request stays under about 300 changed lines, without generated files.
- Each person has at most two of their own changes waiting for review.
- Mechanical changes, like a rename, come alone and say so in the title.
- After 30 minutes of reading without a clear picture, the reviewer may return it with "please split". No further reason is needed.

The numbers are a start, so change them with your own data. DORA, the research programme at Google Cloud, reports that working in small batches makes the effect of AI on product results better, and warns that these tools tend to produce large changes.

### What the studies really found

You'll be asked "how much faster are we?". The honest state in December 2026 is that good studies disagree.

| Study | Result | Keep in mind |
| --- | --- | --- |
| Trials at Microsoft, Accenture and a third large company, 4,867 developers | 26% more finished tasks | Code completion, not agents. Wide error margin |
| METR, July 2025, 16 experienced open source developers, 246 tasks | 19% **slower** with AI | They believed they were 20% faster |
| METR, February 2026, 57 developers | Probably faster now | METR calls its own signal unreliable |
| DORA, September 2025, survey of nearly 5,000 people | More delivery, **less stability** | A link in a survey, not a cause |

Why do they differ? Different tools, people and tasks. The first group includes many less experienced developers, who gained more. The METR group knew its large projects for years. And the second METR study has a new problem: many developers no longer wanted to do tasks **without** AI, so the comparison became unfair.

Two lessons survive all four. **The feeling of being faster is a bad measure.** And faster writing can come with more failures, so measure both sides.

### Numbers for your own team

| Measure | Question it answers |
| --- | --- |
| Lead time, first commit to release | Do users get things earlier? |
| Change failure rate | How many releases need a fix or a rollback? |
| Time to first review, and size of changes | Is the reading keeping up? |
| Rework: changed again within three weeks | Did we build it right the first time? |

Write these down for four weeks **before** you start. Look at them per team, never per person. Add one question every second week: "Where did the agent cost you time?"

Don't use lines of code, the share of code that came from AI, or accepted suggestions. They go up when things get worse too. If you must show the management one number, take lead time, and put the failure rate beside it.

### Cost and limits per person

You pay for a seat with an allowance, for what is used, or for both. Check today's terms, because they change often.

Two dated examples from December 2026. Anthropic's documentation gives an average of about $13 per developer and active day for Claude Code in large companies, or $150 to $250 a month. GitHub's Copilot Business includes 1,900 credits ($19) per person and month in a shared pool, and a budget per person works as a hard stop.

What I'd set up for six people:

- A monthly limit for the team and an alert at half of it, not only at the end.
- A personal limit that nobody needs to be ashamed of raising, with one sentence as the reason.
- A look at the most expensive **task** each week. It is usually one endless session or several agents on the same problem.

Compare the cost with the repair of one bad release, not with zero. For most teams the bill for tokens is smaller than the bill for reading.

### Which work to hand over

Two questions decide it: how easily can you check the result, and what does a mistake cost?

| | Easy to check | Hard to check |
| --- | --- | --- |
| **Mistake is cheap** | Hand it over: renames, test data, small screens | A draft: prototype, first text |
| **Mistake is expensive** | Agent works, person tests: parsing, sync | A person leads: payments, login, migrations, data deletion |

The bottom right box isn't forbidden for agents. They may search, explain and list cases there. The design and the last word stay with a named person. The Long and Risky Tasks page of this section shows how to run such work.

### Juniors and learning

In January 2026, Anthropic published a trial with 52 mostly junior engineers who worked with a Python library that was new to them. The group with an AI assistant scored 50% in a test afterwards, the group without it 67%. It wasn't clearly faster either. The gap was largest in questions about debugging.

The same study has the way out. People who asked for explanations, or asked questions about the code they got, learned about as much as the others. Those groups were very small, so take it as a hint.

For a team that means:

- A junior writes the plan and one test before the agent starts.
- In review, the junior explains the change to a person. The question is "why this way?", not "does it work?".
- One bug a week is found without an assistant, together with a senior.

If you skip this, you save money on juniors now and have no seniors in five years.

### Contracts, privacy and licences

I'm not a lawyer, and neither is the vendor's website. These are the questions to bring to one:

1. **May this code leave the company?** For client work, read the contract. Many forbid passing source code to others without consent. Ask in writing, per client.
2. **Which plan do people use?** In December 2026, both Anthropic and GitHub say that data from business plans isn't used for training by default. Data from personal plans may be, depending on a setting. So "everyone uses their own account" is the worst option.
3. **What does the agent see?** Keys, customer data in test files, production logs. An excluded file isn't a lock: GitHub writes that its exclusion may miss indirect access by agents, and that it doesn't replace real permissions.
4. **Who owns the result, and is it a copy?** Rules differ by country. Turn on the filter for matches with public code where the tool has one, and review new packages with their licence.

### Four weeks, six people

| Week | What happens | You go on when |
| --- | --- | --- |
| 1 | Base numbers, contract check, two volunteers, one approved tool | Contracts are clear |
| 2 | One command builds and tests. The two do small, safe tasks and note each mistake | The agent can check itself |
| 3 | All six, one task a week each. The agreement below is written together | Review queue is stable |
| 4 | Compare the numbers, collect three failures, decide | You can say what you stop |

Include the biggest critic in the first two. They'll find the weak places, and their "it's fine for tests" convinces more people than your slides. The Behavioural Questions with STAR topic has a sample story about a sceptical team.

### When quality drops

You'll notice it late, because the output looks good. Early signs are longer review times, the same file repaired twice, and the sentence "I think the agent added that".

```mermaid
flowchart TD
  A["Failures or rework go up"] --> B["Limit open changes"]
  B --> C["Read the last 10 failures"]
  C --> D{"Same kind?"}
  D -->|yes| E["Add a check for it"]
  D -->|no| F["Smaller tasks, more reading"]
  E --> G["Look again in two weeks"]
  F --> G
```

Slow the intake first, because each fast change makes the queue worse. Then look at causes. Banning the tool is the last step: people would use it secretly, on private accounts, and you'd lose the contract question as well.

## Code examples

### When does the gain disappear?

The hours saved in writing are visible. Extra review and extra repairs are paid later, often by someone else. This small calculation puts them in one line. **All numbers are invented**: replace them with yours.

```python
def net_hours(saved, extra_review, extra_failures, repair):
    """Hours won or lost per change, compared with writing by hand."""
    return saved - extra_review - extra_failures * repair

cases = {
    "small change, tests": (1.5, 0.3, 0.01, 10),
    "small change, no tests": (1.5, 0.5, 0.08, 10),
    "big change, tests": (4.0, 2.0, 0.08, 16),
    "big change, no tests": (4.0, 2.5, 0.20, 16),
}
for name, numbers in cases.items():
    print(f"{name:23} {net_hours(*numbers):+.1f} h")
# -> small change, tests     +1.1 h
# -> small change, no tests  +0.2 h
# -> big change, tests       +0.7 h
# -> big change, no tests    -1.7 h
```

The big change without tests saved the most typing and lost the most time. One more failure in five changes was enough. The break-even point is a useful number for a talk with the management:

```python
def break_even(saved, extra_review, repair):
    """Extra failure rate at which the gain is zero."""
    return (saved - extra_review) / repair

print(f"{break_even(4.0, 2.5, 16):.0%}")   # -> 9%
```

If big changes cause nine more failures per hundred, the whole gain is gone.

### What happens to the review queue

```python
CAPACITY = 6 * 5      # six people, five hours of review a week each

def queue_after(weeks, changes, review_hours):
    waiting = 0.0
    for _ in range(weeks):
        waiting = max(0.0, waiting + changes * review_hours - CAPACITY)
    return waiting

plans = [("before", 30, 0.8), ("with agents", 48, 0.8),
         ("easier to read", 48, 0.5)]
for name, changes, hours in plans:
    print(f"{name:14} {changes * hours:4.1f} h to read a week, "
          f"{queue_after(4, changes, hours):4.1f} h waiting after 4 weeks")
# -> before         24.0 h to read a week,  0.0 h waiting after 4 weeks
# -> with agents    38.4 h to read a week, 33.6 h waiting after 4 weeks
# -> easier to read 24.0 h to read a week,  0.0 h waiting after 4 weeks
```

In the second line, more than a week of reading waits after one month. The third line has the same number of changes, but each one takes 30 minutes instead of 48, because it is smaller and its tests already prove the simple things. That is the lead's real lever.

### A team agreement on one page

```text
WORKING WITH CODING AGENTS                    Team Checkout, version 3

1. You open it, you own it. You have read every line and can
   explain it without the agent.
2. Under 300 changed lines. Mechanical changes come alone.
3. The description says what you asked for, what you checked by
   hand, and where you are unsure.
4. Never weaken or delete a test to get a green build. If a test is
   wrong, that is its own pull request.
5. Payments, login, migrations and deletion of data: a person writes
   the plan first, and two people review.
6. Approved tools with the company account only. No client code in
   private accounts. No keys, no customer data in prompts.
7. A new package needs a reason and a licence check.
8. The agent made the same mistake twice? Add a check or a rule.
9. Stuck for 30 minutes with an agent? Stop, and ask a person.
10. We look at failures and review times every two weeks, as a team.
    Nobody is measured by lines or by tokens.

Owner: Ada    Next review: 1 March    Changes: by pull request
```

Ten rules, and each one came from something that went wrong. If you add an eleventh, delete one.

## Pitfalls and interview traps

> [!TRAP]
> **"We are 40% faster."** Compared with what, measured how? Developers in the METR study felt faster while they were slower. Bring lead time and failure rate, or say that you don't know yet.

> [!TRAP]
> **Letting the agent's reviewer replace the person.** A second model finds real mistakes, and it is a good first filter. It doesn't know what the product manager said yesterday, and it can't be responsible. The Design a Code Review Assistant topic shows how to build such a reviewer well.

> [!TRAP]
> **A target for usage.** "80% of code by AI until June" gives you exactly that, in large and useless changes. Set targets for results.

> [!TRAP]
> **Labelling agent code and then trusting the label.** A label can help you to compare failures later. It must not become "less careful here" or "extra strict with this colleague". The same review rules hold for all code.

> [!SENIOR]
> Say what you stopped. "We tried agents for migrations, had two bad ones, and took that work back" is a stronger answer than any success number. It shows that you measure and decide.

## Interview questions

### Q1. Your team uses coding agents. What changed in how you lead?

The bottleneck moved. Before, we waited for code. Now we wait for somebody who has understood it. So I spend less time on splitting typing work and more on protecting the reading.

In practice that's four things. The author owns every line, whoever typed it. Changes stay small enough to be read in half an hour. Work with high risk has a written plan before any code. And I look at review time and failures every two weeks.

I also talk more with juniors, because they can now deliver code that they don't understand, and nobody notices until something breaks.

What didn't change is the goal. Users don't care who typed it. They notice if it arrives earlier and if it works.

### Q2. A pull request has 2,000 lines, and the author says "the agent wrote it". What do you do?

I send it back, in a friendly way and without reading all of it. A fast approval would be a lie, and four hours of my reading would teach the wrong lesson.

I ask the author to do two things: read it completely, and split it by purpose, for example the data model, the screen and the clean-up. Agents are good at splitting, so this costs an hour and not a week.

Then I talk to the author alone. "The agent wrote it" often means pressure or insecurity. Maybe the task was too big from the start, and that was my mistake.

If it happens twice, the problem isn't the person. Then I put the size limit into the pipeline as a warning, so that a machine says it before I do.

### Q3. How do you measure whether coding agents help your team?

With a baseline and with two sides. For four weeks before the start, I note lead time, change failure rate, time to first review and rework. Afterwards I compare the same numbers for the same kind of work.

Speed alone isn't enough. If lead time drops by a day and failures double, we moved the work to the support team.

I don't count lines, tokens or accepted suggestions. They measure activity. I also don't trust the feeling, including mine: in METR's 2025 study, experienced developers were 19% slower and believed that they were 20% faster.

With six people, the numbers are noisy. So I say "it looks like" after a month and "I'm fairly sure" after a quarter. And I read the ten worst cases, because they tell me more than the average.

### Q4. What do published studies say about the productivity of AI coding tools?

They disagree, and I'd say that first.

Trials at Microsoft, Accenture and a third company, with nearly 5,000 developers, found about 26% more finished tasks with code completion. Less experienced people gained more. METR ran a trial in 2025 with 16 experienced open source developers in projects that they knew well, and they were 19% slower. In February 2026, METR wrote that developers are probably faster now, but called its own new data unreliable, because many people refused to work without AI.

DORA's survey from 2025 shows more delivery together with less stability.

So the effect depends on the person, the code and the tool. My conclusion for a team is simple: don't copy a percentage from a slide. Measure your own work, on both sides.

### Q5. What do you read first in a pull request that an agent wrote?

The description, then the tests, then the code.

If the description doesn't tell me what should change, I stop there. In the tests, I look for changes in old ones. A weaker assertion or a skipped test is the shortest way to green, and an agent may take it.

Then the borders: public functions, network models, migrations, permissions, new packages. Mistakes there are expensive and hard to take back. After that, state and time: what is saved, what can run twice, what happens offline.

Style comes last or never, because the formatter does it.

I read agent code more slowly than it invites me to. It looks clean and confident, also where it's wrong. With human code, a messy place warns me. Here that warning is missing.

### Q6. How do juniors still learn when an agent can do their tasks?

Only if I plan it. Left alone, the fastest way through a ticket is to delegate it completely, and then nothing stays.

There is some evidence. In a trial that Anthropic published in January 2026, mostly junior engineers who used an assistant for a new library scored 50% in a test, the others 67%. The people who asked for explanations did better than those who only delegated.

So with juniors I change the order. They write the plan and one test, then the agent may work. In the review, they explain the change to me, and I ask "what else did you consider?". Once a week we find one bug together without an assistant.

It costs me about two hours a week. I tell the management openly that this is the price of having seniors later.

### Q7. What is wrong with this announcement?

```text
"From Monday, everyone uses the coding agent of their choice.
Goal: 70% AI-written code by the end of the quarter. We will publish
the number per developer each week. Reviews may be shortened,
because the tools test their own code."
```

Each sentence creates a problem. "Of their choice" puts client code into private accounts with unknown terms. That can break contracts on the first day.

The goal rewards volume. People will let the agent write what nobody needs, and small, careful changes look bad. A public number per person makes it worse: from then on they work for the list.

Shorter reviews remove the only place where a person understands the code. A test from the same tool can contain the same misunderstanding.

I'd write: one approved tool, volunteers first, a size limit, the same review rules as before, and a decision in four weeks based on lead time and failures.

### Q8. A client asks: "Do you use AI on our code?" How do you handle it?

I answer truthfully and precisely. Best is that they never have to ask, because I raised it before the start.

First I check what the contract says about third parties and source code. If it isn't clear, we don't use the tool on this project until we have their consent in writing.

Then I explain in plain words: which tool, under which business terms, what is sent, how long it is kept, whether it's used for training, and what we never send, such as customer data and keys. And I say who is responsible for the result: we are, as before.

Some clients say no. Then this project works without it, with a separate setup, so that nobody forgets. I'd rather lose some speed than explain a leak.

### Q9. After two months with agents, bugs in production have doubled. What do you do?

First I slow the intake: fewer open changes at a time, and no large ones. That is quick, and it can be undone.

Then I read the last ten failures with the team, without names. I sort them: wrong understanding of the task, missed in review, no test, or not related to agents at all. The last group is important. Maybe we simply released twice as often, so I look at the failure **rate** and not only at the count.

If most have one kind, I add a check for it. If they're all different, the changes were too large or the reading too fast.

I tell the management early: "We went too fast, here is the limit, here is the date when I'll report." I wouldn't ban the tool. I'd take back the kinds of work where it failed.

### Q10. Your manager wants to cut the team from six to four, because the agents write the code. What do you say?

I'd separate the wish from the reason. If the company must save money, I help with an honest plan of what we'd stop doing. If the reason is "agents write the code", I show where our hours go.

Writing was never the whole job. We talk to product and design, read, test on devices, release and repair. The agent made one part faster. With four people we'd have less review capacity while more code arrives, so the queue would grow.

I bring our own numbers and one offer: "Give us two quarters with six people. I'll show what more we delivered at the same failure rate." DORA's report on returns from 2026 gives similar advice: use the free capacity again and don't cut heads.

And I'd tell them the risk in one sentence: with four, each part of the app has one person who understands it.

### Q11. A senior in your team refuses to use coding agents. How do you deal with it?

I ask why, and I listen for the reason. "I don't trust the result" is a quality question, and this person may be right about our weak tests. "I like writing code" is about the meaning of the work. "Will this replace me?" is fear. Each needs a different talk.

I don't force the tool. I judge the result: does the work arrive in good time, and is it good? If yes, there's no problem to solve.

But some things aren't optional. They review agent code from others, so they need to know its typical mistakes. And I'd ask them to write the hard checks, because careful people are best at that.

Often this changes the mood. A critic who defines what "good enough" means has more influence than a fan.

## Problem solving

### Problem 1: The proud slide

A colleague wants to show this to the management after six weeks with agents, in a mobile team of six. What do you ask, and how would you change the slide?

```text
Before        Now
Pull requests per week       30            51
Average size (lines)         140           420
Time to first review         5 h           19 h
Releases with a hotfix       1 of 8        3 of 9
Developers say               -             "about 40% faster"
```

#### Solution

The slide says "70% more pull requests". The table says something else. Changed lines per week went from about 4,200 to about 21,400, five times as much, for the same six readers. The first review now takes most of a day and a night. And a hotfix follows one release in three, not one in eight.

My questions:

1. Did users get anything earlier? Lead time to release is missing. Nine releases instead of eight suggests "hardly".
2. What are the new lines? Generated files, tests, or copies of existing code?
3. Were the three hotfixes in large changes? Three cases are few, so I'd read them and not calculate with them.
4. How was "40% faster" asked? A feeling isn't a measurement.

The honest slide has one message: **"We write much more, and we deliver about the same. The reading is the bottleneck."** Below it stand three decisions: a limit of 300 lines, at most two open changes per person, and a check for the most common kind of hotfix. Then a date, four weeks later, with the same table.

This slide is less impressive, and it is the one that gets you trusted with the next decision.

## Recap

- Writing became cheap, reading didn't. A lead protects the reading.
- Whoever opens the pull request owns every line and can explain it.
- Read the description, the tests, the borders, then state and time. Style is for tools.
- Studies disagree: from 26% more tasks to 19% slower. The feeling of speed isn't proof.
- Measure lead time and failure rate together, with a baseline, per team and never per person.
- Hand over work that is easy to check. People lead where a mistake is expensive.
- Juniors plan and explain, or they don't learn.
- Business accounts, client consent and real permissions come before the first prompt.
- When quality drops, slow the intake first, then read the failures.
