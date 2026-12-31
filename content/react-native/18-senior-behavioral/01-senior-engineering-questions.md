---
title: Senior Engineering Questions
summary: Technical leadership questions for senior and lead React Native roles with model answers, from React Native vs native vs Flutter and New Architecture migrations to upgrade cadence, library choice, OTA governance, monorepos, performance incidents, code review and mentoring.
level: senior
tags: [leadership, architecture, process, upgrades, new-architecture, ota, mentoring, senior]
checked: 2026-12-23
---

## Overview

Senior and lead React Native loops almost always include a conversation that is neither coding nor a pure behavioral round. A hiring manager or principal engineer asks how you run React Native engineering: whether the company should be on React Native at all, how you would move a large app still carrying legacy-architecture libraries onto React Native 0.89, how you keep up with a minor release every two months, how you choose between Redux Toolkit and Zustand for forty engineers, what you do when an OTA update spikes crashes, and who owns the native code.

These questions have no single correct answer, but they have clear wrong ones. "Zustand is better than Redux" is an opinion. "We upgrade when we have time" is a missing process. "I rewrote the list over a weekend" is a hero story. A strong answer shows a repeatable way of deciding, names the trade-offs, gives a concrete example with numbers, and shows that the team gets better because of you rather than waiting on you.

This page gives you the frameworks behind good answers, a few artifacts worth being able to sketch (an ADR, a decision matrix, an upgrade runbook, a dependency scorecard, a module boundary rule, a bundle size budget), the traps that cost senior candidates their level, and 24 questions with full model answers. Where an answer draws on another stack, it says so: if your strongest examples come from Flutter or native iOS, use them and connect them explicitly to React Native.

## How it works under the hood

### What the interviewer is actually scoring

Most companies score these conversations against a rubric of five to seven dimensions. The names vary; the signals are the same.

| Dimension | What they listen for | Weak signal |
| --- | --- | --- |
| Technical judgement | Options, explicit criteria, a decision with reasons, what you gave up | "Expo is easier, so Expo" |
| Platform depth | You know what is underneath: JSI, Fabric, Hermes, native builds, store mechanics | Only library names |
| Scope | Impact beyond your own code: other teams, web, backend, release | Only your own tickets |
| Execution | Plans, milestones, flags, staged rollouts, measurement | Big-bang changes, no metric |
| Communication | Written proposals, ADRs, explaining cost to product in their terms | Decisions made in a chat thread |
| Growing others | Mentoring, defaults, lint rules and templates that scale you | You review every PR yourself |
| Ownership | Incidents, follow-ups, "I got that wrong" | Blaming a library, the backend or the previous team |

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

The cost of a decision is mostly the cost of reversing it. Interviewers like candidates who match process to reversibility, and React Native has an unusual number of decisions that look small but are hard to reverse (a navigation library, a state library, a native dependency that blocks upgrades).

| Decision | Reversible? | Who decides | Artifact |
| --- | --- | --- | --- |
| Naming, a helper, a small refactor | Easily | The author, in the PR | PR description |
| A JavaScript-only dependency | Moderately | Owner plus one platform reviewer | Dependency checklist |
| A dependency with native code | Hard: it sits on the upgrade critical path | Platform group | Dependency scorecard and ADR |
| State library, navigation library, folder and package structure | Hard | Proposal, comments, decision owner | ADR |
| Framework choice, Expo vs bare, OTA policy, minimum OS versions | Very hard | Lead with product and leadership sign-off | ADR plus rollout plan |

```mermaid
flowchart TD
  Q["New technical decision"] --> R{"Cheap to reverse?"}
  R -->|"Yes"| PR["Decide in the PR"]
  R -->|"No"| N{"Adds native code or affects other teams?"}
  N -->|"No"| ADR["Short proposal and ADR"]
  N -->|"Yes"| BIG["Proposal, async review, decision owner, ADR, rollout plan"]
```

### The React Native specific axes

Every senior React Native answer is stronger when it touches the axes that do not exist in a native-only team:

| Axis | The question behind it |
| --- | --- |
| JavaScript vs native | Should this live in TypeScript, in a native module, or in a native screen? Who owns it? |
| Upgrade path | Does this choice keep us able to take the next React Native minor within weeks? |
| OTA compatibility | Can we fix this over the air, or does it need a store release? What protects binary and bundle compatibility? |
| Threads | Does this work belong on the JS thread, the UI thread, or a native thread? |
| Expo and CNG | Does this require hand-editing native projects, or can a config plugin express it? |
| Web and shared code | Can this be shared with the web app, and should it be? |

> [!SENIOR]
> The gap between senior and staff answers is usually scope. A senior engineer explains how they made a good decision for their team. A staff engineer explains how several teams now make good decisions without them: an app template, a dependency policy, lint rules, a package generator, an upgrade calendar, a CI gate. When you can, describe the default you created, not only the decision you made.

## Code examples

### An ADR template

An **Architecture Decision Record** records one significant decision: context, options, decision and consequences. ADRs live in the repository, are numbered, and are not edited after acceptance; a changed decision gets a new ADR that supersedes the old one.

| Section | What goes in it |
| --- | --- |
| Title and number | "ADR 014: Server state uses TanStack Query; global client state uses Zustand" |
| Status | Proposed, Accepted, or Superseded by ADR NNN |
| Context | The problem and the forces: team size, existing code, web sharing, performance, upgrade risk |
| Options considered | Two to four realistic options with pros and cons |
| Decision | One or two sentences |
| Consequences | What gets easier, what gets harder, migration cost, who is affected, lint rules added |
| Review date | When to check whether the decision still holds, and with which metric |

### A decision matrix for a framework choice

A weighted matrix turns a debate about taste into a debate about weights, which is a much shorter debate. Score each option 1 to 5 and multiply by the weight. This example is for a consumer app with an existing React web product.

| Criterion | Weight | React Native | Flutter | Native x2 | Notes |
| --- | --- | --- | --- | --- | --- |
| Time to ship both platforms | 3 | 5 | 5 | 2 | One team vs two |
| Sharing with the React web app | 3 | 5 | 1 | 1 | Design tokens, API client, validation |
| Platform look and feel | 2 | 4 | 3 | 5 | Native controls, text input, accessibility |
| Deep OS features needed (widgets, extensions) | 2 | 3 | 3 | 5 | Two widgets, written natively in any option |
| Hiring pool in our market | 2 | 5 | 4 | 3 | Many React engineers locally |
| Fix without store review | 1 | 5 | 2 | 1 | OTA for JavaScript |
| **Weighted total** | | **59** | **40** | **36** | The matrix confirms the ADR; it does not replace it |

### An upgrade runbook

Keeping up with React Native is a process, not a project. A runbook makes it boring, which is the goal.

| Step | What happens | Owner |
| --- | --- | --- |
| 1. Watch | Read the release blog and changelog for the new minor; list breaking changes that affect us | Platform rotation |
| 2. Inventory | Check every native dependency for support of the new version | Platform rotation |
| 3. Branch | Upgrade on a branch: Expo SDK bump or the Upgrade Helper diff for bare apps | Platform rotation |
| 4. Verify | Full CI, end-to-end suite on both platforms, startup and list performance compared with the baseline | Platform rotation |
| 5. Dogfood | Internal build for one week | Whole company |
| 6. Release | Store release with staged rollout; no OTA across a native change | Release owner |
| 7. Record | Note time spent and blockers; fix the slowest step next time | Platform rotation |

The commands differ for Expo and bare projects:

```bash
# Expo project: bump the SDK, then align every Expo-managed dependency with it.
npx expo install expo@latest
npx expo install --fix
npx expo-doctor            # flags incompatible or duplicated native dependencies

# Regenerate native projects from config (Continuous Native Generation).
npx expo prebuild --clean

# Bare React Native project: apply the template diff from the Upgrade Helper by hand,
# then reinstall native dependencies and rebuild.
cd ios && pod install && cd ..   # or resolve Swift packages if the app uses SPM
```

### A dependency scorecard

Every dependency with native code sits on the critical path of every future upgrade. Score it before adding it.

| Question | Good sign | Red flag |
| --- | --- | --- |
| Maintenance | Releases within the last few months, issues answered | Last release a year ago |
| New Architecture | Supports the New Architecture natively, listed as such in the React Native Directory | Works only through the interop layer, or not at all |
| Native footprint | No native code, or small and readable | Large native SDK, private APIs, method swizzling |
| Ownership | A company or a well-known maintainer group | One unpaid maintainer |
| Expo compatibility | Has a config plugin, works with CNG | Requires manual edits to `ios/` and `android/` |
| Size | Small bundle and binary cost, measured | Pulls in a large transitive tree |
| Exit cost | Wrapped behind our own interface | Imported directly in 200 files |
| Licence | MIT, Apache 2.0, BSD | No licence, or a copyleft licence the company does not allow |

### Enforcing module boundaries in a monorepo

Architecture that is not enforced erodes. A lint rule stops feature packages from importing each other's internals, so features talk only through public entry points.

```javascript
// eslint.config.mjs (flat config) in the repository root; the TypeScript parser comes from the base config
export default [
  {
    files: ['packages/feature-*/src/**/*.{ts,tsx}'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          patterns: [
            {
              // Features may import other features only through their public index.
              group: ['@app/feature-*/src/*', '@app/feature-*/internal/*'],
              message: 'Import from the package entry point, for example @app/feature-cart.',
            },
            {
              // Only the native bridge package talks to native modules directly.
              group: ['react-native-mmkv', 'expo-secure-store'],
              message: 'Use @app/storage instead of the native storage libraries directly.',
            },
          ],
        },
      ],
    },
  },
];
```

### A bundle size budget as a CI check

A budget that fails CI is the only kind that holds. This script finds the Hermes bytecode bundle produced by `npx expo export` and fails if it grows past a limit, so a dependency that adds 400 KB is discussed in review instead of discovered in a startup regression.

```typescript
// scripts/check-bundle-size.ts, run with: npx tsx scripts/check-bundle-size.ts
import { readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';

const BUDGET_BYTES = 6 * 1024 * 1024; // 6 MB of Hermes bytecode for Android.
const ROOT = process.argv[2] ?? 'dist';

function findBundles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) return findBundles(full);
    return entry.name.endsWith('.hbc') ? [full] : [];
  });
}

const bundles = findBundles(ROOT);
if (bundles.length === 0) {
  console.error(`No .hbc bundle found under ${ROOT}. Run npx expo export first.`);
  process.exit(1);
}

let failed = false;
for (const file of bundles) {
  const size = statSync(file).size;
  const mb = (size / 1024 / 1024).toFixed(2);
  if (size > BUDGET_BYTES) {
    console.error(`${file}: ${mb} MB exceeds the budget`);
    failed = true;
  } else {
    console.log(`${file}: ${mb} MB within budget`);
  }
}
process.exit(failed ? 1 : 0);
```

```yaml
# .github/workflows/bundle-budget.yml
name: Bundle budget
on: [pull_request]
jobs:
  budget:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - uses: actions/setup-node@v4
        with:
          node-version: 22
          cache: npm
      - run: npm ci
      - run: npx expo export --platform android
      - run: npx tsx scripts/check-bundle-size.ts dist
```

## Pitfalls and interview traps

> [!TRAP]
> **Framework tribalism.** "React Native is faster to build with than Flutter" or the reverse, with no context, sounds junior. Name the criteria (web sharing, look and feel, OS features, hiring, OTA) and say which wins for this product and team.

> [!TRAP]
> **Treating upgrades as projects.** "We upgraded React Native last year, it took six weeks" is a red flag, not an achievement. With a minor every two months and only three supported at a time, a senior answer describes a cadence, an owner and a runbook that keep each upgrade to days.

> [!TRAP]
> **Describing the New Architecture as optional.** Since React Native 0.82 there is no switch to turn it off. A migration answer in 2026 is about getting off old versions and replacing libraries that only work through the interop layer, not about "enabling" anything.

> [!TRAP]
> **Using OTA as a way around review.** "We ship features over the air so we do not wait for Apple" invites a follow-up about store rules. OTA is for fixes and small iterations within the reviewed app's purpose, with runtime-version compatibility, staged rollout and rollback.

> [!TRAP]
> **Ignoring the native side.** A lead who says "we avoid native code" either has a simple app or a team that is afraid of Xcode and Gradle. Say who owns native code, how it is reviewed, and when you choose native on purpose.

> [!TRAP]
> **Adding libraries to solve team problems.** Moving from Redux to Zustand does not fix unclear state ownership, and a new navigation library does not fix confusing flows. Interviewers listen for whether you diagnose before you replace.

> [!TRAP]
> **Hero stories.** "I stayed up and fixed it" shows commitment but not leadership. Follow every incident story with the process change that means the next one does not need a hero.

> [!WARNING]
> Do not quote confidential numbers from a current or past employer. Use relative numbers ("crash-free sessions recovered within six hours", "JS frame drops fell by about 70 percent") and generic product descriptions.

## Interview questions

### Q1. We are starting a new consumer app. Should we use React Native, Flutter or native?

I would not answer from preference; I would answer from four inputs: the product, the team, the existing code and the constraints.

The product: does it need deep OS integration (widgets, extensions, watch, car) across most of its surface, or is it mostly screens, lists, forms and media? Does the brand demand pixel-identical custom UI, or should it feel native on each platform? The team: who do we have and who can we hire locally, React engineers, Dart engineers or platform engineers? Existing code: is there a React web product whose API client, validation, design tokens and people we can share? Constraints: release frequency, the need for OTA fixes, binary size, minimum OS versions.

React Native wins when there is React expertise or a React web app, native look and feel matters, and fast iteration with OTA updates is valuable. Flutter wins for a heavily branded custom UI, consistent rendering across many platforms and a Dart-capable team. Native wins when the OS integration is the product, or the company already has two strong platform teams.

Whatever the choice, I plan the boundary: native code for the parts that need it, owned by people who know Xcode and Gradle. I write the reasoning as an ADR and de-risk the decision with a one- or two-week spike on the riskiest feature, for example the map screen or the payment SDK, in the chosen framework. Example: for a marketplace app with a large React web app, the matrix strongly favoured React Native; the spike on the camera listing flow showed we needed one native module, which we budgeted from day one.

### Q2. A large app is on React Native 0.76 with several libraries that only work through the interop layer. How do you get it onto 0.89?

The mechanism matters: since 0.82 the New Architecture is the only architecture, so 0.76 to 0.89 is not a flag flip. It is a chain of upgrades plus a library audit, and the libraries are the critical path.

1. **Inventory.** List every dependency with native code, its New Architecture status, and whether it works natively, through the interop layer, or not at all. The React Native Directory and each library's changelog are the sources. Classify each as upgrade, replace, fork or remove.
2. **Fix the blockers first, on the current version.** Since 0.76 already defaults to the New Architecture, the app is probably running it, with some modules through interop. Replace or upgrade abandoned libraries now, while the rest of the stack is stable, so the version upgrade is not mixed with library swaps.
3. **Upgrade in steps.** Go one or two minors at a time, using the Upgrade Helper diff for a bare app or SDK bumps for Expo. Each step must pass CI and end-to-end tests and get a dogfood build. Big jumps hide which change broke what.
4. **Remove legacy assumptions.** In recent versions many `RCTBridge` APIs were removed and bridgeless is always on, so any in-house native module that reaches into the bridge must move to a TurboModule or an Expo module. I would convert our own modules to typed specs with Codegen early, because that is the code we control.
5. **Measure.** Compare startup time, memory, JS and UI frame rates and crash-free sessions against the baseline at each step.
6. **Ship with staged rollouts**, never OTA, because every step changes native code.

Example plan: twelve native dependencies, two abandoned (one replaced by an Expo module, one forked and converted), three in-house modules rewritten as TurboModules. Two engineers part time took the app from 0.76 to the latest in about six weeks, in four releases.

> [!SENIOR]
> The lasting outcome is not "we are on 0.89" but "we never fall this far behind again". Close the answer with the cadence and runbook you introduced, as in the next question.

### Q3. React Native ships a minor every two months. How do you keep a large app current?

Make upgrades small, owned and routine. Falling behind is what makes them expensive: skipped versions compound breaking changes and library incompatibilities, and only the latest three minors are supported.

My process has four parts. First, a **cadence**: we target the new minor within four to six weeks of its release, after the first patch release, and stay at most one minor behind. Second, an **owner**: a platform rotation, one engineer per cycle, with the runbook, so knowledge spreads and no single person becomes the upgrade bottleneck. Third, **dependency hygiene**: the scorecard for native dependencies, wrappers around the riskiest ones, and removing unused packages every cycle. Fourth, **tooling**: Expo SDK upgrades with `npx expo install --fix` and CNG, so native projects are regenerated rather than merged by hand; for bare apps, the Upgrade Helper diff plus a script that re-applies our native customisations.

I track one metric: engineer-days per upgrade. In a team I would aim for it to fall below three days per minor. Example: by moving custom native changes into config plugins, a team I worked with cut upgrade time from about two weeks to two days, because regeneration replaced manual merging of `AppDelegate`, `Podfile` and Gradle files.

### Q4. How do you evaluate a third-party library before adding it?

First I ask whether we need it: could we write it in 50 lines, or does the platform or Expo SDK already provide it? Then I treat JavaScript-only and native libraries differently, because a native library joins the critical path of every upgrade.

For a native library I use the scorecard: maintenance activity, first-class New Architecture support (not only interop), Expo config plugin support, size of the native footprint, ownership (company-backed or a single volunteer), licence, and bundle and binary cost measured in a branch. I read a little of its native code; a library that swizzles methods or uses private APIs is a store review and stability risk.

For any library I check exit cost. Libraries we use widely go behind our own interface (`@app/storage` over MMKV, `@app/analytics` over the vendor SDK), so replacing them touches one package. Example: we wrapped the analytics SDK this way, and when the vendor's React Native SDK broke on a new React Native version, we swapped to their HTTP API in a day without touching feature code.

The decision for a native library is recorded in a short ADR with the scorecard attached. That sounds heavy, but it takes thirty minutes and saves weeks later.

### Q5. Would you move an existing bare React Native app to Expo and Continuous Native Generation?

Usually yes, but incrementally and for a measurable reason: upgrade cost and native configuration drift.

The mechanism: with CNG, `ios/` and `android/` are generated by `npx expo prebuild` from `app.config.ts` and config plugins, so native changes are code that can be reviewed, reapplied on every upgrade and kept consistent. You can adopt the Expo SDK and Expo Modules in a bare app first, which brings libraries and tooling without changing who owns the native projects.

The steps: install `expo` in the bare app and start using Expo modules where they replace libraries; inventory every hand-made native change (entitlements, build phases, `AppDelegate` code, Gradle tweaks); turn each into a config plugin, from Expo's library or our own; generate projects in a branch and diff them against the committed ones until the diff is empty or explained; then stop committing `ios/` and `android/`. Builds can stay on our own CI; EAS is optional.

When I would not: a brownfield app where React Native lives inside a native app owned by native teams, or an app with large native subsystems that change weekly. There, Expo modules and tooling still help, but the native project remains hand-owned. Example: for one app the migration took about three weeks; upgrades afterwards dropped from over a week to two days.

### Q6. How would you structure a large React Native codebase, possibly shared with a web app?

A workspace monorepo with packages by feature and by layer, enforced by lint rules.

The structure: an `apps/` folder with the mobile app (and the web app if there is one), and `packages/` for shared code: `design-system`, `api-client` (generated from OpenAPI or GraphQL), `domain` (pure TypeScript: validation, formatting, business rules), and `feature-*` packages that own screens, hooks and state for one area. Native modules live in their own packages with their own owners. Dependencies point inward: features depend on domain and design system, never on each other's internals.

What to share with web and what not: share the API client, domain logic, validation schemas, design tokens and possibly hooks. Do not force sharing of UI components unless the design system is built for it from the start; React Native and DOM components differ (`View` vs `div`, styling, gestures). Tools such as React Native Web exist, but sharing screens across web and mobile is a product decision with real costs.

Tooling: Yarn or pnpm workspaces, Metro configured for the monorepo (it supports workspaces in recent versions, and Expo configures it automatically), TypeScript project references or path aliases, and a task runner with caching for CI. Boundaries are enforced with ESLint import rules and code owners per package.

The senior part is incremental adoption: carve out the API client and design system first, because they give the biggest win with the least churn; move features into packages when a team owns them.

### Q7. How do you choose a state management approach for a team of forty engineers?

By kind of state, not by library fashion. I split state into server cache, global client state, local UI state, form state and navigation state, and choose per kind.

Server state, which is most of the data in most apps, goes into TanStack Query or RTK Query: caching, deduplication, background refetch, invalidation and offline persistence. That alone removes most of the code people used to write in Redux. Global client state is usually small: session, feature flags, a cart, preferences. For forty engineers I value explicitness and tooling, so I lean to Redux Toolkit when the team is large or rotating and debugging with devtools matters, and to Zustand when the global state is small and the team prefers less ceremony. Local state stays in `useState` or `useReducer`, forms in react-hook-form with zod, navigation state in the router.

I write it as an ADR, add lint rules (no fetching in components outside query hooks, no store access from leaf design-system components), and provide templates for a new feature so the default is the decision. Example: in one app, moving server data from Redux to TanStack Query deleted about 40 percent of the Redux code, and the remaining client state fit in three small slices.

### Q8. After a release, users report the feed is janky on mid-range Android. Walk me through it.

First I separate JS thread problems from UI thread problems, because the fixes are different.

1. **Reproduce and measure.** Confirm it on a mid-range Android device with a release build, because development builds are much slower. React Native DevTools cannot attach to a release build, so I take a system trace of a profileable build with Android Studio or Perfetto, which shows both threads, and a JavaScript sampling profile with a library such as `react-native-release-profiler`. DevTools' Performance panel on a development build then helps find the component. If the JS thread is busy while UI frames are fine, it is too much rendering or work in handlers. If UI frames drop, the problem is native: overdraw, large images, heavy views, layout thrash.
2. **Diff the release.** What changed in the feed? New rows, a new library, a context provider moved higher, an inline object passed into every row, a switch from FlashList to FlatList, larger images.
3. **Common causes in order of likelihood:** rows re-rendering on every parent update (a context value or store selector that changes too often); non-recycling lists with heavy rows; images decoded at full resolution; JavaScript-driven animations in rows; work in `onViewableItemsChanged` or scroll handlers.
4. **Fix and verify** with the same profile, then add a guard: a Reassure performance test for the row, a render-count assertion, or a scroll benchmark in end-to-end tests on a device farm.

Example: a feed regression came from a new "now playing" context placed above the list; its value changed every second, re-rendering every visible row. Moving that state into a store with a selector used only by the mini player removed the drops. The lasting change was a lint rule against new top-level providers without a review from the platform group.

### Q9. Crash-free sessions dropped from 99.7 to 98.9 percent an hour after an OTA update. What do you do in the first 24 hours?

Mitigate first, diagnose second, prevent third.

**Minutes 0 to 30: mitigate.** Confirm the spike is tied to the update by filtering crashes by update ID or bundle version in the crash reporter. If it is, roll back: republish the previous bundle or point the channel back to it, so devices pick up the known-good code at their next update check, which with default settings usually means it runs from the launch after that. Pause any staged rollout. Post in the incident channel with a cadence for updates.

**Hours 1 to 4: diagnose.** Read the top crash groups with symbolicated JavaScript stacks (source maps uploaded per update) and native stacks. The classic OTA crash is a compatibility mismatch: the new bundle calls a native method or module that exists only in a newer binary, so older binaries crash at launch. Others are a JavaScript exception in startup code, or a data migration that fails on old persisted state.

**Hours 4 to 24: fix and prevent.** Ship the fix as a new OTA only if it is JavaScript-only and verified against every binary on the channel; otherwise ship a store build. Then the postmortem: why did the guardrails not stop it? Typical fixes are runtime versions computed from a native fingerprint so a bundle cannot reach an incompatible binary, a staged rollout (for example 5, 25, then 100 percent) with an automatic halt on crash-rate thresholds, and an end-to-end smoke test that launches the oldest supported binary with the new bundle.

> [!SENIOR]
> The point interviewers listen for is that OTA rollback is fast, which is a gift native teams do not have, but only if the update system can roll back to a bundle the binary can run. Say how you guarantee that, not just that you "roll back".

### Q10. What is your OTA update policy?

OTA is a release channel with its own governance, not a shortcut.

**What goes over the air:** JavaScript and asset fixes, copy and small UI changes, feature flag-gated code that was reviewed and shipped dark in the store build. **What does not:** anything that changes native code or requires native changes to work, new permissions, significant new features that change what the reviewed app does, and anything that would surprise store review. This keeps us within store rules, which allow interpreted code updates that do not change the app's primary purpose.

**Mechanics:** EAS Update, a self-hosted server that speaks the Expo Updates protocol, or a CodePush-compatible service whose client supports the New Architecture (App Center was retired in March 2025 and Microsoft's original client never did). Channels per environment, runtime versions based on a native fingerprint, staged rollouts with crash and error thresholds, source maps uploaded per update, and a one-command rollback. Updates are code-signed where the service supports it, so a compromised CDN cannot push code.

**Process:** an OTA needs the same review and CI as a store release plus a smoke test on the oldest binary in the channel; a named owner approves production pushes; and we track OTA versions per session in analytics so every bug report includes the bundle.

Example: with this policy, median time to fix a production JavaScript bug fell from about four days (store review plus adoption) to under a day, without an OTA-caused incident in the following year.

### Q11. When do you write something natively instead of in JavaScript, and who owns native code?

I go native when the work is CPU-heavy, needs a platform API with no good library, needs to run when JavaScript is not running (background tasks, extensions, widgets, notification service extensions), or needs to be part of the native view hierarchy for performance (a camera preview, a video surface, a map). I stay in JavaScript for product logic, UI composition and anything we want to update over the air.

The decision uses the threading model: if work would block the JS thread for more than a frame or two on a mid-range device, it belongs on a native thread, in a worklet, or must be chunked. And it uses ownership: native code needs reviewers who know Swift and Kotlin, tests on both platforms and a clear upgrade owner.

On ownership, I set up a small platform group (often native-background engineers) that owns native modules, the build, signing and the upgrade runbook, and reviews any PR touching `ios/`, `android/`, config plugins or module specs. Feature teams can write native code, but with that review. Modules use typed TurboModule specs or the Expo Modules API, so the contract is explicit; with TurboModule specs, Codegen also catches mismatches at build time.

Example: image filters were applied in JavaScript on decoded pixel arrays, taking about 900 ms on mid-range Android. A native module using the platform's image APIs took about 60 ms, and the JS thread stayed free for the UI.

### Q12. Who should own the design system, and how do you build one for React Native and web?

A small dedicated group should own it, with contributions from feature teams through a clear process. Without an owner it fragments; owned by a gatekeeper who reviews every change, it becomes a bottleneck.

Build it in layers. **Tokens** (colour, spacing, typography, radii, motion) are platform-agnostic data, generated into TypeScript for React Native and CSS variables for web. **Primitives** (`Box`, `Text`, `Stack`, `Pressable` wrappers) implement tokens per platform. **Components** (buttons, inputs, sheets, list rows) are built on primitives with variants, and accessibility built in: roles, labels, minimum touch targets, dynamic type support. Components ship with Storybook stories and visual regression tests.

Sharing with web: tokens and behaviour-only hooks share well; components share only if you invest in a cross-platform styling approach (some teams use libraries designed for both, such as Tamagui or a NativeWind setup). I would decide that explicitly in an ADR rather than drift into half-shared components.

Versioning: in a monorepo, the design system is a workspace package with a changelog and codemods for breaking changes. Adoption is measured: percentage of screens using design-system components, and accessibility audit results.

### Q13. What code review standards do you set for a React Native team, and how do you keep reviews fast?

Standards are about what matters for correctness and the team, enforced by tools wherever possible, so humans review design.

Automated: TypeScript strict, ESLint with the hooks rules as errors, the React Compiler's diagnostics, Prettier, import boundary rules, bundle size budget, unit and component tests, and a check that native changes have an owner's review via code owners.

Human checklist, short enough to remember: state ownership and placement (is this state in the right place, server data in the query layer); effect correctness (dependencies, cleanup, races); list rows (keys, memoization, no inline objects where the compiler does not cover them); thread placement (heavy work off the JS thread, animations on the UI thread); accessibility (labels, roles, touch targets); OTA compatibility (does this JavaScript depend on native code not in the current binary?); and tests for the behaviour, not the implementation.

Speed: PRs under about 400 changed lines, a target of first review within four working hours, two reviewers only for native or platform changes, and "comment, approve with nits" as the norm. I measure time to first review and PR size monthly and talk about it in retrospectives.

### Q14. How do you bring experienced native or web engineers up to speed on React Native?

By their background, because the gaps differ. Native engineers need React and JavaScript: the render model, effects, stale closures, reference equality, immutability, and the event loop. Web React engineers need mobile: threads, native modules, builds and signing, app lifecycle, lists and memory, store release and OTA.

The programme: a written concept map for each background (like the one in the start-here section of this guide), a sample app with deliberate bugs to fix, a first task that crosses JavaScript and native code paired with someone from the other background, and review rotation so each person sees both kinds of PR. Tooling catches the common mistakes while habits form.

I measure it: time to first production PR, and categories of review findings in the first three months. Example: pairing native and web engineers on the first native module task cut the time for native engineers to ship their first React feature roughly in half compared with self-study.

### Q15. What is your testing strategy for a React Native app?

A pyramid adapted to React Native, with the most tests where bugs actually are.

**Unit tests (Jest)** for pure TypeScript: reducers, selectors, validation, formatting, API mapping, hooks with `renderHook`. Fast and many. **Component tests (React Native Testing Library)** for behaviour: render a screen with mocked network (MSW or a mocked API client), interact like a user (`userEvent`), and assert on what is visible. These catch most regressions. **End-to-end tests (Detox or Maestro)** for a few critical journeys: sign in, purchase, the core loop, on real devices or emulators in CI. **Native tests** (XCTest, JUnit) for native modules.

Supporting tools: Reassure for render performance regressions on key components, visual regression for the design system, contract tests or generated clients against the backend schema. Snapshot tests sparingly, because large snapshots get approved without being read.

CI shape: unit and component tests on every PR in minutes; end-to-end smoke tests on every PR for the top journeys; the full end-to-end suite nightly and before release. Flaky tests are quarantined within a day and fixed or deleted within a week, because a flaky suite trains people to ignore red.

### Q16. How do you set and enforce performance budgets?

Pick a few metrics users feel, measure them on a representative device, and fail CI or block a release when they regress.

The metrics I use: cold start time to interactive on a mid-range Android and an older iPhone, JS and UI frame drops during a scripted scroll of the main list, memory after a standard journey, JavaScript bundle size, and app download size. Production metrics come from performance monitoring (for example Sentry or Firebase Performance) segmented by device class.

Enforcement: bundle size in CI on every PR (as in the script above), Reassure tests for render counts and durations of key components on every PR, startup and scroll benchmarks on a device farm nightly with thresholds, and release gates: no store or OTA release if p75 startup on the reference device regressed by more than a set percentage.

The senior part is ownership: each budget has an owner, regressions get a ticket with the PR that caused them, and the budget is reviewed quarterly so it stays meaningful. Example: a bundle budget caught a date library that added several hundred kilobytes through a locale import; the fix was one import change.

### Q17. How do you run a security review for a React Native app?

I use OWASP MASVS as the checklist and focus on React Native specific risks.

**Secrets:** anything in the JavaScript bundle is public; Hermes bytecode is not encryption and can be decompiled. API keys that grant real power stay on the server; the app gets short-lived tokens. **Storage:** tokens in the Keychain and Keystore through `expo-secure-store` or a similar library, never in AsyncStorage or plain MMKV; sensitive caches encrypted. **Network:** TLS only, no certificate pinning by default, and where a contract or regulator demands it, your own keys with a backup pin and a rotation plan. **Deep links and WebViews:** validate every deep link parameter, never pass link data into navigation or API calls unchecked, lock WebViews to allowed origins and avoid exposing native bridges to arbitrary pages. **OTA:** code signing for updates, protected publish credentials, and an audit trail. **Integrity:** App Attest and Play Integrity for high-value APIs; root and jailbreak detection as a signal, not a guarantee. **Dependencies:** audit and lockfiles, and review of native code in new libraries.

The process: a threat model per sensitive feature (payments, account, health data), automated scanning in CI, and an external penetration test before major launches.

### Q18. How do you make accessibility a requirement rather than a late fix?

Make it part of the definition of done and the design system, and test it.

React Native maps accessibility props (`accessibilityLabel`, `accessibilityRole`, `accessibilityState`, `accessibilityHint`, and the `aria-*` and `role` props it also supports) to VoiceOver and TalkBack, so the work is mostly discipline. Design-system components set roles, labels and minimum touch targets by default and support font scaling; feature teams cannot easily build an inaccessible button.

Process: designs include focus order, labels and states; PR review checks them; component tests query by role and label (React Native Testing Library's `getByRole` makes inaccessible UI hard to test, which is the point); and before release someone runs the key journeys with VoiceOver and TalkBack and the largest font sizes. Accessibility bugs are prioritised like functional bugs.

Example: switching component tests to role-based queries surfaced dozens of unlabelled icon buttons in a month, each fixed by adding a label to the shared icon button once.

### Q19. How do you mentor React Native engineers at different levels?

Match the support to the level and the gap.

For juniors: small, well-defined tasks with fast feedback, pairing on their first effect-heavy feature and their first native change, and review comments that explain the why with a link to a reference. For mid-level engineers: ownership of a feature end to end, including tests, performance and release, and coaching on trade-offs rather than answers. For seniors: scope beyond their feature, such as owning an upgrade, writing an ADR, running an incident review, or mentoring someone else; my role is sponsorship, putting their work in front of the people who decide promotions.

Cross-stack engineers get a specific plan: native engineers get React depth, web engineers get native depth, each paired with the other.

I measure mentoring by outcomes: who now owns things they did not own six months ago. Example: I helped a mid-level engineer own the move to FlashList across the app; they wrote the ADR, measured before and after, presented the result, and it became a key part of their promotion case.

### Q20. Product wants React Native inside our existing native iOS and Android apps. How do you approach it?

Brownfield React Native is a strong option, but the boundary design decides whether it succeeds.

First, the why: faster delivery of certain flows on both platforms, OTA updates for fast-changing screens, or sharing with web. Then pick the first surface carefully: a self-contained flow with few native dependencies and clear entry and exit points, such as a help centre or an onboarding flow, not the core navigation.

The technical design: one React Native host per app, initialised lazily or prewarmed after launch, so startup is not hurt; native navigation owns the outer flow and presents React Native screens, with a small, typed contract between them (a navigation module and a few TurboModules for session, analytics and feature flags, so React Native code reuses the native services rather than duplicating them). Expo supports brownfield integration as well, which helps with tooling and upgrades.

The organisational design: who owns the React Native host, the upgrade cadence and the shared modules, how native and React Native teams review each other's boundary changes, and how release trains coordinate store releases with OTA updates for the React Native part.

I would measure startup impact, memory, crash rate and delivery speed of the React Native flows against the native ones, and decide on further adoption from those numbers.

### Q21. How do you prioritise technical debt in a React Native codebase?

As a portfolio, with cost expressed in terms product cares about.

I keep a short, ranked list with an estimate and an impact for each item: "being three minors behind blocks the new camera library and costs two weeks per upgrade", "Redux holding server data causes stale data bugs, about four per quarter", "FlatList on the feed causes jank on 40 percent of Android sessions". Items with a visible user or delivery cost go first. Upgrade debt has a special status: it grows by itself, because every release widens the gap, so it gets a fixed budget every cycle.

Mechanics: a steady share of capacity (for example 15 to 20 percent) for platform health, plus "boy scout" fixes in feature work, plus occasional dedicated pushes for large items with a business case. Each large item has an ADR and a measurable finish line.

The trap I avoid is rewriting: replacing the state library or navigation wholesale rarely pays off. Strangler-style migrations, where new code uses the new pattern and old code moves when touched, almost always beat big-bang rewrites.

### Q22. How do you work with backend teams on API contracts?

Contract first, generated clients, and a shared definition of errors.

For REST, the API is defined in OpenAPI and reviewed by mobile before implementation; the TypeScript client and types are generated, and responses are validated at runtime with schemas generated from the same source, because TypeScript types alone do not check data. For GraphQL, the schema is the contract; we generate typed hooks and keep a normalised cache. Either way, mobile-specific concerns are part of the review: pagination style, payload size for slow networks, idempotency keys for retries, partial failure, and backwards compatibility, because mobile clients stay installed for months.

Versioning rule: the backend never breaks a field that a supported app version uses. We track the oldest active app version and agree a support window. Feature flags and server-driven configuration let us decouple releases.

The relationship part: a mobile engineer attends API design reviews, and contract tests run in both pipelines. Example: introducing generated clients and runtime validation turned a class of "undefined is not an object" crashes into logged validation errors with the exact field, which backend could fix in hours.

### Q23. How do you design the interview loop for a senior React Native engineer?

I design it to test the job, not trivia, and to be fair to candidates from web and native backgrounds.

The loop: a JavaScript and React round (closures, the event loop, rendering, effects, with real code to reason about rather than definitions); a React Native depth round (threads, the New Architecture, lists, navigation, native modules, release), where a web candidate can show learning ability and a native candidate their platform depth; a practical coding round (a small screen with an API, loading, error and empty states, and tests, in a real editor); a system design round; and a behavioral round.

Each round has a written rubric with level-calibrated signals, and interviewers are trained on it. I avoid questions whose answer is a library API name. For candidates crossing stacks, I look for depth in their own stack plus evidence of having learned React Native seriously; I would rather hire an excellent native engineer who understands React deeply than a React Native generalist who cannot debug a native crash.

I measure the loop: pass-through rates per round, correlation with performance reviews after a year, and candidate feedback.

### Q24. How do you measure engineering productivity without gaming it?

Measure flow and outcomes at team level, never individual activity counts.

I use a few delivery metrics (lead time from merge to users, deployment frequency including OTA, change failure rate, time to restore), quality metrics (crash-free sessions, ANR and hang rates, performance budgets) and developer experience signals (CI time, time to first review, build and Metro start times, a short quarterly survey). Lines of code, PR counts per person and story points are not targets, because they are easy to game and punish the work that matters, such as reviews and mentoring.

Metrics start conversations, not judgements. If lead time rises, we look at where work waits: review, CI, release trains. React Native gives specific levers: OTA for JavaScript fixes, Fast Refresh and fast CI for the inner loop, and cheap upgrades through CNG. Example: tracking CI time showed native builds on every PR dominated; caching and running native builds only when native files changed cut PR CI time by more than half.

## Recap

- Use one shape for every answer: context, approach with criteria, one real example, a number, a lesson.
- Match process to reversibility; native dependencies, state and navigation libraries, and Expo vs bare are harder to reverse than they look.
- Framework choice: product, team, existing code and constraints; record it in an ADR and de-risk with a spike.
- The New Architecture is the only architecture since 0.82; migrations are about upgrading in steps and replacing interop-only libraries.
- Keep current with a cadence, an owner, a runbook and CNG; measure engineer-days per upgrade.
- OTA is a governed release channel: JavaScript and assets only, runtime versions from a fingerprint, staged rollout, signed updates, instant rollback.
- Separate JS thread and UI thread problems in performance incidents; add a guard after every fix.
- Own the native boundary deliberately: a platform group, typed module specs, code owners.
- Enforce architecture, budgets and standards with tools, and spend human review on design.
- Lead by building defaults and growing people, and measure outcomes at team level.
