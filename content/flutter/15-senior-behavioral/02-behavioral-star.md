---
title: Behavioral Interviews and the STAR Method
summary: The STAR(R) method, 24 behavioral questions by theme with what each one assesses, a strong outline and a red-flag answer, a plan for eight core stories, and questions to ask the interviewer.
level: senior
tags: [behavioral, star, leadership, communication, senior]
checked: 2026-12-23
---

## Overview

Behavioral rounds ask about what you have done, not what you would do: "Tell me about a time you disagreed with a product decision." The assumption is that past behaviour predicts future behaviour. At senior and lead level this round often decides the level of the offer, because it is where interviewers see scope, judgement and how you treat people.

Most strong engineers underperform here for one reason: they improvise. They pick a story on the spot, spend two minutes on context, say "we" throughout, and forget the result. The fix is preparation: a small set of well-built stories that you can adapt to almost any question.

This page covers the STAR(R) structure, a bank of 24 questions grouped by theme, a template for preparing eight core stories, and the questions you should ask back.

## How it works under the hood

### The STAR(R) method

**STAR** stands for Situation, Task, Action, Result. Senior candidates add a second R for **Reflection**: what you learned and what you do differently now. That last part is what separates a senior answer from a mid-level one.

| Part | What it contains | Share of the answer |
| --- | --- | --- |
| Situation | Where, when, the team, the stakes. Two or three sentences | 10 percent |
| Task | Your specific responsibility or the problem you owned | 10 percent |
| Action | What you did, step by step, and why. Use "I" | 50 to 60 percent |
| Result | The outcome, with numbers where possible | 15 percent |
| Reflection | What you learned, what you changed afterwards | 10 percent |

```mermaid
flowchart LR
  S["Situation: brief"] --> T["Task: what you owned"]
  T --> A["Action: what you did and why"]
  A --> R["Result: measurable outcome"]
  R --> R2["Reflection: what you changed"]
```

A good answer lasts two to three minutes. Then stop and let the interviewer dig. Follow-up questions are a good sign: they are looking for evidence to support a strong rating.

### What interviewers score

Companies use different names, but most rubrics look for the same signals:

| Signal | Evidence they want |
| --- | --- |
| Ownership | You took responsibility beyond your assigned task and followed through |
| Judgement | You weighed options and made a reasonable call with incomplete information |
| Collaboration | You worked through others, handled disagreement respectfully |
| Influence | You changed decisions or behaviour without formal authority |
| Growth | You learned from mistakes and feedback, and grew other people |
| Impact | The result mattered and was measured |
| Scope | The size of the problem fits the level you are interviewing for |

> [!SENIOR]
> For lead and staff roles, choose stories where the impact went beyond your own code: a decision adopted by several teams, a process that outlived your involvement, people you grew into new roles. A brilliant solo fix is a senior story, not a staff story.

## Code examples

There is no code in this round, but there is an artifact worth building: a story bank. Prepare eight core stories with this template. Each one should be adaptable to several themes.

### The eight core stories

| No. | Story type | Themes it covers | Example for a Flutter lead |
| --- | --- | --- | --- |
| 1 | Your biggest technical achievement | Impact, ownership, judgement | Designing the Add-to-App architecture for a large native app |
| 2 | A failure or mistake you owned | Failure, growth, ownership | A release that caused a crash spike and what you changed |
| 3 | A disagreement with a peer or manager | Conflict, influence | Disagreeing on state management or a rewrite proposal |
| 4 | A conflict with another function | Conflict, collaboration | Product scope vs quality, or backend API contract changes |
| 5 | Leading through ambiguity | Ambiguity, judgement | Starting a project with unclear requirements or ownership |
| 6 | Delivering under a tight deadline | Deadlines, prioritisation | Cutting scope to hit a launch date without cutting quality |
| 7 | Growing someone else | Leadership, mentoring | Helping an engineer reach promotion or recover from struggling |
| 8 | Influencing without authority | Influence, scope | Getting several teams to adopt a standard or tool |

### The template for each story

| Field | Your notes |
| --- | --- |
| One-line headline | "Cut checkout crashes by 80 percent by redesigning error handling" |
| Situation | Team, product, stakes, timeframe |
| Task | What you owned, and why it was hard |
| Actions | Three to five concrete steps, each with the reason |
| Result | Numbers: crash rate, time saved, revenue, adoption, people promoted |
| Reflection | What you would do differently, what you changed afterwards |
| Themes | Which questions this story can answer |
| Likely follow-ups | "What would you do differently?", "How did the other person react?" |

> [!TIP]
> Write each story as bullet notes, not a script, and practise telling it out loud in two minutes. A memorised script sounds rehearsed and breaks when the interviewer asks a follow-up.

## Pitfalls and interview traps

> [!TRAP]
> **"We" all the way through.** The interviewer cannot hire your team. Use "we" for context and "I" for actions. If a decision was made jointly, say what your part in it was.

> [!TRAP]
> **A failure story that is secretly a success.** "My weakness is that I work too hard" or a "failure" with no real cost tells the interviewer you lack self-awareness. Pick a real mistake with a real cost, own it plainly, and spend most of the time on what you changed.

> [!TRAP]
> **Hypothetical answers.** "I would talk to them and find a compromise" answers a different question. Behavioral questions want a specific past event. If you truly have no example, say so and then give the closest real one.

> [!TRAP]
> **Badmouthing.** Describing a colleague, manager or former employer as incompetent makes you look like the problem. Describe the situation and the other person's perspective fairly, even if they were wrong.

> [!WARNING]
> Keep confidential details out. Do not name clients, internal revenue figures or unreleased products unless they are public. Use relative numbers, such as "a 30 percent drop", and generic descriptions, such as "a large payments client".

## Interview questions

Each question below lists what the interviewer is assessing, an outline of a strong answer, and a red-flag answer to avoid. The outlines are structures, not facts; fill them with your own stories.

## Conflict

### Q1. Tell me about a time you disagreed with a teammate on a technical decision.

**What they assess:** whether you can disagree productively, separate ideas from people, and commit once a decision is made.

**Strong answer outline:**

- Situation: a real decision with stakes, for example adopting a new state management approach or a navigation rewrite.
- Your view and theirs, stated fairly, including what was right about theirs.
- Actions: you proposed objective criteria, built a small spike or gathered data, and involved a third view if stuck.
- Result: a decision, possibly not yours, that the team committed to, and the outcome.
- Reflection: what you learned about making disagreements faster.

**Red flag:** "I was right, and eventually they realised it." Or a story where you escalated to a manager immediately.

### Q2. Tell me about a conflict with a product manager or designer.

**What they assess:** collaboration across functions, translating technical constraints into business terms, and finding options instead of saying no.

**Strong answer outline:**

- Situation: a feature request that conflicted with quality, timeline or platform constraints.
- Actions: you understood the goal behind the request, quantified the cost, and offered alternatives such as a smaller first version or a phased rollout.
- Result: a shipped outcome that met the user goal, with numbers.
- Reflection: you now involve design and product earlier, for example in technical discovery.

**Red flag:** "Product kept changing requirements, so I refused until they wrote a proper spec."

### Q3. Tell me about a time you had to work with someone difficult.

**What they assess:** empathy, professionalism, and whether you try to understand the other person before judging.

**Strong answer outline:**

- Situation: describe the behaviour, not the person's character.
- Actions: a private one-to-one conversation, asking about their constraints and pressures, agreeing on specific working norms, and following up.
- Result: the working relationship and the work improved, or you found a structural fix such as clearer ownership.
- Reflection: often the "difficult" behaviour came from unclear goals or incentives.

**Red flag:** a story where the other person is simply bad and you did nothing but endure or complain.

## Failure

### Q4. Tell me about a time you failed.

**What they assess:** self-awareness, ownership, and learning that changed your behaviour.

**Strong answer outline:**

- Situation: a real failure with real cost, such as a release that caused a crash spike, a missed deadline, or a design that did not scale.
- Your part in it, stated plainly without excuses.
- Actions: how you mitigated, communicated and fixed it.
- Result: the recovery, with numbers.
- Reflection: the specific practice you changed, such as staged rollouts with automatic gates, or a design review step.

**Red flag:** blaming others, choosing a trivial failure, or no lasting change.

### Q5. Tell me about a production incident you were involved in.

**What they assess:** calm under pressure, prioritising mitigation, communication, and follow-through after the incident.

**Strong answer outline:**

- Situation: impact on users, in numbers.
- Actions: mitigate first (halt the rollout, flip a flag, server-side fix), communicate status to stakeholders on a regular cadence, then diagnose root cause.
- Result: time to mitigate, time to fix, users affected.
- Reflection: the blameless postmortem's action items and how you made sure they were done.

**Red flag:** a hero narrative with no prevention, or one that blames the engineer who wrote the bug.

### Q6. Tell me about a decision you made that turned out to be wrong.

**What they assess:** judgement under uncertainty, and whether you can tell a bad decision from a bad outcome.

**Strong answer outline:**

- Situation: the information you had at the time.
- Your reasoning then, honestly.
- How you noticed it was wrong, and how quickly you reversed or corrected it.
- Result: the cost, and the recovery.
- Reflection: what signal you would now look for earlier, or what reversible step you would take first.

**Red flag:** defending the decision, or being unable to name what you would do differently.

## Ownership

### Q7. Tell me about a time you went beyond your role.

**What they assess:** ownership of outcomes, not just tasks.

**Strong answer outline:**

- Situation: a problem nobody owned, such as flaky CI, a slow build, poor crash reporting or a missing on-call process.
- Actions: you noticed it, quantified the cost, got agreement, and fixed it or organised the fix.
- Result: the measurable improvement and who benefited.
- Reflection: how you made the ownership permanent rather than personal.

**Red flag:** doing other people's work without telling them, or working around a process instead of fixing it.

### Q8. Tell me about something you are most proud of.

**What they assess:** what you value, and the scope of your impact.

**Strong answer outline:**

- Pick your biggest technical or leadership achievement, with stakes.
- Explain the hardest part and the key decision you made.
- Give the result with numbers and why it mattered to users or the business.
- Mention the people involved and how you enabled them.

**Red flag:** an achievement with no measurable impact, or one where your role is unclear.

### Q9. Tell me about a time you noticed a risk others missed.

**What they assess:** foresight and the ability to raise concerns effectively.

**Strong answer outline:**

- Situation: a plan with a hidden risk, such as a third-party SDK that blocked a platform upgrade, a store policy change, or an API that would not scale.
- Actions: you validated the risk with evidence, raised it with a proposed mitigation, and took ownership of the mitigation.
- Result: the incident or delay that was avoided, ideally with an estimate of cost saved.

**Red flag:** "I told them, they ignored me, and it went wrong as I predicted." Raising a risk is not enough; you need to get it addressed.

## Influence without authority

### Q10. Tell me about a time you convinced a team to adopt your idea without being their manager.

**What they assess:** influence through evidence, empathy and making adoption easy.

**Strong answer outline:**

- Situation: a standard, tool or practice you believed in, such as a shared design system, contract tests, or a lint configuration.
- Actions: you found the pain the other team felt, built a small proof of value, made adoption cheap (templates, migration scripts, documentation), and found an early adopter.
- Result: adoption numbers and impact.
- Reflection: what made people say yes.

**Red flag:** getting a manager to mandate it, or "they eventually saw I was right".

### Q11. Tell me about a time you changed your manager's mind.

**What they assess:** managing up, respectful challenge, and using data.

**Strong answer outline:**

- Situation: a direction you disagreed with and why it mattered.
- Actions: you prepared data or a prototype, chose the right moment and forum, framed it in your manager's goals, and offered an alternative.
- Result: the changed decision and its outcome, or how you committed if it did not change.

**Red flag:** going around your manager, or complying silently and complaining later.

### Q12. How have you improved engineering practices across teams?

**What they assess:** staff-level scope and systems thinking.

**Strong answer outline:**

- Situation: an inconsistency causing measurable cost across teams, such as different architectures in each feature module or no release process.
- Actions: a written proposal, a working group with representatives from each team, a pilot, then tooling that made the new way the default.
- Result: adoption across teams and the improvement in a shared metric.

**Red flag:** a practice that only you followed, or one that depended on you policing it.

## Ambiguity

### Q13. Tell me about a project where the requirements were unclear.

**What they assess:** structuring ambiguity, making progress without perfect information, and reducing risk early.

**Strong answer outline:**

- Situation: a vague goal, such as "make the app work offline" or "improve performance".
- Actions: you clarified the user outcome and success metric, listed assumptions, built the riskiest part first as a spike, and checked in early with a prototype.
- Result: what shipped and how it measured against the goal.
- Reflection: how you now frame ambiguous projects.

**Red flag:** waiting for a full specification, or building the whole thing before checking with anyone.

### Q14. Tell me about a time you had to make a decision without enough data.

**What they assess:** judgement, risk management and reversibility.

**Strong answer outline:**

- Situation: the decision and why waiting was costly.
- Actions: you identified what was reversible, made the decision in a way that could be undone (a flag, an abstraction, a time-boxed trial), and set a checkpoint.
- Result: the outcome and what the checkpoint showed.

**Red flag:** analysis paralysis, or a reckless one-way decision presented as decisiveness.

## Deadlines and prioritisation

### Q15. Tell me about a time you had to deliver under a very tight deadline.

**What they assess:** prioritisation, scope negotiation, and protecting quality where it matters.

**Strong answer outline:**

- Situation: a fixed date with real stakes, such as a launch, an event or a regulatory change.
- Actions: you broke down the work, identified the critical path, negotiated scope with product (what must ship, what can follow), and protected testing on critical flows.
- Result: shipped on time with the trade-offs you chose, and the follow-up release.
- Reflection: what you did afterwards to avoid the crunch next time.

**Red flag:** "We all worked weekends and skipped tests," presented as a success.

### Q16. Tell me about a time you missed a deadline.

**What they assess:** honesty, early communication, and learning.

**Strong answer outline:**

- Situation: the commitment and why it slipped.
- Actions: when you saw the risk, how early you raised it, and the options you offered.
- Result: the new date and how stakeholders reacted.
- Reflection: the estimation or planning change you made.

**Red flag:** telling stakeholders at the deadline, or blaming the slip entirely on others.

### Q17. How do you prioritise when everything is urgent?

**What they assess:** a clear framework and the ability to say no.

**Strong answer outline:**

- Use a real example with competing requests.
- Explain your criteria: user impact, revenue or risk, cost of delay, effort, dependencies.
- Describe how you made the trade-offs visible to stakeholders and who made the final call.
- Give the result and what you deliberately did not do.

**Red flag:** trying to do everything, or prioritising by who shouts loudest.

## Feedback

### Q18. Tell me about the most useful critical feedback you have received.

**What they assess:** openness to feedback and evidence of change.

**Strong answer outline:**

- The feedback, stated honestly, for example "you jump to solutions in design discussions".
- Your initial reaction, briefly.
- What you did to change, specifically.
- Evidence the change stuck, such as later feedback or outcomes.

**Red flag:** feedback that is really a compliment, or "I disagreed with it."

### Q19. Tell me about a time you gave difficult feedback.

**What they assess:** courage, care, and skill in delivering feedback.

**Strong answer outline:**

- Situation: behaviour that affected the team or the work.
- Actions: private, timely, specific feedback about behaviour and impact, not personality; you listened to their side and agreed next steps.
- Result: the change in behaviour or outcome, and the relationship afterwards.

**Red flag:** avoiding it until it became a performance issue, or giving it publicly.

### Q20. How do you handle a code review comment you strongly disagree with?

**What they assess:** ego, collaboration and focus on outcomes.

**Strong answer outline:**

- Assume good intent and ask a question to understand the concern.
- Explain your reasoning with evidence, such as a benchmark, documentation or a test.
- Move long threads to a quick conversation, then record the outcome in the PR.
- If it is a recurring disagreement, turn it into a team standard or lint rule.

**Red flag:** merging anyway, or long hostile comment threads.

## Leadership

### Q21. Tell me about someone you helped grow.

**What they assess:** mentoring, delegation, and pride in others' success.

**Strong answer outline:**

- Situation: the person's level and goal.
- Actions: stretch work matched to their goal, coaching rather than doing, regular feedback, and visibility for their work.
- Result: their concrete progress, such as a promotion, leading a project, or owning an area.
- Reflection: what you learned about mentoring.

**Red flag:** "I told them what to do and they did it," or a story where you take the credit.

### Q22. Tell me about a time you led a team through a significant change.

**What they assess:** change management, communication and empathy.

**Strong answer outline:**

- Situation: the change, such as a new architecture, a migration, a reorganisation or a new release process.
- Actions: you explained why, involved the team in how, ran a pilot, addressed concerns individually, and provided support such as pairing, documentation and training.
- Result: adoption and the improvement it brought.

**Red flag:** announcing a decision and expecting compliance.

### Q23. Tell me about a time you had to deal with an underperforming team member.

**What they assess:** fairness, directness and support.

**Strong answer outline:**

- Situation: the observable performance gap and its impact.
- Actions: an early, private conversation to understand causes, clear expectations, a support plan with checkpoints, and involving HR, or their manager if that was not you, at the right point.
- Result: improvement, or a fair and documented outcome if not.

**Red flag:** ignoring it, quietly redoing their work, or gossiping about it.

### Q24. Why should we hire you for this lead role?

**What they assess:** self-awareness and fit with the specific role.

**Strong answer outline:**

- Two or three strengths that match the role's main needs, each backed by a one-line story.
- What you would focus on first in the role, based on what you learned in the loop.
- A short, genuine statement of why this team and product.

**Red flag:** generic claims without evidence, or a strength that has nothing to do with the job description.

## Questions to ask the interviewer

Ask two or three in each round, tailored to the interviewer. Good questions show seniority and give you real information.

**For the hiring manager**

- What does success look like for this role after six months and after a year?
- What is the biggest challenge the mobile team faces right now?
- How are technical decisions made, and how is disagreement resolved?
- How do you support growth into staff or management tracks?

**For engineers on the team**

- What does a typical week look like? How much time goes to features versus platform work?
- How do you release, and what happens when a release goes wrong?
- What would you change about the codebase if you had a month?
- How long does it take to get from merge to users?

**For product or design partners**

- How early are engineers involved in product decisions?
- How do mobile, backend and design agree on API contracts and edge cases?

**For senior leadership**

- How does mobile fit into the company's strategy for the next year or two?
- How is engineering investment balanced between new features and platform health?

> [!TIP]
> Avoid questions whose answers are on the careers page, and leave salary and benefits for the recruiter. In the final round, it is fine to ask: "Is there anything in my background that gives you hesitation?" It gives you a chance to address concerns while you are still in the room.

## Recap

- Use STAR(R): keep situation and task short, spend half the answer on your actions, and end with numbers and a reflection.
- Say "I" for your actions and "we" only for context.
- Prepare eight core stories with the template, each adaptable to several themes.
- Failure stories need a real cost, clear ownership and a lasting change.
- Conflict stories show fairness to the other side and commitment after the decision.
- Influence stories show evidence and making adoption easy, not mandates.
- Match the scope of your stories to the level you want.
- Ask two or three tailored questions in every round.
