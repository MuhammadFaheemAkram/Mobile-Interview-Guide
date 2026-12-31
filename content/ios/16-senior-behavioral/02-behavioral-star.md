---
title: Behavioral Interviews and the STAR Method
summary: STAR(R) in depth, nine core stories a senior iOS engineer should prepare as fill-in templates, a question bank by theme, strong vs weak answers, questions to ask each interviewer, offer basics, and 19 model answers.
level: senior
tags: [behavioral, star, leadership, communication, negotiation, senior]
checked: 2026-12-23
---

## Overview

Behavioral rounds ask what you have done, not what you would do: "Tell me about a time you disagreed with a product decision." The assumption behind them is simple: past behaviour is the best available predictor of future behaviour. For senior and lead iOS roles this round often decides the level of the offer, because it is where interviewers see scope, judgement and how you treat people under pressure.

Strong engineers lose this round for one reason: they improvise. They choose a story on the spot, spend two minutes on background, say "we" throughout, and forget the result. The fix is preparation: a small bank of well-built stories you can adapt to almost any question, told in a structure the interviewer can score.

This page covers the STAR(R) structure and how interviewers probe it, nine core stories to prepare (as templates you fill with your own facts), a question bank grouped by theme, strong and weak versions of the same answer, questions to ask each kind of interviewer, the basics of the salary and offer conversation, and 19 questions with model answers.

## How it works under the hood

### STAR(R)

**STAR** stands for Situation, Task, Action, Result. Senior candidates add a second R for **Reflection**: what you learned and what you do differently now. The reflection is what moves an answer from mid-level to senior, because it shows that the experience changed your behaviour.

| Part | What it contains | Share of a 2 to 3 minute answer |
| --- | --- | --- |
| Situation | Team, product, stakes, timeframe. Two or three sentences | About 10 percent |
| Task | What you specifically owned, and why it was hard | About 10 percent |
| Action | What you did, step by step, and why. Say "I" | 50 to 60 percent |
| Result | The outcome, with numbers | About 15 percent |
| Reflection | What you learned and what you changed afterwards | About 10 percent |

```mermaid
flowchart LR
  S["Situation: brief"] --> T["Task: what you owned"]
  T --> A["Action: what you did and why"]
  A --> R["Result: a number"]
  R --> F["Reflection: what changed"]
```

### How interviewers probe

A trained interviewer does not just listen to your story; they dig until they find evidence for a rating. Expect follow-ups like these, and prepare for them when you build each story:

| Follow-up | What it is checking |
| --- | --- |
| "What did you specifically do?" | Whether "we" hides a small personal part |
| "What options did you consider?" | Judgement, not luck |
| "How did the other person react?" | Empathy and whether you understood their view |
| "How do you know it worked?" | Whether the result is measured or assumed |
| "What would you do differently?" | Self-awareness; "nothing" is a red flag |
| "What happened after you left the project?" | Whether the change lasted without you |

Follow-ups are a good sign. Interviewers who have already decided "no" usually stop asking.

### What interviewers score

| Signal | Evidence they want |
| --- | --- |
| Ownership | You took responsibility beyond your task and followed through |
| Judgement | You weighed options and made a reasonable call with incomplete information |
| Collaboration | You worked through others and handled disagreement respectfully |
| Influence | You changed decisions or behaviour without formal authority |
| Growth | You learned from mistakes and feedback, and you grew other people |
| Impact | The result mattered to users or the business, and it was measured |
| Scope | The size of the problem matches the level you are interviewing for |

### Calibrating scope to the level

The same story can be rated mid-level or staff depending on its scope. Pick stories that match the role.

| Level | Typical story scope | Example |
| --- | --- | --- |
| Mid-level | A feature or a bug you owned | Fixed a retain cycle that leaked view controllers |
| Senior | A feature area, a cross-functional project, an incident | Led the offline mode for the app, with backend and design |
| Lead | A team's practices and people | Introduced a release train and phased-release gates for the iOS team |
| Staff | Several teams or the whole mobile organisation | Defined the module architecture and tooling adopted by iOS and Android |

> [!SENIOR]
> For lead roles, at least half of your stories should have impact beyond your own code: a practice that outlived your involvement, a decision several teams adopted, people you grew into new responsibilities. A brilliant solo fix is a senior story, not a lead story.

## Code examples

There is no code in this round, but there are artifacts worth building before the interview: a story bank, fill-in templates, and a map from questions to stories.

### The nine core stories

Prepare these nine. Each one should answer two or three different themes, so nine stories cover almost any question.

| No. | Story | Themes it covers | iOS shapes that work well |
| --- | --- | --- | --- |
| 1 | Biggest technical achievement | Impact, ownership, judgement | Architecture change, modularisation, Swift 6 migration, offline mode |
| 2 | A failure you owned | Failure, growth, ownership | A release that caused a crash spike or a broken flow |
| 3 | Disagreement with a peer | Conflict, influence | UIKit vs SwiftUI, architecture pattern, a dependency choice |
| 4 | Disagreement with product or design | Conflict, prioritisation | Scope vs quality, a design that broke accessibility or performance |
| 5 | Leading through ambiguity | Ambiguity, judgement | "Make the app faster", unclear ownership, a new platform feature |
| 6 | Delivery under pressure | Deadlines, prioritisation | A launch event, an App Store policy deadline, a partner integration |
| 7 | Growing someone | Mentoring, leadership | An engineer promoted, or a struggling engineer who recovered |
| 8 | Influence without authority | Influence, scope | Android and backend adopting a shared contract or release process |
| 9 | A production incident | Ownership, pressure, communication | Paused phased release, remote flag, hotfix, postmortem |

### Fill-in templates

Fill each template with your own facts. Write bullet notes, not a script, and practise telling each story out loud in two to three minutes. The brackets show the kind of detail that makes a story credible.

**Story 1: biggest technical achievement**

- Headline: "I [changed what] which [improved metric] from [X] to [Y] for [N users or N engineers]."
- Situation: [product and scale], [team size], [the pain, in numbers: build time, crash rate, delivery time].
- Task: I owned [the design, the rollout, the decision], and it was hard because [constraint: no feature freeze, old minimum iOS version, several teams].
- Actions: I [measured the problem], [wrote a proposal comparing options A and B], [built a reference implementation], [rolled out incrementally behind a flag or module by module], [brought in engineer X to own part Y].
- Result: [metric before and after], [secondary benefit], [adoption].
- Reflection: I would [start measurement earlier, involve Android earlier, split the rollout further].

**Story 2: a failure you owned**

- Headline: "A change I shipped caused [impact] for [N percent of users] for [duration]."
- Situation: [release], [the change], [why it looked safe].
- Task: I was [the author, the reviewer, the release owner].
- Actions: I [paused the phased release / turned off the flag] within [time], [communicated to whom], [found root cause using crash logs, MetricKit, a reproduction], [shipped a fix through expedited review].
- Result: [time to mitigate], [users affected], [fix time].
- Reflection: The process change I made was [a crash-rate gate before increasing rollout, a test for the case, a flag for every risky change], and since then [evidence it worked].

**Story 3: disagreement with a peer**

- Headline: "[Peer] and I disagreed about [decision], and we resolved it with [criteria, a spike, data]."
- Situation: [the decision and its stakes].
- Task: I [owned the area, was the reviewer, was asked to recommend].
- Actions: I [stated their position fairly, including what was right about it], [proposed criteria], [ran a time-boxed spike or measured], [brought in a third view if stuck].
- Result: [the decision, possibly theirs], [outcome later].
- Reflection: [how I now resolve technical disagreements faster].

**Story 4: disagreement with product or design**

- Headline: "Product wanted [X] by [date]; I proposed [Y], which kept the goal and protected [quality, accessibility, performance]."
- Situation: [the request], [the constraint it hit].
- Task: I [owned the estimate, the feature, the technical recommendation].
- Actions: I [asked for the goal behind the request], [quantified the cost], [offered two or three options with trade-offs], [let the owner of the priority decide].
- Result: [what shipped], [business metric], [relationship afterwards].
- Reflection: [I now join discovery earlier, review designs for missing states].

**Story 5: leading through ambiguity**

- Headline: "Given only [vague goal], I defined [metric] and delivered [result]."
- Actions: I [clarified the user outcome], [listed assumptions], [built the riskiest part first], [showed a prototype after N days], [set a checkpoint].

**Story 6: delivery under pressure**

- Headline: "We had [N weeks] for [deliverable] because [external reason]; we shipped on [date] by cutting [scope], not [quality]."
- Actions: I [broke down the work], [found the critical path], [negotiated scope], [protected tests on the critical flow], [planned App Store review time into the schedule].

**Story 7: growing someone**

- Headline: "I helped [engineer, level] go from [state] to [state] in [months]."
- Actions: I [agreed goals with them], [gave stretch work matched to the goal], [coached instead of directing], [gave regular specific feedback], [made their work visible].

**Story 8: influence without authority**

- Headline: "I got [N teams] to adopt [practice or tool] without being their manager."
- Actions: I [found the pain they felt], [built a small proof], [made adoption cheap with templates or scripts], [found an early adopter], [measured and shared the result].

**Story 9: a production incident**

- Headline: "[Incident] affected [users]; we mitigated in [time] and prevented a repeat with [change]."
- Actions: I [mitigated first], [communicated on a fixed cadence], [diagnosed], [led a blameless postmortem], [made sure action items were done].

### Question bank by theme

Map each question to one of your nine stories before the interview. If a theme has no story, that is the gap to fill.

**Ownership**

- Tell me about a time you took responsibility for something outside your role.
- Tell me about something you are most proud of.
- Tell me about a time you noticed a risk others missed.
- Describe a time you improved something nobody asked you to improve.

**Conflict**

- Tell me about a disagreement with a teammate on a technical decision.
- Tell me about working with someone you found difficult.
- Tell me about a time you disagreed with your manager.
- How do you handle a code review comment you strongly disagree with?

**Failure**

- Tell me about a time you failed.
- Tell me about a decision that turned out to be wrong.
- Tell me about a production incident you were involved in.
- Tell me about a time you missed a deadline.

**Influence**

- Tell me about a time you convinced another team to change how they work.
- Tell me about a time you changed your manager's mind.
- How have you improved engineering practices beyond your own team?

**Ambiguity**

- Tell me about a project with unclear requirements.
- Tell me about a decision you made without enough data.
- Tell me about a time priorities changed in the middle of a project.

**Mentoring**

- Tell me about someone you helped grow.
- Tell me about a time you gave difficult feedback.
- Tell me about an underperforming teammate.
- Tell me about the most useful critical feedback you received.

**Delivery under pressure**

- Tell me about a very tight deadline.
- How do you prioritise when everything is urgent?
- Tell me about a time you had to cut scope.

**Disagreeing with product**

- Tell me about a time you pushed back on a product request.
- Tell me about a time you shipped something you disagreed with.
- Tell me about a time you protected quality, accessibility or performance against pressure.

### Strong vs weak: the same story told twice

The question: "Tell me about a time you disagreed with a teammate."

**Weak answer**

> "We had a big debate about whether to use SwiftUI or UIKit. I thought SwiftUI was obviously better because it is the future. My colleague wanted UIKit. We argued about it for a while in the PR, and eventually the manager agreed with me, so we used SwiftUI and it worked out well."

Why it is weak: no stakes, "obviously better" with no criteria, the other view is not stated, a manager settled it, no result, no reflection.

**Strong answer**

> "Situation: we were starting a new booking flow with a fixed launch date, and our minimum was iOS 16. Task: I was the tech lead for the flow. A senior colleague wanted UIKit because our existing screens were UIKit and they had seen SwiftUI navigation bugs on iOS 16. I wanted SwiftUI for the forms. Action: I wrote down what was right in their concern: navigation on iOS 16 was a real risk. I proposed criteria, delivery speed, navigation stability on iOS 16 and testability, and suggested a two-day spike where they built the navigation shell in UIKit and I built two form screens in SwiftUI hosted inside it. Result: we shipped a hybrid: UIKit navigation, SwiftUI content. The flow launched on time with no navigation-related crashes, and the forms took about 30 percent less time than our previous UIKit forms. Reflection: the spike ended a week of debate in two days. I now propose a time-boxed spike as soon as a disagreement repeats itself."

Why it is strong: real stakes, the other view stated fairly, criteria, a cheap experiment, a result with a number, a lasting habit.

The question: "Tell me about a time you failed."

**Weak answer**

> "Honestly, my biggest failure is that I care too much about code quality, so sometimes I take longer than planned."

Why it is weak: a disguised strength, no event, no cost, no change.

**Strong answer outline**

> "I approved and shipped a change to our image cache that moved decoding off the main thread. I did not test memory on older devices. After release, memory terminations on [older device class] rose by [X] times, which users saw as the app closing in the feed. I paused the phased release at [N] percent the same morning, reproduced it with the Allocations instrument, and found decoded images were held at full resolution. We shipped a fix with downsampling in two days. Since then, every change to image loading runs the memory performance test on our oldest supported device in CI, and I added memory terminations to our release dashboard, because they never appeared in the crash reporter."

### Questions to ask your interviewers

Ask two or three in each round, matched to the person. Good questions show seniority and give you information you need to decide.

**Hiring manager**

- What does success look like in this role after six months and after a year?
- What is the biggest problem the iOS team faces right now, and why has it not been solved yet?
- How are technical decisions made, and what happens when people disagree?
- How do you support growth towards staff engineer or engineering manager?

**iOS engineers on the team**

- What is the minimum iOS version, and how much of the app is SwiftUI versus UIKit?
- How long does a clean build take, and how long does pull request CI take?
- How do releases work, and what happened the last time a release went wrong?
- How far along is the Swift 6 language mode migration?
- If you had a month with no feature work, what would you fix?

**Product and design partners**

- How early are engineers involved in product discovery?
- How do design, iOS, Android and backend agree on edge cases such as offline, errors and accessibility?

**Engineering leadership or skip-level**

- How does mobile fit into the company's strategy for the next two years?
- How is investment split between features and platform health?
- Is there a plan for native versus cross-platform, and who owns that decision?

**Recruiter**

- What are the stages left, and when will I hear back after each?
- What is the level for this role, and what is the compensation range for it?

> [!TIP]
> In the final round it is fine to ask: "Is there anything in my background that gives you hesitation for this role?" It gives you a chance to answer a concern while you are still in the room. Avoid questions whose answers are on the careers page.

### Salary and offer basics

The offer conversation is part of the process, and handling it well is expected at senior level.

| Topic | What to do |
| --- | --- |
| Research | Know the market range for the level and location from several sources before the first recruiter call |
| Expected salary question early | Give a researched range for the level, or ask for their band first: "What is the range for this level?" |
| Level | Confirm the level in writing. The level decides pay bands, scope and future promotions more than the first salary does |
| Total compensation | Compare base, bonus, equity (vesting schedule, cliff, refreshers), benefits, not base alone |
| Remote across borders | Ask about the employment model (employee, employer of record or contractor), currency, tax responsibility, equipment and expected time-zone overlap |
| Negotiation | Negotiate after you have the written offer, with specific reasons: market data, a competing offer, the scope discussed |
| Other levers | Signing bonus, level, start date, learning budget, hardware, remote days |
| Competing offers | Be honest. Never invent an offer; recruiters talk, and it can end the process |
| Deadlines | Ask for the time you need. A reasonable company gives a few days to a week |

> [!WARNING]
> Do not accept or reject in the call where the offer is made. Thank them, ask for it in writing, and say when you will respond. Every number you say in the room is hard to take back.

## Pitfalls and interview traps

> [!TRAP]
> **"We" all the way through.** The interviewer cannot hire your team. Use "we" for context and "I" for your actions. When a decision was joint, say what your part was.

> [!TRAP]
> **A failure that is secretly a success.** "I work too hard" or a failure with no real cost signals low self-awareness. Choose a real mistake with a real cost, own it plainly, and spend most of the time on what you changed.

> [!TRAP]
> **Hypothetical answers.** "I would talk to them and find a compromise" answers a different question. Behavioral questions want one specific past event. If you have no example, say so and give the closest real one.

> [!TRAP]
> **Badmouthing.** Calling a colleague, manager or former employer incompetent makes you look like the problem. Describe the situation and the other person's view fairly.

> [!TRAP]
> **Too much context.** Two minutes on the product and the org chart leaves no time for your actions. Situation and task together should take about 30 seconds.

> [!TRAP]
> **No numbers.** "It went well" is not a result. Crash-free rate, build time, review turnaround, conversion, time saved, people promoted: pick one you can defend.

> [!WARNING]
> Keep confidential details out. Do not name clients, internal revenue, unreleased products or security issues that are not public. Use relative numbers ("crashes fell by about 80 percent") and generic descriptions ("a large retail client").

## Interview questions

The model answers below are templates. Square brackets mark the facts you replace with your own. The structure, the order and the kind of detail are what make them strong.

### Q1. Opening: Tell me about yourself.

**What they assess:** whether you can summarise your career in a way that is relevant to this role, in 90 seconds to two minutes.

**Model answer (fill in):** "I am an iOS engineer with [N] years of experience, the last [N] as a [senior engineer or lead] at [type of company]. I work mostly in Swift and SwiftUI, with a solid UIKit and Objective-C background from [older codebase context]. Recently I [one headline achievement with a number, for example led the modularisation that cut incremental builds from 90 to 20 seconds]. I also [a leadership fact: run the release process, mentor three engineers, own the design system]. Before that, I [one earlier role in one sentence]. I am looking for [what this role offers: a larger product, a platform focus, a lead role], which is why this position interested me."

**Why it works:** present, past, future, with one number and one leadership fact. Do not walk through every job.

### Q2. Ownership: Tell me about a time you took responsibility for something outside your role.

**What they assess:** ownership of outcomes, not tasks, and making the fix permanent.

**Model answer (fill in):** "Situation: pull request CI for our iOS app took [28] minutes and about [one in five] runs failed on flaky UI tests. Nobody owned CI; everyone re-ran jobs. Task: I was a feature engineer, but I estimated it was costing the team about [N] hours a week, so I proposed to fix it. Actions: I agreed [two weeks] with my manager by showing that estimate. I measured which tests failed most, quarantined the [12] flakiest behind a nightly job, split the suite across [four] simulators with a test plan, and cached resolved packages. I wrote a short page on how to keep a test out of quarantine. Result: CI dropped to [9] minutes and flaky failures to under [2] percent. Reflection: the important step was making it owned: I set up a rotating weekly CI owner so it did not depend on me."

**Red flag:** doing it secretly, or a fix that decayed as soon as you moved on.

### Q3. Ownership: What is the achievement you are most proud of?

**What they assess:** what you value, and the scope of your impact.

**Model answer (fill in):** "The [offline mode, Swift 6 migration, modular architecture] for [product]. Situation: [users lost work when the network dropped; support tickets about it were the top category]. Task: I owned the technical design and the rollout across iOS, and coordinated with backend on [conflict handling, idempotency keys]. Actions: I wrote a proposal comparing [two sync approaches], chose [a local outbox with background retries], built the persistence layer with [SwiftData or Core Data or SQLite], and rolled it out by feature behind flags. I paired with [engineer] who then owned the sync engine. Result: [offline-related tickets fell by X percent], [completed orders rose by Y percent]. What I am proudest of is that [the engineer I paired with] now leads that area."

### Q4. Conflict: Tell me about a disagreement with a teammate on a technical decision.

**What they assess:** productive disagreement, fairness to the other view, and commitment after the decision.

**Model answer (fill in):** Use the strong answer from the section above as the pattern: stakes, both views stated fairly, explicit criteria, a time-boxed spike or measurement, the outcome (even if it was their idea), and the habit you formed. Close with: "Once we decided, I committed fully, and I [reviewed their implementation, wrote the ADR] so the decision stuck."

**Red flag:** "I was right and eventually they saw it", or escalating to a manager as the first step.

### Q5. Conflict: Tell me about working with someone you found difficult.

**What they assess:** empathy, professionalism, and looking for causes before judging.

**Model answer (fill in):** "Situation: a [backend or Android] engineer often rejected API change requests from iOS late in the sprint, which blocked our releases. Task: I needed the endpoints for [feature] and the relationship was getting tense. Actions: I asked for a one-to-one instead of arguing in tickets. I learned they were measured on [backend stability] and were getting surprise requests. We agreed that iOS would share API needs at sprint planning, with a draft schema, and they would review within [two days]. I followed up after two sprints to check it worked for them. Result: late rejections stopped, and [feature] shipped on time. Reflection: the behaviour came from incentives and surprise, not attitude. I now look for the incentive before I decide someone is difficult."

### Q6. Failure: Tell me about a time you failed.

**What they assess:** self-awareness, plain ownership, and a lasting change.

**Model answer (fill in):** Use the image-cache example pattern above: the change you made, the cost to users in numbers, how fast you mitigated (paused phased release, flag), how you found the root cause (Instruments, MetricKit, crash logs), the fix, and the specific practice you introduced afterwards. End with evidence that the practice held: "In the [N] releases since, [no regression of that kind / the gate caught two issues before 10 percent rollout]."

**Red flag:** blaming QA or Apple, a trivial failure, or no change afterwards.

### Q7. Failure: Tell me about a decision that turned out to be wrong.

**What they assess:** judgement under uncertainty, and telling a bad decision from a bad outcome.

**Model answer (fill in):** "Situation: [two years ago] I recommended [a third-party architecture framework / a reactive library / a custom navigation layer] for the app. Task: I was the decision owner. My reasoning then: [it gave consistency and the team knew it]. What I missed: [upgrade cost, its Swift 6 readiness, the learning curve for new hires]. How I noticed: [onboarding took twice as long; a major upgrade blocked the Swift 6 migration]. Actions: I wrote a superseding ADR, admitted the mistake to the team plainly, and planned a gradual move: new features without it, old ones migrated when changed. Result: [after N months, X percent of screens moved; onboarding time back to Y]. Reflection: I now include upgrade path and exit cost in every dependency decision, and I set a review date in the ADR so we check deliberately."

### Q8. Influence: Tell me about a time you convinced another team to change how they work.

**What they assess:** influence through evidence and making the change cheap for others.

**Model answer (fill in):** "Situation: iOS and Android implemented analytics events differently, so product could not compare funnels across platforms. Task: I had no authority over Android or the data team. Actions: I quantified the cost [N analyst hours a week reconciling events], proposed one event schema in a shared repository with generated Swift and Kotlin code, built the iOS side first as a proof, and paired with an Android engineer who saw the value early. I wrote a migration guide so adopting it took [a day per module]. Result: within [two quarters], [90 percent] of events came from the shared schema, and product dropped [the manual reconciliation]. Reflection: people adopted it because it removed their pain and cost little to adopt, not because it was a better design."

**Red flag:** getting a manager to mandate it.

### Q9. Influence: Tell me about a time you changed your manager's mind.

**What they assess:** managing up respectfully, using data, and committing if the answer stays no.

**Model answer (fill in):** "Situation: my manager wanted to [rewrite the app in SwiftUI / move to a cross-platform framework] in one quarter. Task: I thought the risk was too high and wanted to propose an alternative. Actions: I asked about the goal behind it, which was [faster feature delivery]. I gathered data: [how long features took, where the time went]. I proposed [an incremental approach: new screens in SwiftUI, modules extracted first], with a checkpoint after [six weeks] and a metric. I presented it one to one before the planning meeting, framed in their goal. Result: they agreed to the incremental plan; at the checkpoint, [feature lead time had dropped X percent]. Reflection: framing it in their goal mattered more than my technical argument."

### Q10. Ambiguity: Tell me about a project where the requirements were unclear.

**What they assess:** structuring ambiguity and reducing risk early.

**Model answer (fill in):** "Situation: leadership asked us to 'make the app feel faster', with no target. Task: I led the iOS side. Actions: I turned it into measurable questions: cold launch, time to first content on the home screen, hang rate and scroll hitches. I measured on our oldest supported device and from MetricKit, and found [launch spent N ms in SDK initialisation and the home screen waited on three sequential requests]. I proposed three changes ranked by impact and effort, agreed the target [launch under X ms at the 90th percentile] with product, and shipped the riskiest one first behind a flag. Result: [launch time down Y percent, home content Z ms sooner, a small but measurable rise in session length]. Reflection: the most valuable step was turning a feeling into three numbers everyone agreed on."

### Q11. Ambiguity: Tell me about a decision you made without enough data.

**What they assess:** judgement, reversibility and setting a checkpoint.

**Model answer (fill in):** "Situation: we had to choose [a persistence approach / a push provider / a payments SDK] before [deadline], without production data on [scale or reliability]. Task: I owned the recommendation. Actions: I separated what was reversible: I wrapped the choice behind our own protocol in one module, so switching later would cost [days, not weeks]. I picked [option] on the evidence we had, and set a checkpoint at [N weeks] with a metric [error rate, latency]. Result: at the checkpoint [it held / it did not, and switching took N days because of the wrapper]. Reflection: when data is missing, making the decision cheap to reverse is worth more than more analysis."

### Q12. Mentoring: Tell me about someone you helped grow.

**What they assess:** coaching rather than doing, and pride in others' success.

**Model answer (fill in):** "Situation: [engineer] was a mid-level iOS engineer who wanted to reach senior but had never led a design. Task: I was their lead. Actions: we agreed two goals: lead a technical design and run a release. I gave them the [Swift 6 migration of the networking module] with a clear outcome. I reviewed their proposal but asked questions instead of rewriting it. We had a 30-minute check-in every week, and I gave specific feedback after each milestone. I made sure they presented the result to the mobile group. Result: they shipped it in [N weeks], ran the next [two] releases, and were promoted [six months later]. Reflection: the hardest part for me was not stepping in when they were slower than I would have been."

**Red flag:** "I told them what to do and they did it."

### Q13. Mentoring: Tell me about a time you gave difficult feedback.

**What they assess:** courage, care, and behaviour-focused feedback.

**Model answer (fill in):** "Situation: a senior engineer on my team left harsh review comments, and two newer engineers had started avoiding asking for reviews. Task: as lead, I had to address it without losing a strong engineer. Actions: I met them privately within the week. I described specific comments and their effect: [reviews delayed, people avoiding them], not their character. I asked for their view: they were frustrated by repeated mistakes. We agreed on changes: explain the why, label comments as blocking or nit, and propose a lint rule for the repeated issues. I checked in after two weeks. Result: review turnaround improved, the lint rule removed [N] recurring comments, and the newer engineers started asking them for reviews again. Reflection: early, specific and private feedback is kinder than waiting for a performance review."

### Q14. Delivery under pressure: Tell me about a very tight deadline.

**What they assess:** prioritisation, scope negotiation, and protecting quality where it matters.

**Model answer (fill in):** "Situation: [an App Store policy change / a partner launch / an event] meant [feature] had to be live by [date], [N weeks] away, and our estimate was [longer]. Task: I led the iOS delivery. Actions: I broke the work into slices, found the critical path, and planned App Store review time into the schedule. With product I split it into must-have for launch and follow-up, for example [only one payment method at launch]. I kept unit and UI tests on the critical flow and shipped behind a flag so we could turn it on at the exact moment. Result: we submitted [three days] early, launched on [date] with a crash-free rate of [X], and shipped the follow-up [two weeks] later. Reflection: afterwards I pushed for [a release calendar shared with partnerships] so the next deadline came with more notice."

**Red flag:** "We worked every weekend and skipped tests," told as a success.

### Q15. Delivery under pressure: Tell me about a time you missed a deadline.

**What they assess:** honesty, early warning, and learning.

**Model answer (fill in):** "Situation: I estimated [feature] at [four weeks]. Task: I owned the estimate and delivery. What happened: [an SDK we depended on did not support our minimum iOS version / the design had states nobody had specified]. Actions: when I saw the risk in [week two], I told product the same day with three options: [cut X, move the date by N days, add a person to Y], and the cost of each. They chose [option]. Result: we shipped [N days] late with full scope [or on time with reduced scope]. Reflection: the risk was knowable. I now run a short spike on any unfamiliar SDK before giving an estimate, and I give estimates as ranges with the main risk named."

### Q16. Disagreeing with product: Tell me about a time you pushed back on a product request.

**What they assess:** collaboration, translating technical cost into business terms, and offering options instead of a flat no.

**Model answer (fill in):** "Situation: product wanted [an autoplay video header on the home screen] in the next release. Task: I was responsible for the home screen. Actions: I asked what goal it served: [engagement with new content]. I measured the cost on our oldest supported device: [launch time up X ms, memory up Y MB, more hangs], and noted it would not work well with Reduce Motion or VoiceOver. I offered alternatives: [a static header with a tap to play, or autoplay only on Wi-Fi and newer devices], and suggested an A/B test. Result: we shipped [the tap-to-play version] as an experiment; it reached [N percent] of the expected engagement with no launch regression, and product kept it. Reflection: product did not need a no; they needed the cost in their terms and a cheaper way to reach the goal."

### Q17. Disagreeing with product: Tell me about a time you shipped something you disagreed with.

**What they assess:** disagree and commit, without passive resistance.

**Model answer (fill in):** "Situation: product decided to [launch with a forced sign-in before browsing], which I thought would hurt conversion. Task: I led the iOS work. Actions: I raised my concern once, with data from [a previous experiment], and suggested measuring it. The product owner decided to go ahead because of [a business reason such as partner requirements]. I committed: we built it properly, and I added analytics on the sign-in step so we would see the effect. Result: [conversion dropped X percent at the sign-in step]; with the data, product agreed to [guest browsing] two releases later. Reflection: committing fully and measuring changed the decision faster than continuing to argue would have."

### Q18. Feedback: Tell me about the most useful critical feedback you have received.

**What they assess:** openness to feedback and evidence of change.

**Model answer (fill in):** "My manager told me that in design discussions I [jumped to my solution too quickly, and quieter engineers stopped contributing]. My first reaction was to defend it, because my solutions were usually accepted, but that was exactly the problem. I changed two habits: I ask everyone for options before giving mine, and I write proposals so people can respond in writing. [Six months later] my peer feedback mentioned that design reviews had become more open, and [a junior engineer's] proposal was chosen over mine for [project]."

**Red flag:** feedback that is really a compliment, or "I disagreed with it."

### Q19. Closing: Why are you leaving, and why this role?

**What they assess:** motivation, and whether you are moving towards something rather than only away.

**Model answer (fill in):** "I have learned a lot at [current company], especially [a specific growth area]. I am looking for [larger scale, a lead role, deeper platform work, a product I care about], and this role offers that because [two specifics you learned in the process: the team's migration plans, the product's scale, the scope of the role]. I want my next few years to be about [your goal], and from what I heard today this team needs exactly that."

**Red flag:** criticising your current employer, or an answer that would fit any company.

## Recap

- Use STAR(R): about 30 seconds of situation and task, half the answer on your actions, then a number and a reflection.
- Say "I" for your actions and "we" only for context.
- Prepare nine core stories with the templates; each one should answer two or three themes.
- Map every theme in the question bank to a story before the interview; a theme with no story is your gap.
- Prepare for the follow-ups: your specific part, options considered, the other person's view, how you measured, what you would change.
- Match story scope to the level: lead stories show impact beyond your own code.
- Failure stories need a real cost, plain ownership and a lasting change; conflict stories need fairness and commitment.
- Ask two or three tailored questions per round, and confirm the level before negotiating money.
- Negotiate on the written offer, on total compensation, honestly.
