---
title: Senior Engineering Questions
summary: Technical leadership questions with model answers, from ADRs and choosing state management to migrations, incidents, performance budgets, release management and aligning stakeholders.
level: senior
tags: [leadership, architecture, process, mentoring, release, senior]
checked: 2026-12-23
---

## Overview

Senior and lead interviews include a round, or a large part of the hiring manager conversation, that is neither coding nor behavioral. It asks how you run engineering: how you make and record technical decisions, how you set code standards, how you handle tech debt, migrations, estimates, incidents and releases, and how you work with product, design and backend.

These questions have no single correct answer, but they have clear wrong ones: answers that are only opinions, only process, or only "I". A strong answer shows a repeatable approach, names the trade-offs, gives a concrete example with numbers, and shows that you make the team better rather than being its bottleneck.

## How senior questions are evaluated

Interviewers usually score these questions against a few dimensions. Knowing them helps you put the right details in each answer.

| Dimension | What they listen for | Weak signal |
| --- | --- | --- |
| Judgement | Options considered, criteria, a decision with reasons | "We always use X" |
| Scope | Impact beyond your own code: team, product, company | Only your own tickets |
| Communication | Writing things down, aligning people, explaining to non-engineers | Decisions made in a corridor |
| Execution | Plans, milestones, rollout, measurement | Big-bang changes, no metrics |
| Growing others | Mentoring, delegation, raising the bar through review | Doing everything yourself |
| Ownership | Incidents, follow-ups, saying "I got this wrong" | Blaming other teams |

A reliable answer shape for any of these questions is **context, approach, example, result, lesson**. Keep the context to two sentences. Spend most of the time on your approach and a real example.

```mermaid
flowchart LR
  A["Context: 2 sentences"] --> B["Approach: how I decide"]
  B --> C["Example: a real case"]
  C --> D["Result: numbers"]
  D --> E["Lesson: what I changed"]
```

> [!SENIOR]
> The difference between senior and staff answers is usually scope. A senior engineer describes how they made a good decision for their team. A staff engineer describes how they made it easy for several teams to make good decisions without them: templates, guardrails, tooling, and defaults.

## Code examples

Leadership answers land better when you can show the artifacts you use. Three are worth having ready.

### An ADR template

An **Architecture Decision Record** (ADR) is a short document that records one significant decision, its context, the options and the consequences. Keep ADRs in the repository, numbered, and never edit an accepted one; supersede it with a new one.

| Section | What goes in it |
| --- | --- |
| Title and number | "ADR 014: Use Riverpod 3 for new features" |
| Status | Proposed, Accepted, Superseded by ADR NNN |
| Context | The problem and the forces: team size, constraints, deadlines |
| Options considered | Two to four realistic options, each with pros and cons |
| Decision | The choice, in one or two sentences |
| Consequences | What becomes easier, what becomes harder, migration cost |
| Review date | When to check whether the decision still holds |

### Analysis options as code standards

Most review comments about style should be lint failures, not human opinions. A shared `analysis_options.yaml` moves that debate out of review.

```yaml
# analysis_options.yaml shared by every package in the monorepo
include: package:flutter_lints/flutter.yaml

analyzer:
  language:
    strict-casts: true       # No implicit downcasts from dynamic.
    strict-inference: true   # Fail when a type cannot be inferred.
    strict-raw-types: true   # No List without a type argument.
  errors:
    unused_import: error
    dead_code: error

linter:
  rules:
    - avoid_print                 # Use the app logger.
    - unawaited_futures           # Flags futures not awaited inside async functions.
    - use_build_context_synchronously
    - prefer_final_locals
    - always_declare_return_types
```

### A feature flag guard for gradual rollout

Releases and migrations become safe when new code paths ship dark and turn on gradually.

```dart
/// Remote-config backed flags, with safe defaults when config is unavailable.
abstract interface class FeatureFlags {
  bool isEnabled(Flag flag);
}

enum Flag {
  newCheckoutFlow(defaultValue: false),
  flutterRideHistory(defaultValue: false);

  const Flag({required this.defaultValue});
  final bool defaultValue;
}

class CheckoutEntry {
  const CheckoutEntry(this._flags);
  final FeatureFlags _flags;

  // One decision point per feature keeps the old path deletable later.
  String route() => _flags.isEnabled(Flag.newCheckoutFlow) ? '/checkout/v2' : '/checkout';
}
```

## Pitfalls and interview traps

> [!TRAP]
> **Answering with process only.** "We do two-week sprints and story points" says nothing about you. Interviewers want your judgement: when you deviated from the process and why.

> [!TRAP]
> **The hero story.** "I stayed up all weekend and rewrote it myself" sounds like ownership but signals a bottleneck. A lead answer explains how the team delivered and what you changed so the weekend was not needed next time.

> [!TRAP]
> **Rewrites as the default fix.** Proposing a full rewrite for tech debt or a migration is a red flag unless you can explain why incremental replacement is impossible. Interviewers know most rewrites run late and ship regressions.

> [!TRAP]
> **Blaming other teams.** "Backend kept breaking the API" needs to turn into what you did: contract tests, versioning, a shared schema, a joint review.

> [!WARNING]
> Do not claim metrics you cannot explain. If you say crash-free sessions went from 98.9 to 99.7 percent, expect "how was that measured and what moved it?"

## Interview questions

### Q1. How do you make and record significant technical decisions?

I separate decisions by how reversible they are. Reversible, local decisions are made by whoever owns the code, in the PR. Hard-to-reverse or cross-team decisions, such as the state management approach, the navigation library, a networking layer or the module structure, get a written proposal and an **ADR**.

My process: write a one-to-two page proposal with the problem, constraints, two to four real options and a recommendation; share it asynchronously with a deadline for comments; hold one short meeting only for open disagreements; then record the outcome as an ADR in the repository. The ADR includes the consequences and a review date, so the decision can be revisited deliberately rather than relitigated in every PR.

Example: when we had three ways of doing dependency injection in one app, I wrote an ADR comparing them on testability, compile-time safety and migration cost, picked one, and added a lint and a code template so new code followed it by default. Review comments about DI dropped to almost none within a month.

### Q2. How would you choose a state management approach for a team?

I choose by team and product constraints, not by popularity. The criteria I use:

| Criterion | Question |
| --- | --- |
| Testability | Can business logic be tested without widgets? |
| Explicitness | Can a new engineer find where state changes and why? |
| Async handling | How does it model loading, error, retries and cancellation? |
| Scale | Does it support feature modules and scoped state without global singletons? |
| Team familiarity | What does the team already know, and what is the hiring market? |
| Ecosystem health | Maintenance, documentation, tooling, upgrade path |

Then I run a short spike: build one real feature, with tests, in the top two candidates. For a large team with many engineers and strict review, I lean to **BLoC** because events and states are explicit and easy to audit, and the patterns are uniform. For a smaller team that values less boilerplate and strong compile-time dependency wiring, **Riverpod 3** with `Notifier` and `AsyncNotifier` is a good fit. The Flutter team's own MVVM guidance with `ChangeNotifier` view models is a solid, dependency-light baseline. What matters most is one approach per app, documented in an ADR, with templates and examples.

> [!SENIOR]
> Add the migration story: "If the app already uses Provider, I would not stop the world. New features use the chosen approach, existing features migrate when they are touched for other reasons, and we track the percentage of screens migrated."

### Q3. What code review standards do you set, and how do you keep reviews fast?

I set standards in three layers. First, **automate** everything mechanical: formatting, lints, analysis, tests and a size check run in CI, so no human comments on style. Second, a short **written guide** of what reviewers focus on: correctness, state and lifecycle bugs, error handling, test coverage of logic, naming, and whether the change fits the architecture. Third, **norms**: PRs under about 400 changed lines where possible, a clear description with screenshots for UI, and a first review within one working day.

I ask reviewers to label comments by weight, for example blocking, suggestion and nit, so authors know what must change. I also review the reviews: if one person blocks everything, or approvals are rubber stamps, I address it directly. Reviews are also the main mentoring channel, so I explain the "why" in comments rather than only the fix.

### Q4. How do you handle tech debt?

I treat tech debt as a product decision, not a moral one. First I make it **visible**: a debt register with each item's impact in terms the business understands, such as slower feature delivery, crash rate, onboarding time or incident risk. Then I **prioritise** by cost of delay: debt in code we change every sprint matters, debt in stable code we never touch can wait.

I use three mechanisms: fix small debt as part of feature work (leave the code better than you found it), reserve a steady share of capacity, typically 15 to 20 percent, for planned debt work, and run occasional focused projects for large items with a clear before and after metric. I avoid "debt sprints" that stop all feature work, because they are hard to justify and the debt comes back.

Example: our build took 14 minutes in CI. I framed it as about 40 engineer-hours lost per week, got two sprints of capacity, split the app into packages so only changed packages were tested, and cached dependencies. CI time dropped to 5 minutes, and product agreed because the cost was concrete.

### Q5. How would you migrate a large native app to Flutter?

Incrementally, with **Add-to-App**, never as a big-bang rewrite. The steps I follow:

1. **Decide the boundary.** Start with a self-contained, high-change feature area with few native dependencies, such as settings, history or onboarding. Avoid the core flow first.
2. **Build the platform foundation.** A shared Flutter module, a pre-warmed `FlutterEngine` (or an engine group for several Flutter entry points), typed native-to-Flutter APIs with Pigeon, shared auth and networking so the user is not asked to log in twice, analytics parity, and a design system in Flutter that matches native.
3. **Navigation contract.** Define how native opens Flutter screens and how Flutter returns results or opens native screens. Keep it to a small, typed set of routes.
4. **Ship behind flags.** Each migrated screen ships with a flag and a staged rollout, compared against the native version on crash rate, latency and business metrics.
5. **Measure overhead.** Track app size, memory and first-frame time for Flutter screens. Engine warm-up and memory are the usual surprises.
6. **Delete native code** once a Flutter screen has been at 100 percent for a release or two. Migration is not done until the old path is gone.

```mermaid
flowchart LR
  A["Pick a contained feature"] --> B["Engine, Pigeon APIs, shared auth"]
  B --> C["Ship behind a flag"]
  C --> D["Staged rollout and compare metrics"]
  D --> E["Delete native path"]
  E --> A
```

> [!SENIOR]
> Name the organisational side: native engineers need a path to learn Flutter, ownership of shared platform code must be clear, and both stacks have to be supported for months. Budget for that explicitly in the plan.

### Q6. How do you estimate work, and how do you handle a missed estimate?

I estimate in ranges, from a breakdown, with risks called out. I break the work into pieces no bigger than two or three days, estimate each, add explicit time for unknowns such as a new SDK, platform-specific work and review cycles, and give a range: "three to four weeks, with the payments SDK as the main risk". For high-uncertainty work, I propose a short spike first and estimate after it.

When an estimate is slipping, I say so as soon as I know, not at the deadline. I bring options: cut scope, move the date, or add a specific resource, with the trade-off of each. Then I look at why it slipped, for example an unknown we could have spiked, and adjust how we estimate.

### Q7. How do you mentor junior and mid-level engineers?

I tailor mentoring to the person's next step. With juniors, I give well-scoped tasks with a clear definition of done, pair on the first one in a new area, and use code review to explain principles, not just fixes. With mid-level engineers, I give ownership of a feature end to end, including the technical design, and coach rather than direct: I ask questions that lead them to the issue instead of pointing at it.

I agree two or three growth goals with each person and look for work that serves them. I also make sure growth is visible: they present their designs, write the ADR, or lead the incident review. Example: I paired a mid-level engineer with me on our image-caching redesign, then had them lead the rollout. They presented it at the engineering demo, and it became their promotion case.

### Q8. How do you approach hiring for a mobile team?

I design the loop around the work the role does. For a senior Flutter engineer, that means a practical live-coding task close to real work, a deep-dive conversation on internals and trade-offs, a design round, and a behavioral round. I avoid puzzle-only rounds that test something the job does not need.

Every interviewer gets a written rubric with what "strong", "acceptable" and "concerning" look like, and writes feedback before seeing others' feedback to avoid anchoring. In debriefs I push for evidence: "what did they say or do that shows that?" I also treat candidate experience as part of the job: clear expectations up front, prompt feedback, and an interviewer who is prepared.

### Q9. How do you work with backend, design and product?

I involve them early and make contracts explicit.

- **Backend:** agree on the API contract before both sides build, with a schema such as OpenAPI as the source of truth, generated clients where possible, and contract tests. I push for mobile-specific needs early: pagination, partial responses, idempotency keys, error codes the app can act on, and versioning, because mobile clients stay installed for years.
- **Design:** a shared design system with tokens, so design and code use the same names. I review designs for states they forgot (empty, error, offline, long text, accessibility sizes) before implementation.
- **Product:** I translate technical options into cost, risk and time, and offer alternatives rather than a flat no. I join discovery for features with real technical risk.

Example: we kept shipping app fixes for API changes. I proposed that every API change touching mobile include a mobile reviewer and a contract test in the backend pipeline. Breakages caused by API changes dropped to near zero over the next quarter.

### Q10. Tell me about how you handle production incidents and postmortems.

During an incident my priorities are: mitigate first, then diagnose, then fix. For mobile, mitigation options are different from backend because you cannot roll back installed apps. So I make sure we have them ready in advance: remote config and feature flags to turn features off, staged rollouts we can halt, server-side kill switches, a forced-upgrade mechanism for severe cases, and code push such as Shorebird where the team has adopted it.

After mitigation, I lead or support a **blameless postmortem**: a timeline, the impact in numbers, the root cause and contributing factors, what went well, and action items with owners and dates. "Blameless" means we ask why the system allowed the mistake, not who made it. I follow up on the action items, because a postmortem without follow-up is just a story.

Example: a new camera feature crashed for users on one Android OEM's devices. We halted the staged rollout at 10 percent within an hour from crash alerts, turned off the feature by flag, and shipped a fix in two days. The postmortem added that OEM's devices to our pre-release device matrix and added crash-free sessions as an automatic gate on rollout expansion.

### Q11. How do you set and enforce performance budgets?

A **performance budget** is a measurable limit the app must stay within, checked automatically. I pick a few metrics users feel: cold start time to first meaningful frame, frame build and raster time at the 90th and 99th percentile on a reference mid-range Android device, app download size, and memory on key screens.

Then I make the budgets visible and enforced. Size is checked in CI on every PR with Flutter's size analysis output, and a PR that grows the app by more than an agreed threshold needs an explicit approval. Startup and frame metrics come from integration test runs on real devices and from production telemetry. Budgets are owned: when one is breached, the change that breached it is investigated before more work lands. Without enforcement, budgets are just wishes.

### Q12. How do you manage mobile releases?

I aim for a predictable **release train**: a fixed cadence such as weekly or every two weeks, a branch cut on a fixed day, a short stabilisation window, and staged rollout. Features that are not ready ship dark behind flags rather than holding the train.

The rollout itself is staged, for example 1, 10, 50 and 100 percent over several days on Google Play (the App Store's phased release has fixed steps over seven days, which I can pause), with automatic gates on crash-free rate, ANR rate and key business metrics. Every release has an owner who watches dashboards and can halt it. Hotfixes follow the same pipeline with an expedited path. I also maintain a minimum supported version policy with a forced-upgrade flow, because old versions accumulate and constrain backend changes.

### Q13. How do you measure engineering quality on a mobile team?

I use a small balanced set, and I look at trends, not single numbers:

| Area | Metrics |
| --- | --- |
| Stability | Crash-free users and sessions, ANR rate, fatal errors per release |
| Performance | Cold start, slow and frozen frames, app size |
| Delivery | Lead time from merge to users, release frequency, rollout halts |
| Code health | CI duration and flakiness, test coverage of business logic, lint violations |
| Team | Review turnaround, onboarding time to first PR |

I avoid metrics that are easy to game when used as targets, such as raw coverage percentage or story points. The goal is to spot problems early and to justify investment, not to rank engineers.

### Q14. When and how do you say no?

I say no when a request conflicts with a higher priority, creates unacceptable risk, or has a cheaper way to reach the same goal. But I rarely say a flat no. I say "not like this" or "not now", with an alternative: a smaller first version, a later date, or a trade-off such as dropping another item.

I make the cost concrete: "Adding offline editing for this release means moving the payments work by three weeks, or shipping it read-only now and editable next month." Then the decision goes to whoever owns that priority, usually product, with the facts. Saying no well is about protecting the team's focus and quality while keeping trust.

### Q15. How do you align stakeholders who disagree on a technical direction?

First I make sure everyone agrees on the problem and the goals, because most disagreements are really about different goals. Then I write the options down with explicit criteria and let people comment asynchronously, which gives quieter people a voice and separates the argument from the person. I meet the key stakeholders one-to-one before any group meeting, to understand their concerns and avoid surprises.

If there is still no consensus, I make sure there is a clear decision owner and a deadline, and I commit to the decision once it is made, even if it was not my preference, while recording the concerns in the ADR. I also propose a review point with a metric, so a disputed decision can be checked against reality rather than argued forever.

## Recap

- Shape every answer as context, approach, example, result, lesson; most time goes to approach and example.
- Write significant decisions down: a short proposal, asynchronous comments, then an ADR with consequences and a review date.
- Choose state management by explicit criteria and a spike, then enforce one approach with templates and lints.
- Automate mechanical review rules; humans review correctness, lifecycle, tests and architecture.
- Treat tech debt as cost of delay, make it visible in business terms, and reserve steady capacity.
- Migrate to Flutter incrementally with Add-to-App, flags, staged rollouts and deleting the old path.
- Mobile incidents need pre-built mitigations: flags, halted rollouts, kill switches, forced upgrade.
- Performance budgets only work when measured in CI and on real devices and owned by someone.
- Say "not like this" or "not now" with a costed alternative, and commit once a decision is made.
