---
title: Unit Testing with Jest
summary: How Jest runs React Native code in Node with the @react-native/jest-preset (0.85+), how module mocking, fake timers and async tests really work, and how to unit test pure logic, hooks, stores and native module boundaries.
level: core
tags: [react-native, testing, jest, unit-tests, mocking, fake-timers, hooks, typescript]
checked: 2026-12-23
---

## Overview

**Jest** is the test runner for React Native. Every new Community CLI app and every Expo app ships with it, and React Native publishes its own Jest preset that teaches Jest how to load React Native code in Node. A unit test in React Native is a plain JavaScript or TypeScript function that Jest calls; it runs in **Node on your laptop or CI machine**, not on a device, not in Hermes, and with no native code at all.

That last point is the one native engineers miss. In XCTest your unit tests run inside a real iOS process. In Flutter, `flutter test` runs your Dart code on the Dart VM with the real framework. In React Native, Jest runs your JavaScript with a **mocked** React Native: native modules are fakes, core components such as `View` and `Text` are simplified JavaScript stand-ins, and there is no layout engine. That is why Jest tests are fast (thousands per minute) and why they can never prove that native code works.

Since **React Native 0.85** (April 2026) the preset lives in its own package, `@react-native/jest-preset`, instead of inside `react-native`. New apps on 0.89 get `preset: '@react-native/jest-preset'` in `jest.config.js`; Expo apps use `jest-expo`, which builds on the same preset.

Interviewers ask about this topic to check three things: do you understand what Jest actually does (module registry, transforms, hoisted mocks, fake timers), can you write tests that are fast and deterministic, and do you know where unit tests stop being useful in a React Native app. Component tests with React Native Testing Library are covered in the Component Testing with React Native Testing Library topic, and the overall test strategy in the Test Strategy, Mocking and CI topic.

> [!NOTE]
> **Coming from Flutter or iOS:** Jest plays the role of `XCTest`/Swift Testing or `package:test`: `test()` is `@Test`, `expect(x).toBe(y)` is `#expect(x == y)`, `beforeEach` is `setUp`, `describe` is a suite. The big difference is isolation: Jest gives every **test file** its own module registry and global scope, which has no direct equivalent in XCTest, and it can replace any imported module with a mock without dependency injection.

## How it works under the hood

### From `jest` to a passing test

When you run `npx jest`, Jest does far more than call your functions:

1. **Configuration.** It reads `jest.config.js` (or the `jest` key in `package.json`) and merges the **preset** into it. The preset supplies the transform, the resolver, the setup file and the test environment.
2. **Haste map.** It crawls the project (using Watchman if installed) and builds a map of every file. This powers fast test discovery and `--watch` mode, which only reruns tests affected by changed files.
3. **Scheduling.** It finds test files (by default anything in `__tests__` or named `*.test.ts(x)` / `*.spec.ts(x)`) and spreads them across **worker processes** (by default one fewer than your CPU cores; tune with `--maxWorkers`).
4. **Per file sandbox.** For each test file, a worker creates a fresh **test environment** (a Node `vm` context with its own globals) and a fresh **module registry**. Modules imported by one test file are never shared with another file. Inside one file, though, modules are loaded once and shared by every test in that file.
5. **Transform.** Every file Jest loads goes through `babel-jest` with your Babel config (`@react-native/babel-preset` or `babel-preset-expo`), which strips TypeScript types, compiles JSX and turns ES modules into CommonJS. Results are cached on disk, keyed by file content and config.
6. **Run.** The test runner (`jest-circus`) executes `beforeAll`, then for each test `beforeEach`, the test, `afterEach`, and finally `afterAll`. Tests in one file run **serially** in declaration order; files run **in parallel** across workers.

```mermaid
flowchart LR
  A["jest CLI"] --> B["Config plus preset"]
  B --> C["Haste map of files"]
  C --> D["Workers, one file at a time"]
  D --> E["Fresh vm context and module registry"]
  E --> F["babel-jest transform, cached"]
  F --> G["Setup files and mocks"]
  G --> H["jest-circus runs hooks and tests"]
  H --> I["Results and coverage"]
```

### What `@react-native/jest-preset` sets up

The preset (0.89 version shown) contributes:

| Piece | What it does |
| --- | --- |
| `testEnvironment` | A Node environment that adds the `react-native` package export condition, so packages with a React Native entry point resolve to it |
| `haste.defaultPlatform: 'ios'` | `Button.ios.tsx` wins over `Button.android.tsx` unless you configure otherwise, and `Platform.OS` is `'ios'` in tests |
| `transform` | `babel-jest` for `.js`, `.ts`, `.tsx`; a file transformer that turns images into stubs |
| `transformIgnorePatterns` | Skips transforming `node_modules` **except** `react-native` and `@react-native/*` packages |
| `setupFiles` | A setup script that defines `__DEV__ = true`, `requestAnimationFrame` on top of timers, `IS_REACT_ACT_ENVIRONMENT`, and mocks `NativeModules`, `AppState`, `Linking`, `Clipboard`, `AccessibilityInfo`, `Vibration` and the core components (`View`, `Text`, `TextInput`, `Image`, `ScrollView`, `Modal`, `ActivityIndicator`, `RefreshControl`) |

The consequence: when your code imports `View`, it gets a JavaScript component that renders a host element called `"View"` in a test tree, but no native view, no Yoga layout and no `onLayout` events. Anything that needs a real device belongs in end-to-end tests.

### `transformIgnorePatterns`: the first thing that breaks

Many React Native libraries publish untranspiled source (JSX, Flow, TypeScript or ES modules) because Metro transforms `node_modules` in the app. Jest does not, by default. The preset only lets through `react-native` and `@react-native/*`, so the first test that imports `@react-navigation/native` or `react-native-reanimated` fails with `SyntaxError: Unexpected token 'export'` or `Cannot use import statement outside a module`. You fix it by allowing those packages to be transformed:

```javascript
// jest.config.js
module.exports = {
  preset: '@react-native/jest-preset',
  // Overriding this REPLACES the preset's pattern, so repeat the React Native packages.
  transformIgnorePatterns: [
    'node_modules/(?!((jest-)?react-native|@react-native(-community)?|@react-navigation|react-native-reanimated|react-native-worklets|react-native-gesture-handler)/)',
  ],
};
```

Every package you add to the allowlist is transformed by Babel on the first run, so keep the list to what is needed.

### How `jest.mock` really works

`jest.mock('./api')` looks like a normal function call, but `babel-jest` includes a plugin (`babel-plugin-jest-hoist`) that **moves every `jest.mock` call to the top of the file**, above the imports. When the transformed `import { getUser } from './api'` runs, the registry already knows to return the mock. That is why:

- A mock factory cannot reference variables declared in the test file (they do not exist yet when the hoisted call runs). Jest allows only two kinds: plain constants such as `const PAGE_SIZE = 20`, which it hoists too, and variables whose names start with `mock`, which you must read lazily inside functions.
- `jest.mock` in the middle of a test does not affect imports that already happened. To change a mock per test, keep the module mocked and change the behaviour of its functions (`mockResolvedValueOnce`), or use `jest.isolateModules` / `jest.resetModules` and `require` again.

There are four mocking tools, each for a different job:

| Tool | Use it for |
| --- | --- |
| `jest.fn()` | A standalone fake function you pass in (callbacks, injected dependencies) |
| `jest.spyOn(obj, 'method')` | Watch or replace one method on a real object; restore it afterwards |
| `jest.mock('module', factory?)` | Replace a whole module for every importer in this test file |
| `__mocks__/module.ts` next to the module (or at the root for packages) | A reusable manual mock picked up by `jest.mock('module')` without a factory; root-level mocks for node packages apply automatically |

Configuration flags control clean-up between tests: `clearMocks` (reset call records), `resetMocks` (also remove implementations) and `restoreMocks` (put back the originals replaced by `spyOn` and `replaceProperty`; it leaves plain `jest.fn()` mocks alone). Turning on `restoreMocks: true` together with `clearMocks: true` prevents a whole class of order-dependent failures.

### Fake timers

`jest.useFakeTimers()` replaces `setTimeout`, `setInterval`, `setImmediate`, `requestAnimationFrame`, `Date`, `performance.now`, and by default also `process.nextTick` and `queueMicrotask`, with versions driven by a controllable clock (the "modern" implementation built on `@sinonjs/fake-timers`). Native promise resolution is never faked. Time only moves when you say so:

- `jest.advanceTimersByTime(ms)` runs every timer due within `ms`.
- `jest.runOnlyPendingTimers()` runs what is scheduled now, not timers those timers create (safe with `setInterval`).
- `jest.runAllTimers()` loops until no timers remain, which never ends with an interval.
- `jest.setSystemTime(date)` fixes `Date.now()`.
- The **async** variants (`advanceTimersByTimeAsync`, `runAllTimersAsync`, since Jest 29.5) also flush promise callbacks between timers. Use them whenever timers and promises interleave, such as a retry with backoff.

Promises are **not** faked. A promise continuation is a microtask, and microtasks only run when the current JavaScript task ends or when you `await`. That is the root cause of most "my fake timer test hangs or sees old state" bugs.

> [!NOTE]
> **Coming from Flutter or iOS:** Jest fake timers are close to Flutter's `fakeAsync` with `async.elapse()`, and to a Swift test injecting a `Clock` and advancing a `TestClock`. The difference is that Jest patches the globals for you, so production code needs no clock parameter, at the cost of a little magic.

### Async tests

A test that returns a promise (any `async` test) is awaited by Jest. If the promise rejects, the test fails. If the test never resolves, it fails after the timeout (5 seconds by default, change with `jest.setTimeout` or a third argument to `test`). Two classic mistakes follow:

- **Forgetting `await`** before `expect(...).rejects`: the test finishes before the assertion settles, so a failure is lost or reported against another test.
- **Asserting inside a callback** that never runs: zero assertions, green test. `expect.assertions(n)` or `expect.hasAssertions()` makes the test fail if fewer assertions ran.

### Node is not Hermes

Your app runs on Hermes (Hermes V1 is the default since React Native 0.84); your Jest tests run on V8 inside Node 22+. Most code behaves the same, but engine differences leak through: `Intl` data and formatting, `Date` string parsing, `Error.stack` format, newer syntax and built-ins that Hermes may not support yet, and performance characteristics. A unit test passing on Node does not guarantee identical behaviour on device. Date formatting and number formatting are the usual culprits, so cover them in an end-to-end smoke test or pin them with a library.

### Jest compared with what you know

| | Jest (React Native) | XCTest / Swift Testing | Flutter `flutter_test` |
| --- | --- | --- | --- |
| Where code runs | Node (V8), mocked React Native | Real iOS process (simulator or device) | Dart VM, real framework, headless |
| Native code | Never runs | Runs | Platform channels must be mocked |
| Isolation unit | Test file (own module registry and globals) | Test class instance per test | Test file (own isolate per file in parallel runs) |
| Parallelism | Files across worker processes; tests in a file serial | XCTest serial in-process, Swift Testing parallel | Files in parallel |
| Mocking | Module replacement without DI, spies, manual mocks | Protocols and DI, no module replacement | Fakes via DI, `mocktail` / `mockito` |
| Time control | Fake timers patch globals | Inject a clock | `fakeAsync` zone |
| Type checking | None at test time (Babel strips types) | Compiler checks tests | Compiler checks tests |

## Code examples

### A complete Jest setup for a React Native 0.89 app

```javascript
// jest.config.js
/** @type {import('jest').Config} */
module.exports = {
  preset: '@react-native/jest-preset',
  setupFilesAfterEnv: ['<rootDir>/jest.setup.ts'],
  transformIgnorePatterns: [
    'node_modules/(?!((jest-)?react-native|@react-native(-community)?|@react-navigation|react-native-reanimated|react-native-worklets|react-native-gesture-handler|react-native-safe-area-context)/)',
  ],
  // Mirror the TypeScript path alias "@/..." used by Metro.
  moduleNameMapper: {
    '^@/(.*)$': '<rootDir>/src/$1',
  },
  // Between tests: put back what spyOn replaced, and forget recorded calls.
  restoreMocks: true,
  clearMocks: true,
  testPathIgnorePatterns: ['/node_modules/', '<rootDir>/e2e/'],
  collectCoverageFrom: ['src/**/*.{ts,tsx}', '!src/**/*.stories.tsx', '!src/**/index.ts'],
};
```

```typescript
// jest.setup.ts: runs after the test framework is installed, before each test file.
import 'react-native-gesture-handler/jestSetup';

// Safe-area insets are zero in tests unless a test overrides them.
jest.mock('react-native-safe-area-context', () =>
  require('react-native-safe-area-context/jest/mock').default,
);

// Fail loudly on console.error: React's act() and missing-key warnings become test failures.
const originalError = console.error;
beforeEach(() => {
  jest.spyOn(console, 'error').mockImplementation((...args: unknown[]) => {
    originalError(...args);
    throw new Error(`console.error called in test: ${String(args[0])}`);
  });
});
```

`setupFiles` run **before** the test framework is installed (no `expect`, no `beforeEach`), so they are for globals and polyfills. `setupFilesAfterEnv` run after, so they are where you add matchers, global hooks and shared mocks.

An Expo app uses the same ideas with the Expo preset:

```json
{
  "scripts": { "test": "jest --watch" },
  "jest": {
    "preset": "jest-expo",
    "setupFilesAfterEnv": ["<rootDir>/jest.setup.ts"]
  }
}
```

### Pure logic: table-driven tests

Business rules belong in plain TypeScript modules with no React and no React Native imports. They are the cheapest code in the app to test.

```typescript
// src/pricing/fare.ts
export type FareInput = {
  distanceKm: number;
  durationMin: number;
  surge: number; // 1.0 means no surge
};

const BASE = 2.5;
const PER_KM = 1.2;
const PER_MIN = 0.3;
const MINIMUM = 6;

export function estimateFare({ distanceKm, durationMin, surge }: FareInput): number {
  if (distanceKm < 0 || durationMin < 0) throw new RangeError('negative trip');
  if (surge < 1) throw new RangeError('surge below 1');
  const raw = (BASE + distanceKm * PER_KM + durationMin * PER_MIN) * surge;
  // Round once, at the end, to whole cents.
  const cents = Math.round(Math.max(raw, MINIMUM) * 100);
  return cents / 100;
}
```

```typescript
// src/pricing/__tests__/fare.test.ts
import { estimateFare } from '../fare';

describe('estimateFare', () => {
  // test.each turns one test into many, each reported separately.
  test.each([
    { distanceKm: 0, durationMin: 0, surge: 1, expected: 6 }, // minimum fare
    { distanceKm: 5, durationMin: 10, surge: 1, expected: 11.5 },
    { distanceKm: 5, durationMin: 10, surge: 1.5, expected: 17.25 },
    { distanceKm: 0.1, durationMin: 0.1, surge: 3, expected: 7.95 }, // (2.5 + 0.12 + 0.03) x 3
  ])('$distanceKm km, $durationMin min, surge $surge costs $expected', ({ expected, ...input }) => {
    expect(estimateFare(input)).toBeCloseTo(expected, 2);
  });

  it('rejects negative distance', () => {
    expect(() => estimateFare({ distanceKm: -1, durationMin: 0, surge: 1 })).toThrow(RangeError);
  });

  it('rejects surge below one', () => {
    expect(() => estimateFare({ distanceKm: 1, durationMin: 1, surge: 0.5 })).toThrow('surge below 1');
  });
});
```

`toBe` uses `Object.is` (identity for objects), `toEqual` compares structure recursively and ignores `undefined` properties, `toStrictEqual` also checks `undefined` properties and class types. `toBeCloseTo` exists because `0.1 + 0.2` is not `0.3`.

### Injecting dependencies versus mocking modules

Two ways to replace an API client. Prefer the first for your own code; use the second for code you cannot restructure or for third-party modules.

```typescript
// src/profile/loadProfile.ts
import type { ApiClient } from '@/api/client';

export type Profile = { id: string; name: string; verified: boolean };

// The dependency is a parameter: the test passes a fake, no module mocking needed.
export async function loadProfile(api: ApiClient, id: string): Promise<Profile> {
  const dto = await api.get<{ id: string; full_name: string; kyc: 'none' | 'passed' }>(`/users/${id}`);
  return { id: dto.id, name: dto.full_name, verified: dto.kyc === 'passed' };
}
```

```typescript
// src/profile/__tests__/loadProfile.test.ts
import { loadProfile } from '../loadProfile';
import type { ApiClient } from '@/api/client';

function makeApi(overrides: Partial<ApiClient> = {}): jest.Mocked<ApiClient> {
  return {
    get: jest.fn(),
    post: jest.fn(),
    ...overrides,
  } as jest.Mocked<ApiClient>;
}

it('maps the DTO to a Profile', async () => {
  const api = makeApi();
  api.get.mockResolvedValueOnce({ id: '42', full_name: 'Ana Silva', kyc: 'passed' });

  await expect(loadProfile(api, '42')).resolves.toEqual({ id: '42', name: 'Ana Silva', verified: true });
  expect(api.get).toHaveBeenCalledWith('/users/42');
});

it('propagates network errors', async () => {
  const api = makeApi();
  api.get.mockRejectedValueOnce(new Error('offline'));

  // Without "await" the test would end before this assertion settles.
  await expect(loadProfile(api, '42')).rejects.toThrow('offline');
});
```

The module-mocking version of the same idea:

```typescript
// src/analytics/__tests__/trackPurchase.test.ts
import { trackPurchase } from '../trackPurchase';
import { logEvent } from '@/analytics/sdk';

// Hoisted above the imports: every importer of '@/analytics/sdk' in this file gets the mock.
jest.mock('@/analytics/sdk', () => ({
  logEvent: jest.fn(),
}));

// jest.mocked gives the typed mock without a cast.
const mockedLogEvent = jest.mocked(logEvent);

it('sends the amount in minor units', () => {
  trackPurchase({ sku: 'pro-monthly', amount: 9.99, currency: 'GBP' });
  expect(mockedLogEvent).toHaveBeenCalledWith('purchase', {
    sku: 'pro-monthly',
    amount_minor: 999,
    currency: 'GBP',
  });
});
```

### Partial mocks with `jest.requireActual`

```typescript
// Keep the real module, replace one export.
jest.mock('@/utils/date', () => ({
  ...jest.requireActual<typeof import('@/utils/date')>('@/utils/date'),
  now: jest.fn(() => new Date('2026-12-19T09:00:00Z')),
}));
```

### Fake timers: a debounced search

```typescript
// src/search/debounce.ts
export function debounce<A extends unknown[]>(fn: (...args: A) => void, waitMs: number) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const debounced = (...args: A) => {
    if (timer !== undefined) clearTimeout(timer);
    timer = setTimeout(() => {
      timer = undefined;
      fn(...args);
    }, waitMs);
  };
  debounced.cancel = () => {
    if (timer !== undefined) clearTimeout(timer);
    timer = undefined;
  };
  return debounced;
}
```

```typescript
// src/search/__tests__/debounce.test.ts
import { debounce } from '../debounce';

beforeEach(() => jest.useFakeTimers());
afterEach(() => jest.useRealTimers());

it('calls once with the last arguments after the quiet period', () => {
  const spy = jest.fn();
  const search = debounce(spy, 300);

  search('l');
  jest.advanceTimersByTime(100);
  search('lo');
  jest.advanceTimersByTime(100);
  search('lon');

  jest.advanceTimersByTime(299);
  expect(spy).not.toHaveBeenCalled(); // still inside the window

  jest.advanceTimersByTime(1);
  expect(spy).toHaveBeenCalledTimes(1);
  expect(spy).toHaveBeenCalledWith('lon');
});

it('cancel drops the pending call', () => {
  const spy = jest.fn();
  const search = debounce(spy, 300);
  search('x');
  search.cancel();
  jest.runOnlyPendingTimers();
  expect(spy).not.toHaveBeenCalled();
});
```

### Timers and promises together: retry with backoff

```typescript
// src/net/retry.ts
export async function retry<T>(
  task: () => Promise<T>,
  { attempts = 3, baseDelayMs = 500 }: { attempts?: number; baseDelayMs?: number } = {},
): Promise<T> {
  let lastError: unknown;
  for (let attempt = 0; attempt < attempts; attempt++) {
    try {
      return await task();
    } catch (error) {
      lastError = error;
      if (attempt < attempts - 1) {
        const delay = baseDelayMs * 2 ** attempt; // 500, 1000, 2000...
        await new Promise((resolve) => setTimeout(resolve, delay));
      }
    }
  }
  throw lastError;
}
```

```typescript
// src/net/__tests__/retry.test.ts
import { retry } from '../retry';

beforeEach(() => jest.useFakeTimers());
afterEach(() => jest.useRealTimers());

it('succeeds on the third attempt after 500 ms and 1000 ms of backoff', async () => {
  const task = jest
    .fn<Promise<string>, []>()
    .mockRejectedValueOnce(new Error('503'))
    .mockRejectedValueOnce(new Error('503'))
    .mockResolvedValueOnce('ok');

  const result = retry(task);

  // The async variant flushes promise callbacks between timers,
  // so each rejection is handled and the next setTimeout is scheduled.
  await jest.advanceTimersByTimeAsync(500);
  expect(task).toHaveBeenCalledTimes(2);

  await jest.advanceTimersByTimeAsync(1000);
  await expect(result).resolves.toBe('ok');
  expect(task).toHaveBeenCalledTimes(3);
});

it('rethrows the last error when attempts run out', async () => {
  const task = jest.fn<Promise<string>, []>().mockRejectedValue(new Error('down'));
  const result = retry(task, { attempts: 2, baseDelayMs: 100 });
  // Attach the assertion before advancing time, so the rejection is never "unhandled".
  const assertion = expect(result).rejects.toThrow('down');
  await jest.advanceTimersByTimeAsync(100);
  await assertion;
});
```

### Platform-specific logic

```typescript
// src/review/__tests__/storeReviewUrl.test.ts
import { Platform } from 'react-native';
import { storeReviewUrl } from '../storeReviewUrl';

it('opens the App Store review page on iOS (the preset default platform)', () => {
  expect(storeReviewUrl()).toBe('itms-apps://apps.apple.com/app/id123456789?action=write-review');
});

it('opens the Play Store listing on Android', () => {
  // replaceProperty is restored automatically with restoreMocks: true.
  jest.replaceProperty(Platform, 'OS', 'android');
  expect(storeReviewUrl()).toBe('market://details?id=com.example.app');
});
```

This works for code that compares `Platform.OS` at runtime. It does **not** change `Platform.select`: the iOS implementation, which the preset loads, always picks the `ios` branch. Mock that call too (`jest.spyOn(Platform, 'select').mockImplementation((spec) => spec.android ?? spec.default)`) or run the test in an Android Jest project. Code that picks a file by extension (`foo.android.ts`) is resolved by Jest's haste map at import time, so testing the Android file needs a separate Jest project with `haste.defaultPlatform: 'android'`.

### Mocking a Turbo Native Module at its spec

With the New Architecture, a Turbo Native Module is reached through a typed spec file that calls `TurboModuleRegistry.getEnforcing`. In Jest there is no native registry, so importing the spec throws. Mock the **spec module**, the one seam every caller goes through:

```typescript
// src/specs/NativeBiometrics.ts (the Codegen spec, simplified)
import type { TurboModule } from 'react-native';
import { TurboModuleRegistry } from 'react-native';

export interface Spec extends TurboModule {
  isAvailable(): Promise<boolean>;
  authenticate(reason: string): Promise<{ success: boolean; error?: string }>;
}

export default TurboModuleRegistry.getEnforcing<Spec>('NativeBiometrics');
```

```typescript
// src/auth/__tests__/unlock.test.ts
import NativeBiometrics from '@/specs/NativeBiometrics';
import { unlockVault } from '../unlock';

jest.mock('@/specs/NativeBiometrics', () => ({
  __esModule: true,
  default: {
    isAvailable: jest.fn(),
    authenticate: jest.fn(),
  },
}));

const biometrics = jest.mocked(NativeBiometrics);

it('falls back to the passcode when biometrics are unavailable', async () => {
  biometrics.isAvailable.mockResolvedValue(false);
  await expect(unlockVault()).resolves.toEqual({ method: 'passcode' });
  expect(biometrics.authenticate).not.toHaveBeenCalled();
});

it('unlocks with biometrics on success', async () => {
  biometrics.isAvailable.mockResolvedValue(true);
  biometrics.authenticate.mockResolvedValue({ success: true });
  await expect(unlockVault()).resolves.toEqual({ method: 'biometrics' });
});
```

### Testing a custom hook

React Native Testing Library's `renderHook` mounts a hook inside a tiny test component. In version 14 it is **async**.

```typescript
// src/hooks/useCountdown.ts
import { useEffect, useState } from 'react';

export function useCountdown(seconds: number) {
  const [remaining, setRemaining] = useState(seconds);

  useEffect(() => {
    setRemaining(seconds); // restart when the input changes
    const id = setInterval(() => {
      setRemaining((r) => (r > 0 ? r - 1 : 0));
    }, 1000);
    return () => clearInterval(id); // cleanup on change and unmount
  }, [seconds]);

  return remaining;
}
```

```typescript
// src/hooks/__tests__/useCountdown.test.ts
import { act, renderHook } from '@testing-library/react-native';
import { useCountdown } from '../useCountdown';

beforeEach(() => jest.useFakeTimers());
afterEach(() => jest.useRealTimers());

it('counts down once per second and stops at zero', async () => {
  const { result } = await renderHook(() => useCountdown(3));
  expect(result.current).toBe(3);

  // State updates triggered by timers must happen inside act so React flushes them.
  await act(() => jest.advanceTimersByTime(1000));
  expect(result.current).toBe(2);

  await act(() => jest.advanceTimersByTime(5000));
  expect(result.current).toBe(0);
});

it('restarts when the input changes and clears the old interval', async () => {
  const { result, rerender, unmount } = await renderHook(
    ({ s }: { s: number }) => useCountdown(s),
    { initialProps: { s: 5 } },
  );
  await act(() => jest.advanceTimersByTime(2000));
  expect(result.current).toBe(3);

  await rerender({ s: 10 });
  expect(result.current).toBe(10);

  await unmount();
  // React may leave one-off timers of its own. Run them: a leaked interval would still be there.
  jest.runOnlyPendingTimers();
  expect(jest.getTimerCount()).toBe(0);
});
```

### Testing a Zustand store without React

```typescript
// src/cart/cartStore.ts
import { createStore } from 'zustand/vanilla';

type Line = { sku: string; qty: number; unitPrice: number };
type CartState = {
  lines: Line[];
  add: (sku: string, unitPrice: number) => void;
  remove: (sku: string) => void;
  total: () => number;
};

// A factory, not a module-level singleton: each test gets a fresh store.
export const createCartStore = () =>
  createStore<CartState>()((set, get) => ({
    lines: [],
    add: (sku, unitPrice) =>
      set((s) => {
        const existing = s.lines.find((l) => l.sku === sku);
        return existing
          ? { lines: s.lines.map((l) => (l.sku === sku ? { ...l, qty: l.qty + 1 } : l)) }
          : { lines: [...s.lines, { sku, qty: 1, unitPrice }] };
      }),
    remove: (sku) => set((s) => ({ lines: s.lines.filter((l) => l.sku !== sku) })),
    total: () => get().lines.reduce((sum, l) => sum + l.qty * l.unitPrice, 0),
  }));
```

```typescript
// src/cart/__tests__/cartStore.test.ts
import { createCartStore } from '../cartStore';

it('increments quantity for a repeated SKU and totals correctly', () => {
  const store = createCartStore();
  store.getState().add('tea', 3);
  store.getState().add('tea', 3);
  store.getState().add('cake', 4.5);

  expect(store.getState().lines).toEqual([
    { sku: 'tea', qty: 2, unitPrice: 3 },
    { sku: 'cake', qty: 1, unitPrice: 4.5 },
  ]);
  expect(store.getState().total()).toBe(10.5);
});
```

Store design for state libraries in general is covered in the Zustand and Redux Toolkit topics; the testing point is that a store you can create per test is a store you can test without resets or module tricks.

## Pitfalls and interview traps

> [!TRAP]
> "My test imports `@react-navigation/native` and fails with `Unexpected token 'export'`." Jest does not transform `node_modules` unless the package is in the `transformIgnorePatterns` allowlist. Overriding the option **replaces** the preset's pattern, so you must repeat `react-native` and `@react-native` in it.

> [!TRAP]
> "The test passes, so my types are right." `babel-jest` strips TypeScript types without checking them. A test can pass while `tsc` would fail. Run `tsc --noEmit` as a separate CI step, or use `ts-jest` if you want type errors to fail tests (slower).

> [!TRAP]
> Referencing a test-file variable such as `const track = jest.fn()` in a `jest.mock` factory throws `The module factory of jest.mock() is not allowed to reference any out-of-scope variables`. The call is hoisted above the declaration. Name the variable `mockSomething` and read it lazily inside a function, or configure the mock in the test with `jest.mocked(fn).mockReturnValue(...)`.

> [!TRAP]
> `expect(promise).rejects.toThrow()` without `await` does not test anything reliably. The test returns before the assertion settles, so a failure can be missed (a green test) or blamed on another test. With `async` tests, every `resolves` and `rejects` needs `await` (or a `return`).

> [!WARNING]
> `jest.runAllTimers()` with a `setInterval` that is never cleared loops until Jest gives up after 100,000 timers. Use `advanceTimersByTime` or `runOnlyPendingTimers` for intervals.

> [!TRAP]
> "Fake timers make my `await sleep(1000)` instant." Only half. The timer fires when you advance time, but the code after `await` runs in a microtask that needs the test to `await` something. With synchronous `advanceTimersByTime` the continuation has not run yet when you assert. Use `await jest.advanceTimersByTimeAsync(1000)`.

> [!WARNING]
> Module-level singletons (a store created at import time, a cached client, a `let` counter) survive between tests **in the same file**, because the module registry is per file, not per test. Export factories, reset in `beforeEach`, or use `jest.isolateModules`.

> [!TRAP]
> "Jest runs on Hermes like my app." It runs on Node's V8. `Intl` formatting, `Date` parsing and engine-specific built-ins can differ. Keep locale-sensitive formatting behind one module and verify it on a device.

> [!SENIOR]
> A senior answer separates "test the logic" from "test React Native". Push business rules, mappers, reducers, validation and state machines into plain TypeScript modules with no `react-native` imports. They then need no preset tricks, run in milliseconds, and survive React Native upgrades untouched, which matters when the preset itself moves packages, as it did in 0.85.

## Interview questions

### Q1. What happens when you run `jest` in a React Native project?

Jest loads `jest.config.js`, merges in the preset (`@react-native/jest-preset` on a Community CLI app since 0.85, `jest-expo` on Expo), and builds a haste map of the project so it can find test files quickly and know which tests depend on which files. It then spreads test **files** across worker processes.

For each file, the worker creates a fresh environment: a Node `vm` context with its own globals and a fresh module registry, so nothing leaks between files. Every module the file imports passes through `babel-jest`, which compiles TypeScript and JSX and converts ES modules to CommonJS using the app's Babel preset; transformed output is cached on disk. The preset's setup file runs first and installs mocks for native modules and core components, defines `__DEV__`, and sets `IS_REACT_ACT_ENVIRONMENT`. Then `jest-circus` runs the hooks and tests in the file, in order.

The key point for a React Native developer is what does **not** happen: no simulator, no Hermes, no native code, no Yoga layout. Jest tests React Native code against a JavaScript imitation of React Native.

### Q2. Why did React Native move the Jest preset to `@react-native/jest-preset`, and what changes for an app?

In React Native 0.85 the preset was extracted from the `react-native` package into its own package. The stated reasons were to make the core package smaller and to let projects manage their testing setup more flexibly; it also lets the preset carry its own dependencies, such as `babel-jest` and the Node test environment, rather than making `react-native` depend on testing tooling.

For an app the change is one line in `jest.config.js`, from `preset: 'react-native'` to `preset: '@react-native/jest-preset'`, plus adding the package as a dev dependency at the same version as `react-native`. The Upgrade Helper shows the diff. Expo users mostly do not notice, because `jest-expo` depends on the new preset and wraps it.

The interview angle is upgrade hygiene: test configuration is part of what you upgrade, and the preset version must match the React Native version, because its mocks mirror internal module paths that change between releases.

### Q3. What does the React Native Jest preset mock, and what does that mean for what you can test?

It mocks the native side and simplifies the core components. `NativeModules` is a fake, and modules such as `AppState`, `Linking`, `Clipboard`, `AccessibilityInfo` and `Vibration` are replaced with JavaScript mocks. Core components such as `View`, `Text`, `TextInput`, `Image`, `ScrollView` and `Modal` are replaced by lightweight components that render named host elements into the test tree.

That means you can test JavaScript behaviour: logic, state, what gets rendered, which handlers are called, what is sent to a native module. You cannot test layout (Yoga does not run, so `onLayout` never fires and sizes are zero), native rendering, gestures handled natively, animations on the UI thread, real permissions, or anything inside a native module. Third-party native libraries need their own mocks; good libraries ship one (`react-native-safe-area-context/jest/mock`, `react-native-gesture-handler/jestSetup`, Reanimated's `setUpTests`).

So Jest is for logic and component behaviour; device behaviour needs end-to-end tests.

### Q4. Explain how `jest.mock` works. Why can't the factory use a variable from the test file?

`jest.mock(path, factory)` registers a replacement for a module in the current file's module registry. Any later `require` or `import` of that path gets the factory's result instead of the real module.

Imports run before the rest of the file, so a `jest.mock` call written after them would be too late. `babel-jest` solves that with `babel-plugin-jest-hoist`, which **moves `jest.mock` calls to the top** of the compiled file. The side effect is that the factory runs before any `const` in the test file is initialised, so referencing one would hit an uninitialised variable. Jest therefore rejects out-of-scope references in factories, except plain constants, which it hoists as well, and variables whose names start with `mock`, which it trusts you to read lazily inside functions.

In practice I keep factories self-contained (`jest.fn()` placeholders) and configure behaviour inside each test with `jest.mocked(fn).mockResolvedValueOnce(...)`, which also keeps each test's setup visible in the test.

### Q5. `jest.fn`, `jest.spyOn`, `jest.mock` and manual mocks: when do you use each?

- **`jest.fn()`** creates a standalone fake function that records calls. I use it for anything passed in: callbacks, injected dependencies, props like `onPress`.
- **`jest.spyOn(object, 'method')`** wraps an existing method so I can assert calls, and optionally replace the implementation, then restore the original. Good for one method on a real object, such as `console.error` or `Linking.openURL`.
- **`jest.mock('module')`** replaces a whole module for every importer in the file. I use it for modules I cannot inject: analytics SDKs, a Turbo Native Module spec, a third-party library with native code.
- **Manual mocks** in `__mocks__/` are reusable implementations that `jest.mock('module')` picks up without a factory. Root-level `__mocks__` for node packages apply automatically. I use them for heavy libraries mocked the same way everywhere, though I prefer an explicit list in `jest.setup.ts` so new engineers can see what is fake.

The rule of thumb: inject when you own the code, spy when you need one method, mock modules at boundaries you do not own.

### Q6. What is the difference between `clearMocks`, `resetMocks` and `restoreMocks`?

- `mockClear` (`clearMocks: true` in config) empties the record of calls and results. Implementations stay.
- `mockReset` (`resetMocks: true`) does that and also removes implementations, so the mock returns `undefined` again. Note this also wipes implementations you set in a `jest.mock` factory, which surprises people.
- `mockRestore` on one mock does both and, for a spy created with `jest.spyOn`, puts the original back. The config flag `restoreMocks: true` calls `jest.restoreAllMocks()`, which only puts back spies and properties replaced with `jest.replaceProperty`: a plain `jest.fn()` keeps its implementation and its recorded calls.

I turn on both `restoreMocks: true` and `clearMocks: true` in the shared config. Without the first, a `spyOn` in one test leaks into the next test in the same file, and tests pass or fail depending on order. Making cleanup automatic removes a whole category of flaky failures.

### Q7. How do Jest fake timers work, and why do they interact badly with promises?

`jest.useFakeTimers()` swaps the global timer functions (`setTimeout`, `setInterval`, `setImmediate`, `requestAnimationFrame`) and `Date` for versions driven by a virtual clock. Callbacks only fire when the test advances time with `advanceTimersByTime`, `runOnlyPendingTimers` or `runAllTimers`.

Promises are not timers. A `.then` callback or the code after `await` is a **microtask**, which runs when the current task finishes. If code does `await delay(500); doWork()`, advancing time by 500 ms fires the timer and resolves the promise, but `doWork()` waits in the microtask queue until the test itself yields. A synchronous `advanceTimersByTime` followed immediately by an assertion sees the old state.

The fix is the async API, available since Jest 29.5: `await jest.advanceTimersByTimeAsync(500)` advances the clock and flushes promise callbacks between timers, so chains of "wait, then schedule another timer" (retry with backoff, polling) progress as they would in real time. In component tests, timer advances that cause state updates also need to be inside `act`.

### Q8. What is wrong with this test?

```typescript
it('rejects an invalid coupon', () => {
  expect(applyCoupon('NOPE')).rejects.toThrow('invalid coupon');
});
```

It does not wait for its own assertion. `applyCoupon` returns a promise, `.rejects.toThrow` returns another promise, and the test function returns `undefined` synchronously. If the assertion fails later, the result depends on timing: when the file has already finished, the test stays green and the failure is lost; when it is still running, Jest reports an unhandled rejection, possibly against a different test.

Fix it by making the test async and awaiting the assertion:

```typescript
it('rejects an invalid coupon', async () => {
  await expect(applyCoupon('NOPE')).rejects.toThrow('invalid coupon');
});
```

A safety net is the ESLint rule `jest/valid-expect` from `eslint-plugin-jest`, which flags un-awaited async assertions, and `expect.hasAssertions()` in tests where assertions happen inside callbacks.

### Q9. What does this print, and why?

```typescript
// counter.ts
let count = 0;
export const next = () => ++count;

// counter.test.ts
import { next } from './counter';

test('a', () => { console.log('a', next()); });
test('b', () => { console.log('b', next()); });
```

It prints `a 1` then `b 2`.

Jest isolates **files**, not tests. Within one test file the module registry is created once, `counter.ts` is evaluated once, and both tests share its module-level `count`. Tests inside a file run serially in declaration order, so the second sees the first's increment.

If the tests lived in two different files, each would print `1`, because each file gets its own registry. The practical lesson: module-level state (singletons, caches, stores created at import time) couples tests in the same file. Export a factory, reset state in `beforeEach`, or load the module in `jest.isolateModules` when you need a fresh copy.

### Q10. How do you unit test a custom hook?

A hook can only run inside a component, so you render a tiny host component that calls it. React Native Testing Library's `renderHook` does exactly that and gives you `result.current`, `rerender` and `unmount`. In RNTL 14 these are async, so you `await renderHook(...)`, `await rerender(...)` and `await unmount()`.

Any call that causes a state update (calling a returned function, advancing fake timers that trigger `setState`) goes inside `await act(...)` so React processes the update and runs effects before you assert. For hooks that need context (a query client, a theme, a store), pass a `wrapper` component that provides it.

What I test: the returned values over time, that effects clean up (no interval left after unmount, unsubscribe called on unmount), and behaviour when inputs change through `rerender`. If the hook mostly wraps pure logic, I extract that logic and unit test it directly, keeping the hook test thin.

### Q11. How do you mock a Turbo Native Module in Jest?

A Turbo Native Module is accessed through its Codegen spec file, which calls `TurboModuleRegistry.getEnforcing('Name')`. In Jest there is no native registry, so `getEnforcing` throws when the spec is imported.

I mock the **spec module itself**, because it is the one seam every caller goes through: `jest.mock('@/specs/NativeBiometrics', () => ({ __esModule: true, default: { authenticate: jest.fn(), isAvailable: jest.fn() } }))`. Tests then set per-test behaviour with `jest.mocked(NativeBiometrics).authenticate.mockResolvedValue(...)`. Because the spec has a TypeScript interface, `jest.mocked` gives a typed mock. The factory itself is not checked, so I add `satisfies Spec` to its `default` object: then a method added to the spec without a mock is a type error.

For a module used across many tests I put the mock in `jest.setup.ts` with sensible defaults. Better still, I wrap the native module in a small TypeScript facade (`biometrics.authenticate(reason)`), and app code imports the facade, so most tests mock the facade and only the facade's own test touches the spec. The native implementation itself is tested natively, with XCTest and JUnit.

> [!NOTE]
> **Coming from Flutter or iOS:** this is the equivalent of `TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger.setMockMethodCallHandler` for a Flutter method channel, or of putting a protocol in front of a native SDK in Swift. Mock at the boundary, not inside the platform code.

### Q12. Jest runs in Node. What can differ from the app running on Hermes?

The JavaScript engine is different: V8 in Node 22+ for tests, Hermes (Hermes V1 by default since React Native 0.84) in the app. Differences that bite:

- **`Intl`**: Hermes ships its own `Intl` implementation built on platform APIs; Node uses ICU. Currency, date and plural formatting can differ in edge cases, and some options may be unsupported.
- **`Date` parsing** of non-ISO strings is implementation-defined.
- **Language features and built-ins**: Node may support newer syntax or APIs before Hermes does; code that passes in Jest can fail to compile or run on device.
- **Error stacks and messages**: tests that assert on `error.stack` or exact engine messages are brittle.
- **Performance**: anything you "benchmark" in Jest says nothing about Hermes on a mid-range Android phone.

And beyond the engine, the React Native runtime itself is mocked. So I keep locale and formatting behind one module with explicit tests, avoid asserting engine-specific details, and rely on end-to-end tests on real builds for anything engine-sensitive.

### Q13. How do you test code that branches on `Platform.OS` or uses `.ios.tsx` / `.android.tsx` files?

For runtime branches on `Platform.OS === 'android'`, I override the property in the test: `jest.replaceProperty(Platform, 'OS', 'android')`, which `restoreMocks` restores afterwards. That does not affect `Platform.select`, which always takes the `ios` branch under the default preset, so I mock `Platform.select` as well or use an Android Jest project. The preset's default platform is iOS, so tests without the override take the iOS path.

Platform-specific **files** are resolved at import time by Jest's haste map, using `haste.defaultPlatform` from the preset (`'ios'`). Changing `Platform.OS` in a test does not change which file was imported. To test the Android variants, I define a Jest **project** for each platform in `jest.config.js` (`projects: [iosConfig, androidConfig]` with different `haste.defaultPlatform`), so the suite runs twice where it matters, or I limit platform files to thin UI shells and keep the logic in shared modules.

### Q14. What makes a good unit test in a React Native codebase, and what should not be unit tested?

A good unit test is fast (milliseconds), deterministic (no real network, time, randomness or device), independent of order, and tests one behaviour through the public API: given these inputs, this output, this state, or this call to a collaborator. It reads as a specification, for example `it('applies the minimum fare for very short trips')`.

Things that deserve unit tests: domain logic (pricing, validation, permissions rules), data mappers between API DTOs and models, reducers and stores, state machines, formatting helpers, custom hooks with real behaviour, and API clients against a mocked network.

Things I do not unit test with Jest: layout and styling (Yoga does not run), animations on the UI thread, gestures, native module internals, navigation transitions, and anything that only checks that React renders what I wrote (a test that asserts a `Text` contains the prop I passed in adds nothing). Those belong to component tests, end-to-end tests, visual checks, or nothing.

### Q15. How do you deal with an `act(...)` warning in a unit or hook test?

The warning means React processed a state update outside a test-controlled boundary, so the test may be asserting on stale output. Typical causes: a promise resolved after the test finished, a timer fired a `setState`, or a subscription delivered an update after unmount.

I fix the cause, not the symptom:

- If the update is expected, **wait for it**: `await act(...)` around the action, or a `findBy`/`waitFor` in component tests, which wrap `act` internally.
- If timers trigger it, advance them inside `act` with fake timers.
- If it happens after the test ends, the component has a leak: a missing cleanup in `useEffect`, a subscription not removed, a request not aborted. That is a real bug.

I also make `console.error` throw in `jest.setup.ts`, so `act` warnings fail the test rather than scrolling past in CI logs. Silencing the warning globally is the wrong answer, because it hides exactly the race conditions that cause production bugs.

### Q16. How would you speed up a Jest suite that takes 15 minutes on CI?

First measure: `jest --listTests` for the count, the slowest files from the verbose or JSON reporter, and whether time is in transform, setup or tests. Then:

- **Transform cache**: persist Jest's cache directory between CI runs, keyed by lockfile and config. Cold runs that re-transform every file are a common hidden cost.
- **Narrow `transformIgnorePatterns`** so you are not Babel-transforming large packages that do not need it.
- **Shard**: `jest --shard=1/4` (Jest 28+) across four CI machines, each with `--maxWorkers` sized to its cores.
- **Run only affected tests on pull requests**: `jest --changedSince=origin/main`, with the full suite on main and nightly. In a monorepo, let Nx or Turborepo pick affected packages.
- **Fix slow tests**: real timers and `waitFor` timeouts in tests that could use fake timers; heavy providers mounted in every test; large snapshot files; tests that render whole screens to check a pure function.
- **Global setup**: expensive per-file setup (importing a huge mock set) multiplies by the number of files; keep `jest.setup.ts` lean and mock lazily.

> [!SENIOR]
> A fast suite is a team decision as much as a technical one. I set a budget (for example, "unit and component tests on a pull request finish in under five minutes"), show the trend on a dashboard, and treat a breach like a performance regression. Engineers stop running slow suites locally, and then they stop trusting them.

### Q17. Your team wants to switch from Jest to Vitest. What do you say?

Vitest is excellent for web projects and is faster in many setups, but in React Native, Jest is the supported path. React Native publishes the Jest preset and its mocks; Expo publishes `jest-expo`; React Native Testing Library documents Jest as its runner and states that running against real React Native component code, as some Vitest integrations do, is not supported. Library authors ship Jest setup files, not Vitest ones.

So the cost of switching is owning the glue: replicating the preset's mocks and transforms, handling Flow-typed and untranspiled `node_modules`, and breaking every time React Native changes internal paths. The benefit is faster runs.

My answer would be: measure first. Usually the suite is slow for fixable reasons (no transform cache, over-broad transforms, real timers, no sharding). If after that the gap is still large, pilot Vitest on a pure TypeScript package in the monorepo (domain logic, API client) where no React Native code is involved, and keep Jest for app and component tests.

### Q18. How do you organise tests and mocks in a large React Native monorepo?

- **Tests next to code**: `feature/__tests__/thing.test.ts` or `thing.test.ts` beside `thing.ts`, so ownership follows the code and deleting a feature deletes its tests.
- **One Jest config per package**, sharing a base config, with a root `projects` config so `jest` at the root runs everything and CI can run per package.
- **Shared test utilities package** (`@acme/test-utils`): custom `render` with providers, factories for test data (`buildUser({ verified: true })`), the MSW handlers, and typed mock builders for native module specs.
- **Central mock registry** in a setup file for native modules and third-party SDKs, documented, so new engineers know what is fake.
- **Lint rules**: `eslint-plugin-jest` (valid expect, no focused or disabled tests committed) and a rule that forbids importing app internals from other features' tests.
- **Tags by file naming or folders** (`*.integration.test.tsx`) so CI can run fast groups first.

The goal is that writing the second test in a feature costs almost nothing, because the scaffolding is shared.

## Problem solving

### Problem 1: Test an exponential backoff poller with fake timers

You have a `pollStatus` function that calls `fetchStatus()` until it returns `'done'` or `'failed'`, waiting 1 s, then 2 s, then 4 s (capped at 8 s) between calls, and gives up after 60 s of total waiting by throwing `TimeoutError`. Write the implementation and tests that cover: success on the third call with the right delays, the cap, and the timeout.

#### Solution

```typescript
// src/orders/pollStatus.ts
export class TimeoutError extends Error {}

type Status = 'pending' | 'done' | 'failed';

export async function pollStatus(
  fetchStatus: () => Promise<Status>,
  { maxWaitMs = 60_000 }: { maxWaitMs?: number } = {},
): Promise<Exclude<Status, 'pending'>> {
  let waited = 0;
  let delay = 1000;
  for (;;) {
    const status = await fetchStatus();
    if (status !== 'pending') return status;
    if (waited + delay > maxWaitMs) throw new TimeoutError(`gave up after ${waited} ms`);
    await new Promise((resolve) => setTimeout(resolve, delay));
    waited += delay;
    delay = Math.min(delay * 2, 8000);
  }
}
```

```typescript
// src/orders/__tests__/pollStatus.test.ts
import { pollStatus, TimeoutError } from '../pollStatus';

beforeEach(() => jest.useFakeTimers());
afterEach(() => jest.useRealTimers());

it('resolves on the third call after waiting 1 s then 2 s', async () => {
  const fetchStatus = jest
    .fn<Promise<'pending' | 'done' | 'failed'>, []>()
    .mockResolvedValueOnce('pending')
    .mockResolvedValueOnce('pending')
    .mockResolvedValueOnce('done');

  const result = pollStatus(fetchStatus);

  await jest.advanceTimersByTimeAsync(999);
  expect(fetchStatus).toHaveBeenCalledTimes(1); // still waiting the first second
  await jest.advanceTimersByTimeAsync(1);
  expect(fetchStatus).toHaveBeenCalledTimes(2);
  await jest.advanceTimersByTimeAsync(2000);

  await expect(result).resolves.toBe('done');
  expect(fetchStatus).toHaveBeenCalledTimes(3);
});

it('caps the delay at 8 s', async () => {
  const fetchStatus = jest.fn<Promise<'pending' | 'done'>, []>().mockResolvedValue('pending');
  void pollStatus(fetchStatus).catch(() => undefined); // ignore the eventual timeout here

  // Delays: 1, 2, 4, 8, 8 seconds. After 23 s there have been 6 calls.
  await jest.advanceTimersByTimeAsync(23_000);
  expect(fetchStatus).toHaveBeenCalledTimes(6);
  await jest.advanceTimersByTimeAsync(7_999);
  expect(fetchStatus).toHaveBeenCalledTimes(6); // the next wait is 8 s, not 16 s
  await jest.advanceTimersByTimeAsync(1);
  expect(fetchStatus).toHaveBeenCalledTimes(7);
});

it('throws TimeoutError when the total wait would exceed the limit', async () => {
  const fetchStatus = jest.fn<Promise<'pending'>, []>().mockResolvedValue('pending');
  const result = pollStatus(fetchStatus, { maxWaitMs: 10_000 });
  const assertion = expect(result).rejects.toBeInstanceOf(TimeoutError);

  // 1 + 2 + 4 = 7 s waited; the next 8 s wait would exceed 10 s, so it throws.
  await jest.advanceTimersByTimeAsync(7_000);
  await assertion;
  expect(fetchStatus).toHaveBeenCalledTimes(4);
});
```

The design point to mention: the async timer API is what makes this testable without injecting a clock. If the team prefers explicit dependencies, pass a `sleep` function in and the test becomes timer-free.

### Problem 2: Make a flaky test file deterministic

Each test passes when run alone (`jest -t 'starts signed out'`), but the file fails when all of them run together. Find the problems and fix them.

```typescript
import { sessionStore } from '@/auth/sessionStore'; // created at import time
import { isTokenExpired } from '@/auth/token';

it('marks the session expired', () => {
  sessionStore.setState({ token: { expiresAt: Date.now() - 1 } });
  expect(isTokenExpired(sessionStore.getState().token)).toBe(true);
});

it('keeps a fresh session', () => {
  jest.spyOn(Date, 'now').mockReturnValue(1_000);
  expect(isTokenExpired({ expiresAt: 2_000 })).toBe(false);
});

it('starts signed out', () => {
  expect(sessionStore.getState().token).toBeNull();
});
```

#### Solution

Three problems:

1. **Shared module state.** `sessionStore` is a singleton created at import time. The first test sets a token and the third expects `null`, so the third depends on order. Fix: reset the store in `beforeEach` (store the initial state and restore it), or better, export a `createSessionStore()` factory and create one per test.
2. **Leaking spy.** `jest.spyOn(Date, 'now')` is never restored, so every later test in the file sees `Date.now() === 1000`. Fix: `restoreMocks: true` in config, or `afterEach(() => jest.restoreAllMocks())`.
3. **Real time.** The first test reads the real clock twice, once for `Date.now() - 1` and once inside `isTokenExpired`. The `- 1` keeps it green, but without it the result would depend on `<` versus `<=` and on the millisecond. Fix: freeze time with fake timers and `jest.setSystemTime`.

```typescript
import { createSessionStore } from '@/auth/sessionStore';
import { isTokenExpired } from '@/auth/token';

const NOW = new Date('2026-12-19T10:00:00Z').getTime();

beforeEach(() => {
  jest.useFakeTimers();
  jest.setSystemTime(NOW);
});
afterEach(() => {
  jest.useRealTimers();
});

it('starts signed out', () => {
  const store = createSessionStore();
  expect(store.getState().token).toBeNull();
});

it('marks a token that expired one second ago as expired', () => {
  expect(isTokenExpired({ expiresAt: NOW - 1000 })).toBe(true);
});

it('keeps a token that expires in one minute', () => {
  expect(isTokenExpired({ expiresAt: NOW + 60_000 })).toBe(false);
});
```

### Problem 3: Design the Jest setup for a new Expo and bare monorepo

Your company has an Expo app, a bare React Native 0.89 app for an older product, and three shared packages: `@acme/domain` (pure TypeScript), `@acme/ui` (React Native components) and `@acme/api` (API client). Sketch the Jest configuration and explain the choices.

#### Solution

```javascript
// jest.config.js at the monorepo root
/** @type {import('jest').Config} */
module.exports = {
  projects: [
    '<rootDir>/packages/domain', // pure TS
    '<rootDir>/packages/api',
    '<rootDir>/packages/ui',
    '<rootDir>/apps/consumer', // Expo
    '<rootDir>/apps/legacy', // bare React Native 0.89
  ],
};
```

```javascript
// packages/domain/jest.config.js: no React Native at all.
module.exports = {
  displayName: 'domain',
  testEnvironment: 'node',
  transform: { '^.+\\.tsx?$': 'babel-jest' },
};
```

```javascript
// packages/ui/jest.config.js: React Native components, tested against the RN preset.
module.exports = {
  displayName: 'ui',
  preset: '@react-native/jest-preset',
  setupFilesAfterEnv: ['@acme/test-utils/setup'],
};
```

```javascript
// apps/consumer/jest.config.js: Expo app.
module.exports = {
  displayName: 'consumer',
  preset: 'jest-expo',
  setupFilesAfterEnv: ['@acme/test-utils/setup', '<rootDir>/jest.setup.ts'],
};
```

Reasoning to say out loud:

- **Pure packages do not load the React Native preset.** `@acme/domain` and most of `@acme/api` run in a plain Node environment: faster, no mocks, and immune to preset changes during React Native upgrades.
- **One shared setup package** (`@acme/test-utils`) holds the custom `render`, MSW handlers, data builders and native module mocks, so both apps mock the same things the same way.
- **Each app uses its own preset** because the Expo preset knows about Expo modules, and the bare app pins `@react-native/jest-preset` to its React Native version.
- **CI** runs `jest --selectProjects` for affected packages on pull requests, all projects on main, shards the app projects, and caches the Jest cache directory. `tsc --noEmit` runs per package separately, because Babel does not type-check.

## Recap

- Jest runs React Native code in **Node with a mocked React Native**: no device, no Hermes, no native code, no layout.
- Since **0.85** the preset is `@react-native/jest-preset`; Expo uses `jest-expo`, which builds on it. Keep the preset version in step with React Native.
- Each **test file** gets its own module registry and globals; tests in a file share module state and run serially.
- `transformIgnorePatterns` must allowlist untranspiled libraries, and overriding it replaces the preset's pattern.
- `jest.mock` is **hoisted**; factories cannot use test variables except plain constants and `mock`-prefixed ones read lazily. Configure behaviour per test with `jest.mocked`.
- Turn on `restoreMocks` and `clearMocks` to stop leaking spies and order-dependent tests.
- Fake timers do not fake promises; use the **async** timer APIs when timers and `await` interleave, and `act` when timers update React state.
- Always `await` `resolves`/`rejects`; use `expect.hasAssertions()` where assertions live in callbacks.
- Mock Turbo Native Modules at their **spec module** or a facade; test the native side natively.
- Babel does not type-check: run `tsc --noEmit` separately. Push business logic into plain TypeScript modules so it tests in milliseconds.
