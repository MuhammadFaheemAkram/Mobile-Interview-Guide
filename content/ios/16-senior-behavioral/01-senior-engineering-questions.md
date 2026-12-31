---
title: Senior Engineering Questions
summary: Technical leadership questions for senior and lead iOS roles with model answers, from UIKit vs SwiftUI and Swift 6 migration to build times, crash spikes, minimum iOS versions, security reviews and cross-platform strategy.
level: senior
tags: [leadership, architecture, process, swift6, release, mentoring, senior]
checked: 2026-12-23
---

## Overview

Senior and lead iOS loops almost always include a conversation that is neither a coding exercise nor a pure behavioral round. The hiring manager or a principal engineer asks how you run iOS engineering: how you choose between UIKit and SwiftUI, how you would move a 400-file app to the Swift 6 language mode, what you do when crash-free sessions drop after a release, when you raise the minimum iOS version, and how you decide whether a team should go native, Flutter, Kotlin Multiplatform or React Native.

These questions have no single correct answer, but they have clear wrong ones. "We always use SwiftUI now" is an opinion. "We follow Scrum" is process. "I rewrote it over the weekend" is a hero story. A strong answer shows a repeatable way of deciding, names the trade-offs, gives a concrete example with numbers, and shows that the team gets better because of you rather than waiting on you.

This page gives you the frameworks behind good answers, a few artifacts worth being able to sketch (an ADR, a decision matrix, a package manifest for a Swift 6 migration, a performance test), the traps that cost senior candidates their level, and 22 questions with full model answers.

## How it works under the hood

### What the interviewer is actually scoring

Most companies score these conversations against a rubric with five to seven dimensions. The names vary; the signals are the same.

| Dimension | What they listen for | Weak signal |
| --- | --- | --- |
| Technical judgement | Options, explicit criteria, a decision with reasons, what you gave up | "SwiftUI is the future, so SwiftUI" |
| Platform depth | You know what is underneath: the compiler, the runtime, App Store mechanics | Only framework names |
| Scope | Impact beyond your own code: team, product, other platforms | Only your own tickets |
| Execution | Plans, milestones, flags, phased release, measurement | Big-bang changes, no metric |
| Communication | Written proposals, ADRs, explaining cost to product in their terms | Decisions made in a corridor |
| Growing others | Mentoring, delegation, defaults and tooling that scale you | You review every PR yourself |
| Ownership | Incidents, follow-ups, "I got that wrong" | Blaming backend, Apple or the previous team |

### The shape of a strong answer

Use the same five-part shape for nearly every question: **context, approach, example, result, lesson**. Keep the context to two sentences. Spend most of the time on how you decide and on one real example. End with a number and what you changed afterwards.

```mermaid
flowchart LR
  A["Context: two sentences"] --> B["Approach: criteria and options"]
  B --> C["Example: one real case"]
  C --> D["Result: a number"]
  D --> E["Lesson: what you changed"]
```

### Reversibility decides how much process a decision needs

The best single idea for these rounds is that the cost of a decision is mostly the cost of reversing it. Interviewers like candidates who match process to reversibility.

| Decision | Reversible? | Who decides | Artifact |
| --- | --- | --- | --- |
| Naming, small refactor, a helper type | Easily | The author, in the PR | PR description |
| A new SwiftPM dependency | Moderately | Owner plus one reviewer from the platform group | Dependency checklist |
| UI framework for new screens, architecture pattern, module structure | Hard | Proposal, comments, decision owner | ADR |
| Minimum iOS version, cross-platform strategy, persistence engine | Very hard | Lead with product and leadership sign-off | ADR plus rollout plan |

```mermaid
flowchart TD
  Q["New technical decision"] --> R{"Cheap to reverse?"}
  R -->|"Yes"| PR["Decide in the PR"]
  R -->|"No"| X{"Affects other teams or users?"}
  X -->|"No"| ADR["Short proposal and ADR"]
  X -->|"Yes"| BIG["Proposal, async review, decision owner, ADR, rollout plan"]
```

> [!SENIOR]
> The gap between senior and staff answers is usually scope. A senior engineer explains how they made a good decision for their team. A staff engineer explains how several teams now make good decisions without them: an app template, lint rules, a module generator, a dependency checklist, a CI gate. When you can, describe the default you created, not only the decision you made.

## Code examples

Leadership answers are more convincing when you can show the artifacts you use. These are worth being able to sketch on a whiteboard or describe precisely.

### An ADR template

An **Architecture Decision Record** records one significant decision: context, options, decision and consequences. ADRs live in the repository, are numbered, and are never edited after acceptance. A changed decision gets a new ADR that supersedes the old one.

| Section | What goes in it |
| --- | --- |
| Title and number | "ADR 021: New screens are built in SwiftUI with `@Observable` view models" |
| Status | Proposed, Accepted, or Superseded by ADR NNN |
| Context | The problem and the forces: minimum iOS version, team skills, deadlines |
| Options considered | Two to four realistic options with pros and cons |
| Decision | One or two sentences |
| Consequences | What gets easier, what gets harder, migration cost, who is affected |
| Review date | When to check whether the decision still holds, and with which metric |

### A decision matrix for UIKit vs SwiftUI on a feature

A weighted matrix turns a debate about taste into a debate about weights, which is a much shorter debate. Score each option 1 to 5, multiply by the weight.

| Criterion | Weight | SwiftUI | UIKit | Notes |
| --- | --- | --- | --- | --- |
| Delivery speed for this screen | 3 | 5 | 3 | Mostly forms and lists |
| Fine control of scrolling and layout | 2 | 3 | 5 | No custom collection layout needed |
| Minimum OS supports the APIs we need | 3 | 4 | 5 | iOS 17 minimum gives `@Observable` |
| Team familiarity | 2 | 4 | 5 | Two engineers new to SwiftUI |
| Testability of logic | 2 | 5 | 4 | View model is the same either way |
| **Weighted total** | | **51** | **52** | Within a few points, so the ADR default decides |

### A package manifest for an incremental Swift 6 migration

Each SwiftPM target can have its own language mode and isolation default, which is what makes an incremental migration possible. Feature modules that are UI code can default to the main actor; networking and data modules should stay `nonisolated` by default.

```swift
// swift-tools-version: 6.2
import PackageDescription

let package = Package(
    name: "AppModules",
    platforms: [.iOS(.v17)],
    products: [
        .library(name: "CheckoutFeature", targets: ["CheckoutFeature"]),
        .library(name: "Networking", targets: ["Networking"]),
    ],
    targets: [
        // Migrated UI module: Swift 6 mode, main actor by default (Swift 6.2+).
        .target(
            name: "CheckoutFeature",
            dependencies: ["Networking", "LegacyPayments"],
            swiftSettings: [
                .defaultIsolation(MainActor.self),
                .enableUpcomingFeature("NonisolatedNonsendingByDefault"),
                .enableUpcomingFeature("InferIsolatedConformances"),
            ]
        ),
        // Leaf module migrated first: Swift 6 mode, nonisolated by default.
        .target(name: "Networking"),
        // Not migrated yet: Swift 5 mode with complete checking as warnings.
        .target(
            name: "LegacyPayments",
            swiftSettings: [
                .swiftLanguageMode(.v5),
                .enableUpcomingFeature("StrictConcurrency"),
            ]
        ),
        .testTarget(name: "CheckoutFeatureTests", dependencies: ["CheckoutFeature"]),
    ]
)
```

In an Xcode project target the equivalent build settings are `SWIFT_VERSION`, `SWIFT_STRICT_CONCURRENCY` (`minimal`, `targeted`, `complete`), `SWIFT_DEFAULT_ACTOR_ISOLATION` and `SWIFT_APPROACHABLE_CONCURRENCY`.

### A performance budget as a test

A budget that is not checked automatically is a wish. XCTest performance tests with metrics and baselines turn launch time and memory into failing tests. They still use XCTest, not Swift Testing.

```swift
import XCTest

final class LaunchBudgetTests: XCTestCase {
    // Runs on a dedicated reference device in CI; baselines are stored in the .xcbaseline file.
    @MainActor
    func testColdLaunchStaysWithinBudget() {
        let options = XCTMeasureOptions()
        options.iterationCount = 5
        measure(metrics: [XCTApplicationLaunchMetric(waitUntilResponsive: true)], options: options) {
            XCUIApplication().launch()
        }
    }

    @MainActor
    func testFeedScrollMemoryAndHitches() {
        let app = XCUIApplication()
        app.launch()
        let feed = app.collectionViews["feed"]
        measure(metrics: [XCTMemoryMetric(application: app), XCTOSSignpostMetric.scrollingAndDecelerationMetric]) {
            feed.swipeUp(velocity: .fast)
        }
    }
}
```

### A pull request size rule in CI

Mechanical review rules belong in tooling, not in human comments. A small Danger rule is a common example.

```ruby
# Dangerfile: runs on every pull request in CI.
warn("Large PR: consider splitting it. Reviews of 400+ changed lines catch fewer bugs.") if git.lines_of_code > 400

changed_files = git.modified_files + git.added_files
has_app_changes = !changed_files.grep(/Sources\//).empty?
has_test_changes = !changed_files.grep(/Tests\//).empty?
warn("Source changed but no tests changed. Add tests or say why in the description.") if has_app_changes && !has_test_changes

fail("Please add a description with screenshots for UI changes.") if github.pr_body.length < 30
```

### A dependency scorecard

| Question | Pass condition |
| --- | --- |
| Do we need it? | Our own code would take more than a few days and carry real maintenance |
| Maintenance | Releases in the last six months, issues answered, more than one maintainer |
| Distribution | Swift Package Manager supported; source or signed XCFramework |
| Privacy | Ships a privacy manifest; signed if it is a binary on Apple's list of commonly used SDKs |
| Concurrency | Builds cleanly in Swift 6 mode, public types are `Sendable` where they should be |
| Footprint | Binary size, launch cost (static initialisers, `+load`, swizzling), transitive dependencies |
| Licence | Compatible with a closed-source commercial app |
| Exit plan | Wrapped behind our own protocol so it can be replaced in one module |

## Pitfalls and interview traps

> [!TRAP]
> **Answering with fashion.** "SwiftUI is the future" or "TCA is the best architecture" without criteria sounds junior. Name the constraints (minimum iOS version, team experience, the screens you are building), then decide.

> [!TRAP]
> **The weekend rewrite.** "I rewrote networking myself over a weekend" signals a bottleneck and a risk. A lead answer explains how the team delivered it incrementally, behind a flag, and what changed so nobody needed the weekend next time.

> [!TRAP]
> **Treating the App Store like a backend.** You cannot roll back an iOS release, a fix needs review, and old versions stay installed for years. Any incident or release answer that does not mention phased release, feature flags, server-side kill switches and a minimum supported version policy is missing the mobile part.

> [!TRAP]
> **Swift 6 migration by flipping the flag.** Switching `SWIFT_VERSION` to 6 on the whole app at once produces hundreds of errors and a stalled branch. Interviewers want to hear leaf modules first, complete checking as warnings, `@preconcurrency` at boundaries, and a tracked burn-down.

> [!TRAP]
> **Blaming other teams or Apple.** "Backend broke the API" and "Apple's review was slow" both need to turn into what you changed: contract tests, versioned endpoints, a release calendar that plans for review time.

> [!WARNING]
> Never claim a metric you cannot explain. If you say crash-free sessions went from 99.2 to 99.8 percent, expect "measured where, per session or per user, and what moved it?"

## Interview questions

### Q1. How do you choose between UIKit and SwiftUI for a team in 2026?

For new screens my default is SwiftUI, with UIKit where it is clearly the better tool, and I write that down as an ADR so it is not argued in every PR. The criteria that decide it are concrete.

First, **minimum iOS version**. With an iOS 17 minimum you get `@Observable`, `@Bindable`, `scrollPosition` and SwiftData, which removes most of the old SwiftUI pain. On iOS 15 or 16 the gap is much larger. Second, **the kind of screen**. Forms, settings, lists, onboarding and most detail screens are faster to build and easier to keep accessible in SwiftUI. Screens that need precise control of scrolling, custom collection layouts with very large data sets, complex text input or heavy gesture interplay are often still easier in UIKit with compositional layout and diffable data sources. Third, **team skills and hiring**: most iOS candidates now know SwiftUI, but debugging identity and invalidation problems needs experience.

Interop is cheap in both directions: `UIHostingController` and `UIHostingConfiguration` put SwiftUI inside UIKit, `UIViewRepresentable` goes the other way, and since iOS 26 UIKit tracks `@Observable` reads automatically, so one view model can drive both. The view model and domain layers should not care which UI framework renders them.

> [!SENIOR]
> Add the migration policy: existing UIKit screens move to SwiftUI only when they are being substantially changed anyway, and you track the share of screens in each framework. Nobody gets a quarter to "rewrite in SwiftUI" without a user-facing reason.

### Q2. How would you plan a Swift 6 language mode migration for a large app?

Incrementally, module by module, starting from the leaves of the dependency graph. The language mode is per module, which makes this possible.

1. **Measure.** Turn on `SWIFT_STRICT_CONCURRENCY = complete` in Swift 5 mode for every target. Nothing breaks, because the problems are warnings. Count them per module; that is the burn-down chart.
2. **Leaf modules first.** Models, utilities and networking have few dependants. Make value types `Sendable`, turn shared mutable singletons into actors or protect them with `Mutex` (iOS 18+) or a lock, then switch the module to Swift 6 mode so it cannot regress.
3. **Decide the isolation model.** With Swift 6.2 approachable concurrency, UI modules can use main-actor default isolation, which removes most of the noise in view and view model code. Heavy work is marked `@concurrent` explicitly.
4. **Handle boundaries honestly.** `@preconcurrency import` for third-party modules not yet annotated, `@preconcurrency` conformances for delegate protocols, and `nonisolated(unsafe)` or `@unchecked Sendable` only with a comment and a ticket. Those escapes are counted too.
5. **Lock in progress.** CI fails if a migrated module goes back to Swift 5 mode or adds a new `@unchecked Sendable` without review.

Example plan: 40 modules, two engineers part time, about one module per week, starting with the eight leaves. The app target and the oldest UIKit modules go last.

> [!SENIOR]
> The real risk is not compile errors but behaviour changes: code that used to run on a background queue now runs on the main actor, or the reverse. Pair the migration with hang monitoring (MetricKit and Xcode Organizer hang rate) so you catch it in production numbers, not in reviews.

### Q3. Your clean build takes 14 minutes and incremental builds take 90 seconds. How do you bring that down?

Measure first, then fix the biggest item, then stop regressions.

**Measure.** `xcodebuild -showBuildTimingSummary` and Xcode's build timeline show which targets and phases dominate. Add `-Xfrontend -warn-long-function-bodies=200` and `-Xfrontend -warn-long-expression-type-checking=200` to `OTHER_SWIFT_FLAGS` in a debug configuration to list slow type-checking hot spots.

**Usual causes and fixes:**

| Cause | Fix |
| --- | --- |
| One huge app target, so every change recompiles a lot | Split into SwiftPM modules with narrow public APIs; the app target becomes thin |
| Slow type inference in long expressions and big SwiftUI bodies | Explicit types, smaller view structs, extracted subviews |
| Run-script phases running on every build | Input and output files declared, skipped in debug where possible |
| Third-party code compiled from source on every clean build | Prebuilt XCFrameworks or a build cache such as Tuist or Bazel remote cache |
| Debug settings copied from release | `dwarf` instead of `dwarf-with-dsym`, incremental compilation mode, only the active architecture |
| Macro packages | Macros depend on swift-syntax, which is slow to build from source; use a toolchain with prebuilt swift-syntax and count the cost before adopting one |

**On CI** the levers differ: cache resolved packages and derived data where safe, split tests across simulators with test plans, and run only the tests of changed modules on pull requests.

Example result to aim for: incremental builds under 20 seconds for a change inside a feature module, and pull request CI under 10 minutes. Then add build time as a tracked metric so a new dependency or a giant view cannot silently undo it.

### Q4. When do you modularise an iOS app, and how do you draw module boundaries?

I modularise when the cost of a single target is visible: slow incremental builds, merge conflicts in the project file, features that reach into each other's internals, or more than two squads working in one codebase. For a three-person team on a young app, a single target with clean folders is often the right answer.

When I do split, I use layers with a strict dependency direction:

```mermaid
flowchart TD
  App["App target: composition root"] --> F1["Feature: Checkout"]
  App --> F2["Feature: Profile"]
  F1 --> I1["Checkout interface"]
  F2 --> I1
  F1 --> Core["Core: Networking, Persistence, DesignSystem"]
  F2 --> Core
  Core --> Foundation["Foundation utilities"]
```

Feature modules never import each other; they depend on small **interface modules** that contain protocols and models, and the app target wires implementations together. That keeps builds parallel and lets a feature be built in a demo app on its own. Each module has a clear owner, a public API reviewed like any API, and tests that run in isolation.

Tooling matters: SwiftPM local packages work well up to a few dozen modules; beyond that a generator such as Tuist or XcodeGen keeps the project consistent, and very large codebases move to Bazel. Dynamic versus static linking is a launch-time decision: many dynamic frameworks slow launch, so prefer static linking for most modules.

> [!SENIOR]
> Measure success: incremental build time, CI duration per pull request, and how many modules a typical feature PR touches. If most PRs still touch the Core module, the boundaries are wrong.

### Q5. Crash-free sessions dropped from 99.8 to 98.9 percent the day after a release. Walk me through the first 24 hours.

**Mitigate before diagnosing.** First I pause the phased release in App Store Connect, which stops automatic updates from reaching more users (users can still update manually). If the crash is in a feature behind a flag, I turn the flag off remotely. If it is triggered by a server response, the backend can often stop sending it.

**Diagnose.** The crash reporter (Crashlytics, Sentry or similar) groups crashes by signature; MetricKit and the Xcode Organizer confirm what Apple sees. I check that dSYMs were uploaded, because an unsymbolicated spike wastes hours. I look at the distribution: one OS version, one device, one locale, one app state such as resuming from background? Common shapes are `EXC_BREAKPOINT` from a Swift trap (force unwrap, out-of-range index, failed `precondition`), `EXC_BAD_ACCESS` from a use-after-free in Objective-C or unsafe code, watchdog terminations (`0x8badf00d`) from main-thread work during launch, and memory terminations that do not appear as crashes at all.

**Fix and ship.** A minimal fix on the release branch, verified against the exact reproduction, then a hotfix build through TestFlight and an expedited review request if the impact justifies it.

**Communicate.** A short status to product, support and leadership on a fixed cadence: impact, mitigation, next update time.

**Follow up.** A blameless postmortem with action items: an automatic crash-rate gate before increasing the rollout, a test for the specific case, and remote kill switches for the next risky feature.

### Q6. How do you decide when to raise the minimum supported iOS version?

I treat it as a business decision with technical inputs, not as an engineering preference.

**Inputs:**

- **Our own usage data**, by OS version, weighted by revenue or active use, not Apple's global numbers. Users on old OS versions often behave differently.
- **What we unlock.** iOS 17 gives `@Observable`, SwiftData and `scrollPosition`; iOS 18 gives `Mutex`, `Atomic` and `onScrollGeometryChange`. I estimate the engineering cost of the `#available` branches, back-ported workarounds and extra testing we carry today.
- **Device support.** Many major iOS releases drop some devices; raising the minimum can drop users who cannot upgrade at all.
- **Dependencies** that are raising their own minimum, and the cost of staying on old SDK versions.

**Process:** propose it with numbers, for example "2.1 percent of active users, 0.9 percent of revenue, and about one engineer-week per quarter saved". Agree with product, announce it in advance, show a soft prompt to affected users, then raise it in a normal release. Users who cannot upgrade keep the last compatible version through the App Store, so the backend must keep supporting that app version for an agreed period.

A common policy is to support the current major version and the two before it, reviewed each September.

### Q7. How do you evaluate a third-party dependency before adding it?

My default question is whether we need it at all. A dependency saves time now and costs time forever: upgrades, Swift version breaks, security issues, binary size and launch cost.

When it is worth considering, I score it with a short checklist that lives in the repository:

- **Maintenance**: recent releases, responsive maintainers, more than one person able to publish.
- **Distribution**: Swift Package Manager support. CocoaPods trunk became read-only in December 2026, so a pod-only library is a liability.
- **Compliance**: a privacy manifest, a signature if it is a binary on Apple's list of commonly used SDKs, required-reason API declarations, and a licence compatible with our app.
- **Swift 6 readiness**: does it build in Swift 6 mode, are its types `Sendable` where they should be?
- **Footprint**: binary size added, launch cost from static initialisers, `+load` or method swizzling, transitive dependencies.
- **Security**: what data it sees, where it sends it, and whether it can be updated quickly.

Then I wrap it behind our own protocol in one module, so replacing it is a one-module change. Analytics, crash reporting, image loading and networking SDKs are the usual candidates for wrapping.

> [!SENIOR]
> Mention the review: every new dependency is a pull request with the checklist filled in and one platform reviewer. Removing two old dependencies a year is as important as adding one carefully.

### Q8. How do you prioritise technical debt?

I treat debt as a product trade-off and prioritise by **cost of delay**. Debt in code we change every sprint costs us every sprint; debt in a stable module nobody touches can wait indefinitely.

First I make it **visible**: a short debt register where each item states its impact in terms the business understands, such as "every checkout change takes two extra days", "this causes 30 percent of our crashes", or "new engineers take a week to understand this". Then I use three mechanisms:

1. **Opportunistic**: improve code you are already changing for a feature. Small and continuous.
2. **Reserved capacity**: a steady 15 to 20 percent of each cycle for planned debt items, agreed with product once rather than negotiated every sprint.
3. **Focused projects** for large items, such as moving from a custom networking stack to `async`/`await` with `URLSession`, with a before and after metric.

I avoid "debt sprints" that stop all feature work; they are hard to justify and the debt returns. I also avoid rewrites unless incremental replacement is impossible.

Example: our Core Data stack had three access patterns and caused most of our threading crashes. I framed it as "about 40 percent of crash volume", got two engineers for six weeks, moved every write to one background context behind a repository, and crash volume from persistence fell by roughly 80 percent.

### Q9. What code review standards do you set, and how do you keep reviews fast?

Three layers. **Automate everything mechanical**: SwiftFormat or swift-format for formatting, SwiftLint for rules, the compiler's strict concurrency checking, tests and a size warning, all in CI. No human should comment on brace style.

**A short written guide** of what reviewers focus on: correctness, threading and actor isolation, memory (retain cycles in closures and delegates), error handling and offline states, accessibility (labels, Dynamic Type), tests for logic, and fit with the architecture in our ADRs.

**Norms**: pull requests under about 400 changed lines where possible, a description with screenshots or a short screen recording for UI, a first review within one working day, and comments labelled by weight (blocking, suggestion, nit) so authors know what must change.

I also review the reviews. If one person blocks everything, or approvals arrive within a minute on 800-line PRs, I deal with it directly. Reviews are the main mentoring channel, so I ask reviewers to explain why, not only what.

### Q10. Who should own the design system, and how do you build one that works in both UIKit and SwiftUI?

A design system needs a named owner, otherwise it becomes a folder of half-used components. In a mid-sized company that is usually a small platform group of one or two iOS engineers plus a designer, with contributions from feature teams through review.

Technically I build it in layers:

1. **Tokens**: colours, typography, spacing, radii and motion, generated from the design tool's source of truth so names match on both sides. Colours come from an asset catalogue with light, dark and high-contrast variants; type styles are built on text styles so Dynamic Type works.
2. **Components** written once in SwiftUI where possible, exposed to UIKit through `UIHostingConfiguration` or a thin hosting wrapper. Components that need UIKit (a complex text field, for example) are wrapped with `UIViewRepresentable`.
3. **Documentation and a catalogue app**, plus snapshot tests for every component in light, dark and the largest accessibility text size.

The success metric is adoption: the share of screens built only from design-system components, and the number of one-off colours and fonts left in feature code. A SwiftLint rule that flags `Color(red:green:blue:)` or raw font sizes outside the design-system module makes the right path the easy one.

### Q11. How do you use Architecture Decision Records?

I write an ADR for decisions that are expensive to reverse or that affect more than one team: the UI framework for new screens, the architecture pattern, the persistence engine, the module structure, the dependency injection approach, the minimum iOS version.

The flow is a one-to-two page proposal with context, two to four real options and a recommendation, shared asynchronously with a deadline for comments. I meet the strongest dissenters one to one before any group meeting. A short meeting resolves only what is still open. The outcome is recorded as an ADR in the repository, numbered, with consequences and a review date.

Two rules make ADRs useful. Accepted ADRs are never edited; a changed decision supersedes the old one, so the history stays honest. And each ADR is backed by a default: a template, a code generator or a lint rule, so the decision is followed without anyone policing it.

Example: when we had three dependency injection styles, I wrote an ADR comparing them on testability, compile-time safety and migration cost. We picked initialiser injection with a small composition root per feature and added a module template that set it up. Review comments about dependency injection disappeared within a month.

### Q12. How do you onboard a new iOS engineer?

My goal is a merged pull request in the first two or three days and independent feature work within three to four weeks.

**Before day one:** hardware, accounts, Apple Developer team membership and access to the repository, CI and crash reporting are ready. The project builds from a clean clone with one command; if it does not, that is a bug we fix.

**First week:** a written onboarding guide covering architecture, module map, ADRs, release process and where to ask questions. A buddy who is not their manager. A small, real first task chosen in advance, such as a bug fix in a well-tested module.

**Weeks two to four:** a feature with a clear scope, paired on the first design discussion, plus shadowing one release and one on-call rotation.

I measure it: time to first PR and time to first feature, and I ask every new engineer to fix one thing in the onboarding guide that confused them. That keeps the guide current without a dedicated owner.

### Q13. How do you work with the backend team on API contracts?

I push for the contract to exist before either side builds. An OpenAPI or GraphQL schema in a shared repository is the source of truth, and the iOS client is generated from it or checked against it in CI. Contract tests in the backend pipeline fail when a change would break a released app version.

Mobile has needs that web teams often forget, so I raise them early:

- **Old clients stay installed for years.** Additive changes only; breaking changes need a new version or a field the old app ignores safely.
- **Errors the app can act on**: stable error codes, not only messages.
- **Idempotency keys** for payments and orders, because mobile retries after timeouts.
- **Pagination with cursors**, partial responses, and payload size limits for slow networks.
- **A minimum supported app version** field or endpoint, so the server can force an upgrade when needed.
- **Server-driven feature flags** and kill switches.

Example: we kept shipping app fixes for unannounced API changes. I proposed a mobile reviewer on every API change touching mobile endpoints and a contract test in the backend CI. API-caused app incidents went from several a quarter to none in the following two quarters.

### Q14. How do you measure engineering productivity without gaming it?

I measure the system, not individuals, and I look at trends. A small balanced set:

| Area | Metrics |
| --- | --- |
| Delivery | Lead time from merge to users, release cadence, hotfixes per release |
| Stability | Crash-free sessions and users, hang rate, memory terminations |
| Code health | Pull request CI time, flaky test rate, build time, review turnaround |
| Quality of changes | Change failure rate: releases that needed a hotfix or a flag rollback |
| Team | Onboarding time, a short quarterly developer experience survey |

These are the DORA ideas adapted to mobile, where "deployment" is gated by review and phased release. I avoid metrics that become targets and get gamed: lines of code, number of PRs per person, story points, raw coverage percentage.

The purpose is to find bottlenecks and justify investment. "Pull request CI takes 28 minutes, which costs us about 60 engineer-hours a week" gets a build-time project approved. Ranking engineers by commits destroys trust and teaches people to split work artificially.

### Q15. How do you set and enforce performance budgets for an iOS app?

A performance budget is a limit on something users feel, measured automatically and owned by someone. I pick four or five:

- **Cold launch** to first meaningful screen on a reference older device. Apple's guidance is to aim for the first frame within about 400 ms.
- **Hangs**: main-thread unresponsiveness of 250 ms or more, tracked as hang rate in the Xcode Organizer and MetricKit.
- **Scrolling hitches** on key lists, as a hitch-time ratio.
- **Memory** on heavy screens, because memory terminations look like crashes to users but often do not appear in crash reporters.
- **App size**, both download and install size, checked from the App Thinning size report that Xcode writes on export, or the per-device sizes App Store Connect lists for each build.

**Enforcement:** XCTest performance tests with `XCTApplicationLaunchMetric`, `XCTMemoryMetric` and signpost metrics run nightly on a dedicated device; a size check runs on every pull request and needs an explicit approval above a threshold; production numbers from MetricKit feed a dashboard with alerts. When a budget is broken, the change that broke it is investigated before more work lands on that area.

> [!SENIOR]
> Budgets also need a negotiation path. A feature that legitimately costs 3 MB is fine if product agrees and something else gets cheaper. The point is that the cost is a decision, not an accident.

### Q16. How do you make accessibility a requirement rather than a late fix?

I put it in the definition of done and in the tools, so it does not depend on one passionate engineer.

- **Design**: every new design is reviewed for VoiceOver order, Dynamic Type up to the largest accessibility sizes, contrast and touch targets of at least 44 by 44 points before implementation.
- **Components**: the design system's components are accessible by default (labels, traits, `accessibilityElement(children:)` grouping, Dynamic Type), so feature code inherits it.
- **Automation**: UI tests call `performAccessibilityAudit()` (Xcode 15+), snapshot tests render key screens at the largest text size, and a lint rule flags images without labels.
- **Manual checks**: one VoiceOver and Switch Control pass per release on critical journeys such as sign-up and checkout.

The business case is real. Laws such as the European Accessibility Act now apply to many consumer apps, and the App Store can show Accessibility Nutrition Labels, so declared accessibility support is visible on the product page. It also improves the app for everyone: larger text, clearer labels and better contrast help users in sunlight or in a hurry.

### Q17. How do you run a security review for an iOS app?

I use OWASP MASVS as the checklist structure and focus on what the client actually controls.

- **Data at rest**: tokens and secrets in the Keychain with an appropriate accessibility class such as `kSecAttrAccessibleWhenUnlockedThisDeviceOnly`; sensitive files with Data Protection; nothing sensitive in `UserDefaults`, logs, screenshots in the app switcher or crash reports.
- **Data in transit**: App Transport Security without broad exceptions; no pinning by default, and where a contract or regulator demands it, your own public keys with a backup pin and a remote way to disable it.
- **Authentication**: biometrics through `LocalAuthentication` backed by a Keychain item with access control, never a boolean in memory; short-lived access tokens and refresh handled carefully.
- **Integrity**: App Attest and DeviceCheck verified on the server for high-value actions. Jailbreak checks are a weak signal, not a defence.
- **Input**: deep links and universal links treated as untrusted input, with no sensitive action executed directly from a link.
- **Secrets**: no API secrets in the binary; anything shipped can be extracted.
- **Supply chain**: dependencies reviewed, privacy manifests checked, signing keys and App Store Connect API keys stored in the CI secret store with limited scope.

I run it as a checklist on every major feature and as a deeper review yearly or before a big launch, often with an external penetration test.

### Q18. How do you mentor iOS engineers at different levels?

I tailor it to the person's next step. With juniors I give well-scoped tasks with a clear definition of done, pair on the first one in a new area, and use review comments to teach principles such as why a closure needs `[weak self]` or why a type should be an actor, not only the fix.

With mid-level engineers I give ownership of a feature end to end, including the technical design and the rollout plan, and I coach rather than direct: I ask questions that lead them to the issue instead of pointing at it.

With seniors I mostly create opportunities: leading an ADR, running an incident review, owning a platform area such as the design system or the release process.

I agree two or three growth goals with each person and look for work that serves them, then make their work visible: they present the design, write the ADR or demo the result. Example: I paired a mid-level engineer on our Swift 6 migration plan, then had them lead the migration of the networking and persistence modules and present the approach to the wider mobile group. It became the core of their promotion case.

### Q19. How do you design the interview loop for a senior iOS engineer?

I design the loop around the work the role actually does, and I write the rubric before the first candidate.

A typical loop:

1. **Practical coding** close to real work: build a small screen that loads data, handles loading, error and empty states, and is testable. Candidates use Xcode or an editor they choose.
2. **iOS depth**: a conversation that goes one level below the API, such as memory management and retain cycles, actor isolation and `Sendable`, SwiftUI identity and invalidation, and app lifecycle.
3. **Mobile system design**: an offline-first feed, a chat client or a ride-tracking screen, judged on data flow, caching, concurrency, failure handling and release strategy.
4. **Behavioral and leadership**: ownership, conflict, mentoring.

Every interviewer gets a rubric with what strong, acceptable and concerning look like, and writes feedback before seeing anyone else's to avoid anchoring. In the debrief I ask for evidence: "what did they say or do that shows that?" I avoid puzzle-only rounds that test something the job never needs, and I treat candidate experience as part of the job: clear expectations, prepared interviewers and fast feedback.

### Q20. As an iOS lead, how would you advise on native vs Flutter vs Kotlin Multiplatform vs React Native?

I start from the business constraints, not the technology: team size and skills on both platforms, how much logic is shared versus platform UI, how platform-specific the product is (widgets, Live Activities, App Clips, HealthKit, CarPlay), performance and size requirements, and the hiring market where the team is.

| Option | Shares | Best when | Costs from the iOS side |
| --- | --- | --- | --- |
| Native Swift and Kotlin | Nothing but APIs and design | Platform-heavy product, large teams, highest polish | Two implementations of every feature |
| Kotlin Multiplatform | Business logic, optionally UI with Compose Multiplatform | Strong Android team, want native UI on iOS | Swift interop mostly through generated Objective-C headers, Kotlin build in the iOS pipeline |
| Flutter | UI and logic | One team, brand-driven UI, fast iteration | Own rendering, platform features through plugins and channels, Dart skills |
| React Native | UI and logic in TypeScript | Strong web and React team, OTA updates for JavaScript | Native modules for platform features, New Architecture migration for older apps |

My usual recommendation for an existing native app is not a rewrite. Either share business logic with Kotlin Multiplatform where the domain is complex and duplicated, or add one cross-platform framework for a contained feature area behind a flag, measure size, memory and startup, and expand only if the numbers hold. Whatever is chosen, iOS-specific surfaces (widgets, App Intents, extensions) stay native.

> [!SENIOR]
> Name the organisational cost honestly: a shared layer needs an owner, both platforms need to review its API, and debugging crosses language boundaries. A good answer says what you would measure after six months to know whether the choice worked.

### Q21. How do you run iOS releases predictably?

I use a **release train**: a fixed cadence, usually weekly or every two weeks, a branch cut on a fixed day, a short stabilisation window with TestFlight builds for internal testers, then submission. Features that are not ready ship dark behind remote flags instead of holding the train.

The App Store adds constraints that I plan around. Review usually takes about a day but can take longer, so the calendar includes review time and avoids submitting right before holidays. Releases go out with **phased release** over seven days for automatic updates, and the release owner can pause it if crash or business metrics move. Every release has an owner with a checklist and dashboards.

The pipeline is automated end to end: `xcodebuild` or fastlane builds, signing with managed certificates or Xcode Cloud, upload through the App Store Connect API, release notes from merged PR titles, and dSYMs uploaded to the crash reporter. A hotfix follows the same pipeline with a shorter path, and a minimum supported version endpoint lets us force an upgrade for severe issues.

### Q22. How do you introduce a new architecture into an existing iOS codebase?

Never as a rewrite. I start with why: what problem does the current architecture cause, measured in bugs, delivery time or onboarding time? If the answer is "the code is messy", that is a refactoring problem, not an architecture problem.

Then I choose with explicit criteria. MVVM with `@Observable` view models and a repository layer suits most teams today. The Composable Architecture gives strong consistency and testability at the cost of a steep learning curve and a large dependency. VIPER-style separation is mostly found in older UIKit codebases and is heavy for new work.

The rollout:

1. An ADR with the decision and one fully built reference feature, including tests.
2. A module template so new features start in the new shape.
3. New features use it; old features move only when they are substantially changed.
4. A tracked percentage of screens migrated, reviewed quarterly.

I also define what stays the same: networking, persistence and the design system are shared by both styles, so the two can coexist for a year without duplication. Success is measured by the problem I named at the start, for example fewer state bugs or faster feature delivery, not by the number of files converted.

## Recap

- Answer with context, approach, example, result, lesson; most of the time goes to approach and a real example.
- Match process to reversibility: decide in the PR when cheap to reverse, write an ADR when not.
- UIKit vs SwiftUI is decided by minimum iOS version, the kind of screen and team skills, then recorded once in an ADR.
- Migrate to Swift 6 module by module: complete checking as warnings first, leaf modules first, escapes counted and reviewed.
- Build time and performance budgets only improve when measured, enforced in CI and owned.
- iOS incidents need mitigations prepared in advance: paused phased release, remote flags, kill switches, forced upgrade.
- Raise the minimum iOS version with your own usage and revenue data and a clear list of what it unlocks.
- Every dependency needs a checklist, a wrapper protocol and an exit plan; prefer Swift Package Manager.
- Accessibility and security are part of the definition of done, backed by automation, not heroics.
- On cross-platform, start from business constraints, avoid rewrites, and keep iOS-specific surfaces native.
