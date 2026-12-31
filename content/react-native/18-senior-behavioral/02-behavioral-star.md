---
title: Behavioral Interviews and the STAR Method
summary: STAR(R) in depth for a senior mobile lead interviewing for React Native roles, ten core stories as fill-in templates including cross-platform decisions and learning a new stack, how to tell native and Flutter stories in a React Native loop, a question bank, strong vs weak answers, questions to ask, offer basics, and 20 model answers.
level: senior
tags: [behavioral, star, leadership, cross-platform, communication, negotiation, senior]
checked: 2026-12-23
---

## Overview

Behavioral rounds ask what you have done, not what you would do: "Tell me about a time you disagreed with a technical decision." The assumption behind them is that past behaviour is the best available predictor of future behaviour. For senior and lead mobile roles this round often decides the level of the offer, because it is where interviewers see scope, judgement and how you treat people under pressure.

Strong engineers lose this round for one reason: they improvise. They pick a story on the spot, spend two minutes on background, say "we" throughout and forget the result. The fix is preparation: a small bank of well-built stories you can adapt to almost any question, told in a structure the interviewer can score.

React Native roles add two themes that native-only loops rarely probe as hard. The first is **cross-platform judgement**: when you chose (or rejected) a shared-code approach, how you handled the native boundary, how you balanced platform parity against speed. The second, for candidates moving from native iOS, Android or Flutter, is **learning and credibility**: how quickly you become effective in a new stack, and how you lead people who know the new stack better than you do. This page prepares both.

It covers the STAR(R) structure and how interviewers probe it, ten core stories as fill-in templates, how to tell stories from another stack in a React Native interview, a question bank by theme, strong and weak versions of the same answer, questions to ask each kind of interviewer, the basics of the offer conversation, and 20 questions with model answers.

## How it works under the hood

### STAR(R)

**STAR** stands for Situation, Task, Action, Result. Senior candidates add a second R for **Reflection**: what you learned and what you do differently now. The reflection moves an answer from mid-level to senior, because it shows the experience changed your behaviour.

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

A trained interviewer digs until they find evidence for a rating. Prepare for these follow-ups when you build each story:

| Follow-up | What it is checking |
| --- | --- |
| "What did you specifically do?" | Whether "we" hides a small personal part |
| "What options did you consider?" | Judgement, not luck |
| "How did the other person react?" | Empathy and whether you understood their view |
| "How do you know it worked?" | Whether the result is measured or assumed |
| "What would you do differently?" | Self-awareness; "nothing" is a red flag |
| "What happened after you left the project?" | Whether the change lasted without you |
| "How would that work in React Native?" | For stories from another stack: whether your judgement transfers |

Follow-ups are a good sign. Interviewers who have already decided "no" usually stop asking.

### What interviewers score

| Signal | Evidence they want |
| --- | --- |
| Ownership | You took responsibility beyond your task and followed through |
| Judgement | You weighed options and made a reasonable call with incomplete information |
| Collaboration | You worked through others and handled disagreement respectfully |
| Influence | You changed decisions or behaviour without formal authority |
| Growth | You learned from mistakes and feedback, learned new stacks, and grew other people |
| Impact | The result mattered to users or the business, and it was measured |
| Scope | The size of the problem matches the level you are interviewing for |

### Calibrating scope to the level

The same story can be rated mid-level or staff depending on its scope. Pick stories that match the role.

| Level | Typical story scope | Example |
| --- | --- | --- |
| Mid-level | A feature or a bug you owned | Fixed a stale-closure bug that showed old prices |
| Senior | A feature area, a cross-functional project, an incident | Led offline mode for the app, with backend and design |
| Lead | A team's practices and people | Introduced an upgrade cadence and OTA release policy for the mobile team |
| Staff | Several teams or the whole mobile organisation | Defined the cross-platform strategy and shared packages used by mobile and web |

> [!SENIOR]
> For lead roles, at least half of your stories should have impact beyond your own code: a practice that outlived your involvement, a decision several teams adopted, people you grew into new responsibilities. A brilliant solo fix is a senior story, not a lead story.

### Telling stories from another stack

If your best stories are from Flutter, native iOS or native Android, use them. Behavioral rounds score judgement, ownership and leadership, which do not depend on the framework. But help the interviewer map the story to their world, in one or two sentences, without turning the answer into a lecture.

1. **Tell the story in its own terms.** Do not translate every detail; "we used Bloc" is fine.
2. **Bridge once, at the end of the action or in the reflection.** "In React Native the same problem shows up as rows re-rendering from a context provider; the fix has the same shape: narrow the subscription."
3. **Show the principle, not the API.** Interviewers want to hear that you diagnose before you change, measure, and make the fix stick.
4. **Keep one or two genuinely React Native stories.** Even a sample app, a native module you wrote, or a migration spike counts, as long as you are honest about its scope.

> [!TIP]
> Prepare one sentence that describes your background crisply so you do not have to re-explain it in every round: "Most of my production work is native iOS and Flutter architecture at scale; I have been working in React Native for the last few months and I bring the native and architecture side to React Native teams."

## Code examples

There is no code in this round, but there are artifacts worth building before the interview: a story bank, fill-in templates and a map from questions to stories.

### The ten core stories

Prepare these ten. Each one should answer three or four themes, so ten stories cover almost any question.

| No. | Story | Themes it covers | Mobile shapes that work well |
| --- | --- | --- | --- |
| 1 | Biggest technical achievement | Impact, ownership, judgement | Architecture change, modularisation, offline sync, a migration without a feature freeze |
| 2 | A cross-platform or framework decision | Judgement, influence, ambiguity | Choosing React Native, Flutter or native for a product; a brownfield adoption; deciding against sharing code |
| 3 | A failure you owned | Failure, growth, ownership | A release or OTA update that caused a crash spike or broke a flow |
| 4 | Disagreement with a peer | Conflict, influence | State library, navigation, Expo vs bare, writing something natively |
| 5 | Disagreement with product or design | Conflict, prioritisation | Scope vs quality, platform parity vs speed, an animation that hurt performance |
| 6 | Leading through ambiguity | Ambiguity, judgement | "Make the app faster", an unclear migration path, a new platform requirement |
| 7 | Delivery under pressure | Deadlines, prioritisation | A launch event, a store policy deadline, a partner SDK integration |
| 8 | Growing someone | Mentoring, leadership | An engineer promoted, a web engineer who became the team's native expert |
| 9 | Influence without authority | Influence, scope | Backend adopting contract-first APIs, another team adopting a release process |
| 10 | Learning a new stack fast | Learning, adaptability, humility | Becoming effective in React Native, Flutter or a new native framework, and leading people who knew it better |

### Fill-in templates

Fill each template with your own facts. Write bullet notes, not a script, and practise telling each story out loud in two to three minutes. The brackets show the kind of detail that makes a story credible.

**Story 1: biggest technical achievement**

- Headline: "I [changed what], which [improved metric] from [X] to [Y] for [N users or N engineers]."
- Situation: [product and scale], [team size], [the pain in numbers: crash rate, startup time, CI time, delivery time].
- Task: I owned [the design, the rollout, the decision], and it was hard because [no feature freeze, several teams, old devices, upgrade constraints].
- Actions: I [measured the problem], [wrote a proposal comparing options A and B], [built a reference implementation], [rolled out incrementally behind a flag or module by module], [brought in engineer X to own part Y].
- Result: [metric before and after], [secondary benefit], [adoption by other teams].
- Reflection: I would [start measuring earlier, involve backend earlier, split the rollout further].

**Story 2: a cross-platform or framework decision**

- Headline: "I led the decision to [adopt, reject, limit] [React Native, Flutter, shared code] for [product], and [outcome a year later]."
- Situation: [the product], [existing teams and code: web app, native teams], [the business pressure].
- Task: I was asked to [recommend, decide, run the spike], and the risk was [platform features, performance, hiring, existing investment].
- Actions: I [defined criteria with product and engineering], [ran a time-boxed spike on the riskiest feature], [talked to the teams who would live with it], [wrote an ADR with the trade-offs and what we would keep native], [planned the boundary and ownership].
- Result: [delivery speed, parity, crash rate, hiring], [what stayed native and why].
- Reflection: [what I would weigh differently now, for example upgrade cost or native ownership].

**Story 3: a failure you owned**

- Headline: "A change I shipped caused [impact] for [N percent of users] for [duration]."
- Situation: [release or OTA update], [the change], [why it looked safe].
- Task: I was [the author, the reviewer, the release owner].
- Actions: I [rolled back the update, paused the rollout, turned off the flag] within [time], [communicated to whom], [found the root cause with crash reports, source maps, a reproduction], [shipped a fix].
- Result: [time to mitigate], [users affected], [fix time].
- Reflection: the process change I made was [a runtime-version check, a staged OTA rollout with crash thresholds, a test on the oldest binary], and since then [evidence it worked].

**Story 4: disagreement with a peer**

- Headline: "[Peer] and I disagreed about [decision], and we resolved it with [criteria, a spike, data]."
- Situation: [the decision and its stakes].
- Task: I [owned the area, was the reviewer, was asked to recommend].
- Actions: I [stated their position fairly, including what was right about it], [proposed criteria], [ran a time-boxed spike or measured], [brought in a third view if stuck].
- Result: [the decision, possibly theirs], [the outcome later].
- Reflection: [how I now resolve technical disagreements faster].

**Story 5: disagreement with product or design**

- Headline: "Product wanted [X] by [date]; I proposed [Y], which kept the goal and protected [quality, performance, accessibility, platform conventions]."
- Situation: [the request], [the constraint it hit].
- Task: I [owned the estimate, the feature, the technical recommendation].
- Actions: I [asked for the goal behind the request], [quantified the cost], [offered two or three options with trade-offs], [let the owner of the priority decide].
- Result: [what shipped], [business metric], [relationship afterwards].
- Reflection: [I now join discovery earlier, review designs for missing states and both platforms].

**Story 6: leading through ambiguity**

- Headline: "Given only [vague goal], I defined [metric] and delivered [result]."
- Actions: I [clarified the user outcome], [listed assumptions], [built the riskiest part first], [showed a prototype after N days], [set a checkpoint].

**Story 7: delivery under pressure**

- Headline: "We had [N weeks] for [deliverable] because [external reason]; we shipped on [date] by cutting [scope], not [quality]."
- Actions: I [broke down the work], [found the critical path, including store review time], [negotiated scope], [protected tests on the critical flow], [kept native changes early so later fixes could go over the air if needed].

**Story 8: growing someone**

- Headline: "I helped [engineer, level] go from [state] to [state] in [months]."
- Actions: I [agreed goals with them], [gave stretch work matched to the goal], [coached instead of directing], [gave regular specific feedback], [made their work visible].

**Story 9: influence without authority**

- Headline: "I got [N teams] to adopt [practice or tool] without being their manager."
- Actions: I [found the pain they felt], [built a small proof], [made adoption cheap with templates or scripts], [found an early adopter], [measured and shared the result].

**Story 10: learning a new stack fast**

- Headline: "I went from [no experience] in [stack] to [shipping X, leading Y] in [weeks or months]."
- Situation: [why the change was needed], [what the team already knew].
- Task: I had to [become productive, review others' code, make decisions] in a stack where [others knew more than me].
- Actions: I [mapped it to what I knew and wrote down where the mapping broke], [built something real], [paired with the strongest people in the new stack and asked naive questions early], [contributed where my background was strongest, for example native modules or release], [made decisions only after I could explain the mechanism].
- Result: [time to first production change], [what I owned after N months], [a decision I made that held up].
- Reflection: [what I do now when learning anything new, for example writing a concept map first].

### Question bank by theme

Map each question to one of your ten stories before the interview. If a theme has no story, that is the gap to fill first.

| Theme | Typical questions | Best stories |
| --- | --- | --- |
| Ownership | A time you went beyond your role; your proudest achievement; something you fixed nobody asked you to | 1, 3, 9 |
| Technical judgement | A hard technical decision; a decision you made with incomplete data; a technology you chose | 1, 2, 6 |
| Cross-platform | Why or why not React Native; platform parity vs speed; keeping something native | 2, 5 |
| Conflict | A disagreement with a peer, a manager, product or design | 4, 5 |
| Failure | A time you failed; a wrong decision; a missed deadline | 3, 7 |
| Influence | Convincing another team; changing your manager's mind; driving adoption | 2, 9 |
| Ambiguity | Unclear requirements; a vague goal; a problem nobody owned | 6, 2 |
| Mentoring | Someone you grew; difficult feedback you gave | 8 |
| Delivery | A tight deadline; trading scope for time; a launch | 7 |
| Learning | Learning something new quickly; working outside your expertise | 10, 2 |
| Incidents | A production incident; an outage you led | 3 |

### Strong vs weak: the same story told twice

The question: "Tell me about a time you disagreed with a teammate."

**Weak answer**

> "We argued about whether to use Redux or Zustand. I thought Redux was obviously outdated and Zustand was simpler. My colleague wanted Redux because they had used it for years. We went back and forth in the PR and eventually the tech lead picked Zustand, so I was right and it worked fine."

Why it is weak: no stakes, "obviously outdated" with no criteria, the other view is not stated, someone else settled it, no result, no reflection.

**Strong answer**

> "Situation: we were rebuilding the checkout of a React Native app used by about [N] customers a day, and the existing Redux store held everything, including server data. Task: I was the tech lead for the rebuild. A senior colleague wanted to keep Redux everywhere for consistency; I wanted to move server data to TanStack Query and keep a small client store. Action: I wrote down what was right in their view: a second pattern costs onboarding time and splits debugging tools. I proposed three criteria, stale-data bugs, code size and debuggability, and suggested a one-week spike where we built the cart screen both ways. Result: the query version was about half the code and removed a class of stale-price bugs, but their concern about debugging was real, so we kept Redux Toolkit for the small client state, with devtools, and wrote an ADR describing which state goes where. Checkout stale-price tickets went from several per sprint to none in the following quarter. Reflection: the spike ended a two-week debate in five days. I now propose a time-boxed spike with written criteria as soon as a disagreement repeats itself."

Why it is strong: real stakes, the other view stated fairly and partly adopted, criteria, a cheap experiment, a number, a lasting habit.

The question: "Tell me about a time you failed."

**Weak answer**

> "Honestly, my biggest weakness is that I am a perfectionist, so I sometimes spend too long on code quality."

Why it is weak: a disguised strength, no event, no cost, no change.

**Strong answer outline**

> "I approved an OTA update that renamed a method on one of our native modules in the JavaScript wrapper, assuming the matching native change had shipped in every binary. It had not: users on the previous store version crashed at launch. Crash-free sessions dropped by about [X] points within an hour. I rolled the channel back to the previous bundle within [N] minutes and the crash rate recovered as users relaunched. The root cause was that our runtime version was a manual string that nobody had bumped. I moved us to a runtime version computed from a fingerprint of the native project, so a bundle can never reach a binary with different native code, and added a CI job that launches the oldest supported binary with each new bundle. We have not had a compatibility crash since."

### Strong vs weak: answering "Why should we hire you without React Native production experience?"

**Weak answer**

> "I have used React a bit and it is similar to Flutter, so I will pick it up quickly. Mobile is mobile."

Why it is weak: dismissive of the gap, no evidence, and "similar to Flutter" without saying where it differs invites a hard follow-up.

**Strong answer**

> "Most of what makes a senior engineer valuable on your team is architecture, native integration, performance, release and leading people, and I have done those at scale for [N] years in native iOS and Flutter. I have also done the work to be fluent in React Native: I built [an app] with Expo, TanStack Query and Reanimated, wrote a Turbo Native Module in Swift and Kotlin, and I can explain where my Flutter intuition is wrong, for example reference equality in state updates and effect cleanup. Where I would still be learning is ecosystem depth, so in the first month I would pair with your strongest React engineers in review and take a task at the native boundary, where I can contribute immediately."

### Questions to ask your interviewers

Ask two or three in each round, matched to the person. Good questions show seniority and give you information you need to decide.

**Hiring manager**

- What does success look like in this role after six months and after a year?
- What is the biggest problem the mobile team faces right now, and why has it not been solved yet?
- How are technical decisions made, and what happens when people disagree?
- How do you support growth towards staff engineer or engineering manager?

**React Native engineers on the team**

- Which React Native version are you on, and how long did the last upgrade take?
- Do you use Expo and Continuous Native Generation, or maintain the native projects by hand?
- How much native code is there, and who owns it?
- What is your state management approach, and what would you change?
- How do OTA updates and store releases work together, and what happened the last time a release went wrong?
- If you had a month with no feature work, what would you fix?

**Product and design partners**

- How early are engineers involved in product discovery?
- How do you decide between platform-specific behaviour and identical behaviour on iOS and Android?
- How do design, mobile and backend agree on edge cases such as offline, errors and accessibility?

**Engineering leadership or skip-level**

- How does mobile fit into the company's strategy for the next two years?
- Is React Native a long-term bet here, and how is that decision revisited?
- How is investment split between features and platform health?

**Recruiter**

- What are the stages left, and when will I hear back after each?
- What is the level for this role, and what is the compensation range for it?

> [!TIP]
> In the final round it is fine to ask: "Is there anything in my background that gives you hesitation for this role?" If you are crossing stacks, this gives you a chance to address the React Native experience question directly, with evidence, while you are still in the room.

### Salary and offer basics

The offer conversation is part of the process, and handling it well is expected at senior level.

| Topic | What to do |
| --- | --- |
| Research | Know the market range for the level and location from several sources before the first recruiter call |
| Expected salary question early | Give a researched range for the level, or ask for their band first: "What is the range for this level?" |
| Level | Confirm the level in writing. The level decides pay bands, scope and future promotions more than the first salary does |
| Total compensation | Compare base, bonus, equity (vesting schedule, cliff, refreshers) and benefits, not base alone |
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
> **Overclaiming React Native experience.** Saying "I have used React Native for years" when it was a weekend prototype is found out with one follow-up about effects or the native boundary, and it colours every other answer. State your real scope and show depth through what you built and understood.

> [!TRAP]
> **Underselling native or Flutter experience.** The opposite mistake: apologising for your background. Architecture, release, native integration, performance and leadership are exactly what many React Native teams lack. Say so with evidence.

> [!TRAP]
> **Framework tribalism in stories.** "Flutter was obviously better so I pushed for it" or "native is always better" makes you sound like a risk in a React Native team. Tell framework stories as decisions with criteria, and include what the other option did better.

> [!TRAP]
> **A failure that is secretly a success.** "I work too hard" or a failure with no real cost signals low self-awareness. Choose a real mistake with a real cost, own it plainly and spend most of the time on what you changed.

> [!TRAP]
> **Hypothetical answers.** "I would talk to them and find a compromise" answers a different question. Behavioral questions want one specific past event. If you have no example, say so and give the closest real one.

> [!TRAP]
> **Badmouthing.** Calling a colleague, manager, former employer or another framework's community incompetent makes you look like the problem. Describe the situation and the other view fairly.

> [!TRAP]
> **Too much context, no numbers.** Situation and task together should take about 30 seconds, and "it went well" is not a result. Crash-free rate, startup time, upgrade time, review turnaround, conversion, people promoted: pick one you can defend.

> [!WARNING]
> Keep confidential details out. Do not name clients that are not public, internal revenue, unreleased products or security issues. Use relative numbers ("crashes fell by about 80 percent") and generic descriptions ("a large consumer marketplace", "a global retail client").

## Interview questions

Each answer shows what the interviewer assesses, a model answer shape to fill with your own facts, and the red flag to avoid.

### Q1. Opening: Tell me about yourself.

**What they assess:** clarity, level, and whether your story leads naturally to this role.

**Model answer (fill in):** Use present, past, proof, purpose in about two minutes. "I am a [title] leading [scope: mobile architecture, N engineers, N users]. I started in [native iOS or Android], moved to [cross-platform], and for the last [N] years I have owned [architecture, release, platform] for [product type]. Two things I am proud of: [achievement with a number] and [achievement with a number]. I am now focusing on React Native because [the role's scope, the native boundary, web and mobile sharing], and I have [built X, written a native module, studied the New Architecture in depth] to get ready."

**Red flag:** a chronological CV walk, or a story that does not explain why React Native and why now.

### Q2. Ownership: Tell me about a time you took responsibility for something outside your role.

**What they assess:** whether you act on problems you see, and whether you follow through.

**Model answer (fill in):** "Nobody owned [upgrades, the release pipeline, flaky end-to-end tests, crash triage]. It was costing [N days per release, a crash rate of X]. I [measured it], [proposed an owner and a process], [did the first round myself while documenting it], and [handed it to a rotation]. Result: [metric]. It still runs without me, which is how I know it worked."

**Red flag:** a story where you took over someone else's work without talking to them, or where the change stopped when you moved on.

### Q3. Ownership: What is the achievement you are most proud of?

**What they assess:** scope, technical depth and impact.

**Model answer (fill in):** Use story 1. Choose something with both technical depth and people impact, for example an offline-first sync layer, a migration without a feature freeze, or a modularisation. Spend most of the time on the hardest decision and the trade-off you made. End with a number and what others now do because of it. If the story is from Flutter or native, add one sentence on how the same design maps to React Native.

**Red flag:** a list of achievements with no depth, or a feature described only by its screens.

### Q4. Cross-platform: Tell me about a time you chose, or rejected, a cross-platform approach.

**What they assess:** judgement with incomplete information, fairness to options, and thinking beyond engineering.

**Model answer (fill in):** Use story 2. "The question was whether [product] should be built with [React Native, Flutter, native]. I set criteria with product and engineering: [web sharing, platform look and feel, OS features, hiring, release speed]. I ran a [two-week] spike on [the riskiest feature]. The decision was [X], with [these parts kept native]. A year later, [delivery speed, crash rate, parity, hiring outcome]. What I would weigh more now is [upgrade and native ownership cost, which we underestimated]."

**Red flag:** a decision made by preference or by whatever the loudest person wanted, or no mention of what stayed native.

### Q5. Conflict: Tell me about a disagreement with a teammate on a technical decision.

**What they assess:** productive disagreement, fairness to the other view, and commitment after the decision.

**Model answer (fill in):** Follow the strong answer above: stakes, both views stated fairly, explicit criteria, a time-boxed spike or measurement, the outcome (even if it was their idea), and the habit you formed. Close with: "Once we decided, I committed fully, and I [wrote the ADR, reviewed their implementation] so the decision stuck."

**Red flag:** "I was right and eventually they saw it", or escalating to a manager as the first step.

### Q6. Conflict: Tell me about working with someone you found difficult.

**What they assess:** empathy, maturity, and whether you can work through people rather than around them.

**Model answer (fill in):** Describe the behaviour, not the person: "[A colleague] rejected most PRs from the new team with short comments." Then what you did to understand them: "I asked for a one-to-one and learned they had been paged for three incidents caused by unreviewed native changes." Then what changed: "We wrote a review checklist together and added code owners for native files, so their concern was covered by process instead of by blocking." Result and reflection: "Review time dropped from days to hours, and I now look for the incentive behind difficult behaviour first."

**Red flag:** describing someone as lazy, toxic or incompetent, or a story where nothing changed.

### Q7. Failure: Tell me about a time you failed.

**What they assess:** honesty, ownership, and whether you change your behaviour.

**Model answer (fill in):** Use story 3. A real failure with a real cost, owned in the first sentence. Spend most of the time on mitigation, root cause and the process change, for example the OTA compatibility story above, and end with evidence that the change worked.

**Red flag:** a disguised strength, a failure caused entirely by others, or no lasting change.

### Q8. Failure: Tell me about a decision that turned out to be wrong.

**What they assess:** judgement over time and the ability to reverse course.

**Model answer (fill in):** "I chose [a library, an architecture, a navigation approach, a shared-code boundary] because [reasons that were sound at the time]. After [N months], [the signal: upgrade blocked, performance issue, team confusion]. I [wrote a short reassessment, proposed a migration path, owned the cost]. What I changed in how I decide: [I now score native dependencies for upgrade risk, set a review date in every ADR, prototype the hardest case first]."

**Red flag:** defending the decision to the end, or blaming the library's maintainers for your choice.

### Q9. Influence: Tell me about a time you convinced another team to change how they work.

**What they assess:** influence without authority, and empathy for the other team's priorities.

**Model answer (fill in):** Use story 9. "Backend shipped breaking API changes that crashed older app versions about [N] times a quarter. I could not tell them how to work, so I [showed the cost in their terms: incidents, hotfixes, users stuck on old versions], [proposed contract-first OpenAPI with generated clients and a compatibility check in their CI], [built the first version of the check myself], and [found one backend team to pilot it]. After the pilot, [adoption across N teams], and breaking-change incidents went to [near zero]."

**Red flag:** "I escalated to their manager", or a change that only helped your team.

### Q10. Influence: Tell me about a time you changed your manager's mind.

**What they assess:** courage, data, and respect for the decision owner.

**Model answer (fill in):** "My manager wanted to [skip the React Native upgrade for two quarters, rewrite the app, ship a feature without offline support]. I [agreed with the goal], [quantified the risk: falling out of the supported versions, a blocked SDK, a support cost], [offered options with costs], and [asked for a decision with a review date]. We [did a smaller version], and [the result]. If they had decided the other way, I would have committed and documented the risk."

**Red flag:** going around your manager, or making it a win-lose story.

### Q11. Ambiguity: Tell me about a project where the requirements were unclear.

**What they assess:** how you create clarity and make progress before everything is known.

**Model answer (fill in):** Use story 6. "The goal was '[make the app feel faster]'. I [turned it into metrics: cold start on a mid-range Android, JS frame drops on the feed], [measured a baseline], [listed the top three causes from profiles], [fixed the cheapest high-impact one first to build trust], and [set a checkpoint with product after two weeks]. Result: [startup from X to Y seconds]. What I learned: [agree the metric before the work]."

**Red flag:** waiting for perfect requirements, or building a big solution before checking it solves the real problem.

### Q12. Ambiguity: Tell me about a decision you made without enough data.

**What they assess:** comfort with uncertainty and reversible decision-making.

**Model answer (fill in):** "We had to choose [an offline storage engine, a navigation approach, an OTA provider after App Center's retirement] within [time]. I [listed what we knew and what we did not], [made the decision reversible by wrapping it behind our own interface], [set a signal that would trigger a review], and [decided]. Later, [what happened and whether the review was triggered]."

**Red flag:** pretending there was enough data, or freezing until there was.

### Q13. Learning: Tell me about a time you had to learn a new technology quickly.

**What they assess:** learning speed, humility, and whether you become useful fast.

**Model answer (fill in):** Use story 10. A strong version for a cross-stack candidate: "When I started working with React Native, I first wrote a concept map from Flutter and SwiftUI to React, and listed where the mapping broke: reference equality, effect cleanup, the JS thread not being the main thread. Then I built a small app end to end, including a native module, so I touched every layer. I asked the strongest React engineers to review my code harshly for a month. Within [N weeks] I shipped [a production change], and within [N months] I owned [the native boundary, the upgrade process]. What I do now with any new stack is write the concept map first, then build something real, then ask for hard reviews."

**Red flag:** "I read the docs and it was easy", or a learning story with no result.

### Q14. Learning: Tell me about leading people who knew more than you about a technology.

**What they assess:** humility, trust, and leadership that does not depend on being the expert.

**Model answer (fill in):** "When I joined [a team] as lead, [two engineers] had far more React experience than I did. I [asked them to own React conventions and reviews in that area], [focused my own effort on architecture, the native boundary, release and unblocking], [learned from their reviews of my code openly], and [made decisions with them, not for them, through ADRs]. Result: [delivery, retention, one of them promoted]. Reflection: a lead's job is to make the best decisions happen, not to have every answer."

**Red flag:** pretending to be the expert, or abdicating decisions entirely.

### Q15. Mentoring: Tell me about someone you helped grow.

**What they assess:** whether you develop people deliberately, and whether it worked.

**Model answer (fill in):** Use story 8. "A [web engineer] on the team was strong in React but avoided native code. We agreed a goal: own one native module end to end within a quarter. I paired with them on the first Turbo Native Module, then reviewed the second one only, then had them teach the team. They went on to [own the native boundary, get promoted], and we no longer had a single point of failure on native code."

**Red flag:** "I answered their questions", with no goal, plan or outcome.

### Q16. Mentoring: Tell me about a time you gave difficult feedback.

**What they assess:** candour with care, and whether the feedback changed behaviour.

**Model answer (fill in):** "A senior engineer's PRs were large and often merged with failing end-to-end tests, which caused [two production issues]. I gave feedback privately and soon after the event, describing the behaviour and its impact, not their character. I asked how they saw it, and learned they felt pressure to hit sprint goals. We agreed to split PRs and that I would talk to product about the pressure. Over the next month their PRs halved in size and [no further incidents]. I learned to look for the cause behind the behaviour before suggesting a fix."

**Red flag:** avoiding the feedback, delivering it publicly, or feedback with no follow-up.

### Q17. Delivery under pressure: Tell me about a very tight deadline.

**What they assess:** prioritisation, protecting quality where it matters, and planning around store realities.

**Model answer (fill in):** Use story 7. "We had [N weeks] to ship [feature] for [event or partner]. I [broke the work down], [found the critical path, including native changes and store review], [shipped native changes in an early store build so the rest could follow over the air if needed, within store rules], [cut scope with product: X and Y moved to a follow-up], and [protected end-to-end tests on the critical flow]. We shipped on [date], [metric], and the follow-up shipped [N weeks] later."

**Red flag:** "We worked every weekend" as the main action, or cutting tests silently.

### Q18. Disagreeing with product: Tell me about a time you pushed back on a product request.

**What they assess:** whether you protect users and the codebase while respecting product's ownership of priorities.

**Model answer (fill in):** Use story 5. "Product wanted [an identical custom date picker on both platforms, a heavy animation on the feed, a feature over the air that needed native changes]. I asked for the goal behind it, quantified the cost [performance on mid-range Android, accessibility, store policy risk], and offered options: [native pickers styled with our tokens, a lighter animation on the UI thread, a store release next week]. Product chose [option], [the result]. I now review designs early for platform behaviour and performance."

**Red flag:** "I told them it was not possible", or quietly building something different from what was agreed.

### Q19. Feedback: Tell me about the most useful critical feedback you have received.

**What they assess:** coachability and self-awareness.

**Model answer (fill in):** "My manager told me that in design discussions I [jumped to solutions before others had finished framing the problem / defended native approaches before hearing the cross-platform case]. It was uncomfortable because I thought I was being efficient. I started [writing the problem statement first, asking two questions before proposing anything], and [asked a peer to tell me when I slipped]. Six months later, [evidence: better proposals from others, a decision I would have missed]."

**Red flag:** feedback that is trivial, or that you dismiss.

### Q20. Closing: Why are you leaving, and why this role?

**What they assess:** motivation, fit, and whether you will stay.

**Model answer (fill in):** Forward-looking and short. "I have [taken our mobile architecture from X to Y]. I want [a React Native platform shared by several teams, a role where the native boundary and release are central, a product used at a bigger scale]. This role fits because [specific things you learned in the loop: their upgrade challenge, brownfield integration, their scale]." Never criticise a previous employer. If the move is about compensation or relocation, say so in one sentence and move on.

**Red flag:** complaints about your current team, or a generic answer that would fit any company.

## Recap

- Prepare ten stories, each covering several themes, and map every likely question to one of them before the interview.
- Use STAR(R): short situation and task, a long action told with "I", a result with a number, and a reflection that shows changed behaviour.
- React Native loops probe cross-platform judgement and, for cross-stack candidates, learning speed and credibility; prepare a story for each.
- Tell native and Flutter stories in their own terms and bridge once to React Native; show the principle, not the API.
- Be honest about the size of your React Native experience and specific about the depth you bring.
- Strong answers state the other view fairly, use criteria and cheap experiments, and end with a lasting change.
- Ask two or three questions in every round, matched to the interviewer: version and upgrades, Expo and native ownership, OTA and incidents.
- Handle the offer in writing, confirm the level, and compare total compensation.
