---
title: Senior AI Engineering Questions
summary: "Judgement questions about AI work: what to build or buy, proving value, betting on models, handling a bad week, saying no, growing a team, and honest answers for someone new to the field."
level: senior
tags: [ai, leadership, strategy, risk, career]
checked: 2026-12-23
---

## Overview

One round in most senior interviews has no code. The interviewer describes a situation and wants to hear how you decide: "The board wants an AI agent by summer. What do you do?"

These questions are harder in AI than in other fields, for three reasons. The technology changes every few months. A demo looks finished long before the product is. And many people in the room have strong hopes or strong fears, and little experience.

So interviewers look for someone calm: a person who can say what is likely to work, how they would find out, what it costs and where it could hurt somebody. **That is judgement, and it doesn't come from knowing the newest model.**

If you come from mobile or backend lead work, much of this is your home ground. You have chosen vendors, stopped bad projects and handled incidents. What you need are AI examples and an honest sentence about what is new to you.

> [!NOTE]
> The answers are written in the first person so that you can say them aloud. The situations are invented. Replace them with your own true ones, and don't claim an example from this page as your experience.

## How judgement questions work

### The shape of a good answer

1. **The fact that decides it.** "It depends on whether a mistake can be noticed."
2. **My default.** What you would do in the normal case.
3. **Why.** In terms of users, money, risk or team.
4. **What would change my mind.** A condition, not a mood.
5. **How I would know.** The number or signal you would watch.

The fifth step is special to AI work. In a normal project you can often see that it works. Here you must measure it, and a senior person plans the measurement together with the decision.

### Four risks to put on the table

For almost any AI proposal, walk through these four:

| Risk | The question | Cheap way to find out |
| --- | --- | --- |
| Value | Does anybody need this? | Watch the work for a day |
| Quality | Can a model do it well enough? | 50 real cases, one weekend prototype |
| Cost | Does one task cost less than it brings? | Tokens, traffic and human time in a table |
| Harm | What happens on the worst day? | One written sentence per action |

Teams usually test the second and forget the first. A perfect summary that nobody reads has excellent quality and no value.

### From idea to decision

```mermaid
flowchart TD
  A["Idea"] --> B{"Real problem, with a number?"}
  B -->|no| X["Stop or ask better"]
  B -->|yes| C{"Would a rule or form do?"}
  C -->|yes| Y["Build that"]
  C -->|no| D["Test 50 real cases"]
  D --> E{"Good enough, and errors visible?"}
  E -->|no| Z["Narrow the task or stop"]
  E -->|yes| F["Small release with people in control"]
```

Only one of the four ends is an AI product. Saying this aloud in an interview is a good sign, not a bad one.

## Code examples

You may be asked "show me how you think about it". A small calculation often says more than an opinion.

### Is it worth it?

A clinic gets 3,000 messages a month. Staff need six minutes for each reply. A model writes a draft, and staff read, correct or replace it.

```python
from decimal import Decimal as D

MESSAGES = 3_000
MINUTES_TODAY = D(6)
HOUR = D(24)                     # cost of one staff hour
MODEL = D("0.01")                # model cost per draft
RUNNING = D(400)                 # hosting, monitoring, maintenance per month

def monthly_result(good_share: D) -> D:
    read = D("1.5")              # minutes to read a good draft and send it
    replace = read + MINUTES_TODAY   # read a bad draft, then write it anew
    minutes = good_share * read + (1 - good_share) * replace
    saved_hours = (MINUTES_TODAY - minutes) * MESSAGES / 60
    return saved_hours * HOUR - MODEL * MESSAGES - RUNNING

for share in (D("0.2"), D("0.3"), D("0.4"), D("0.6"), D("0.8")):
    print(f"{share:.0%} good drafts: {monthly_result(share):>8,.0f} per month")
```

```text
20% good drafts:     -790 per month
30% good drafts:      -70 per month
40% good drafts:      650 per month
60% good drafts:    2,090 per month
80% good drafts:    3,530 per month
```

Three lessons:

- **The model costs $30 a month here.** A cheaper model changes almost nothing. The share of good drafts changes everything.
- **There is a point below which the feature does harm.** At 20%, reading bad drafts costs more time than the good ones save. At 30%, staff save a little time, but the running costs eat it.
- **So the pilot has one question:** is the share clearly above 31%, where costs and savings meet? Fifty real messages give a first answer.

### A decision that expires

Decisions about models age faster than others. So the record needs a date and a reason to look again:

```text
Decision:  Draft replies with a hosted middle-size model. Staff approve all.
Date:      2026-12-21       Owner: Lena      Review: 2027-06, or see below
Why:       61 of 80 real messages got a draft that staff sent unchanged
           or with a small edit. Hosted, because nobody here can run GPUs.
Rejected:  Full automation (4 of 80 drafts gave wrong preparation advice).
           Fine-tuning (we have 80 examples, not 800).
Risks:     Provider retires the model. Staff stop reading carefully.
Watch:     Share sent unchanged. Weekly sample of 30. Cost per message.
Reopen if: Provider announces an end date, the share falls under 60%,
           or a new model passes the 80 cases at half the price.
```

"Reopen if" is the most useful part. Without it, every new model starts the discussion again.

### A release gate that people can read

Agree on the gate **before** the test, and keep "never" apart from "usually".

```python
RESULTS = {"correct": (92, 100), "never: invented price": (0, 100),
           "never: medical advice": (1, 40)}
MINIMUM = {"correct": 0.90}

def gate(results: dict[str, tuple[int, int]]) -> list[str]:
    problems = []
    for name, (count, total) in results.items():
        if name.startswith("never:") and count > 0:
            problems.append(f"{name}: {count} of {total}")
        elif name in MINIMUM and count / total < MINIMUM[name]:
            problems.append(f"{name}: only {count} of {total}")
    return problems

print(gate(RESULTS) or "release")  # -> ['never: medical advice: 1 of 40']
```

92% correct, and still no release. One case of medical advice blocks it, because the team decided so when nobody was in a hurry.

## Pitfalls and interview traps

> [!TRAP]
> **Answering with technology.** "I'd use a multi-agent system with..." before anybody has named the problem. Ask for the task, the volume and the cost of a mistake first.

> [!TRAP]
> **The enthusiast and the cynic.** "AI will replace that team" and "it's all hype" are the same mistake: an opinion without a case. Say what works, under which condition, and how you know.

> [!TRAP]
> **Percentages without a base.** "We reached 95%" leads to "of what, how many cases, who graded?". If you don't know, don't use the number.

> [!TRAP]
> **Presenting three months as three years.** Follow-up questions about evals or a failed release will show it. Be exact: "I've built two such systems for practice and none for thousands of users."

> [!TRAP]
> **Forgetting the people.** Staff who fear for their job will find the worst examples, or quietly not use the tool. A plan without them is not a senior plan.

## Interview questions

### Q1. The board wants "an AI agent by summer". What do you do?

I take the wish seriously and translate it. I ask which problem they had in mind, and I spend a day with the people whose work it touches. Then I come back with two or three concrete candidates, each with volume, time spent today and the cost of a mistake.

My default is to start with the one that is frequent, boring and easy to check, and to build it as a fixed workflow with a person who approves. I'd show it on real cases after a few weeks.

I would choose a real agent only if the steps can't be known in advance and the result can be checked. The board gets something true to report: "This part of the work now takes half the time", which is better than "we have an agent".

### Q2. Build or buy?

It depends on whether the feature is what customers come to us for, and how special our data and rules are.

Standard needs, such as meeting notes or a help-desk assistant over public pages, I'd buy. Many teams solve them already, and we'd only maintain a worse copy. I'd build where our process or our data makes the difference, on top of a hosted model. Building the model itself is almost never right.

Before buying I'd test the product on 50 of our own cases, and ask four things: where the data goes, how we export it, what it costs at ten times the volume, and how they measure quality.

I'd change my mind if the vendor can't show failures. Someone who claims there are none hasn't looked.

### Q3. How do you prove that an AI feature brings value?

I agree on one number with the business before we build: minutes per case, share of questions solved without a person, orders saved. And I measure it today, because without a baseline there is no proof later.

Then I use a comparison and not only a trend: half of the messages with drafts, half without, or one location first. I count the full cost, including the time people spend reading and correcting.

I also look for the damage next to the gain. If answers are twice as fast but customers write back more often, nothing was won.

If the effect is small after a fair try, I say so and suggest stopping. In my view, ending a weak feature early is one of the most valuable things a senior person can do.

### Q4. Models change every few months. How do you make technical decisions that last?

I separate what changes from what stays. Models, prices and SDK details will change, so I keep them behind a thin interface and in configuration. What lasts are our test cases, our data, our tools and our business rules. I invest there.

I don't bet on announcements. I design for what works today, and note which parts exist only because of a weakness of today's models. When a new model comes, I test whether we can delete those parts.

Decisions get an expiry date and a "reopen if" line. That protects the team from discussing the newest release every Monday.

So the architecture answers one question: if our provider disappeared, how many days would we need? I want "a few days, mostly testing", not "a quarter".

### Q5. How do you handle the risk of depending on one provider?

First I name the real risks: an outage, a model that is retired, a price change, a change of terms, a region that is no longer served. Each needs something different.

For an outage, I need a simpler mode of the feature and perhaps a second provider. For retirement, I need dates in the calendar and a test set. For price and terms, I need a contract that somebody has read and a rough idea of the alternative's cost.

What I don't do by default is run two providers in parallel. Prompts behave differently, so everything must be tested twice, for ever. My usual choice is one main provider, a thin adapter, and one tested fallback for the few features where an hour of downtime really hurts.

### Q6. The assistant told a customer something wrong and it is on social media. What now?

First I stop the harm: that topic goes to staff, or the feature is switched to a simpler mode with a flag. No long analysis before that.

Then I find the case. With the trace I can see the prompt, the documents that were found, and the model version. I search for other customers who got the same wrong answer, because one public case often means several silent ones. They get a correction from a person.

With the communications colleague we answer plainly: what was wrong, what is right, what we did. We don't say "the AI did it". It is our product.

Afterwards comes the review without blame. Why did no check catch it? The case goes into the test set, a "never" rule joins the release gate, and the review has an owner and a date.

> [!SENIOR]
> Point out the difference from a normal bug. You can't "fix" one sentence and be sure. You make this kind of failure rarer, catch it earlier, and show with numbers that it worked.

### Q7. When have you said no to an AI feature, or when would you?

I'd say no, or "not like this", in four cases: when a mistake hurts someone and nobody would notice it, when a rule or a form solves it, when we aren't allowed to use the data, and when nobody can say what a good result is.

An invented example: a school wants a model to grade essays automatically and send the marks home. I'd refuse the automatic part. A wrong mark matters to a child, and the family can't see how it came about. I'd offer something close: the tool marks passages that a teacher should look at, and the teacher decides.

A good "no" has three parts: the reason in their language, an alternative that keeps most of the value, and what would have to change for a "yes". Then it's a proposal and not a wall.

### Q8. What do you say to colleagues who fear that AI will take their jobs?

I don't promise what I can't decide. "Nobody will lose their job" isn't mine to say, and people remember it.

I say what I know: what this tool does, which part of the work it touches, and what stays with them. I ask them to help define what a good answer is, because they're the experts. That is not a trick. Without them the test set is wrong.

I also raise the question with management early, because staff will ask: what happens with the time that is saved? If there is no honest answer, I say that this will hurt the project.

In practice, the mood changes when people see their own corrections make the system better, and when the boring part of the job goes first.

### Q9. How do you bring AI skills into a team that has none?

I start with one small feature that the whole team ships, not with a course. Everybody reads 30 real outputs together in the first week. This hour teaches more about models than any slide.

Then I set a few standards early: one place for model calls, prompts in git, a test script for each feature, costs in the dashboard, and no client data in unapproved tools.

I spread the work. If one person becomes "the AI expert", we have a bottleneck. So people rotate: one writes the tool, another the evals, and we swap.

I don't need everybody to know transformers. I need everybody to ask "how do we know it's good?" in a review. For the rest, I'd bring in an outside specialist for a few days when we meet a real gap.

### Q10. How do you plan a roadmap when you can't be sure that something will work?

I plan questions first and features second. Each uncertain item starts with a time-boxed test: two weeks, 50 to 100 real cases, one clear number that decides if we go on. In the plan it says "find out if", not "deliver".

After the test there are three honest results: build it, build a smaller version, or stop. I tell stakeholders at the start that some items will stop, and that this is the plan working.

For items that passed, I give normal estimates, plus time for the part people forget: evals, monitoring, the handover to staff, and a review after a month.

I keep about a fifth of the time for upkeep: model changes, new failure cases, cost. An AI feature isn't finished at launch.

### Q11. Two engineers disagree: one wants a framework, the other plain code. How do you settle it?

I move the discussion from taste to our hardest case. Both get two days to build the same thing: for example, a process that waits for an approval overnight and continues after a restart.

Then we compare what matters: how many lines we must understand, what we see when it fails, how we test it, how we'd leave it again. Often the result is clear to both.

My own default is plain code for short flows, and a framework when we'd otherwise write state, resume and approvals ourselves. In both cases, prompts, tools, rules and test cases stay outside.

If it's still open after that, I decide, or the person who will be on call does. We write down why, and when we'd look again. The one who "lost" should be able to repeat the reasons.

### Q12. What are your ethical limits in this work?

I try to be concrete, because everybody is "for responsible AI". I want people to know when they talk to a machine. In the EU this has also been a legal duty since August 2026, with narrow exceptions. I don't build things that pretend to be a real person or that push people into a purchase with false pressure.

For decisions that change someone's life, such as a job, a loan or medical care, a person must decide, with the reasons visible and a way to object.

And I test for unequal results: does it work as well for a customer who writes in poor English?

If I'm asked to cross such a line, I explain the risk and offer another way. If that doesn't help, I don't build it. I'd rather say this in an interview than find out in the third month that we disagree.

### Q13. You led mobile teams. Why should we hire you for AI work?

I'd say what carries over, what is new and what it means for them. A sample to adapt, with only the parts that are true for you:

"Most AI features fail on the way from a demo to a product. That way is what I've done for years: unreliable networks, staged releases, users who do unexpected things, teams that must agree. I know how waiting, errors and undo should feel on a phone.

New for me is the behaviour of models: evals, retrieval, prompt injection. I've learned it by building, and I can show you a small project with its test cases and its failures. It isn't years of production, and I won't sell it as that.

You get someone who can take an AI feature from the database to the screen, and who will ask how good it is before customers do."

Then I stop. A long defence sounds like doubt.

### Q14. What don't you know yet, and what are you doing about it?

I choose real gaps, near the role but not in its centre, and I show how I close them. For example:

"I haven't run an AI feature with thousands of daily users, so I know the usual problems from reading and from small tests: cost spikes, slow drift in quality, abuse. I'd want to read your last three incidents in my first week.

I also haven't served an open model on our own machines. I understand the memory sums and why batching matters, but I'd need help for a production setup.

What I do: one project with real users, even if there are only ten, and a written review of what broke."

It works because it separates understanding from experience. I avoid a fake weakness such as "I test too much", and I don't list ten gaps. Two honest ones are enough.

### Q15. How would your first three months look?

First I'd want to see how good things are now. I'd read 50 real outputs of your AI feature with someone who knows the domain, and look at the last incidents, the monthly bill and how a prompt change reaches production.

In the first month I also fix something small, from code to release, to learn the path.

In the second month I'd make one thing measurable that isn't yet: a test set for the most important flow, with a report that non-engineers can read. This helps every later decision, whatever the roadmap says.

In the third month I'd use it: improve one real number, such as the share of cases handed to staff, and show before and after.

I wouldn't change the framework or the provider in week three. There are usually reasons, and I'd want to hear them first.

## Problem solving

### Problem 1: Four proposals, one team

You have two engineers for one quarter. Rank these four ideas from a travel company, and say what you would do with each.

1. A chatbot on the public website that answers everything about visas.
2. A tool that reads supplier invoices and fills the accounting form. Staff check it.
3. An agent that rebooks customers automatically when a flight is cancelled.
4. A button that turns a guide's notes into a first draft of a tour description.

#### Solution

**First: 2.** High volume, boring work, the result can be checked against totals and suppliers, and staff already look at it. A mistake is visible and cheap. Success is easy to count: minutes per invoice and fields corrected.

**Second, if time remains: 4.** Small, quick to build, a person always edits. The value is modest, and it's a good second project for learning. Check that people really use it.

**Not like this: 1.** Visa rules change, and a wrong answer can ruin a journey. Nobody would notice before the airport. Offer a smaller version: search over official pages with links, a clear date, and a handover to an agent of the company.

**Later: 3.** The value is real, but actions cost money and are hard to undo, on the worst day of the customer's trip. Start with suggestions to staff. After some months of data you know for which cases a customer could confirm a rebooking with one tap.

The order comes from two questions: can a mistake be noticed, and what does it cost? The size of the applause in the meeting is not one of them.

### Problem 2: The friendly pressure

It is Thursday. The launch of a school assistant is announced for Monday. The final eval shows 91% correct (the target was 90%), but in 2 of 30 sensitive cases it gave advice to a worried student without pointing to a person. The product owner says: "91 is over the target. We launch, right?" Write your answer.

#### Solution

"We passed one of our two gates. The 90% is fine. But we also said that a worried student always gets a person, and that failed twice in thirty tests. With real students that will happen, and it's the one failure I can't defend to a parent.

I see two ways to keep Monday:

- We launch without open conversation about personal topics. A check in front looks for them, shows the contact of the counsellor and informs the school. I can build it tomorrow and test it on 60 cases by Saturday.
- Or we launch on Monday for staff only, and for students a week later.

I recommend the first, if Saturday's test has zero misses. If it has one, we take the second. I'll send you the result on Saturday at noon, and the text for the announcement in both versions."

Why it works: it repeats an agreement and not an opinion, it offers a way to keep the date, it names the condition in advance, and it takes over the work that the decision causes. It also keeps a limit in mind: zero misses in 60 cases can still hide a rate of up to about 1 in 20, so monitoring and a person stay in the plan after launch.

## Recap

- Name the deciding fact, your default, the reason, what would change your mind, and how you would know.
- Check four risks: value, quality, cost, harm. Teams forget value most often.
- The share of good results usually matters far more than the price of the model.
- Agree on the release gate before the test, and keep "never" rules apart from averages.
- Give decisions about models a review date and a "reopen if" line.
- Protect what lasts: test cases, data, tools and rules. Keep models replaceable.
- In an incident: limit the harm, find the others who were affected, correct them, then review.
- A good "no" gives a reason, an alternative and a condition for "yes".
- About yourself: what carries over, what is new, what you can show. Never sell practice as production.
