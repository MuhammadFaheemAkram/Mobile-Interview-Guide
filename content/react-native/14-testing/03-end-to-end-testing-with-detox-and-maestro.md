---
title: End-to-End Testing with Detox and Maestro
summary: How gray-box Detox synchronises with the React Native app and black-box Maestro drives it from outside, how each handles waiting and flakiness, how to give tests a known state, and how to run them on simulators, emulators and device clouds in CI.
level: advanced
tags: [react-native, testing, e2e, detox, maestro, ci, flakiness, simulators, eas]
checked: 2026-12-23
---

## Overview

An **end-to-end (E2E) test** installs a real build of the app on a simulator, emulator or device, and drives it the way a user does: launch, tap, type, scroll, and check what appears on screen. It is the only automated test in a React Native project that runs the **real** stack together: Hermes, the New Architecture renderer, native modules, navigation transitions, the keyboard, permissions dialogs and the backend (or a stand-in for it).

Two tools dominate in React Native:

- **Detox** (by Wix): a **gray-box** framework. Tests are written in JavaScript or TypeScript and run with Jest. A Detox library compiled into a test build of the app lets Detox see inside the app and wait until it is **idle** before each action. Latest is the 20.x line (20.51 in mid-2026).
- **Maestro** (by mobile.dev): a **black-box** framework. Tests are YAML "flows" with steps such as `tapOn` and `assertVisible`. It drives any installed app from outside through the platform's accessibility and automation layer, with no changes to the app, and retries and waits automatically. It works the same for React Native, Flutter and native apps. The CLI is on the 2.x line (2.14 in December 2026), with **Maestro Studio** (a desktop app for inspecting screens and building flows) and **Maestro Cloud** (hosted devices for parallel runs).

Interviewers ask about E2E testing to see whether you understand **why E2E tests are flaky** and how each tool fights it, how you give tests a deterministic starting state, how you choose between the tools, and how you run a suite in CI without it becoming the slowest, least trusted part of the pipeline. Unit and component tests are covered in the two previous topics; how much E2E to have is covered in the Test Strategy, Mocking and CI topic.

> [!NOTE]
> **Coming from Flutter or iOS:** Maestro is closest to **XCUITest** in spirit: a separate process drives the app through accessibility, and waits by polling. Detox is closer to **Espresso** and Google's **EarlGrey**: code inside the app tracks pending work and actions wait for idle (Detox actually uses Espresso on Android). Flutter's `integration_test` package is a third model: tests run inside the app process and pump frames, gray-box like Detox; **Patrol** adds native interactions on top, which Maestro handles natively.

## How it works under the hood

### Gray-box versus black-box

| | Gray-box (Detox) | Black-box (Maestro, Appium, XCUITest) |
| --- | --- | --- |
| App changes | Test build includes the Detox native library | None; any build that can be installed |
| How it waits | Knows when the app is busy (network, timers, animations, JS thread) and acts when idle | Polls the screen until the element appears or a timeout passes |
| Speed per step | Fast, no fixed waits | Fast when elements appear quickly; tolerant waits add time on failure |
| Typical flakiness source | App that never becomes idle (looping animations, polling, long-lived requests) | Elements that appear and disappear, timing between screens |
| Test language | JavaScript or TypeScript with Jest | YAML (with optional JavaScript) |
| Platforms | React Native on iOS simulators and Android emulators or devices | Any app framework; Android, iOS and web |

### How Detox works

A Detox run has three parts:

1. The **test process** on the CI machine: Jest runs your spec files with Detox's test environment. Calls such as `element(by.id('login')).tap()` are serialised into messages.
2. The **Detox server**, a WebSocket relay started by the test process.
3. The **Detox client** inside the app. On Android it is an instrumentation test runner built on Espresso, which is why a Detox Android build needs an `androidTest` APK and Gradle changes. On iOS, Detox injects its framework into the app process on the simulator, and synchronisation is done by **DetoxSync**.

```mermaid
sequenceDiagram
  participant Test as Jest spec
  participant Server as Detox server
  participant Client as Detox client in app
  participant App as React Native app
  Test->>Server: "tap on element with id login"
  Server->>Client: "invoke action"
  Client->>App: "wait until idle"
  App-->>Client: "no pending network, timers, animations, JS work"
  Client->>App: "perform tap"
  Client-->>Server: "action done"
  Server-->>Test: "resolve promise"
```

**Synchronisation** is Detox's defining feature. Before every action and expectation, the in-app client waits until the app has no pending work it tracks:

- in-flight network requests,
- main thread and dispatch queue work, run loop activity,
- timers due soon (`setTimeout` of up to 1.5 seconds; longer ones and `setInterval` are ignored),
- animations,
- the React Native JavaScript thread and its pending work, and the UI updates React Native is about to apply.

When the app is idle, the action runs. That removes the need for `sleep(2000)` and is why well-behaved Detox suites can be fast and stable. The flip side: if the app **never** becomes idle (an infinite shimmer animation, a `setTimeout` of a second that keeps re-arming itself, back-to-back polling requests, a long poll, a Lottie loop) Detox waits until it times out, and the test fails with a "the app is busy" report listing what is pending.

Detox's README states full New Architecture compatibility for React Native 0.77 to 0.84 at the time of its latest releases. Because synchronisation hooks into React Native internals, Detox support for a new React Native minor can lag by a release or two; check its compatibility notes before upgrading React Native in a project with a large Detox suite.

### How Maestro works

Maestro is a CLI (written in Kotlin) that talks to a **driver** on the device: on Android it builds on UiAutomator, on iOS on XCTest's UI automation. It reads the screen's **view hierarchy** (the accessibility tree: texts, accessibility labels, resource IDs or accessibility identifiers, bounds) and performs taps, swipes and text input at the system level.

A flow is a list of commands. Each command that targets an element **polls** the hierarchy until the element appears or a timeout passes, then acts. Maestro also waits for the screen to settle before many steps. That built-in tolerance is why Maestro flows rarely need explicit waits, and why the same flow works against a debug build, a release build, or the store build.

In React Native, `testID` becomes the native identifier Maestro matches with `id:` (resource ID on Android, accessibility identifier on iOS), and `accessibilityLabel` and visible text match `text:`.

```mermaid
flowchart LR
  A["Flow YAML"] --> B["Maestro CLI"]
  B --> C["Device driver"]
  C --> D["Read view hierarchy"]
  D --> E{"Element found?"}
  E -- "no" --> D
  E -- "yes" --> F["Tap, type or assert"]
  F --> G["Next command"]
```

Since it sees only the screen, Maestro knows nothing about pending network requests or JS work. It compensates with polling and timeouts, which is robust for "wait until X appears" but cannot express "wait until the app finished syncing" unless that state shows on screen.

### Where E2E sits against the platform tools

| | Detox | Maestro | XCUITest | Espresso | Flutter `integration_test` / Patrol |
| --- | --- | --- | --- | --- | --- |
| Model | Gray-box | Black-box | Black-box | Gray-box | In-process; Patrol adds native control |
| Language | TS/JS + Jest | YAML + JS | Swift | Kotlin/Java | Dart |
| Waiting | Idle sync | Polling | Polling (some auto-waits) | Idling resources | `pumpAndSettle`, Patrol waits |
| System UI (permissions, notifications) | Launch-time permissions on iOS simulator; limited otherwise | Yes, taps system dialogs | Yes, via springboard | Limited (UiAutomator for system UI) | Patrol: yes |
| Cross-framework | React Native only | Any | iOS only | Android only | Flutter only |
| Needs test build | Yes | No | Test target | Test APK | Yes |

## Code examples

### Making the app testable

Both tools need stable handles on elements. In React Native that is `testID` for automation, plus proper roles and labels for accessibility.

```tsx
// src/auth/LoginScreen.tsx (excerpt)
<TextInput
  testID="login.email"
  accessibilityLabel="Email"
  value={email}
  onChangeText={setEmail}
  autoCapitalize="none"
/>
<TextInput
  testID="login.password"
  accessibilityLabel="Password"
  secureTextEntry
  value={password}
  onChangeText={setPassword}
/>
<Pressable testID="login.submit" role="button" onPress={submit}>
  <Text>Log in</Text>
</Pressable>
```

Use a naming convention (`screen.element`) so IDs stay unique and readable in failure reports, and keep them in a shared constants file that both the app and tests import, so a rename is a compile error, not a broken test.

### Detox configuration

```javascript
// .detoxrc.js
/** @type {Detox.DetoxConfig} */
module.exports = {
  testRunner: {
    args: { $0: 'jest', config: 'e2e/jest.config.js' },
    jest: { setupTimeout: 120000 },
  },
  apps: {
    'ios.release': {
      type: 'ios.app',
      binaryPath: 'ios/build/Build/Products/Release-iphonesimulator/Shop.app',
      build:
        'xcodebuild -workspace ios/Shop.xcworkspace -scheme Shop -configuration Release -sdk iphonesimulator -derivedDataPath ios/build',
    },
    'android.release': {
      type: 'android.apk',
      binaryPath: 'android/app/build/outputs/apk/release/app-release.apk',
      testBinaryPath: 'android/app/build/outputs/apk/androidTest/release/app-release-androidTest.apk',
      build: 'cd android && ./gradlew assembleRelease assembleAndroidTest -DtestBuildType=release && cd ..',
    },
  },
  devices: {
    simulator: { type: 'ios.simulator', device: { type: 'iPhone 17' } },
    emulator: { type: 'android.emulator', device: { avdName: 'Pixel_9_API_36' } },
  },
  configurations: {
    'ios.sim.release': { device: 'simulator', app: 'ios.release' },
    'android.emu.release': { device: 'emulator', app: 'android.release' },
  },
  artifacts: {
    rootDir: 'e2e/artifacts',
    plugins: {
      screenshot: 'failing',
      video: 'failing',
      log: 'failing',
    },
  },
};
```

```javascript
// e2e/jest.config.js
/** @type {import('jest').Config} */
module.exports = {
  rootDir: '..',
  testMatch: ['<rootDir>/e2e/**/*.e2e.ts'],
  testTimeout: 120000,
  maxWorkers: 1, // one device per worker; raise it to run several simulators in parallel
  globalSetup: 'detox/runners/jest/globalSetup',
  globalTeardown: 'detox/runners/jest/globalTeardown',
  reporters: ['detox/runners/jest/reporter'],
  testEnvironment: 'detox/runners/jest/testEnvironment',
  verbose: true,
};
```

```bash
# Build once, then run. --cleanup shuts the simulator down afterwards.
npx detox build --configuration ios.sim.release
npx detox test --configuration ios.sim.release --cleanup
```

Prefer **release builds** for E2E in CI: the JavaScript bundle is embedded, Hermes bytecode is used, there is no Metro dependency and no dev menu or LogBox overlays, and you test what ships. Debug builds are handy locally for fast iteration.

On Android, Detox also needs a small instrumentation test class in `android/app/src/androidTest` and Gradle settings (`testBuildType`, `testInstrumentationRunner`), described in the Detox setup guide. Expo projects can add these during prebuild with a community config plugin such as `expo-detox-config-plugin`; the older `@config-plugins/detox` stopped at SDK 53.

### A Detox spec

```typescript
// e2e/checkout.e2e.ts
import { by, device, element, expect, waitFor } from 'detox';

async function logIn() {
  await element(by.id('login.email')).typeText('e2e+buyer@example.com');
  await element(by.id('login.password')).typeText('correct-horse-battery');
  await element(by.id('login.submit')).tap();
  await expect(element(by.id('home.screen'))).toBeVisible();
}

describe('Checkout', () => {
  // Every test starts from a fresh install, so none depends on what another left behind.
  // When only the JS state must be reset, device.reloadReactNative() is much faster.
  beforeEach(async () => {
    await device.launchApp({
      newInstance: true,
      delete: true, // fresh install: no stored session or caches
      permissions: { notifications: 'YES' }, // iOS simulator: pre-grant to avoid the system dialog
      launchArgs: {
        // Read by the app at startup (for example with react-native-launch-arguments).
        // On an Android emulator, call device.reverseTcpPort(9091) first so localhost is your computer.
        apiBaseUrl: 'http://localhost:9091',
        disableAnimations: 'true',
        featureFlags: JSON.stringify({ newCheckout: true }),
      },
    });
    await logIn();
  });

  it('buys one item', async () => {
    // Scroll the product list until the item is visible, then open it.
    await waitFor(element(by.text('Flat white')))
      .toBeVisible()
      .whileElement(by.id('home.productList'))
      .scroll(300, 'down');
    await element(by.text('Flat white')).tap();

    await element(by.id('product.addToBasket')).tap();
    await element(by.id('tabs.basket')).tap();
    await expect(element(by.id('basket.total'))).toHaveText('£3.20');

    await element(by.id('basket.checkout')).tap();
    await expect(element(by.text('Order confirmed'))).toBeVisible();
  });

  it('opens an order from a deep link', async () => {
    await device.openURL({ url: 'shop://orders/o-123' });
    await expect(element(by.id('order.screen'))).toBeVisible();
    await expect(element(by.id('order.status'))).toHaveText('Preparing');
  });
});
```

### Dealing with an app that is never idle

```typescript
// e2e/liveTracking.e2e.ts
import { by, device, element, expect, waitFor } from 'detox';

it('shows the driver approaching', async () => {
  // The map tiles CDN and the analytics endpoint keep the network busy forever.
  await device.setURLBlacklist(['.*tiles\\.example\\.com.*', '.*analytics\\.example\\.com.*']);

  await element(by.id('trip.track')).tap();

  // The tracking screen polls every second and animates the car marker continuously,
  // so Detox would wait for idle until it times out. Switch sync off for this part only.
  await device.disableSynchronization();
  try {
    await waitFor(element(by.text('Driver is 2 min away')))
      .toBeVisible()
      .withTimeout(15000);
    // Leave the busy screen before switching sync back on, or the next step waits forever.
    await element(by.id('trip.close')).tap();
  } finally {
    await device.enableSynchronization();
  }

  await expect(element(by.id('home.screen'))).toBeVisible();
});
```

Turning synchronisation off is an escape hatch. The better fix is usually in the app: pause looping animations and polling when a launch argument says the app is under test, or make them stop when the screen is not focused.

### Maestro flows

```yaml
# .maestro/flows/login.yaml (a reusable subflow)
appId: com.example.shop
---
- tapOn:
    id: "login.email"
- inputText: ${EMAIL}
- tapOn:
    id: "login.password"
- inputText: ${PASSWORD}
- hideKeyboard
- tapOn:
    id: "login.submit"
- assertVisible:
    id: "home.screen"
```

```yaml
# .maestro/checkout.yaml
appId: com.example.shop
tags:
  - smoke
env:
  # The header wins over -e, so read the outside value first and fall back to a default.
  EMAIL: ${EMAIL || "e2e+buyer@example.com"}
  PASSWORD: ${PASSWORD || "correct-horse-battery"}
---
- launchApp:
    clearState: true # wipe app data for a known start
    permissions:
      notifications: allow
- runFlow: flows/login.yaml
- scrollUntilVisible:
    element:
      text: "Flat white"
    direction: DOWN
- tapOn: "Flat white"
- tapOn:
    id: "product.addToBasket"
- tapOn:
    id: "tabs.basket"
- assertVisible:
    id: "basket.total"
    text: "£3.20"
- tapOn:
    id: "basket.checkout"
- extendedWaitUntil:
    visible: "Order confirmed"
    timeout: 15000 # payment confirmation can be slow on staging
- takeScreenshot: order-confirmed
```

```bash
# Install the CLI (macOS or Linux)
curl -fsSL "https://get.maestro.mobile.dev" | bash

# Run one flow, or all flows in a folder, filtered by tag, with JUnit output for CI
maestro test .maestro/checkout.yaml
maestro test .maestro --include-tags smoke --format junit --output e2e-report.xml

# Values for ${EMAIL} and ${PASSWORD} can come from the command line or CI secrets
maestro test -e EMAIL="$E2E_EMAIL" -e PASSWORD="$E2E_PASSWORD" .maestro/checkout.yaml
```

Useful commands beyond the basics: `openLink` for deep links, `back`, `swipe`, `retry` around a step known to be flaky, `repeat`, `runScript` and `evalScript` for JavaScript (for example calling a test API to create an account), `setLocation`, `setOrientation`, `setDarkMode`, `assertScreenshot` for a visual comparison against a reference image, and `startRecording` / `stopRecording`.

### Seeding state through a test API from Maestro

```javascript
// .maestro/scripts/createUser.js
// Runs in Maestro's JavaScript environment. "http" and "output" are provided by Maestro.
const response = http.post(`${API_URL}/test-support/users`, {
  headers: { 'Content-Type': 'application/json', 'X-Test-Token': TEST_TOKEN },
  body: JSON.stringify({ basket: [{ sku: 'flat-white', qty: 1 }] }),
});
const user = json(response.body);
output.email = user.email;
output.password = user.password;
```

```yaml
# .maestro/reorder.yaml
appId: com.example.shop
---
- runScript:
    file: scripts/createUser.js
    env:
      API_URL: https://staging.example.com
      TEST_TOKEN: ${TEST_TOKEN}
- launchApp:
    clearState: true
- runFlow:
    file: flows/login.yaml
    env:
      EMAIL: ${output.email}
      PASSWORD: ${output.password}
- assertVisible: "1 item in your basket"
```

Each run creates its own user, so flows can run in parallel against a shared staging backend without fighting over the same account.

### CI: Android emulator on GitHub Actions

```yaml
# .github/workflows/e2e-android.yml
name: e2e-android
on: [pull_request]

jobs:
  maestro-android:
    runs-on: ubuntu-latest
    timeout-minutes: 45
    steps:
      - uses: actions/checkout@v4
      - uses: actions/setup-node@v4
        with:
          node-version: 22
          cache: npm
      - uses: actions/setup-java@v4
        with:
          distribution: temurin
          java-version: 17
      - run: npm ci

      # Hardware acceleration for the emulator on Linux runners.
      - name: Enable KVM
        run: |
          echo 'KERNEL=="kvm", GROUP="kvm", MODE="0666", OPTIONS+="static_node=kvm"' | sudo tee /etc/udev/rules.d/99-kvm4all.rules
          sudo udevadm control --reload-rules
          sudo udevadm trigger --name-match=kvm

      - name: Build release APK
        run: cd android && ./gradlew assembleRelease --no-daemon

      - name: Install Maestro
        run: |
          curl -fsSL "https://get.maestro.mobile.dev" | bash
          echo "$HOME/.maestro/bin" >> "$GITHUB_PATH"

      - name: Run smoke flows on an emulator
        uses: reactivecircus/android-emulator-runner@v2
        with:
          api-level: 35
          arch: x86_64
          profile: pixel_7
          disable-animations: true
          script: |
            adb install android/app/build/outputs/apk/release/app-release.apk
            maestro test .maestro --include-tags smoke --format junit --output e2e-report.xml

      - name: Upload report and debug output
        if: always()
        uses: actions/upload-artifact@v4
        with:
          name: maestro-results
          path: |
            e2e-report.xml
            ~/.maestro/tests
```

iOS needs a macOS runner with Xcode and simulators, which costs several times more per minute than Linux. Many teams run Android smoke flows on every pull request and the full iOS and Android suites on merge to main or nightly.

### CI: EAS Workflows with Maestro

Expo's EAS Workflows have a built-in `maestro` job type that runs flows against a build produced earlier in the same workflow:

```yaml
# .eas/workflows/e2e.yml
name: e2e
on:
  pull_request:
    branches: ['*']
jobs:
  build_android_for_e2e:
    type: build
    params:
      platform: android
      profile: e2e-test # an eas.json profile producing an APK (iOS: a simulator build)
  maestro_android:
    type: maestro
    needs: [build_android_for_e2e]
    params:
      build_id: ${{ needs.build_android_for_e2e.outputs.build_id }}
      flow_path: ['.maestro/checkout.yaml', '.maestro/reorder.yaml']
```

The `e2e-test` profile in `eas.json` sets `"android": { "buildType": "apk" }` and `"ios": { "simulator": true }`, and usually `"withoutCredentials": true` because test builds need no signing for stores. EAS can also hand runs to Maestro Cloud for wider device coverage.

## Pitfalls and interview traps

> [!TRAP]
> "The test is flaky, so I added `await new Promise(r => setTimeout(r, 3000))`." Fixed sleeps are either too short on a slow CI machine or waste time on a fast one. In Detox, rely on synchronisation and `waitFor(...).withTimeout(...)`; in Maestro, rely on its polling and `extendedWaitUntil`. Find out what the test is actually waiting for.

> [!TRAP]
> "Detox hangs and then times out with the app busy." Something keeps the app from becoming idle: a looping animation (skeleton shimmer, Lottie), constant polling requests, a short `setTimeout` that keeps re-arming, or a long-lived request such as a long poll. Read Detox's busy-resources report, then fix the app under test (pause loops with a launch argument), blacklist URLs with `device.setURLBlacklist`, or as a last resort disable synchronisation around that step.

> [!WARNING]
> Tests that depend on each other's leftovers (test 2 assumes test 1 logged in) break when run in parallel, sharded, retried or reordered. Each test or flow must set up its own state: fresh install or `clearState`, its own account created through a test API, its own data.

> [!TRAP]
> Selecting elements by visible text everywhere. Copy changes, A/B tests and localisation break every selector. Use `testID` for automation handles, and keep text assertions for the text you actually mean to verify.

> [!TRAP]
> Running E2E against a debug build in CI. The JavaScript comes from Metro (another moving part), the dev menu or LogBox can cover elements, and performance differs from what users get. Build a release (or a release-like "e2e" variant) once, cache it, and test that.

> [!WARNING]
> A shared staging backend makes E2E failures ambiguous: was it the app, the backend deploy, or another team's test data? Either own the data (per-run accounts through a test API, cleaned up afterwards) or run E2E against a mock server for app-only checks, and keep a few flows against real staging as contract smoke tests.

> [!TRAP]
> "Retries make the suite green, so it is fine." Automatic retries hide real race conditions that users also hit. Allow at most one retry, record every retry as a flake, and treat a rising flake rate as a bug with an owner.

> [!SENIOR]
> The senior view is economic. E2E tests are the most expensive tests to write, run and maintain, and the only ones that prove the shipped binary works. Keep a **small** set of journeys that would cost real money if broken (sign-up, login, checkout, the core loop of the product), run them on every merge, and push everything else down to component and unit tests. A 400-flow E2E suite that nobody trusts is worse than 25 flows that block releases when they fail.

## Interview questions

### Q1. What is an end-to-end test in React Native, and what does it catch that Jest tests cannot?

An E2E test installs a real build on a simulator, emulator or device and drives it through the UI like a user, then checks what is on screen. Nothing is mocked inside the app: Hermes runs the real bundle, the New Architecture renderer lays out real native views, native modules run, and requests go to a backend or a controlled stand-in.

It catches the classes of bugs that Jest cannot see: native crashes and missing native configuration (a permission string missing from `Info.plist`, a ProGuard rule stripping a class in release), layout issues that hide a button behind the keyboard, navigation and deep link wiring, Hermes-specific behaviour, release-only issues such as a missing environment variable in the bundle, and integration between JavaScript and native modules. It is also the only automated proof that the binary you are about to ship can complete its core journeys.

### Q2. Explain gray-box versus black-box testing with Detox and Maestro as examples.

A **black-box** tool knows nothing about the app's internals. Maestro installs any build, reads the screen's accessibility hierarchy through the platform automation layer, and taps and types at the system level. It decides when to act by **polling**: keep looking for the element until it appears or a timeout passes.

A **gray-box** tool has a component inside the app. Detox's test build contains a native client (Espresso-based on Android, DetoxSync on iOS) that tracks pending work: network requests, timers, animations, main thread queues and the React Native JavaScript thread. Before each action it waits until the app is **idle**, then acts.

Trade-offs: gray-box gives precise, fast synchronisation and deeper control (reload the JS bundle, blacklist URLs, change launch arguments), at the cost of a special build, tighter coupling to React Native versions, and failures when the app never becomes idle. Black-box needs no app changes, works across frameworks and system UI, and tests exactly what ships, at the cost of less insight into "is the app done yet" and slower failures when something is missing.

### Q3. How does Detox synchronisation work, and how can it go wrong?

Every Detox action and expectation is sent to the client inside the app, which waits for idle before executing. "Idle" means no tracked activity: no in-flight network requests, no pending main queue or dispatch work, no `setTimeout` due within 1.5 seconds, no running animations, nothing pending on the React Native JavaScript side, and no UI updates queued from React. When everything is quiet, it performs the action and reports back.

It goes wrong in two ways. First, the app **never** becomes idle: an infinite animation, back-to-back polling requests, a long poll, a third-party SDK sending analytics in a loop. Detox waits until the timeout and reports which resources were busy. Fixes, in order of preference: make the app quiet under test (launch argument that disables loops and analytics), blacklist URLs with `device.setURLBlacklist`, and only then `disableSynchronization()` around the specific step, using `waitFor(...).withTimeout(...)` while it is off.

Second, the app is idle but **not done**: the work that matters is not tracked, for example a `setInterval` or a timer longer than 1.5 seconds, a message expected over a websocket (Detox does not see React Native's websockets), a queued background task, or native work Detox does not see. Then an explicit `waitFor` on the expected UI is the fix.

### Q4. How does Maestro decide when to act, and why are Maestro flows often less flaky out of the box?

Maestro reads the view hierarchy repeatedly. A command such as `tapOn: { id: "login.submit" }` keeps looking for a matching element until it is found or a timeout passes, then taps it. It also waits for the screen to settle (no ongoing animation) before many steps. Assertions such as `assertVisible` poll the same way, and `extendedWaitUntil` gives a longer explicit timeout for slow operations.

That tolerance absorbs most timing variation: a slow network response just means a longer poll. There is no in-app idling logic that a looping animation can block forever, which is the classic Detox failure.

The limits: Maestro cannot know about work that is not visible, so "wait until the sync finished" must be expressed as something on screen. An element that appears briefly and disappears (a toast) can be missed. And a wrong selector fails only after the timeout, so slow failures are a smell to fix with better selectors.

### Q5. Detox or Maestro: how would you choose for a team?

I would ask what matters most for this team and app:

- **Who writes the tests?** If QA engineers without TypeScript experience will own E2E, Maestro's YAML and Studio are far more approachable. If developers own them alongside features, Detox's TypeScript, shared constants and IDE support fit well.
- **App behaviour**: an app with continuous animations, maps or live tracking fights Detox synchronisation constantly; Maestro is indifferent to it.
- **Scope**: if flows involve system UI (permission dialogs, notifications, the browser for OAuth, another app), Maestro handles them; Detox is mostly limited to the app.
- **Frameworks**: a company with React Native, Flutter and native apps can standardise on Maestro.
- **Speed and control**: Detox can reload the JS bundle between tests and control the app precisely, which makes large suites fast. Maestro's per-flow app relaunches cost more time.
- **Upgrades**: Detox's coupling to React Native internals means checking compatibility at each React Native upgrade; Maestro does not care.
- **Infrastructure**: Maestro Cloud and the EAS `maestro` job give hosted devices quickly; Detox runs on your own CI simulators.

In recent years many React Native teams have moved new E2E work to Maestro for lower maintenance, keeping Detox where they already have a large, healthy suite. Running both is fine during a migration, but not as a permanent state.

### Q6. How do you give every E2E test a known starting state?

Determinism comes from controlling four things:

1. **The app's local state**: a fresh install (`launchApp({ delete: true })` in Detox) or `clearState` (Maestro) wipes storage, keychain-backed sessions aside (Maestro has `clearKeychain` for iOS). Between tests in one Detox file, `device.reloadReactNative()` resets JavaScript state cheaply.
2. **Backend data**: each test creates what it needs through a **test-support API** (a user with a basket, an order in a given status) and uses unique identifiers, so tests can run in parallel. Never depend on a shared, hand-made account.
3. **Configuration**: launch arguments or a build variant select the API base URL, turn on test feature flags, disable animations and analytics, and skip onboarding or rating prompts.
4. **The device**: fixed locale, time zone and simulator model; permissions pre-granted at launch where possible; animations disabled on Android emulators.

The rule I enforce: any test must pass when run alone, in any order, and in parallel with the others.

### Q7. Should E2E tests hit a real backend or a mock?

Both, for different purposes.

**Against a mock server** (a local MSW-style server, WireMock, or recorded responses), E2E tests verify the app: UI flows, navigation, native integration, error handling for responses that are hard to produce on staging (500s, slow responses, edge-case data). They are deterministic and fast, and a backend outage does not block mobile pull requests. The risk is drift: the mock says one thing, the real API another.

**Against a real staging backend**, a smaller set of flows verifies the integration: authentication, payment sandboxes, push registration, and that the contract still holds. They are slower and fail for reasons outside the app, so they should run on merge or nightly, with clear ownership when they fail.

I like the combination: most journeys against a mock with fixtures generated from the API schema, plus five or six "contract smoke" journeys against staging, plus contract tests in the backend pipeline so drift is caught before it reaches the app.

### Q8. What causes E2E flakiness, and how do you systematically reduce it?

Common causes:

- **Timing**: fixed sleeps, missing waits, toasts that disappear, animations in progress.
- **Shared state**: tests depending on order, shared accounts, leftover data on staging.
- **Environment**: slow or overloaded CI simulators, emulators without hardware acceleration, system dialogs (permissions, "app not responding", keyboard tutorial), network variance.
- **App behaviour**: genuine race conditions, which are real bugs.
- **Selectors**: text that changes with experiments or locale; duplicate IDs in lists.

Systematic approach: record a **video, screenshot and logs** for every failure (Detox artifacts, Maestro's debug output), tag each failure as product bug, test bug or infrastructure, and track a **flake rate** per test. Quarantine a test that fails intermittently into a non-blocking job with an owner and a deadline. Fix root causes: unique per-run data, deterministic launch configuration, animations off, stable `testID` selectors, proper waits. Keep automatic retries to one, and count retries as flakes in the dashboard so they stay visible.

### Q9. What is wrong with this Detox test?

```typescript
it('shows the profile', async () => {
  await element(by.text('Profile')).tap();
  await new Promise((r) => setTimeout(r, 3000));
  await expect(element(by.text('Ana Silva'))).toBeVisible();
  await element(by.text('Edit')).tap();
});
```

- **The sleep** adds three seconds to every run and still fails if the profile takes four. Detox already waits for idle; if the data arrives through something Detox does not track, use `waitFor(element(...)).toBeVisible().withTimeout(10000)`.
- **Text selectors** for `Profile` and `Edit` break with copy changes or localisation, and `by.text('Profile')` may match both a tab label and a header. Use `by.id('tabs.profile')` and `by.id('profile.edit')`.
- **Hard-coded user data** (`Ana Silva`) assumes a shared account in a specific state. Create the user in a `beforeAll` through a test API and assert on its name.
- The test **does not start from a known state**: nothing ensures the user is logged in or on the home screen. A `beforeAll` with `launchApp({ newInstance: true, delete: true })` and a login helper fixes that.

### Q10. How do you run E2E tests in CI without them taking an hour?

- **Build once per commit**, a release or e2e variant, cache it, and reuse the binary across all test jobs. Building per job doubles the cost.
- **Parallelise**: several simulators per macOS machine (Detox with `maxWorkers`), sharding flows across machines, or Maestro Cloud and device farms for wide parallelism.
- **Tier the suite**: a 5 to 10 minute smoke set on every pull request (usually Android on Linux, which is cheaper), the full suite on merge to main, and the wide device and OS matrix nightly or before release.
- **Run only what is affected** where the mapping is clear (a change to the checkout feature runs checkout flows), but always run smoke.
- **Fail fast** on infrastructure problems: boot the device before the build finishes, check the device is healthy, use hardware acceleration (KVM on Linux runners).
- **Keep flows short**: one journey per flow, set up through APIs rather than clicking through onboarding every time.

### Q11. How do you handle system dialogs such as permissions and notifications?

The best approach is to avoid them unless they are what you are testing. Detox can pre-grant permissions at launch on the iOS simulator through `launchApp({ permissions: { notifications: 'YES', location: 'inuse' } })`; on Android, granting runtime permissions through `adb shell pm grant` (or install flags) before the test works for most permissions. Maestro's `launchApp` takes a `permissions` map for the same purpose.

When the dialog itself is the subject (the app asks at the right moment, explains why, handles denial), a black-box tool helps: Maestro can tap the system dialog's buttons because it drives the system UI too. Detox has limited reach outside the app. On iOS, XCUITest can do it through the springboard application, which is one reason some teams keep a few native UI tests.

I also test the **denied** path, because "user said no to location" is a common real state that E2E suites often skip.

### Q12. How do you test deep links and push notifications end to end?

**Deep links**: Detox's `device.openURL({ url: 'shop://orders/o-123' })` (or `launchApp({ url })` for a cold start), and Maestro's `openLink: shop://orders/o-123`. I test both a warm start and a cold start, a link that requires login (it should return to the target after login), and an invalid or expired link. Universal links and App Links need the domain association files to be correct; a quick check is opening the HTTPS link through the system on the simulator (`xcrun simctl openurl`) or emulator (`adb shell am start -a android.intent.action.VIEW -d <url>`).

**Push notifications**: Detox can launch the app with a mocked notification payload (`launchApp({ userNotification })`) to test the app's handling of a tapped notification. On the iOS simulator you can deliver a real-looking push with `xcrun simctl push <device> <bundle-id> payload.apns`. Delivery through APNs or FCM itself is best checked with a small number of real-device runs or manual checks, since it depends on certificates, tokens and the provider.

### Q13. How do Maestro Studio and Maestro Cloud fit into a workflow?

**Maestro Studio** is a desktop app (redesigned in April 2026) connected to a running simulator or emulator. It shows the live view hierarchy, lets you click an element to see which selectors match it, and records or builds flow steps with autocomplete. It shortens the "which selector works here" loop dramatically and makes flow authoring accessible to QA engineers and designers.

**Maestro Cloud** runs flows on hosted Android emulators and iOS simulators in parallel and returns recordings and reports. It removes the burden of maintaining macOS CI machines and emulator infrastructure, and it is reachable from the CLI and from Expo's EAS Workflows. The trade-off is cost per run and data leaving your network (test accounts and staging URLs), which matters for regulated apps.

A typical setup: author and debug locally with Studio, run smoke flows in CI on a self-hosted emulator for each pull request, and run the full suite on Cloud on merge and nightly.

### Q14. Where do Appium and platform-native UI tests fit?

**Appium** is the long-standing cross-platform black-box standard, built on WebDriver: tests in many languages, drivers on top of XCUITest and UiAutomator2, broad device farm support (BrowserStack, Sauce Labs, AWS Device Farm). It suits QA organisations with existing WebDriver infrastructure and mixed app portfolios. Compared with Maestro, it needs more code and setup and tends to need explicit waits.

**XCUITest and Espresso** remain useful for the native parts of a React Native app: a native onboarding screen, a share extension, a widget, an app clip, or a brownfield app where React Native is one screen among many native ones. Native engineers on the team can write them, and they run in the platform's own tooling.

In a pure React Native app, I would not split the core journeys across several frameworks: pick one E2E tool for app journeys, and add native tests only for native-only surfaces.

### Q15. How do you test a React Native upgrade or a New Architecture migration with E2E?

E2E is the safety net for upgrades because the risk is in native and runtime behaviour that Jest cannot see.

- Run the **full** E2E suite on both platforms on the upgrade branch, on the oldest and newest supported OS versions, using release builds.
- Add a **broad smoke flow** that visits every top-level screen and opens each native-module-heavy feature (camera, maps, payments, biometrics), so crashes from incompatible libraries surface even where detailed journeys do not exist.
- Compare **visual snapshots** of key screens before and after, because renderer changes can shift layout subtly.
- Watch **performance signals** from the E2E runs: startup time and frame rate from traces, not just pass or fail.
- For Detox specifically, confirm Detox supports the target React Native version before starting; a Detox incompatibility looks like an app bug.

Then ship behind a staged rollout with crash monitoring, because no E2E suite covers every device.

### Q16. Your E2E suite has 300 Detox tests, takes 90 minutes and fails 30% of nights. What do you do as the lead?

First, stop the bleeding and restore trust:

1. **Measure**: per-test duration, pass rate and failure category for the last month. Usually a small number of tests cause most failures.
2. **Quarantine** the flakiest tests into a non-blocking job, each with an owner and a fix-or-delete deadline.
3. **Define the critical set**: with product, pick the 20 to 30 journeys whose failure would block a release. Make that set fast, stable and blocking.

Then reduce cost structurally:

- Move assertions that do not need a device down to component tests (form validation, empty states, error messages). Many E2E suites are bloated with checks that RNTL does in milliseconds.
- Fix state management: per-run test users through an API, release builds, deterministic launch arguments, animations off.
- Parallelise across simulators and shard across machines; build once.
- Re-evaluate the tool for flows fighting synchronisation (maps, live data): Maestro may be a better fit for those.

And govern it: a flake budget, a dashboard visible to the whole team, and a rule that new E2E tests need a justification that the behaviour cannot be tested lower down.

> [!SENIOR]
> The leadership point is that E2E health is a product of incentives. If failures are nobody's job, the suite rots. I make the failing test's owning team responsible, put the flake rate in the weekly engineering review, and protect time for test infrastructure the way we protect time for production incidents.

## Problem solving

### Problem 1: Write a resilient Maestro flow for onboarding with a permission prompt

The app shows three onboarding slides (swipe left to advance, a "Get started" button on the last), then asks for location permission with an in-app explanation screen ("Enable location" button), then shows the system dialog, and finally the map screen (`testID="map.screen"`). Write a flow that covers the "allow" path, and a second that covers the "deny" path, where the app should show "Location is off" with a "Open settings" button.

#### Solution

```yaml
# .maestro/onboarding-allow.yaml
appId: com.example.rides
tags:
  - onboarding
---
- launchApp:
    clearState: true
    permissions:
      location: unset # make sure the system dialog appears
- repeat:
    times: 2
    commands:
      - swipe:
          direction: LEFT
- tapOn: "Get started"
- tapOn:
    id: "permissions.enableLocation"
- tapOn:
    text: "Allow While Using App|While using the app" # iOS or Android dialog wording
    optional: true # some OS versions phrase it differently; the assertion below is what matters
- assertVisible:
    id: "map.screen"
```

```yaml
# .maestro/onboarding-deny.yaml
appId: com.example.rides
tags:
  - onboarding
---
- launchApp:
    clearState: true
    permissions:
      location: deny # start with the permission denied
- repeat:
    times: 2
    commands:
      - swipe:
          direction: LEFT
- tapOn: "Get started"
- tapOn:
    id: "permissions.enableLocation"
- tapOn:
    text: "Don.t allow" # Android still asks; iOS does not. The dot matches the typographic apostrophe
    optional: true
- assertVisible: "Location is off"
- assertVisible:
    id: "permissions.openSettings"
```

Points to mention: matching the system dialog text is inherently brittle across OS versions and languages, so the flow pins the device language in CI, marks the dialog tap optional, and asserts on the app's own outcome. The deny path is set up through launch permissions: on iOS no dialog appears any more, but on Android `deny` only revokes the permission, so the app's request still opens the dialog and the flow has to decline it. Text matching in Maestro accepts regular expressions, which the `|` relies on.

### Problem 2: Diagnose a Detox timeout

A Detox test fails on CI with a timeout on `await element(by.id('feed.firstPost')).tap()`. The report says the app was busy: one network request to `https://realtime.example.com/poll` and a 1000 ms `setTimeout` from a `usePolling` hook that re-arms itself every time it fires. Locally on a fast Mac it sometimes passes. What is happening, and how do you fix it properly?

#### Solution

What is happening: the feed screen holds a long poll open for live updates and keeps a one-second timer going (a "time ago" label refresher or a polling fallback). Detox ignores `setInterval`, but it does track every `setTimeout` of up to 1.5 seconds, so a chain of them is always pending. With the open request, the app is **never idle**. Locally it sometimes passes because of timing: a brief window before the request starts or between two timers. On CI it never quite gets there.

Fixes, best first:

1. **Make the app quiet under test.** Read a launch argument such as `e2eMode=true` at startup and, in that mode, point the realtime client to a local mock that does not hold the connection open, and slow down or disable the cosmetic timer. This keeps synchronisation on for the whole test.
2. **Blacklist the URL** so Detox ignores it: `await device.setURLBlacklist(['.*realtime\\.example\\.com.*'])` before launching the screen. The timer still needs handling.
3. **Fix the timer in the product**: a "time ago" label does not need to tick every second; every 30 or 60 seconds is enough, and it should pause when the screen is not focused (`useIsFocused`) or the app is backgrounded. That also saves battery for users.
4. **Last resort**: `device.disableSynchronization()` just for the steps on this screen, with `waitFor(...).toBeVisible().withTimeout(10000)` before each action, then re-enable.

The broader lesson to say: Detox timeouts are often a signal of real app behaviour (unnecessary background work) rather than a test problem.

### Problem 3: Design the E2E setup for a payments app

You lead mobile for a React Native wallet app (Expo, iOS and Android). Requirements: E2E coverage of sign-up with phone OTP, adding a card through a payment provider's native SDK sheet, sending money to a contact, and receiving a push when money arrives. The security team does not want test data on third-party infrastructure. Propose the tool, environments, data strategy and CI plan.

#### Solution

**Tool**: Maestro. Flows cross system UI (OTP autofill suggestions, the payment provider's native sheet, notification shade) where a black-box tool is strongest, the app has animations and live balance updates that would fight Detox synchronisation, and QA engineers can own flows in YAML. Run it on **self-hosted** emulators and simulators, not Maestro Cloud, because of the data constraint.

**Environments**:

- An **e2e build variant** (EAS build profile) pointing to an isolated test environment of the backend, with the payment provider in **sandbox** mode and test card numbers from the provider's documentation.
- **OTP**: the test environment accepts a fixed code for phone numbers in a reserved test range, or exposes a test-support endpoint that returns the last code for a test number. Never read real SMS.
- **Push**: in the e2e environment, the backend can trigger a "money received" push to a test device token; on the iOS simulator a `.apns` payload can also be delivered with `xcrun simctl push` to test the app's handling independently of delivery.

**Data**: each flow creates its users through a test-support API secured with a CI-only token (`runScript` at the start), uses unique phone numbers from the reserved range, and the backend deletes test users nightly. No shared accounts.

**CI plan**:

- Pull requests: build the e2e APK once, run the sign-up and send-money flows on an Android emulator on a Linux runner (around 10 minutes).
- Merge to main: both platforms, all flows, on a macOS machine for iOS simulators and Linux for Android, with recordings uploaded as artifacts.
- Nightly: the full matrix across the oldest and newest supported OS versions, plus a small set of flows against a physical device lab for push delivery and biometrics.
- Release candidates: the full suite must pass on the exact binaries submitted to the stores.

**Governance**: flows tagged by journey and owner, failure triage within one working day, a flake budget, and component tests for every validation rule so E2E stays focused on journeys.

## Recap

- E2E tests run a **real build** on a simulator, emulator or device; they are the only tests that exercise Hermes, native modules, the renderer and release configuration together.
- **Detox** is gray-box: an in-app client waits until network, timers, animations and the JS thread are idle before each step. Fast and precise, but needs a test build, tracks React Native versions, and times out when the app is never idle.
- **Maestro** is black-box: YAML flows, polling the accessibility hierarchy, no app changes, works with system UI and any framework. Maestro Studio helps author flows; Maestro Cloud and EAS's `maestro` job run them at scale.
- Use **`testID`** for selectors with a naming convention, and keep text for what you mean to assert.
- Every test sets up its **own state**: fresh install or `clearState`, per-run users through a test API, launch arguments for config, animations off.
- Mock the backend for app-focused journeys; keep a few **contract smoke** flows against real staging.
- Fix flakiness at the root; no fixed sleeps; at most one retry, and count retries as flakes.
- In CI: build once, release build, tier the suite (smoke per pull request, full on merge, matrix nightly), parallelise and record artifacts.
- Keep E2E **small and critical**; push assertions down to component and unit tests wherever a device is not needed.
