---
title: Behavioral Questions with STAR
summary: The STAR(R) method in depth, eight core stories a senior Android engineer should prepare as fill-in templates, a question bank by theme, strong and weak versions of the same answer, questions to ask each interviewer, offer basics and 24 model answers written as templates.
level: senior
tags: [android, behavioral, star, leadership, communication, negotiation, senior]
checked: 2026-12-23
---

## Overview

Behavioral rounds ask what you have done, not what you would do: "Tell me about a time you disagreed with a product decision." The idea behind them is simple: what you did in a real situation predicts what you will do better than a hypothetical answer does. For senior and lead Android roles this round often decides the level of the offer, because it is where interviewers see scope, judgement and how you treat people under pressure.

Strong engineers lose this round for one reason: they improvise. They pick a story on the spot, spend two minutes on background, say "we" throughout and forget the result. The fix is preparation: a small bank of well-built stories you can adapt to almost any question, told in a structure the interviewer can score.

This page covers the STAR(R) structure and how interviewers probe it, eight core stories to prepare as templates you fill with your own facts, a question bank grouped by theme, strong and weak versions of the same answer, questions to ask each kind of interviewer, the basics of the offer conversation, 24 model answers and three exercises. Every model answer is a template: square brackets mark the facts you replace with your own, and placeholders such as "[N engineers]" or "[X percent]" are never meant to be read out as they stand.

## How it works under the hood

### STAR(R)

**STAR** stands for Situation, Task, Action, Result. Senior candidates add a second R for **Reflection**: what you learned and what you do differently now. The reflection moves an answer from mid level to senior, because it shows the experience changed your behaviour.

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

A useful test while preparing: if you delete the Situation and Task, does the story still make sense? If it does, they were too long. If you delete the Actions, is anything left? If not, the story is about you, which is what you want.

### How interviewers probe

A trained interviewer does not just listen; they dig until they find evidence for a rating. Expect follow-ups like these, and prepare the answers when you build each story.

| Follow-up | What it is checking |
| --- | --- |
| "What did you specifically do?" | Whether "we" hides a small personal part |
| "What options did you consider?" | Judgement rather than luck |
| "How did the other person react?" | Empathy, and whether you understood their view |
| "How do you know it worked?" | Whether the result was measured or assumed |
| "What would you do differently?" | Self-awareness; "nothing" is a red flag |
| "What happened after you left the project?" | Whether the change lasted without you |

Follow-ups are a good sign. Interviewers who have already decided "no" usually stop asking.

```mermaid
sequenceDiagram
  participant I as Interviewer
  participant C as Candidate
  I->>C: Tell me about a time you disagreed with a peer
  C->>I: Situation and task in 30 seconds
  C->>I: Actions with I statements
  C->>I: Result with a number, then reflection
  I->>C: What options did you consider
  C->>I: Two options and the criteria used
  I->>C: What would you do differently
  C->>I: One concrete change already applied since
```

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

The same story can be rated mid level or staff depending on its scope. Pick stories that match the role.

| Level | Typical story scope | Android example |
| --- | --- | --- |
| Mid level | A feature or a bug you owned | Fixed a Fragment binding leak found by LeakCanary |
| Senior | A feature area, a cross-functional project, an incident | Led offline mode for the app with backend and design |
| Lead | A team's practices and people | Introduced a release train with staged-rollout gates for the Android team |
| Staff | Several teams or the whole mobile organisation | Defined the module architecture and convention plugins adopted by every squad |

> [!SENIOR]
> For lead roles, at least half of your stories should have impact beyond your own code: a practice that outlived your involvement, a decision several teams adopted, people you grew into new responsibilities. A brilliant solo fix is a senior story, not a lead story.

### Where your numbers come from

Interviewers trust numbers they can imagine you measuring. Android gives you good sources, so know where each of your numbers came from before you say it.

| Kind of result | Where it is measured |
| --- | --- |
| Stability | Play Console Android vitals (user-perceived crash and ANR rates), your crash reporter |
| Performance | Macrobenchmark results, Play vitals startup and rendering metrics, Perfetto traces |
| Delivery | CI duration, build scans, release cadence, lead time from merge to rollout |
| Product | Conversion, retention, funnel steps from your analytics, A/B test results |
| People | Time to first PR for new joiners, promotions, survey results |

> [!WARNING]
> Keep confidential details out. Do not name clients, internal revenue, unreleased products or security issues that are not public. Use relative numbers ("crashes fell by about half") and generic descriptions ("a large retail client").

## Code examples

There is no code in this round, but there are artifacts worth building before the interview: a story bank, fill-in templates, and a map from questions to stories.

### The eight core stories

Prepare these eight. Each should answer three or four different themes, so eight stories cover almost any question.

| No. | Story | Themes it covers | Android shapes that work well |
| --- | --- | --- | --- |
| 1 | Biggest technical achievement | Impact, ownership, judgement | Compose migration, modularisation, offline-first sync, startup or ANR rescue |
| 2 | A failure or incident you owned | Failure, growth, ownership, pressure | A release that raised the crash or ANR rate, a broken flow on one OEM |
| 3 | Disagreement with a peer | Conflict, influence | Hilt vs Koin, MVVM vs MVI, StateFlow vs SharedFlow for events, a library choice |
| 4 | Disagreement with product or design | Conflict, prioritisation | Scope vs quality, a design that broke accessibility or ignored process death |
| 5 | Leading through ambiguity | Ambiguity, judgement | "Make the app faster", a new form factor, unclear ownership |
| 6 | Delivery under pressure | Deadlines, prioritisation | A Play target SDK deadline, a launch event, a partner integration |
| 7 | Growing someone | Mentoring, leadership | An engineer promoted, a struggling engineer who recovered |
| 8 | Influence without authority | Influence, scope | iOS and backend adopting a shared contract, squads adopting convention plugins |

```mermaid
flowchart LR
  S1["Story 1: achievement"] --> T1["Impact"]
  S1 --> T2["Ownership"]
  S2["Story 2: failure"] --> T3["Failure"]
  S2 --> T2
  S3["Story 3: peer conflict"] --> T4["Conflict"]
  S8["Story 8: influence"] --> T5["Influence"]
  S3 --> T5
  S7["Story 7: growing someone"] --> T6["Mentoring"]
```

### Fill-in templates

Fill each template with your own facts. Write bullet notes, not a script, and practise telling each story out loud in two to three minutes. The brackets show the kind of detail that makes a story credible.

**Story 1: biggest technical achievement**

- Headline: "I [changed what], which [improved metric] from [X] to [Y] for [N users or N engineers]."
- Situation: [product and scale], [team size], [the pain in numbers: build time, ANR rate, startup time, delivery time].
- Task: I owned [the design, the rollout, the decision], and it was hard because [no feature freeze, many squads, an old `minSdk`, a deadline].
- Actions: I [measured the problem], [wrote a proposal comparing options A and B], [built a reference implementation], [rolled out module by module or behind a flag], [brought in engineer X to own part Y].
- Result: [metric before and after], [secondary benefit], [adoption].
- Reflection: I would [start measurement earlier, involve iOS and backend earlier, split the rollout further].

**Story 2: a failure or incident you owned**

- Headline: "A change I shipped caused [impact] for [X percent of users] for [duration]."
- Situation: [release], [the change], [why it looked safe].
- Task: I was [the author, the reviewer, the release owner, on call].
- Actions: I [halted the staged rollout or turned off the flag] within [time], [communicated to whom and how often], [found the root cause with vitals, the crash reporter, a reproduction on the affected device], [shipped a fix with a higher `versionCode`].
- Result: [time to mitigate], [users affected], [time to fix].
- Reflection: the process change I made was [a rollout gate on crash or ANR rate, a test for the case, a flag for every risky change], and since then [evidence it worked].

**Story 3: disagreement with a peer**

- Headline: "[Peer] and I disagreed about [decision], and we resolved it with [criteria, a spike, data]."
- Situation: [the decision and its stakes].
- Task: I [owned the area, was the reviewer, was asked to recommend].
- Actions: I [stated their position fairly, including what was right about it], [proposed criteria], [ran a time-boxed spike or measurement], [brought in a third view if stuck].
- Result: [the decision, possibly theirs], [the outcome later].
- Reflection: [how I now resolve technical disagreements faster].

**Story 4: disagreement with product or design**

- Headline: "Product wanted [X] by [date]; I proposed [Y], which kept the goal and protected [quality, accessibility, performance]."
- Situation: [the request], [the constraint it hit].
- Task: I [owned the estimate, the feature, the technical recommendation].
- Actions: I [asked for the goal behind the request], [quantified the cost], [offered two or three options with trade-offs], [let the owner of the priority decide].
- Result: [what shipped], [business metric], [relationship afterwards].
- Reflection: [I now join discovery earlier, review designs for missing states such as offline, errors and large font scale].

**Story 5: leading through ambiguity**

- Headline: "Given only [vague goal], I defined [metric] and delivered [result]."
- Actions: I [clarified the user outcome], [listed assumptions], [measured the current state], [built the riskiest part first], [showed something working after N days], [set a checkpoint].

**Story 6: delivery under pressure**

- Headline: "We had [N weeks] for [deliverable] because [external reason]; we shipped on [date] by cutting [scope], not [quality]."
- Actions: I [broke the work down], [found the critical path], [negotiated scope], [protected tests on the critical flow], [planned Play review time and a staged rollout into the schedule].

**Story 7: growing someone**

- Headline: "I helped [engineer, level] go from [state] to [state] in [months]."
- Actions: I [agreed goals with them], [gave stretch work matched to the goal], [coached instead of directing], [gave regular specific feedback], [made their work visible].

**Story 8: influence without authority**

- Headline: "I got [N teams] to adopt [practice or tool] without being their manager."
- Actions: I [found the pain they felt], [built a small proof], [made adoption cheap with a template, a convention plugin or a script], [found an early adopter], [measured and shared the result].

### Question bank by theme

Map each question to one of your eight stories before the interview. If a theme has no story, that is the gap to fill.

**Ownership**

- Tell me about a time you took responsibility for something outside your role.
- What is the achievement you are most proud of?
- Tell me about a time you noticed a risk others missed.
- Describe a time you improved something nobody asked you to improve.

**Conflict**

- Tell me about a disagreement with a teammate on a technical decision.
- Tell me about working with someone you found difficult.
- Tell me about a time you disagreed with your manager.
- How do you handle a review comment you strongly disagree with?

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

> "We had a big debate about whether to use Koin or Hilt. I thought Hilt was obviously better because Google recommends it. My colleague wanted Koin. We argued about it in the PR for a while, and eventually the manager agreed with me, so we used Hilt and it worked out well."

Why it is weak: no stakes, "obviously better" with no criteria, the other view is not stated, a manager settled it, no result, no reflection.

**Strong answer (template)**

> "Situation: we were starting a new app with [N] engineers and a plan to share business logic with iOS through Kotlin Multiplatform within [a year]. Task: I was asked to recommend the DI framework. A senior colleague wanted Koin; I leaned towards Hilt. Action: I wrote down what was right in their position: Koin works in KMP modules and costs less build time, and the KMP plan was real. I proposed criteria (compile-time safety, build cost, KMP support, team familiarity) and we agreed the weights together before scoring anything. We ran a two-day spike: they wired one feature with Koin including a module verification test, and I measured Hilt's build cost on the same feature. Result: the scores were within [a point], and the KMP weight decided it, so we chose [their option], with a verification test in CI to cover the safety gap I cared about. The app has had [no DI-related production crashes] since. Reflection: agreeing on weights before scoring ended the debate. I now propose criteria first whenever a disagreement repeats itself."

Why it is strong: real stakes, the other view stated fairly, criteria agreed first, a cheap experiment, the candidate accepted the other option, a result, a lasting habit.

The question: "Tell me about a time you failed."

**Weak answer**

> "Honestly, my biggest weakness is that I care too much about code quality, so sometimes I take longer than planned."

Why it is weak: a disguised strength, no event, no cost, no change.

**Strong answer outline (template)**

> "I approved and shipped a change that moved [our settings migration] into `Application.onCreate` so it ran before the first screen. I did not test cold start on low-end devices. After release, the user-perceived ANR rate rose from [X] to [Y] percent, concentrated on [a device class with slow storage]. I halted the staged rollout at [N] percent the same morning and turned the migration off with a remote flag. With a Perfetto trace on an affected device I found the migration blocked the main thread for [N] seconds on large data sets. We shipped a fix that ran it on a background dispatcher with the first screen showing cached data, in [two days]. Since then every change to startup runs the Macrobenchmark startup test on our low-end reference device in CI, and the rollout gate checks ANR rate before each step."

### Questions to ask your interviewers

Ask two or three in each round, matched to the person. Good questions show seniority and give you information you need to decide.

**Hiring manager**

- What does success look like in this role after six months and after a year?
- What is the biggest problem the Android team faces right now, and why has it not been solved yet?
- How are technical decisions made, and what happens when people disagree?
- How do you support growth towards staff engineer or engineering manager?

**Android engineers on the team**

- How much of the app is Compose versus Views, and what is the migration policy?
- How long does a clean build take, and how long does pull request CI take?
- How do releases work, and what happened the last time a release went wrong?
- What are your crash and ANR rates, and who watches them?
- If you had a month with no feature work, what would you fix?

**Product and design partners**

- How early are engineers involved in product discovery?
- How do design, Android, iOS and backend agree on edge cases such as offline, errors, large font scale and tablets?

**Engineering leadership or skip-level**

- How does mobile fit into the company's strategy for the next two years?
- How is investment split between features and platform health?
- Is there a plan for native versus cross-platform or Kotlin Multiplatform, and who owns that decision?

**Recruiter**

- What are the remaining stages, and when will I hear back after each?
- What is the level for this role, and what is the compensation range for it?

> [!TIP]
> In the final round it is fine to ask: "Is there anything in my background that gives you hesitation for this role?" It gives you a chance to answer a concern while you are still in the room. Avoid questions whose answers are on the careers page.

### Salary and offer basics

The offer conversation is part of the process, and handling it well is expected at senior level.

| Topic | What to do |
| --- | --- |
| Research | Know the market range for the level and location from several sources before the first recruiter call |
| Expected salary asked early | Give a researched range for the level, or ask for their band first: "What is the range for this level?" |
| Level | Confirm the level in writing. It decides pay bands, scope and future promotions more than the first salary does |
| Total compensation | Compare base, bonus, equity (vesting, cliff, refreshers) and benefits, not base alone |
| Remote across borders | Ask about the employment model (employee, employer of record or contractor), currency, tax responsibility, equipment and expected time-zone overlap |
| Negotiation | Negotiate on the written offer, with specific reasons: market data, a competing offer, the scope discussed |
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
> **No numbers, or numbers you cannot defend.** "It went well" is not a result. ANR rate, crash rate, build time, startup time, review turnaround, conversion, people promoted: pick one you can explain, including where it was measured.

> [!TRAP]
> **A technical deep dive instead of a story.** In a behavioral round, five minutes on `SupervisorJob` semantics loses the interviewer. Give one sentence of technical detail, then move to what you did with people and decisions. Offer to go deeper if they want.

## Interview questions

The model answers below are templates. Square brackets mark the facts you replace with your own; the structure, the order and the kind of detail are what make them strong.

### Q1. Opening: Tell me about yourself.

**What they assess:** whether you can summarise your career in a way that is relevant to this role, in 90 seconds to two minutes.

**Model answer (fill in):** "I am an Android engineer with [N] years of experience, the last [N] as a [senior engineer or lead] at [type of company]. I work mostly in Kotlin with coroutines, Flow and Compose, and I have a solid Java and View background from [older codebase context]. Recently I [one headline achievement with a number, for example led the move to a modular build that cut incremental builds from X to Y seconds]. I also [a leadership fact: run the release process, mentor N engineers, own the design system]. Before that I [one earlier role in one sentence]. I am looking for [what this role offers: a larger product, a platform focus, a lead role], which is why this position interested me."

**Why it works:** present, past, future, with one number and one leadership fact. Do not walk through every job.

### Q2. Ownership: Tell me about a time you took responsibility for something outside your role.

**What they assess:** ownership of outcomes rather than tasks, and making the fix permanent.

**Model answer (fill in):** "Situation: pull request CI for our Android app took [N] minutes and about [one in N] runs failed on flaky instrumented tests. Nobody owned CI; everyone re-ran jobs. Task: I was a feature engineer, but I estimated it cost the team about [N] hours a week, so I proposed to fix it. Actions: I agreed [N weeks] with my manager by showing that estimate. I found the flakiest tests from CI history and quarantined [N] of them to a nightly job, enabled the remote build cache and configuration cache, made PRs run only the tests of affected modules, and sharded instrumented tests with Gradle Managed Devices. I wrote a short page on how a test gets out of quarantine. Result: CI dropped to [N] minutes and flaky failures to under [X percent]. Reflection: the important step was making it owned: I set up a rotating weekly CI owner so it did not depend on me."

**Red flag:** doing it secretly, or a fix that decayed as soon as you moved on.

### Q3. Ownership: What is the achievement you are most proud of?

**What they assess:** what you value, and the scope of your impact.

**Model answer (fill in):** "The [offline-first mode, Compose migration, modular build] for [product]. Situation: [users lost drafts when the network dropped; it was the top support category]. Task: I owned the technical design and rollout on Android and coordinated with backend on [idempotency keys and conflict handling]. Actions: I wrote a proposal comparing [two sync approaches], chose [Room as the single source of truth with an outbox drained by WorkManager], built the data layer, and rolled it out per feature behind flags. I paired with [an engineer] who then owned the sync engine. Result: [offline-related tickets fell by X percent], [completed submissions rose by Y percent]. What I am proudest of is that [the engineer I paired with] now leads that area."

### Q4. Ownership: Tell me about a time you noticed a risk others missed.

**What they assess:** foresight, and acting on a risk early and proportionately.

**Model answer (fill in):** "Situation: [N months] before Play's target SDK deadline, our plan was a one-line `targetSdk` bump in the last sprint. Task: I was not the release owner, but I had read the behaviour changes for the new level. Actions: I built a branch with the new target and ran our UI tests on the new OS version. [N] flows broke: [for example, screens that relied on activity recreation for a configuration change, and a background audio feature]. I wrote a one-page risk note with the list, an estimate, and a proposal to start [N weeks] earlier, and shared it with the release owner before raising it in planning. Result: the work was scheduled, we shipped the new target [N weeks] before the deadline with [no related crashes]. Reflection: I turned it into a standing task: a named owner starts each target upgrade when the platform beta lands."

### Q5. Conflict: Tell me about a disagreement with a teammate on a technical decision.

**What they assess:** productive disagreement, fairness to the other view, and commitment after the decision.

**Model answer (fill in):** Use the strong answer above as the pattern: stakes, both views stated fairly, criteria agreed before scoring, a time-boxed spike or measurement, the outcome (even if it was their idea), and the habit you formed. Close with: "Once we decided, I committed fully and [reviewed their implementation, wrote the ADR] so the decision stuck."

**Red flag:** "I was right and eventually they saw it", or escalating to a manager as the first step.

### Q6. Conflict: Tell me about working with someone you found difficult.

**What they assess:** empathy, professionalism, and looking for causes before judging.

**Model answer (fill in):** "Situation: a [backend or iOS] engineer often rejected API change requests from Android late in the sprint, which blocked our releases. Task: I needed endpoints for [feature] and the relationship was getting tense. Actions: I asked for a one-to-one instead of arguing in tickets. I learned they were measured on [backend stability] and kept getting surprise requests. We agreed that Android would share API needs at sprint planning with a draft schema, and they would review within [N days]. I checked in after two sprints to see whether it worked for them. Result: late rejections stopped and [feature] shipped on time. Reflection: the behaviour came from incentives and surprise, not attitude. I now look for the incentive before I decide someone is difficult."

### Q7. Conflict: Tell me about a time you disagreed with your manager.

**What they assess:** managing up respectfully, using data, and committing if the answer stays no.

**Model answer (fill in):** "Situation: my manager wanted to [rewrite the app in Compose / move to a cross-platform framework] within [one quarter]. Task: I thought the risk was too high and wanted to propose an alternative. Actions: I asked what goal it served: [faster feature delivery]. I gathered data on [where feature time actually went: build times, review delays, legacy screens]. I proposed [an incremental plan: design system and new screens in Compose first, migration on touch], with a checkpoint after [N weeks] and a metric. I presented it one to one before the planning meeting, framed in their goal. Result: they agreed to the incremental plan; at the checkpoint, [feature lead time had dropped X percent]. Reflection: framing it in their goal mattered more than my technical argument. If they had said no, I would have committed and asked for the checkpoint anyway."

### Q8. Failure: Tell me about a time you failed.

**What they assess:** self-awareness, plain ownership and a lasting change.

**Model answer (fill in):** Use the startup migration outline above as the pattern: the change you made, the cost to users in numbers, how fast you mitigated (halted rollout, flag), how you found the root cause (Perfetto, vitals, the crash reporter), the fix, and the specific practice you introduced afterwards. End with evidence the practice held: "In the [N] releases since, [no regression of that kind / the gate caught N issues before 5 percent rollout]."

**Red flag:** blaming QA or an OEM, a trivial failure, or no change afterwards.

### Q9. Failure: Tell me about a production incident you were involved in.

**What they assess:** calm under pressure, mitigation before diagnosis, communication and follow-through.

**Model answer (fill in):** "Situation: [N hours] after a release reached [X percent], the crash rate on [Android version or OEM] jumped to [Y percent]. Task: I was [release owner or on call]. Actions: I halted the staged rollout first and turned off [the feature flag], which stopped new crashes within [time]. I posted a status to product and support with the impact and the next update time, and repeated it every [N hours]. With the mapping file I found the crash in [a code path calling an API missing on that OEM's build / a serialization change hitting old cached data]. I shipped a fix with a higher `versionCode` to [1 percent], watched it for [N hours], then resumed. I led a blameless postmortem. Result: [users affected], [time to mitigate], [time to fix]. Reflection: the action items I made sure got done were [a rollout gate on crash rate, a test for old cached data, a device in the test matrix], and [evidence they held]."

### Q10. Failure: Tell me about a decision that turned out to be wrong.

**What they assess:** judgement under uncertainty, and telling a bad decision from a bad outcome.

**Model answer (fill in):** "Situation: [N years ago] I recommended [an MVI framework / a custom navigation layer / a reactive library] for the app. Task: I owned the decision. My reasoning then: [consistency and the team knew it]. What I missed: [the learning curve for new hires, its upgrade path, how it fit Compose]. How I noticed: [onboarding took twice as long; an upgrade blocked our Kotlin version bump]. Actions: I wrote a superseding ADR, admitted the mistake to the team plainly, and planned a gradual exit: new features without it, old ones migrated when changed. Result: [after N months, X percent of screens moved; onboarding time back to Y]. Reflection: I now include exit cost and upgrade history in every dependency decision, and I put a review date in each ADR."

### Q11. Influence: Tell me about a time you convinced another team to change how they work.

**What they assess:** influence through evidence, and making the change cheap for others.

**Model answer (fill in):** "Situation: Android and iOS sent analytics events with different names and properties, so product could not compare funnels across platforms. Task: I had no authority over iOS or the data team. Actions: I quantified the cost [N analyst hours a week reconciling events], proposed one event schema in a shared repository with generated Kotlin and Swift code, built the Android side first as proof, and paired with an iOS engineer who saw the value early. I wrote a migration guide so adopting it took [about a day per module]. Result: within [N quarters], [X percent] of events came from the shared schema and product dropped the manual reconciliation. Reflection: people adopted it because it removed their pain and cost little, not because it was a better design."

**Red flag:** getting a manager to mandate it.

### Q12. Ambiguity: Tell me about a project where the requirements were unclear.

**What they assess:** structuring ambiguity and reducing risk early.

**Model answer (fill in):** "Situation: leadership asked us to 'make the app feel faster', with no target. Task: I led the Android side. Actions: I turned it into measurable questions: cold start TTID and TTFD, slow frames on the home feed, and the ANR rate. I measured on our low-end reference device with Macrobenchmark and from Android vitals, and found [startup spent N ms initialising SDKs in `Application.onCreate`, and the feed waited on three sequential requests]. I proposed three changes ranked by impact and effort, agreed a target [TTID under X ms at the 90th percentile] with product, and shipped the riskiest one first behind a flag. Result: [startup down X percent, slow frames down Y percent, a small measurable rise in session length]. Reflection: the most valuable step was turning a feeling into three numbers everyone agreed on."

### Q13. Ambiguity: Tell me about a decision you made without enough data.

**What they assess:** judgement, reversibility and setting a checkpoint.

**Model answer (fill in):** "Situation: we had to choose [a push provider / a maps SDK / a payments SDK] before [deadline], without production data on [reliability or cost at our scale]. Task: I owned the recommendation. Actions: I separated what was reversible. I wrapped the choice behind our own interface in one module, so switching would cost [days, not weeks]. I chose [option] on the evidence we had and set a checkpoint at [N weeks] with a metric [delivery rate, error rate, latency]. Result: at the checkpoint [it held / it did not, and switching took N days because of the wrapper]. Reflection: when data is missing, making the decision cheap to reverse is worth more than more analysis."

### Q14. Ambiguity: Tell me about a time priorities changed in the middle of a project.

**What they assess:** adaptability, protecting the team from churn, and salvaging value.

**Model answer (fill in):** "Situation: [N weeks] into [a redesign of the profile area], leadership moved the team to [a partner integration with a fixed date]. Task: I led the Android squad. Actions: I asked for the reason and the date so I could explain it to the team, not just relay it. I wrote down where the redesign stood and merged what was finished behind a flag so nothing rotted on a branch. I told the team plainly what was paused, why, and when we would revisit it. I reused [the new components we had built] in the integration. Result: we shipped the integration on [date], and the paused work resumed [N weeks] later with [X percent] already done. Reflection: merging behind a flag instead of parking a branch is what made the switch cheap."

### Q15. Mentoring: Tell me about someone you helped grow.

**What they assess:** coaching rather than doing, and pride in others' success.

**Model answer (fill in):** "Situation: [engineer] was a mid-level Android engineer who wanted to reach senior but had never led a design. Task: I was their lead. Actions: we agreed two goals: lead a technical design and run a release. I gave them [the kapt to KSP migration of N modules] with a clear outcome. I reviewed their proposal with questions instead of rewriting it. We had a 30-minute check-in every week, and I gave specific feedback after each milestone. I made sure they presented the build-time results to the mobile group. Result: they shipped it in [N weeks], ran the next [N] releases, and were promoted [N months] later. Reflection: the hardest part for me was not stepping in when they were slower than I would have been."

**Red flag:** "I told them what to do and they did it."

### Q16. Mentoring: Tell me about a time you gave difficult feedback.

**What they assess:** courage, care, and feedback about behaviour rather than character.

**Model answer (fill in):** "Situation: a senior engineer on my team left harsh review comments, and two newer engineers had started avoiding asking for reviews. Task: as lead, I had to address it without losing a strong engineer. Actions: I met them privately within the week. I described specific comments and their effect [reviews delayed, people avoiding them], not their character. I asked for their view: they were frustrated by the same mistakes recurring. We agreed on changes: explain the why, label comments as blocking or nit, and turn the repeated issues into detekt or lint rules, which they wrote. I checked in after two weeks. Result: review turnaround improved, the rules removed [N] recurring comments, and the newer engineers asked them for reviews again. Reflection: early, specific and private feedback is kinder than waiting for a performance review."

### Q17. Mentoring: Tell me about an underperforming teammate.

**What they assess:** fairness, looking for causes, clear expectations and follow-through.

**Model answer (fill in):** "Situation: [an engineer] had missed [N] commitments in a row and their PRs needed many review rounds. Task: as their lead I needed to understand why and agree a path. Actions: I met them one to one and asked before telling. Part of it was [unclear ownership on a vague task], part was [a gap in coroutines and testing], and part was [something personal they chose to share]. I fixed what was mine: smaller tasks with written acceptance criteria. For the skill gap we agreed a plan: pairing twice a week on [coroutine and Flow testing], and one PR a week reviewed together. I wrote the expectations down, with a review date in [N weeks]. Result: [by the review date their PRs needed far fewer rounds and they delivered N commitments on time / it did not improve and we moved to a formal plan with HR support, handled respectfully]. Reflection: most underperformance I have seen had a cause I could change, and writing expectations down protected both of us."

### Q18. Delivery under pressure: Tell me about a very tight deadline.

**What they assess:** prioritisation, scope negotiation and protecting quality where it matters.

**Model answer (fill in):** "Situation: [a partner launch / a Play policy deadline / an event] meant [feature] had to be live by [date], [N weeks] away, and our estimate was [longer]. Task: I led the Android delivery. Actions: I broke the work into slices, found the critical path, and planned Play review time and a staged rollout into the schedule. With product I split it into must-have for launch and follow-up, for example [only one payment method at launch]. I kept unit and UI tests on the critical flow and shipped behind a flag so we could turn it on at the exact moment. Result: we were ready [N days] early, launched on [date] with a crash rate of [X percent], and shipped the follow-up [N weeks] later. Reflection: afterwards I pushed for [a shared release calendar with partnerships] so the next deadline came with more notice."

**Red flag:** "We worked every weekend and skipped tests", told as a success.

### Q19. Delivery under pressure: Tell me about a time you missed a deadline.

**What they assess:** honesty, early warning and learning.

**Model answer (fill in):** "Situation: I estimated [feature] at [N weeks]. Task: I owned the estimate and delivery. What happened: [an SDK we depended on had no support for our `minSdk` / the design had states nobody had specified, such as offline and large font scale]. Actions: when I saw the risk in [week N], I told product the same day with three options: [cut X, move the date by N days, add a person to Y], and the cost of each. They chose [option]. Result: we shipped [N days] late with full scope [or on time with reduced scope]. Reflection: the risk was knowable. I now run a short spike on any unfamiliar SDK before estimating, and give estimates as ranges with the main risk named."

### Q20. Disagreeing with product: Tell me about a time you pushed back on a product request.

**What they assess:** collaboration, translating technical cost into business terms, and offering options instead of a flat no.

**Model answer (fill in):** "Situation: product wanted [an autoplaying video header on the home screen] in the next release. Task: I was responsible for the home screen. Actions: I asked what goal it served: [engagement with new content]. I measured the cost on our low-end reference device: [startup up X ms, memory up Y MB, more slow frames], and noted it would conflict with users who disable animations and with TalkBack. I offered alternatives: [a static header with tap to play, or autoplay only on Wi-Fi and high-end devices], and suggested an A/B test. Result: we shipped [the tap-to-play version] as an experiment; it reached [X percent] of the expected engagement with no startup regression, and product kept it. Reflection: product did not need a no; they needed the cost in their terms and a cheaper way to reach the goal."

### Q21. Disagreeing with product: Tell me about a time you shipped something you disagreed with.

**What they assess:** disagree and commit, without passive resistance.

**Model answer (fill in):** "Situation: product decided to [require sign-in before browsing], which I thought would hurt conversion. Task: I led the Android work. Actions: I raised my concern once, with data from [a previous experiment], and suggested measuring it. The product owner went ahead because of [a business reason such as a partner requirement]. I committed: we built it properly, and I added analytics on the sign-in step so we would see the effect. Result: [conversion dropped X percent at that step]; with the data, product agreed to [guest browsing] [N] releases later. Reflection: committing fully and measuring changed the decision faster than continuing to argue would have."

### Q22. Feedback: Tell me about the most useful critical feedback you have received.

**What they assess:** openness to feedback and evidence of change.

**Model answer (fill in):** "My manager told me that in design discussions I [jumped to my solution too quickly, and quieter engineers stopped contributing]. My first reaction was to defend it, because my solutions were usually accepted, but that was exactly the problem. I changed two habits: I ask everyone for options before giving mine, and I write proposals so people can respond in writing. [N months] later my peer feedback mentioned that design reviews had become more open, and [a junior engineer's] proposal was chosen over mine for [project]."

**Red flag:** feedback that is really a compliment, or "I disagreed with it."

### Q23. Collaboration: How do you work with a team spread across time zones?

**What they assess:** written communication, autonomy and fairness to people in other zones.

**Model answer (fill in):** "Situation: my Android team was split across [N] time zones with [N hours] of overlap, and decisions kept waiting a day for a meeting. Task: as lead I owned how the team worked. Actions: I moved decisions to writing: proposals and ADRs with a comment deadline, PR descriptions with screenshots so reviews did not need a call, and a written daily update instead of a stand-up for those outside the overlap. I protected the overlap for the things that need conversation: design discussions and one-to-ones. I rotated the inconvenient meeting times so the same people did not always pay. Release handovers got a checklist so the release owner could change zones mid-rollout. Result: [review turnaround fell from X to Y hours], [decisions no longer waited for a meeting]. Reflection: good written habits helped the co-located people as much as the remote ones."

### Q24. Closing: Why are you leaving, and why this role?

**What they assess:** motivation, and whether you are moving towards something rather than only away.

**Model answer (fill in):** "I have learned a lot at [current company], especially [a specific growth area]. I am looking for [larger scale, a lead role, deeper platform work, a product I care about], and this role offers that because [two specifics you learned in the process: the team's Compose and modularisation plans, the product's scale, the scope of the role]. I want my next few years to be about [your goal], and from what I heard today this team needs exactly that."

**Red flag:** criticising your current employer, or an answer that would fit any company.

## Problem solving

### Problem 1: Fix a weak answer

A candidate answers "Tell me about a time you improved performance" like this:

> "Our app was slow, so we did a lot of optimisation. We used Baseline Profiles, fixed some recompositions in Compose, moved stuff off the main thread and the app got much faster. Everyone was happy with it."

List what is wrong, then rewrite it as a STAR(R) template.

#### Solution

What is wrong: no situation or stakes ("slow" for whom, measured how?), "we" throughout so the candidate's part is invisible, a list of techniques with no reasoning about why each was chosen, no numbers, no source for the result ("everyone was happy"), and no reflection.

Rewrite (template):

> "Situation: our cold start TTID on [a low-end reference device] was [X ms], and Android vitals flagged slow cold starts on [N percent] of sessions. Task: I owned the startup work for [N weeks]. Action: I measured first with a Macrobenchmark startup test and a Perfetto trace, which showed three costs: [SDK initialisation in `Application.onCreate`, a synchronous preferences read, and unprofiled Compose code on the first screen]. I moved two SDKs to lazy initialisation behind App Startup, replaced the synchronous read with DataStore and a cached first frame, and added a Baseline Profile generated by the Gradle plugin. I put the startup test in nightly CI with a budget. Result: TTID fell to [Y ms] at the 90th percentile, and vitals stopped flagging slow starts. Reflection: I should have added the CI budget first; the same SDK cost crept back once before the budget caught it."

The structure fixes everything: one owner, measurement before change, each technique tied to a measured cost, a number with its source, and a lasting change.

### Problem 2: Map questions to your eight stories

You have one story per row of the eight core stories table. An interviewer asks these five questions in one round: "Tell me about a risk others missed", "Tell me about a decision you made without enough data", "Tell me about someone you helped grow", "Tell me about a time you protected quality against pressure", "How have you improved practices beyond your team?" Assign a story to each so that no story is used twice, and say what you would emphasise.

#### Solution

| Question | Story | What to emphasise |
| --- | --- | --- |
| A risk others missed | Story 5, leading through ambiguity, or Story 2 if the incident had a warning sign you raised | The moment you saw the risk and how early you raised it |
| A decision without enough data | Story 3, disagreement with a peer, told from the decision angle | The reversible design (a wrapper or flag) and the checkpoint |
| Someone you helped grow | Story 7, growing someone | Coaching instead of doing, and their visible result |
| Protecting quality against pressure | Story 4, disagreement with product | The cost in product terms and the options you offered |
| Improving practices beyond your team | Story 8, influence without authority | Making adoption cheap and the adoption number |

The principle: each story is built to cover three or four themes, so you choose the angle per question. If two questions in one round pull towards the same story, tell it once and use the next-best story for the second question, because repeating a story in the same round looks like a thin bank. If a question maps to no story, that theme is the gap to prepare before the next interview.

### Problem 3: Cut a five-minute story to two and a half minutes

Your incident story runs five minutes: 120 seconds on the product and team, 80 seconds on how the bug was found technically, 70 seconds on what you did, 30 seconds on the result and nothing on reflection. Redistribute the time and say what to cut.

#### Solution

Target for a 150-second answer, using the STAR(R) shares:

| Part | Before | After | What changes |
| --- | --- | --- | --- |
| Situation and task | 120 s | 25 s | Keep stakes and your role; drop the org chart and product history |
| Technical diagnosis | 80 s | 15 s | One sentence of mechanism ("a serialization change met old cached data"); offer more if asked |
| Actions | 70 s | 70 s | Keep all of it, in order: mitigate, communicate, diagnose, fix, postmortem, all with "I" |
| Result | 30 s | 20 s | Two numbers: time to mitigate and users affected |
| Reflection | 0 s | 20 s | The process change and evidence it held |

Almost all of the cut comes from context and technical detail, never from actions or reflection. Rehearse with a timer; most people need three run-throughs before a story lands consistently under three minutes. Keep the technical detail ready for the follow-up "how did you find it?", where it earns credit instead of eating the answer.

## Recap

- Use STAR(R): about 30 seconds of situation and task, half the answer on your actions, then a number and a reflection.
- Say "I" for your actions and "we" only for context.
- Prepare eight core stories with the templates; each should answer three or four themes.
- Map every theme in the question bank to a story before the interview; a theme with no story is your gap.
- Prepare for the follow-ups: your specific part, options considered, the other person's view, how you measured, what you would change.
- Match story scope to the level: lead stories show impact beyond your own code.
- Know where every number came from: vitals, the crash reporter, Macrobenchmark, CI, analytics.
- Failure stories need a real cost, plain ownership and a lasting change; conflict stories need fairness and commitment.
- Ask two or three tailored questions per round, and confirm the level before negotiating money.
- Negotiate on the written offer, on total compensation, honestly.
