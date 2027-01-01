---
title: Test Strategy, Mocking and CI
summary: How to shape a React Native test suite (static checks, unit, component, native, contract, E2E, visual and production signals), what to mock and where, native module mocks, snapshot and visual regression trade-offs, coverage, and a CI pipeline that stays fast and trusted as the team grows.
level: senior
tags: [react-native, testing, strategy, mocking, snapshots, visual-regression, coverage, ci, flaky-tests, monorepo]
checked: 2026-12-23
---

## Overview

Since the last release, customers who close the payment sheet to check their order read "Payment failed. Contact your bank." The release updated the payment SDK, and no test turned red.

```ts
// checkout.test.ts, written two years ago
jest.mock('@/payments/native', () => ({
  pay: jest.fn().mockRejectedValue({ code: 'E_CANCELLED' }),
}));
```

The screen stays quiet for `E_CANCELLED` and shows the red message for every other code. The new SDK sends `cancelled`. Jest cannot see this, because the mock still repeats what the old SDK did. Which layer of your tests would have noticed?

The previous three topics cover the tools. This one is about **decisions**: how many tests of each kind, what to mock and what to keep real, when snapshots help, what coverage means, and how all of it runs in CI without slowing the team down.

"How would you set up testing for a React Native app with 20 engineers?" has no single right answer. A strong one shows what each layer costs and what confidence it buys, places mocks at architectural boundaries, and treats flaky tests as a production problem.

Much of the risk lives where JavaScript tests cannot reach: native modules, the build configuration of two platforms, Hermes, release-only settings and over-the-air updates. A good strategy covers that risk deliberately.

> [!NOTE]
> **Coming from Flutter or iOS:** the layers map closely. Jest unit tests match XCTest/Swift Testing unit tests or Dart `test`; RNTL component tests match Flutter widget tests (but without real layout); Detox and Maestro match XCUITest or Flutter `integration_test`/Patrol. React Native adds **native unit tests** for your Turbo Native Modules on both platforms.

## How it works under the hood

### The shape of a React Native suite

The classic **test pyramid** says: many unit tests, fewer integration tests, very few UI tests. The **testing trophy** (popularised in the React community) adds static analysis at the base and puts the most weight on **integration** tests: for UI code, a component test that renders a real screen with its hooks, store and API client gives more confidence per minute than many tiny unit tests of internals.

For React Native, a shape that works well:

| Layer | Tool | Runs on | Speed | Catches | Typical share of effort |
| --- | --- | --- | --- | --- | --- |
| Static | TypeScript strict, ESLint (hooks rules, testing-library rules) | Node | Seconds | Type errors, rule violations, un-awaited test events | Always on |
| Unit | Jest | Node | Milliseconds per test | Logic: pricing, mappers, reducers, state machines, hooks | Medium |
| Component and integration | Jest + RNTL + MSW | Node | Tens of ms per test | Screen behaviour with real hooks, stores, API client | Largest |
| Native unit | XCTest, JUnit | Simulator, JVM | Seconds | Turbo Native Module and native view logic | Small, where native code exists |
| Contract | Schema checks, consumer-driven contracts | Node / backend CI | Seconds | App and API disagreeing | Small |
| End-to-end | Detox or Maestro | Simulator, emulator, devices | Minutes | Real build, native config, journeys | Small, critical journeys |
| Visual | Screenshots compared with baselines | Simulator or device | Minutes | Layout, theming, RTL, dark mode regressions | Small, key screens |
| Performance | Reassure (render counts and durations), traces from E2E | Node, devices | Minutes | Render regressions, startup and frame drops | Targeted |
| Production | Crash and error reporting, staged rollouts, feature flags | Users' devices | Continuous | Everything the rest missed | Always on |

```mermaid
flowchart TB
  P["Production signals: crashes, staged rollout, flags"] --> E["E2E: few critical journeys on real builds"]
  E --> V["Visual and performance checks on key screens"]
  V --> C["Component and integration tests: most effort"]
  C --> U["Unit tests: logic and hooks"]
  U --> S["Static analysis: TypeScript and ESLint"]
```

The right proportions depend on the app. A banking app with heavy business rules leans on unit tests; a content app with many screens leans on component tests; an app built around native capabilities (camera, maps, Bluetooth) needs more native and E2E coverage.

### What to mock: boundaries, not internals

A mock replaces something real, so every mock is a place where the test can lie. The rule that keeps lies small: **mock at the boundaries of your system, keep everything inside real.**

```mermaid
flowchart LR
  subgraph Real["Kept real in component tests"]
    UI["Screens and components"] --> H["Hooks and view models"]
    H --> ST["Stores and query cache"]
    ST --> API["API client and mappers"]
  end
  API --> NET["Network: MSW"]
  H --> NM["Native modules: spec mocks or fakes"]
  H --> T["Time and randomness: fake timers, seeded ids"]
  ST --> PS["Persistence: in-memory fakes"]
  H --> AN["Analytics, crash SDKs: spies"]
```

Boundaries worth replacing:

- **Network**: with MSW, so the API client, interceptors and error mapping stay real.
- **Native modules**: at their spec module or a TypeScript facade (covered in the Unit Testing with Jest topic), with library-provided mocks for third-party modules.
- **Time and randomness**: fake timers, a fixed system time, deterministic ID generators.
- **Persistence**: in-memory fakes for storage wrappers (MMKV, AsyncStorage, SQLite access layer).
- **Third-party SDKs with side effects**: analytics, crash reporting, ads, payments. Spies so you can assert "we tracked checkout_completed".
- **Platform services**: permissions, location, notifications, biometrics.

Things not to mock in component tests: your own hooks, child components, selectors, the state library's hooks (`useSelector`, `useQuery`), navigation hooks when navigation is the behaviour, and the API client. Mocking those turns a test into a restatement of the implementation.

**Fakes versus mocks.** A *fake* is a working lightweight implementation (an in-memory key-value store, a fake location provider that emits a scripted route). A *mock* records interactions so you can assert on them. Prefer fakes for things with state (storage, a repository), mocks for fire-and-forget side effects (analytics). Fakes make tests read like behaviour; mocks make tests read like call logs.

### Native module mocks at scale

A real app uses dozens of native libraries. Without a plan, each test file grows its own mocks and they drift. At scale:

- **One registry**: a `test/nativeMocks.ts` imported from `jest.setup.ts`, listing every native module mock with a comment on why and where the library's own mock came from.
- **Prefer the library's mock** when it exists (gesture handler's `jestSetup`, safe area context's `jest/mock`, Reanimated's `setUpTests`, the AsyncStorage `jest` entry). They track the library's API.
- **Typed mocks for your own Turbo Native Modules**: build them from the Codegen spec interface so a new method without a mock is a type error.
- **Fail loudly on unmocked native calls**: a native module that is imported but not mocked should throw a helpful error in tests, not return `undefined` silently.
- **Override per test** with `jest.mocked(...)` rather than redefining the module.

### Snapshot testing

`expect(value).toMatchSnapshot()` serialises a value on the first run, stores it in a `__snapshots__` file, and on later runs fails if the serialisation changed. `toMatchInlineSnapshot()` stores it inside the test file. In React Native, people often snapshot the rendered tree (`screen.toJSON()`), which serialises host elements with all their props and styles.

What snapshots are good at: catching **unintended** changes in output that is small, stable and meaningful to read in a diff. Examples: a serialised API request body, a generated deep link configuration, an error message map, a theme token object, a tiny presentational component.

What they are bad at:

- **Large trees**: a screen snapshot is hundreds of lines; any style tweak changes it; reviewers cannot tell a bug from an intended change; people run `jest -u` and move on. The test then asserts "the output is whatever it is now".
- **Behaviour**: a snapshot does not say what should happen when the user presses a button.
- **Visual correctness**: a tree snapshot is not a picture. A broken layout can produce an identical tree.

In CI, run Jest with `--ci` so a missing snapshot fails instead of being written silently.

### Visual regression testing

Visual tests compare **pixels**: render a screen on a fixed simulator or device, take a screenshot, compare it with an approved baseline with a tolerance, and fail if too many pixels differ. They catch what other tests cannot: a broken layout on small screens, a wrong colour in dark mode, mirrored icons in right-to-left languages, text truncation with large fonts.

Approaches in React Native:

- **Component catalogue screenshots**: Storybook for React Native renders each component state in isolation; a test harness opens each story on a simulator and captures it. Good coverage of the design system with stable inputs.
- **E2E screenshots**: Maestro's `assertScreenshot` compares the current screen (optionally cropped to an element) with a reference image at a threshold; Detox's `device.takeScreenshot` can feed an image comparison library such as `jest-image-snapshot`.
- **Device cloud and hosted services** that store baselines and show visual diffs for review.

Pixel tests need stable conditions: the same device model, OS version, fonts, locale, time and data; animations off; dynamic content (maps, avatars, timestamps) masked or fixed. Keep them to key screens and design system components, because every baseline is a file someone must review when design changes.

### Coverage

Jest collects coverage by instrumenting code with Istanbul when you run `jest --coverage`. It reports **statement, branch, function and line** coverage, and `coverageThreshold` can fail the run below a level, globally or per path.

Coverage measures what **ran**, not what was **checked**. A test with no assertions can cover a whole module. So:

- Use coverage to **find untested code**, especially critical paths (payments, auth, sync, migrations).
- Set **per-area thresholds**: high for domain logic and data layers, lower for UI glue covered by component and E2E tests.
- Gate **patch coverage** (coverage of changed lines in a pull request) rather than a global number that one huge refactor can swing.
- Remember coverage is JavaScript only: native modules, native configuration and release settings have zero Jest coverage, whatever the number says.

### CI pipeline

A pipeline for a React Native team usually has these stages, ordered from cheapest and fastest to most expensive:

```mermaid
flowchart LR
  A["Install with cache"] --> B["Typecheck and lint"]
  B --> C["Jest unit and component, sharded"]
  C --> D["Native unit tests if native code changed"]
  D --> E["Build e2e binaries, reuse if fingerprint unchanged"]
  E --> F["E2E smoke on emulator"]
  F --> G["Merge to main: full E2E, visual, perf"]
  G --> H["Nightly: device matrix, staging contract flows"]
```

Key techniques:

- **Caching**: package manager cache, Jest's transform cache, Gradle and CocoaPods or Swift Package Manager caches, and built binaries.
- **Fingerprints**: Expo's `@expo/fingerprint` computes a hash of everything that affects the native build (native folders, config plugins, native dependencies). If it is unchanged, CI reuses a previously built binary and only the JavaScript bundle changes, saving most of the build time for JS-only pull requests. The same fingerprint idea underpins runtime version compatibility for over-the-air updates, covered in the OTA Updates and Release Strategy topic.
- **Sharding and parallelism**: `jest --shard=i/n` across machines; several simulators per macOS machine for E2E.
- **Affected-only runs**: `jest --changedSince=origin/main` or the monorepo tool's affected graph on pull requests; the full suite on main.
- **Reporting**: JUnit XML from Jest and Maestro, artifacts (videos, screenshots, logs) for every E2E failure, and a dashboard of duration and flake rate over time.
- **Required checks**: only stable, fast checks block merging; slow or still-flaky ones report but do not block until they earn it.

## Code examples

### A central native module mock registry

```typescript
// test/nativeMocks.ts: imported once from jest.setup.ts
import 'react-native-gesture-handler/jestSetup';
import type { Spec } from '@/specs/NativeBiometrics';

// Library-provided mocks: they track the library's real API.
jest.mock('react-native-safe-area-context', () =>
  require('react-native-safe-area-context/jest/mock').default,
);

// Our own Turbo Native Modules. "satisfies Spec" makes a method without a mock a type error.
jest.mock('@/specs/NativeBiometrics', () => ({
  __esModule: true,
  default: {
    isAvailable: jest.fn(async () => true),
    authenticate: jest.fn(async () => ({ success: true })),
  } satisfies Spec,
}));

// Storage: a fake with real behaviour rather than a call recorder.
jest.mock('@/platform/storage', () => {
  const data = new Map<string, string>();
  return {
    storage: {
      getString: (key: string) => data.get(key),
      set: (key: string, value: string) => void data.set(key, value),
      delete: (key: string) => void data.delete(key),
      clearAll: () => data.clear(),
    },
  };
});

// Analytics: a spy, because the only thing to check is what was sent.
jest.mock('@/analytics', () => ({ track: jest.fn(), identify: jest.fn() }));
```

```typescript
// jest.setup.ts
import './test/nativeMocks';
import { storage } from '@/platform/storage';

afterEach(() => {
  storage.clearAll(); // fakes keep state, so reset it between tests
});
```

### A typed builder for test data

```typescript
// test/builders.ts
import type { Order, User } from '@/domain/types';

let sequence = 0;
const nextId = (prefix: string) => `${prefix}-${++sequence}`;

// Defaults describe a valid, boring object; tests override only what matters to them.
export function buildUser(overrides: Partial<User> = {}): User {
  return {
    id: nextId('user'),
    name: 'Ana Silva',
    email: 'ana@example.com',
    verified: true,
    createdAt: '2021-03-01T09:00:00Z',
    ...overrides,
  };
}

export function buildOrder(overrides: Partial<Order> = {}): Order {
  return {
    id: nextId('order'),
    userId: nextId('user'),
    status: 'preparing',
    items: [{ sku: 'flat-white', qty: 1, unitPrice: 320 }], // minor units
    ...overrides,
  };
}
```

```typescript
// A test reads as the behaviour it checks.
const unverified = buildUser({ verified: false });
const readyOrder = buildOrder({ status: 'ready', userId: unverified.id });
```

The same builders feed MSW handlers, Storybook stories and Maestro test-support API payloads, so the whole team describes data the same way.

### Snapshots used well

```typescript
// src/api/__tests__/checkoutRequest.test.ts
import { toCheckoutRequest } from '../checkoutRequest';
import { buildOrder } from '../../../test/builders';

it('serialises an order into the checkout API body', () => {
  const body = toCheckoutRequest(buildOrder({ id: 'order-1', userId: 'user-1' }), { tipPercent: 10 });

  // Small, stable and meaningful: a change here is an API contract change.
  expect(body).toMatchInlineSnapshot(`
    {
      "currency": "GBP",
      "lines": [
        {
          "quantity": 1,
          "sku": "flat-white",
          "unit_price_minor": 320,
        },
      ],
      "order_id": "order-1",
      "tip_minor": 32,
      "user_id": "user-1",
    }
  `);
});
```

Compare that with `expect(screen.toJSON()).toMatchSnapshot()` on a whole checkout screen: hundreds of lines of styles that change with every design tweak and say nothing about the API.

### Contract safety: fixtures validated against the API schema

```typescript
// test/msw/contract.test.ts
import { z } from 'zod';
import { ordersFixture } from './fixtures/orders';

// In a real project this schema is generated from the OpenAPI document,
// so the backend's contract, not a hand-written copy, is the source of truth.
const OrderSchema = z.object({
  id: z.string(),
  title: z.string(),
  status: z.enum(['preparing', 'ready', 'collected', 'cancelled']),
});

it('every MSW orders fixture matches the API contract', () => {
  for (const order of ordersFixture) {
    expect(() => OrderSchema.parse(order)).not.toThrow();
  }
});
```

If the backend renames a field or drops a status, regenerating the schema makes this test fail in the app's pipeline. A **new** status does not fail it, because the old fixtures are still valid: that case is caught by the compiler, if the app switches exhaustively over the generated type, and by a fallback for unknown values at runtime. Teams with many services go further with consumer-driven contract testing (for example Pact), where the app publishes the requests and responses it relies on and the backend pipeline verifies them.

### Performance regression tests with Reassure

**Reassure** (by Callstack) runs component scenarios many times in Jest with RNTL, records render counts and durations, and compares a branch against a baseline from the main branch.

```tsx
// src/feed/__perf__/Feed.perf-test.tsx
import { measureRenders } from 'reassure';
import { screen, userEvent } from '@testing-library/react-native';
import { FeedScreenWithProviders } from '../../../test/perfHarness';

test('liking a post does not re-render the whole feed', async () => {
  const scenario = async () => {
    const user = userEvent.setup();
    await user.press(await screen.findByRole('button', { name: 'Like post 3' }));
    await screen.findByRole('button', { name: 'Unlike post 3' });
  };

  await measureRenders(<FeedScreenWithProviders />, { scenario });
});
```

```bash
# On CI: measure the base branch, then the pull request, and compare.
git switch main && npm ci && npx reassure --baseline
git switch --detach - && npm ci && npx reassure
```

Render counts are deterministic and catch the regressions that matter most in React (an unstable callback re-rendering every row); durations in Node are noisy and only indicative. Real frame performance still needs traces on devices, covered in the Rendering Performance and Re-renders topic.

### Coverage configuration with per-area thresholds

```javascript
// jest.config.js (excerpt)
module.exports = {
  preset: '@react-native/jest-preset',
  collectCoverageFrom: [
    'src/**/*.{ts,tsx}',
    '!src/**/*.stories.tsx',
    '!src/**/__perf__/**',
    '!src/specs/**', // Codegen specs: tested natively
  ],
  coverageThreshold: {
    global: { lines: 70, branches: 60 },
    './src/domain/': { lines: 95, branches: 90 }, // pricing, rules, state machines
    './src/data/': { lines: 85, branches: 75 }, // API client, mappers, sync
  },
  coverageReporters: ['text-summary', 'lcov', 'cobertura'],
};
```

### A GitHub Actions pipeline for pull requests

```yaml
# .github/workflows/pr.yml
name: pr
on: [pull_request]

concurrency:
  group: pr-${{ github.ref }}
  cancel-in-progress: true # a new push cancels the old run

jobs:
  static:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - uses: actions/setup-node@v4
        with: { node-version: 22, cache: npm }
      - run: npm ci
      - run: npx tsc --noEmit
      - run: npx eslint . --max-warnings 0

  jest:
    runs-on: ubuntu-latest
    strategy:
      matrix:
        shard: [1, 2, 3, 4]
    steps:
      - uses: actions/checkout@v4
        with: { fetch-depth: 0 } # only needed if you add --changedSince
      - uses: actions/setup-node@v4
        with: { node-version: 22, cache: npm }
      - run: npm ci
      - name: Restore Jest transform cache
        uses: actions/cache@v4
        with:
          path: .jest-cache
          key: jest-${{ runner.os }}-${{ hashFiles('package-lock.json', 'babel.config.js', 'jest.config.js') }}
      - name: Unit and component tests
        run: >
          npx jest --ci --cacheDirectory .jest-cache
          --shard=${{ matrix.shard }}/4
          --coverage --coverageThreshold='{}'
          --reporters=default --reporters=jest-junit
      - uses: actions/upload-artifact@v4
        if: always()
        with:
          name: jest-results-${{ matrix.shard }}
          path: |
            junit.xml
            coverage/lcov.info

  native-fingerprint:
    runs-on: ubuntu-latest
    outputs:
      hash: ${{ steps.fp.outputs.hash }}
    steps:
      - uses: actions/checkout@v4
      - uses: actions/setup-node@v4
        with: { node-version: 22, cache: npm }
      - run: npm ci
      - id: fp
        # Changes only when native code, native dependencies or config plugins change.
        run: echo "hash=$(npx @expo/fingerprint fingerprint:generate --platform android | jq -r .hash)" >> "$GITHUB_OUTPUT"

  # The e2e job (see the End-to-End Testing with Detox and Maestro topic) restores a cached
  # Android binary keyed by needs.native-fingerprint.outputs.hash, builds only on a miss,
  # then runs the Maestro smoke flows on an emulator.
```

`jest-junit` is a separate reporter package; install it as a dev dependency if you use it. Each shard sees only a quarter of the coverage, so the thresholds from the config would fail there: the empty `--coverageThreshold` switches them off, and a later job merges the shard reports and checks the limits. On a monorepo, replace the plain Jest step with the monorepo tool's affected command so only changed packages and their dependants run.

### A flaky test policy, in code

```javascript
// jest.config.js (excerpt): quarantined tests run in a separate, non-blocking job.
module.exports = {
  ...(process.env.RUN_QUARANTINE
    ? { testMatch: ['**/*.quarantine.test.{ts,tsx}'] } // only the quarantined tests
    : { testPathIgnorePatterns: ['/node_modules/', '\\.quarantine\\.test\\.tsx?$'] }),
};
```

```typescript
// src/sync/__tests__/conflicts.quarantine.test.ts
// QUARANTINED 2026-12-10 by @payments-team, ticket MOB-4821, fix by 2026-12-24.
// Fails about 1 in 40 runs: the merge order depends on promise timing.
```

The naming convention makes quarantine visible in code review and searchable; the ticket and date make it temporary.

## Pitfalls and interview traps

> [!TRAP]
> "We have 85% coverage, so we are well tested." Coverage counts lines that ran, not behaviour that was checked, and it ignores native code, build configuration and release settings entirely. Ask what is **not** covered by any layer: native modules, release builds, OTA compatibility, the backend contract.

> [!TRAP]
> Mocking your own hooks and components in screen tests. The test then checks that the screen calls the mock, not that the feature works. Mock at boundaries (network, native, time, storage, third-party SDKs) and keep your own code real.

> [!WARNING]
> Snapshot fatigue: big snapshots that change in every pull request get updated with `jest -u` without reading. At that point they are tests that can never fail. Keep snapshots small and meaningful, review them like code, and run `jest --ci` so missing snapshots fail.

> [!TRAP]
> "Jest snapshots are our visual regression tests." A serialised tree is not a picture. Layout, colours, fonts and clipping are invisible to it. Visual regression needs screenshots from a real renderer on a fixed device.

> [!WARNING]
> Automatic retries without tracking. A pipeline that retries every failed test three times goes green while hiding race conditions that users hit. Allow at most one retry, record every retry as a flake, and give flaky tests owners and deadlines.

> [!TRAP]
> Testing only the debug build. Release builds use Hermes bytecode, R8 or ProGuard on Android, different environment variables and no dev tooling. Run at least the E2E smoke suite on a release build before every store submission.

> [!WARNING]
> Over-the-air updates bypass the store pipeline. A JavaScript update that depends on a native module the installed binary does not have will crash on launch. Tie OTA publishing to the same test gates as a release, and protect compatibility with runtime versions or fingerprints.

> [!SENIOR]
> Strategy is about **risk per minute of CI and per hour of maintenance**. A senior answer names the app's biggest risks (money, data loss, auth, native crashes, upgrades), assigns each to the cheapest layer that can catch it, and accepts that some risk is handled after release by staged rollouts, feature flags and crash monitoring rather than by more tests.

## Interview questions

### Q1. How would you structure the test suite for a React Native app?

I start from the risks, then assign each to the cheapest layer that catches it:

- **Static analysis** as the base: TypeScript in strict mode, ESLint with the hooks rules and the Jest and Testing Library plugins, run on every pull request.
- **Unit tests** in Jest for logic with real complexity: pricing, validation, mappers, reducers, state machines, hooks with behaviour.
- **Component tests** with RNTL as the largest layer: screens rendered with their real hooks, stores and API client, the network replaced by MSW, native modules mocked at their spec.
- **Native unit tests** in XCTest and JUnit for our own Turbo Native Modules and native views.
- **Contract checks** so MSW fixtures cannot drift from the API schema.
- **A small E2E suite** on release builds for the journeys that would cost money if broken: sign-up, login, the core loop, payment.
- **Visual checks** for the design system and a few key screens in light, dark and right-to-left modes.
- **Production safety**: crash reporting with source maps, staged rollouts, feature flags and kill switches.

The weight shifts with the product, but that shape gives most confidence per CI minute for a typical React Native app.

### Q2. Pyramid or trophy: which fits React Native better?

For the JavaScript side, the **trophy** usually fits better. Most React Native code is UI and data flow, and a component test that renders a real screen with real hooks and a mocked network catches more real bugs per test than many unit tests of tiny functions. Unit tests remain the right tool for dense logic.

But React Native also has a layer the trophy ignores: **native and build risk**. Native modules, two build systems, release configuration and Hermes are invisible to Jest. That pushes me to keep a small but non-negotiable E2E layer on release builds, plus native unit tests where we write native code.

So my answer is: trophy for JavaScript, plus a deliberate thin layer for native and release risk. The labels matter less than being able to say what each layer catches and why it is sized as it is.

### Q3. What do you mock, and what do you keep real?

I mock at the **boundaries** of the app and keep everything inside real:

- Network with MSW, so the API client, interceptors, parsing and error mapping are exercised.
- Native modules at their spec module or a facade, using library mocks when they exist.
- Time and randomness with fake timers and seeded IDs.
- Persistence with in-memory fakes behind our storage wrapper.
- Third-party SDKs with side effects (analytics, crash reporting, payments) with spies.

I keep real: components and their children, hooks, view models, stores, selectors, the query cache, navigation when it is part of the behaviour, and the API client.

The reasoning: every mock is a place where the test can disagree with production. Boundary mocks are few, stable and shared; internal mocks are many, drift constantly, and make tests restate the implementation, so refactoring breaks tests without changing behaviour.

### Q4. What is the difference between a mock, a stub, a spy and a fake?

- A **stub** returns canned answers so code can run: `getUser` always resolves to Ana. No assertions on how it was called.
- A **mock** records calls so you can assert on interactions: `expect(track).toHaveBeenCalledWith('checkout_completed', ...)`. In Jest, `jest.fn()` is both a stub and a mock.
- A **spy** wraps a real function or method, records calls, and can optionally replace behaviour: `jest.spyOn(Linking, 'openURL')`.
- A **fake** is a working, simplified implementation: an in-memory storage, a fake location service that emits a scripted route, a fake clock.

I prefer fakes for stateful dependencies, because tests then read as behaviour ("after saving, reading returns the value") and survive refactoring. I use mocks for side effects where the call **is** the behaviour, such as analytics events and native calls with no return value.

### Q5. How do you manage native module mocks in a large codebase?

- **One registry** imported from the Jest setup file, with every native module mock in one place and a comment on its source.
- **Library mocks first**: gesture handler, safe area context, Reanimated, storage libraries and many others ship official mocks that follow their real API.
- **Our own modules mocked at the Codegen spec**, typed from the spec interface, so adding a native method without a mock fails type checking.
- **Facades**: app code imports a small TypeScript wrapper around each native module (`biometrics.authenticate()`); most tests mock the facade, and only the facade's test touches the spec.
- **Loud failures**: an unmocked native module throws a clear error in tests instead of returning `undefined`.
- **Native tests for native code**: the real implementation is tested with XCTest and JUnit, because the Jest mock proves nothing about it.

During React Native upgrades I review the registry, because library mocks often change paths or APIs between versions.

### Q6. When are snapshot tests useful, and when are they harmful?

Useful when the output is **small, stable and meaningful in a diff**: serialised API request bodies, generated configuration (linking config, permissions lists), error message maps, theme tokens, tiny presentational components. A failing snapshot there signals a real change that a reviewer can judge.

Harmful when they are **large or volatile**: whole screens rendered with `toJSON()`. They change on every styling tweak, reviewers cannot spot a regression in 400 lines of props, and the team learns to run `jest -u` reflexively. At that point they block nothing and slow everything.

My rules: prefer inline snapshots for small values, keep file snapshots under a size limit, review snapshot diffs like code, run `jest --ci` in CI so new snapshots are not written silently, and use explicit assertions for behaviour. And never treat tree snapshots as visual tests.

### Q7. How would you set up visual regression testing for a React Native app?

I would start with the **design system**, because it has stable inputs and the highest reuse:

1. Write stories for each component state with Storybook for React Native.
2. In CI, launch a release-like build of the Storybook app on a **fixed** simulator and emulator (same model, OS version, locale, font scale), open each story, and capture screenshots.
3. Compare against approved baselines with a small tolerance, and show diffs in the pull request for designers and engineers to approve.

Then add **a few key screens** through the E2E tool (Maestro's `assertScreenshot` with a threshold and optional cropping, or Detox screenshots compared with an image comparison library), with fixed data, animations off and dynamic areas masked. I would cover light and dark mode, a right-to-left locale and the largest accessibility font size for those screens, because those are the regressions nobody notices in normal review.

The main cost is baseline maintenance, so I keep the set small, store baselines with the code or in a service with an approval workflow, and give design a say in approving changes.

### Q8. What does code coverage tell you, and how do you use it on a team?

Coverage tells you which lines, branches and functions **ran** during tests. It does not tell you whether the results were checked, whether edge cases were tested, or anything about native code and release configuration.

How I use it:

- To **find gaps**: critical modules (payments, auth, sync, migrations) with low coverage get attention.
- **Per-area thresholds** instead of one global number: high for domain and data layers, lower for UI glue covered by component and E2E tests.
- **Patch coverage** on pull requests: new and changed lines should be covered, which keeps the trend healthy without forcing people to test old code they did not touch.
- **Trend, not target**: a sudden drop is a signal; chasing 100% is a waste and encourages assertion-free tests.

When someone asks "what is our coverage", I answer with what the number excludes: native modules, build settings, the backend contract and OTA compatibility.

### Q9. How do you keep the CI pipeline fast as the app and team grow?

- **Order stages by cost**: typecheck and lint first, then Jest, then builds and E2E, so cheap failures stop the run early.
- **Cache everything deterministic**: dependencies, Jest's transform cache, Gradle, CocoaPods or Swift Package Manager, and built binaries.
- **Skip native builds when native inputs did not change**, using a fingerprint of native code, native dependencies and config plugins. Most pull requests in a React Native app are JavaScript-only.
- **Shard** Jest across machines and run E2E on several simulators in parallel.
- **Run what is affected** on pull requests (`--changedSince` or the monorepo graph), the full suite on main.
- **Tier E2E**: a short smoke set per pull request, the full suite on merge, the device matrix nightly.
- **Cancel superseded runs** when a new commit is pushed.
- **Watch the numbers**: p50 and p90 pipeline duration and flake rate on a dashboard, with an agreed budget.

### Q10. How do you handle flaky tests?

I treat flakiness as a defect with three possible owners: the product code (a real race), the test (bad waits, shared state) or the infrastructure (slow emulator, network).

Process:

1. **Detect**: track per-test pass rates across runs, including retries. A test that passes on retry is flaky, not green.
2. **Quarantine**: move it out of the blocking path into a separate job, with an owner, a ticket and a deadline. Quarantine without a deadline is deletion with extra steps.
3. **Diagnose** with artifacts: logs, screenshots, videos for E2E; run the test hundreds of times in a loop to reproduce.
4. **Fix the root cause**: deterministic data, fake timers, proper waits, isolation from other tests, or the real race in the product.
5. **Restore** to the blocking suite once it has a clean record.

Policy limits: at most one automatic retry, and retries counted as flakes on a dashboard reviewed weekly. Teams stop trusting a suite surprisingly fast, and once they do, real failures get ignored too.

### Q11. How do you test the native side of a React Native app?

Three levels:

- **Native unit tests** for our own Turbo Native Modules and Fabric components: XCTest or Swift Testing for the iOS implementation, JUnit with Robolectric or instrumented tests for Android. They test argument conversion, threading, error mapping into promise rejections, and the native logic itself.
- **JavaScript tests against the spec**: Jest tests mock the spec module to test how the app uses the module, including error paths that are hard to trigger natively.
- **E2E on real builds**: the only place where JavaScript, the generated Codegen glue and the native implementation run together. I keep at least one flow per native-module-heavy feature (camera, biometrics, payments SDK).

Build configuration is part of native risk too: a release build check on CI catches ProGuard or R8 stripping, missing `Info.plist` keys and entitlement issues before they reach a store review.

### Q12. How do you stop the app and the backend from drifting apart?

The risk is that MSW fixtures and the real API disagree, so the app passes its tests and fails in production.

- **Generate types and schemas from the API contract** (OpenAPI or GraphQL schema) rather than writing them by hand, and validate every MSW fixture against the generated schema in a test.
- **Parse responses at runtime** at the API boundary (with zod or similar), so an unexpected shape is a reported error, not a crash three screens later.
- **Consumer-driven contracts** for larger organisations: the app publishes the interactions it relies on, and the backend pipeline verifies them before deploying (Pact is the common tool).
- **A few E2E flows against real staging** as a final integration check, run on merge and nightly.
- **Version and deprecate API fields deliberately**, remembering that old app versions stay in users' hands for months, and over-the-air updates do not change the native binary.

### Q13. How do you test over-the-air updates?

An OTA update ships a new JavaScript bundle and assets to an existing native binary. The risks are incompatibility (the bundle calls a native module or method the binary does not have) and bad updates reaching everyone quickly.

- **Compatibility is enforced, not hoped for**: with EAS Update, the runtime version (often derived from the native fingerprint) ensures an update only goes to binaries built from compatible native code.
- **Same gates as a release**: the bundle published over the air must pass the same unit, component and E2E smoke tests, against a binary built from the same runtime version.
- **Test the update path itself**: an E2E run that installs the store binary, receives the update, restarts and completes a core journey, at least before significant updates.
- **Rollout and rollback**: publish to a small percentage or an internal channel first, watch crash-free sessions and errors, and have a tested rollback.

Release mechanics are covered in the OTA Updates and Release Strategy topic; the testing point is that OTA is a release and deserves release-level checks.

### Q14. How do you approach testing during a React Native upgrade?

Upgrades change native code, build tooling, the JavaScript engine and libraries at once, so the strategy is layered:

1. **Before**: make sure the E2E smoke suite and component tests are green and trusted; a flaky suite makes upgrades impossible to evaluate.
2. **Tooling changes**: update test configuration as part of the upgrade, for example the Jest preset moving to `@react-native/jest-preset` in 0.85, Detox compatibility for the target version, and library mocks whose paths changed.
3. **JavaScript layers**: run unit and component tests; fix failures from changed mocks or behaviour.
4. **Native layers**: native unit tests, then release builds on both platforms.
5. **E2E and visual** on the full device matrix, comparing screenshots before and after for renderer changes.
6. **Performance**: startup time and key interaction traces against the previous release.
7. **Release**: staged rollout with crash monitoring and a rollback plan.

I also keep upgrades small and frequent (one minor at a time, every few months), because each step is then testable, while a three-version jump mixes too many changes to diagnose.

### Q15. A product manager asks why the team spends 20% of its time on tests. How do you answer?

I answer in terms of what the tests protect and what they save:

- **Lead time**: with a trusted suite, a pull request merges the same day and releases go out weekly without a manual regression week. I would show the actual numbers: release frequency, hotfix count, time spent on manual QA.
- **Incidents**: the cost of a broken checkout or login for a day, compared with the cost of the tests that guard those journeys.
- **Change safety**: refactors, React Native upgrades and library migrations are only possible at a reasonable cost with good tests; without them, the codebase freezes and feature velocity falls over time.

Then I would be honest about waste: if some of the 20% goes into maintaining brittle snapshots or a flaky E2E suite, that is a problem to fix, and I would show the plan to reduce it. The goal is not more tests; it is the most confidence for the time spent.

### Q16. How do you organise testing in a React Native monorepo with several apps and shared packages?

- **Tests live with code**, one Jest project per package, a root config with `projects` so one command runs everything.
- **Pure packages without the React Native preset**: domain logic and API clients run in a plain Node environment, which is faster and unaffected by React Native upgrades.
- **A shared test-utils package**: custom render with providers, MSW handlers, data builders, native mock registry, so every app tests the same way.
- **Affected-only execution**: the monorepo tool (Nx, Turborepo) decides which packages and apps a change affects and runs only their tests on pull requests.
- **Contracts between packages**: the design system has visual tests and its own component tests; apps trust it and test their usage, not its internals.
- **Ownership**: each package has an owning team in a CODEOWNERS file, and that team owns its tests' flake rate.

### Q17. What is wrong with this testing setup?

```javascript
// jest.config.js
module.exports = {
  preset: '@react-native/jest-preset',
  setupFiles: ['./test/mockEverything.js'], // mocks 140 modules, including our own hooks
  testTimeout: 30000,
};
// CI: jest --coverage --passWithNoTests || true
```

- `|| true` makes CI pass even when tests fail. The pipeline is decoration.
- `--passWithNoTests` hides a misconfigured `testMatch` that finds zero tests.
- **Mocking 140 modules including our own hooks** means tests check a fantasy app. Mocks belong at boundaries only.
- Putting mocks in `setupFiles` means they run before the test framework is installed; mocks and global hooks that need `expect` or `beforeEach` belong in `setupFilesAfterEnv`.
- A **30-second default timeout** hides slow and hanging tests; a test that needs 30 seconds is usually waiting on something real (timers, network) that should be faked.
- No `--ci` flag. Jest switches it on by itself only where it recognises the CI system; anywhere else missing snapshots are written silently.
- No `restoreMocks` or `clearMocks`, so spies leak between tests.

Fixed: remove `|| true`, add `--ci`, keep the default timeout (or a modest one), move setup into `setupFilesAfterEnv`, shrink mocks to boundaries, enable `restoreMocks`, and add coverage thresholds for the critical areas.

### Q18. Design the testing strategy for a ride-hailing app built in React Native.

I would map the main risks first: payments and fares, the live trip (location, maps, sockets), authentication, the driver and rider state machines, and crashes on low-end Android devices.

- **Unit**: fare calculation and rounding, the trip state machine (requested, matched, arriving, in trip, completed, cancelled, with every allowed transition), ETA formatting, retry and backoff for the realtime connection. These are dense logic and get high coverage targets.
- **Component**: booking screen flows with MSW (quotes, surge confirmation, errors), the trip screen driven by a fake realtime source that emits scripted location updates, cancellation flows, payment method selection.
- **Native**: unit tests for our location and background-task modules on both platforms, especially permission states and background behaviour.
- **Contract**: schemas for quote, trip and payment APIs generated from the backend contract; fixture validation in CI.
- **E2E with Maestro**: request a ride on a mock backend that simulates driver acceptance and movement, cancel a trip, add a card in the payment sandbox, handle location denied. Maestro suits this app because maps and live updates fight gray-box synchronisation.
- **Visual**: booking and trip screens in light, dark and right-to-left locales.
- **Performance**: Reassure scenarios for the trip screen's re-renders as locations stream in, and device traces on a low-end Android phone for map frame rate.
- **Production**: staged rollouts by market, feature flags for new pricing logic, crash and ANR monitoring with alerts, kill switches for risky features.

The realtime and location parts get the most attention, because they are where JavaScript, native code and the backend meet under time pressure. This app is analysed fully in the Design a Ride-Hailing Live Tracking App topic.

## Problem solving

### Problem 1: Turn around an untrusted test suite

You join a team as mobile lead. Facts: 1,800 Jest tests (12 minutes, about 5% fail intermittently), 600 whole-screen snapshots, 220 Detox tests (75 minutes nightly, 25% of nights fail), no visual tests, and engineers merge with failing checks "because they are always red". Write a 90-day plan.

#### Solution

**Days 1 to 15: measure and stop the bleeding.**

- Collect a month of results: per-test pass rate, duration, failure category. Publish a dashboard.
- Make checks **required again** with a small trusted set: typecheck, lint, and the Jest tests that have not flaked in 30 days.
- **Quarantine** every flaky Jest and Detox test into non-blocking jobs, each with an owner and a deadline.
- Add `--ci`, `restoreMocks`, fail-on-`console.error`, and MSW with `onUnhandledRequest: 'error'`.

**Days 15 to 45: fix the foundations.**

- Build the shared test utilities: custom render with fresh providers, data builders, MSW handlers, native mock registry. Most flaky Jest tests come from shared state and real timers; fix them with these.
- **Snapshots**: delete whole-screen snapshots that have been updated more than a few times without a related bug, replacing a few of them with behavioural RNTL assertions on what the screen is for. Keep small serialisation snapshots.
- Jest speed: transform cache in CI, sharding, `--changedSince` on pull requests. Target under 6 minutes.

**Days 45 to 90: reshape E2E and add what is missing.**

- With product, pick the **25 critical journeys**. Rewrite or keep those as stable E2E flows (per-run users, release builds, launch arguments, animations off). Push the rest down to component tests or delete them.
- Evaluate Maestro for the flows that fight Detox synchronisation; migrate those if the pilot is better.
- Add **visual tests** for the design system in light and dark mode.
- Agree a **flake budget** (for example under 1% of runs) and a weekly 15-minute review.

**Success criteria at day 90**: required checks green on main for 30 days straight, pull request feedback under 10 minutes, nightly E2E pass rate above 95%, zero merges with failing required checks, and a shrinking quarantine list.

### Problem 2: Decide what to test for a new feature

Your team is adding "split the fare" to a ride-hailing app: the rider invites up to three contacts (from the device's contacts, with permission), each invitee accepts or declines in their app, the fare is split equally among those who accepted, and the payment provider charges each card. Write the test plan: what goes in which layer, and what you mock.

#### Solution

| Behaviour | Layer | Real | Mocked |
| --- | --- | --- | --- |
| Equal split with rounding to the minor unit, remainder to the requester | Unit (Jest) | `splitFare` function | Nothing |
| Invite state machine: invited, accepted, declined, expired, at most three, no duplicates | Unit | State machine | Clock (fake timers for expiry) |
| Contact picker screen: permission granted, denied, limited (iOS) | Component (RNTL) | Screen, hooks, store | Contacts native module (spec mock with three permission states) |
| Invite flow: pick contacts, send, see pending statuses update | Component | Screen, store, API client | Network (MSW), realtime events (fake emitter) |
| Error paths: invitee's card declined, API 409 when trip already paid | Component | Same | MSW returning 402 and 409 |
| Analytics events for invite sent and split completed | Component | Same | Analytics spy |
| API contract for invite and split endpoints | Contract | Generated schema | Nothing |
| Contacts native module on both platforms | Native unit | Native implementation | OS contacts store (test fixtures) |
| Requester invites one contact, contact accepts on a second simulator, fares split | E2E (Maestro, two devices or one device plus test API acting as invitee) | Release build, staging sandbox | Invitee acceptance through a test-support API |
| Split summary screen in light, dark and right-to-left | Visual | Screenshot | Fixed data |

What I would deliberately **not** do: an E2E test for every error path (component tests cover them faster), or a whole-screen snapshot of the summary. The feature ships behind a **feature flag** with a staged rollout and alerts on split payment failures, because payment provider behaviour in production is a risk no test environment fully reproduces.

### Problem 3: Write the Jest config and setup for a team standard

Write the shared Jest base configuration and setup file that every React Native package in a monorepo extends. It should: use the React Native preset, transform the common untranspiled libraries, map the `@/` alias, fail on `console.error`, reset mocks, start MSW with unhandled requests as errors, and register the native mock registry.

#### Solution

```javascript
// tooling/jest/base.config.js
const path = require('node:path');

const TRANSFORM_PACKAGES = [
  '(jest-)?react-native',
  '@react-native(-community)?',
  '@react-navigation',
  'react-native-reanimated',
  'react-native-worklets',
  'react-native-gesture-handler',
  'react-native-safe-area-context',
  'react-native-screens',
  // MSW 2 uses these, and they ship only ES modules.
  'rettime',
  'until-async',
  '@open-draft',
].join('|');

/** @param {string} packageDir @returns {import('jest').Config} */
module.exports = (packageDir) => ({
  rootDir: packageDir,
  preset: '@react-native/jest-preset',
  setupFilesAfterEnv: [path.join(__dirname, 'setup.ts')],
  transform: { '^.+\\.mjs$': 'babel-jest' },
  transformIgnorePatterns: [`node_modules/(?!(${TRANSFORM_PACKAGES})/)`],
  moduleNameMapper: {
    '^@/(.*)$': '<rootDir>/src/$1',
    // MSW closes this entry for the react-native condition, so point at the file.
    '^msw/node$': path.join(path.dirname(require.resolve('msw/package.json')), 'lib/node/index.js'),
  },
  clearMocks: true,
  restoreMocks: true,
  testPathIgnorePatterns: ['/node_modules/', '/e2e/', '\\.quarantine\\.test\\.tsx?$'],
  collectCoverageFrom: ['src/**/*.{ts,tsx}', '!src/**/*.stories.tsx', '!src/specs/**'],
});
```

```typescript
// tooling/jest/setup.ts
import { configure } from '@testing-library/react-native';
import { server } from '@acme/test-utils/msw/server';
import '@acme/test-utils/nativeMocks';

configure({ asyncUtilTimeout: 2000 });

// Network: every request must have a handler. (MSW 3 renames the option to onUnhandledFrame.)
beforeAll(() => server.listen({ onUnhandledRequest: 'error' }));
afterEach(() => server.resetHandlers());
afterAll(() => server.close());

// console.error fails the test: act warnings, key warnings and invalid props are bugs.
const originalError = console.error;
beforeEach(() => {
  jest.spyOn(console, 'error').mockImplementation((...args: unknown[]) => {
    originalError(...args);
    throw new Error(`Unexpected console.error: ${String(args[0])}`);
  });
});
```

```javascript
// apps/consumer/jest.config.js
module.exports = require('../../tooling/jest/base.config')(__dirname);
```

Points to explain: the allowlist is in one place, so adding a library is a one-line change for every package; `restoreMocks` and the `console.error` rule remove the two biggest sources of silent test rot; and because `setup.ts` imports the native mock registry from the shared package, mocks are reviewed once and updated once during React Native upgrades. The three MSW settings are for MSW 2. If the shared MSW server is on MSW 3, the allowlist also needs the ESM-only `msw` packages, or the team pins MSW 2 for Jest.

## Recap

- Start from **risks**, then assign each to the cheapest layer that catches it; React Native adds native, build, release and OTA risks that Jest cannot see.
- A practical shape: static checks, unit tests for dense logic, **component tests as the largest layer**, native unit tests for your modules, contract checks, a **small E2E suite** on release builds, targeted visual and performance checks, and production safety nets.
- **Mock at boundaries** (network with MSW, native modules at their spec, time, storage, third-party SDKs) and keep your own code real. Prefer fakes for stateful dependencies.
- Keep native mocks in **one registry**, use library mocks first, type your own from Codegen specs.
- **Snapshots** only for small, stable, meaningful output; never whole screens; `jest --ci` in CI. Tree snapshots are not visual tests.
- **Visual regression** needs real screenshots on fixed devices; start with the design system, then a few key screens in light, dark and right-to-left.
- **Coverage** shows what ran, not what was checked; use per-area thresholds and patch coverage.
- **CI**: order by cost, cache everything, skip native builds with a fingerprint, shard, run affected tests, tier E2E, and track duration and flake rate.
- **Flaky tests**: quarantine with owner and deadline, at most one retry, retries counted as flakes.
- OTA updates and React Native upgrades deserve release-level test gates and staged rollouts.
