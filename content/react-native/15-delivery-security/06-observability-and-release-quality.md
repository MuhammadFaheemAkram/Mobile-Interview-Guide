---
title: Observability & Release Quality
summary: How JavaScript and native failures surface in a React Native app, error boundaries and global handlers, Sentry and Firebase Crashlytics compared, source maps with Hermes and debug IDs, native symbols, OTA-aware releases, performance monitoring with app start, TTID, TTFD and frozen frames, logging, analytics, feature flags, staged rollouts, release health SLOs and incident response.
level: senior
tags: [react-native, observability, crash-reporting, sentry, crashlytics, source-maps, hermes, error-boundaries, performance-monitoring, analytics, feature-flags, release-health, staged-rollout, incident-response]
checked: 2026-12-23
---

## Overview

Observability is your ability to answer "what is happening to real users right now, and why" without shipping a new build to find out. For a mobile app that means four streams of data: **crashes and errors**, **performance** (startup, screen loads, frames, network), **logs and breadcrumbs** that explain what led to a problem, and **product analytics** that show whether a feature works for the business. Release quality is what you do with that data: staged rollouts, health gates, feature flags, kill switches and a calm incident process.

React Native makes this harder in three specific ways:

1. **Two worlds can fail.** A JavaScript exception, a native crash in Swift or Kotlin, a C++ crash in a library and an out-of-memory kill all look like "the app closed" to the user, but they are captured and symbolicated differently.
2. **The code users run is Hermes bytecode.** Without the right source maps, a JS stack trace is a list of meaningless offsets.
3. **The JavaScript can change without a store release.** With OTA updates, one binary version runs several bundles, so "version 4.2.0 is crashing" is not precise enough.

Interviewers ask about this to see whether you have run an app at scale: whether you know why a stack trace was unreadable, what a crash-free rate target looks like, how you would halt a bad release, and why analytics and telemetry should be kept apart.

The tooling for local debugging (React Native DevTools, profilers, Perfetto) is covered in the Debugging and Profiling Tools topic. OTA channels and rollbacks are covered in the OTA Updates and Release Strategy topic, and CI pipelines in the CI/CD with EAS, fastlane and GitHub Actions topic.

> [!NOTE]
> **Coming from Flutter or iOS:** in Flutter you hook `FlutterError.onError` and `PlatformDispatcher.instance.onError`, and you keep `--split-debug-info` symbols to de-obfuscate Dart stacks. In React Native the equivalents are the global JS error handler (`ErrorUtils`), error boundaries for render errors, and Hermes source maps for de-minifying JS stacks. The native layer is the same as your iOS work: dSYMs, MetricKit-style diagnostics, Xcode Organizer, and on Android R8 mapping files and Play Console vitals.

## How it works under the hood

### The kinds of failure

| Failure | Where it starts | What the user sees | How it is captured |
| --- | --- | --- | --- |
| Uncaught JS exception | Your JS or a library's JS | App closes in release builds (a red screen in development) | Global JS error handler, then reported as fatal |
| Render error in a component | A component throws while rendering | Blank or broken screen, or an app close if no boundary catches it | Error boundary; without one, the native exceptions manager, past the `ErrorUtils` handler |
| Unhandled promise rejection | An `async` function without `catch` | Usually nothing, the work silently fails | Rejection tracking in the SDK, reported as non-fatal |
| Handled error | A `catch` block | An error message, if you show one | `captureException` or `recordError`, non-fatal |
| Native crash | Swift, Objective-C, Kotlin, Java, C++ | App closes | Native signal and exception handlers in the SDK |
| ANR (Android) or app hang (iOS) | Main thread blocked | Frozen UI, then an "app not responding" dialog or a watchdog kill | ANR detection, app hang tracking, Play vitals, Xcode Organizer |
| Out-of-memory kill | Memory pressure | App closes, usually in the background or on heavy screens | Inferred by SDKs or platform reports; no stack trace |

### What happens when JavaScript throws in a release build

React Native installs a global handler through `ErrorUtils`, a small global object with `setGlobalHandler` and `getGlobalHandler`. When an exception escapes all JS frames, the handler receives it with an `isFatal` flag. One kind never arrives there: since React 19 (React Native 0.78), a render or effect error that no boundary catches goes straight to the native exceptions manager. Sentry reports these errors since SDK 8.37.0; older versions lost them.

In development, the default handler shows LogBox or the red screen. In release builds, a fatal JS exception is passed to the native exceptions manager, which terminates the app: on iOS it becomes a native fatal error, on Android a `JavascriptException`. Crash SDKs wrap the global handler: they record the JS error with its stack, flush it to disk, then call the previous handler so the app still terminates as React Native expects. That chaining is why some setups report a JS crash twice (once as the JS error, once as the native crash it turns into), and why SDKs offer options to control it.

```mermaid
sequenceDiagram
  participant Code as App JS
  participant Handler as Global JS handler
  participant SDK as Crash SDK
  participant Native as Native exceptions manager
  participant Disk as Local event store
  Code->>Handler: uncaught exception, isFatal true
  Handler->>SDK: SDK wrapper receives it first
  SDK->>Disk: write event with JS stack and breadcrumbs
  SDK->>Native: call the previous handler
  Native-->>Native: terminate the app in release
  Note over Disk: next launch sends the stored event
```

### Error boundaries for render errors

An error boundary is a component that catches errors thrown while rendering its children, in lifecycle methods and in constructors below it, and renders a fallback instead. It does not catch errors in event handlers, in asynchronous code, or in the boundary itself. React still requires a class component for this (`componentDidCatch` and `getDerivedStateFromError`), so you usually use a ready-made one: `Sentry.ErrorBoundary`, `react-error-boundary`, or a small class of your own. Error boundaries themselves are covered in the Component Patterns and Error Boundaries topic.

For observability, the useful pattern is **boundaries at screen or feature level**: one broken widget shows a "something went wrong, retry" panel and a report is sent, while the rest of the app keeps working. A single boundary at the root turns every render bug into a full-screen error page.

### Source maps: from bytecode offsets to your TypeScript

In a release build, Metro bundles your code, then Hermes compiles it to bytecode. An error thrown there has a stack like `index.android.bundle:1:428391`. To turn that into `CheckoutScreen.tsx:84`, the crash service needs a **source map** that matches that exact bundle.

With Hermes there are two maps: Metro's map (bundle to source) and Hermes's map (bytecode to bundle). They must be **composed** into one. React Native ships `compose-source-maps.js` for this, and the React Native and Expo build steps do it when configured.

Matching the map to the bundle used to rely on release names and file names, which broke easily. Sentry now uses **debug IDs**: its Metro plugin (`withSentryConfig` for bare projects, `getSentryExpoConfig` for Expo) injects a unique ID into the bundle and its source map at build time. The event carries the ID, so the server finds the right map regardless of release names.

Rules that save hours:

- Upload maps from **the same build** that produced the shipped bundle. A rebuild can produce different offsets.
- Upload maps for **every OTA update** too. An update ships a new bundle with new offsets. With Expo, Sentry's `@sentry/expo-upload-sourcemaps` command uploads the maps from the `eas update` output directory (`dist`).
- Never ship source maps inside the app; upload them privately.
- Check one real symbolicated event per release in your release checklist.

### Native symbols

Native crashes need native symbols:

- **iOS:** dSYM files from the archive. Sentry's Xcode build phase and Crashlytics's run script upload them. With precompiled React Native core binaries (the default since React Native 0.84), make sure the dSYMs for those frameworks are available too, or React Native frames stay unsymbolicated.
- **Android:** the R8 or ProGuard `mapping.txt` for Kotlin and Java, and native symbol files for C++ (NDK) code, including React Native's own C++ and libraries such as Hermes, Reanimated or MMKV. The Sentry Gradle plugin and the Crashlytics Gradle plugin upload these.

### Sentry and Crashlytics compared

| | Sentry (`@sentry/react-native`) | Firebase Crashlytics (`@react-native-firebase/crashlytics`) |
| --- | --- | --- |
| JS errors | Full JS stack traces, symbolicated with uploaded source maps and debug IDs | JS stack traces recorded, but no JavaScript source map upload, so release stacks stay unsymbolicated |
| Native crashes | Yes, iOS and Android including NDK | Yes, iOS and Android, NDK with extra setup |
| Unhandled promise rejections | Captured | Recorded as non-fatal in release builds |
| Performance | Tracing, app start, slow and frozen frames, TTID and TTFD, network spans, profiling | Separate product (Firebase Performance Monitoring) |
| Session replay | Yes, with masking | No |
| Logs | `Sentry.logger` with levels and attributes | `log()` breadcrumbs attached to crashes |
| Release health | Crash-free sessions and users per release | Crash-free users, velocity alerts |
| Expo | Config plugin `@sentry/react-native/expo` plus the Metro helper | Config plugin, with some native setup steps still manual |
| Cost | Paid beyond the free tier, volume-based | Free |

Many teams use Crashlytics because it is free and already in the Firebase stack, then discover unreadable JS stacks. A common setup at scale is Sentry for JS and native errors plus performance, and Firebase only for analytics or remote config. If the budget requires Crashlytics, you can still symbolicate offline with the composed source map, but nobody does that for every event.

### Context: breadcrumbs, tags, users and scrubbing

A stack trace says where; context says why. Useful context:

- **Breadcrumbs:** navigation events, taps, network requests (method, URL template, status, duration), app state changes and your own log lines, recorded in a ring buffer and attached to the next event.
- **Tags** for filtering: app version, build number, OTA update ID, channel, runtime version, feature flag variants, environment, device class.
- **User:** a pseudonymous ID, not an email.
- **Contexts:** device, OS, memory, locale, network type (most are automatic).

Scrub before anything leaves the device: disable default PII, remove auth headers and request bodies from network breadcrumbs, mask text and images in session replay, and run a `beforeSend` and `beforeBreadcrumb` filter that drops anything that looks like a token or a card number. Security implications are covered in the React Native Security topic.

### Performance monitoring from real users

Lab profiling finds problems you know about. Real user monitoring finds the ones you don't. The metrics that matter in React Native:

| Metric | Meaning | Why it matters |
| --- | --- | --- |
| Cold and warm app start | From process start to the first frame or first screen | Includes native init, Hermes bytecode loading and the first render; regresses with every added dependency |
| Time to initial display (TTID) per screen | Navigation start to the first frame of the new screen | Shows heavy screens and slow navigation |
| Time to full display (TTFD) per screen | Navigation start to the moment the screen shows real content | Includes data fetching; what users actually wait for |
| Slow and frozen frames | Frames over the refresh budget (about 16.7 ms at 60 Hz), and frames over 700 ms | Jank and freezes, per screen |
| Network spans | Duration, status and size per endpoint template | Slow APIs and payloads |
| ANR and app hang rate | Main thread blocked long enough for the OS to notice | Store ranking and user trust |

With Sentry, `reactNavigationIntegration` creates a transaction per screen change and can measure TTID automatically; `Sentry.TimeToFullDisplay` with a `record` prop (or `Sentry.reportFullyDisplayed()`) marks TTFD when data has loaded. Since SDK 8.13, `Sentry.NavigationContainer` is a drop-in replacement for React Navigation's container that registers itself.

Store dashboards matter too, because they cover every user and affect ranking. On Google Play, **Android vitals** flag apps whose user-perceived crash rate is above 1.09 percent or user-perceived ANR rate above 0.47 percent across devices, and above 8 percent on a single device model. On iOS, **Xcode Organizer** and MetricKit show crashes, hangs, launch time, memory and battery from users who share diagnostics.

### Logging

Logs answer "what was the app doing". Rules:

- Use levels (debug, info, warn, error) and send only warn and above from production, or sample.
- Prefer structured logs with attributes (`orderId`, `screen`, `attempt`) over formatted strings, so they can be searched.
- Route all logging through one wrapper: in development it prints, in production it becomes breadcrumbs or remote logs, and `console.*` is stripped from release bundles.
- Never log tokens, personal data or full payloads.

Sentry offers `Sentry.logger.info(...)` and friends when `enableLogs` is on; Crashlytics offers `log()` lines attached to the next report.

### Analytics versus telemetry

**Product analytics** (Amplitude, Mixpanel, PostHog, Firebase Analytics, Segment as a router) answer business questions: funnels, retention, feature adoption, experiment results. **Telemetry** (crash reporting, performance, logs) answers engineering questions: is it broken, is it slow.

Keep them separate. They have different consumers, different retention and sampling, different privacy rules (analytics may require consent and, on iOS, App Tracking Transparency if you track across apps), and different failure modes. Mixing them leads to dashboards nobody trusts and engineers debugging with funnel charts.

Good analytics engineering in React Native:

- A **typed event catalogue**: events and their properties defined once in TypeScript, so `track('checkout_completed', { orderId, totalMinor })` is checked at compile time.
- **Consent** handled before any SDK initialises.
- **Screen tracking** from the navigation container, not in every screen.
- **Batching and offline queueing**, which most SDKs do; avoid sending on every tap over a slow network.

### Feature flags, remote config and kill switches

A feature flag decides at runtime whether code runs. It separates **deploying** code from **releasing** it, which is especially valuable on mobile, where a store release takes days and some users never update.

Kinds of flag:

| Kind | Example | Lifetime |
| --- | --- | --- |
| Release flag | New checkout, rolled out to 5, 25, 100 percent | Weeks; delete after full rollout |
| Experiment | A/B test of onboarding copy | Until the result is significant |
| Ops flag or kill switch | Disable live chat if the provider has an outage | Permanent, rarely changed |
| Permission or entitlement | Premium features | Permanent; usually server-driven |

Design rules: flags have **safe defaults** compiled into the app, the last known values are **cached** for offline and cold starts, assignment uses **stable bucketing** (a hash of user ID and flag key) so a user does not flip between variants, evaluation is **fast and synchronous** after the first load, and flags carry an owner and an expiry so they get deleted. Providers include LaunchDarkly, Statsig, Optimizely, GrowthBook, PostHog and Firebase Remote Config.

### Three ways to change what users run

React Native gives you three levers, and a senior engineer knows which to pull:

| Lever | Speed | What it can change | Risk |
| --- | --- | --- | --- |
| Feature flag | Seconds to minutes | Behaviour that already exists in the shipped code | Low, if defaults are safe |
| OTA update | Minutes to hours, as users relaunch | JavaScript and assets compatible with the native runtime | Medium: can itself crash on launch; needs code signing and rollback |
| Store release | Days, plus phased rollout | Anything, including native code | Slowest; old versions linger |

A crash in new JavaScript behind a flag: turn the flag off. A JS crash with no flag: roll back or publish an OTA fix. A native crash, or a crash on launch before the update mechanism runs: only a store release fixes it, so halt the rollout and ship a hotfix.

### Staged rollouts and release health

Both stores support gradual release:

- **Google Play staged rollout:** you choose the percentage and can increase or **halt** it at any time.
- **App Store phased release:** seven days, at 1, 2, 5, 10, 20, 50 and 100 percent of users with automatic updates on, and you can pause it. Users can still download the new version manually.
- **EAS Update** and similar OTA services can roll an update out to a percentage of users and roll it back.

**Release health** compares each release (and each OTA update) against the previous one: crash-free sessions, crash-free users, ANR rate, startup time, key funnel conversion. Typical targets for a mature consumer app are 99.9 percent crash-free sessions and 99.5 percent or more crash-free users, but the important part is the **comparison**: a release that drops from 99.92 to 99.80 is a problem even though both numbers look high.

An automated **health gate** reads these metrics at each rollout stage and halts the rollout when a threshold is crossed, so nobody has to watch dashboards at night.

### When a release goes bad

A short, rehearsed playbook beats heroics:

1. **Detect:** alerts on new issues, crash-free regression and error spikes per release and per OTA update.
2. **Stop the spread:** halt the staged rollout, pause the OTA rollout or roll back the update, or turn off the flag.
3. **Mitigate:** kill switch for the broken feature, server-side workaround, or OTA fix for JS problems.
4. **Fix and verify:** hotfix release with the same health gates, check the issue no longer appears.
5. **Learn:** a blameless review with a timeline and actions (a missing test, a missing flag, a gate threshold).

A **minimum supported version** check (a remote value the app reads on launch) lets you force or nudge users off a build that is dangerous or incompatible with the backend.

## Code examples

### Sentry setup with OTA-aware tags and scrubbing

```typescript
// observability/sentry.ts
import * as Sentry from '@sentry/react-native';
import * as Updates from 'expo-updates';

const SENSITIVE = /authorization|cookie|token|password|card/i;

export const navigationIntegration = Sentry.reactNavigationIntegration({
  enableTimeToInitialDisplay: true,
});

export function initSentry(): void {
  Sentry.init({
    dsn: process.env.EXPO_PUBLIC_SENTRY_DSN,           // a DSN is a public identifier, not a secret
    environment: __DEV__ ? 'development' : 'production',
    sendDefaultPii: false,
    tracesSampleRate: 0.1,                              // trace 10 percent of sessions in production
    profilesSampleRate: 0.1,                            // relative to traced sessions
    replaysSessionSampleRate: 0,
    replaysOnErrorSampleRate: 0.5,
    enableLogs: true,
    integrations: [
      navigationIntegration,
      Sentry.mobileReplayIntegration({ maskAllText: true, maskAllImages: true }),
    ],
    beforeSend(event) {
      // Drop sensitive headers from request data attached to the event.
      const headers = event.request?.headers;
      if (headers) {
        for (const key of Object.keys(headers)) {
          if (SENSITIVE.test(key)) delete headers[key];
        }
      }
      return event;
    },
    beforeBreadcrumb(breadcrumb) {
      // Network breadcrumbs keep method, status and a URL without query strings.
      if (breadcrumb.category === 'xhr' || breadcrumb.category === 'fetch') {
        const url = String(breadcrumb.data?.url ?? '');
        breadcrumb.data = { ...breadcrumb.data, url: url.split('?')[0] };
      }
      return breadcrumb;
    },
  });

  // One binary runs many bundles: tag every event with the JS update it came from.
  Sentry.setTags({
    // The embedded bundle has an update ID too, so check isEmbeddedLaunch, not a missing ID.
    'update.id': Updates.isEmbeddedLaunch ? 'embedded' : (Updates.updateId ?? 'none'),
    'update.channel': Updates.channel ?? 'none',
    'update.runtime': Updates.runtimeVersion ?? 'unknown',
  });
}
```

```tsx
// App.tsx
import * as Sentry from '@sentry/react-native';
import { initSentry } from './observability/sentry';
import { RootNavigator } from './navigation/RootNavigator';

// Before the first render. The imports above have already run: to catch errors in them too,
// move this call into its own module and import that first in the entry file.
initSentry();

function App() {
  return (
    // Registers itself with the navigation integration (SDK 8.13 and later).
    <Sentry.NavigationContainer>
      <RootNavigator />
    </Sentry.NavigationContainer>
  );
}

// Wrapping enables touch breadcrumbs and automatic tracing for the root.
export default Sentry.wrap(App);
```

### Metro configuration for debug IDs

```javascript
// metro.config.js (Expo project)
const { getSentryExpoConfig } = require('@sentry/react-native/metro');

// Adds debug IDs to bundles and source maps so events match the right map.
const config = getSentryExpoConfig(__dirname);

module.exports = config;
```

```bash
# After publishing an OTA update with EAS, upload that update's source maps.
eas update --channel production --environment production --message "Fix basket total rounding"
SENTRY_AUTH_TOKEN="$SENTRY_AUTH_TOKEN" npx @sentry/expo-upload-sourcemaps dist
```

### Screen-level error boundaries

```tsx
// observability/ScreenBoundary.tsx
import * as Sentry from '@sentry/react-native';
import type { ReactNode } from 'react';
import { Pressable, Text, View } from 'react-native';

export function ScreenBoundary({ screen, children }: { screen: string; children: ReactNode }) {
  return (
    <Sentry.ErrorBoundary
      // Tag the report so dashboards can group render errors by screen.
      beforeCapture={(scope) => scope.setTag('screen', screen)}
      fallback={({ resetError }) => (
        <View style={{ flex: 1, alignItems: 'center', justifyContent: 'center', gap: 12 }}>
          <Text role="heading">Something went wrong</Text>
          <Pressable role="button" onPress={resetError}>
            <Text>Try again</Text>
          </Pressable>
        </View>
      )}
    >
      {children}
    </Sentry.ErrorBoundary>
  );
}
```

### Measuring time to full display

```tsx
// features/orders/OrderDetailsScreen.tsx
import * as Sentry from '@sentry/react-native';
import { useQuery } from '@tanstack/react-query';
import { Text, View } from 'react-native';
import { fetchOrder } from '../../api/orders';

export function OrderDetailsScreen({ orderId }: { orderId: string }) {
  const { data, isSuccess } = useQuery({
    queryKey: ['order', orderId],
    queryFn: ({ signal }) => fetchOrder(orderId, signal),
  });

  return (
    <View>
      {/* Records TTFD when real content is on screen, not when the spinner is. */}
      <Sentry.TimeToFullDisplay record={isSuccess} />
      {data ? <Text>{data.title}</Text> : <Text>Loading order</Text>}
    </View>
  );
}
```

### Crashlytics with the modular API

```typescript
// observability/crashlytics.ts
import {
  getCrashlytics,
  log,
  recordError,
  setAttributes,
  setUserId,
} from '@react-native-firebase/crashlytics';

const crashlytics = getCrashlytics();

export async function identify(pseudonymousId: string, appVariant: string): Promise<void> {
  await setUserId(crashlytics, pseudonymousId);
  await setAttributes(crashlytics, { variant: appVariant });
}

export function breadcrumb(message: string): void {
  log(crashlytics, message);                       // attached to the next report
}

export function reportHandled(error: unknown, area: string): void {
  // recordError needs an Error instance; wrap anything else.
  const err = error instanceof Error ? error : new Error(String(error));
  recordError(crashlytics, err, area);             // non-fatal, sent with the next report or on restart
}
```

```json
{
  "react-native": {
    "crashlytics_debug_enabled": false,
    "crashlytics_is_error_generation_on_js_crash_enabled": true,
    "crashlytics_javascript_exception_handler_chaining_enabled": false
  }
}
```

Turning off handler chaining after integration testing avoids a second native crash report without a JS stack for every JS crash.

### A typed analytics layer

```typescript
// analytics/events.ts
type EventMap = {
  screen_viewed: { screen: string };
  basket_item_added: { productId: string; quantity: number };
  checkout_started: { itemCount: number; totalMinor: number; currency: string };
  checkout_completed: { orderId: string; totalMinor: number; currency: string };
};

export interface AnalyticsSink {
  track(name: string, properties: Record<string, unknown>): void;
}

let sinks: AnalyticsSink[] = [];
let consented = false;

export function configureAnalytics(next: AnalyticsSink[], hasConsent: boolean): void {
  sinks = next;
  consented = hasConsent;
}

// Only known events with the right properties compile.
export function track<E extends keyof EventMap>(name: E, properties: EventMap[E]): void {
  if (!consented) return;
  for (const sink of sinks) sink.track(name, properties);
}

// track('checkout_completed', { orderId: 'A1', totalMinor: 4599, currency: 'GBP' });
// track('checkout_completed', { orderId: 'A1' }); // compile error: missing properties
```

### Feature flags with safe defaults and stable bucketing

```typescript
// flags/flags.ts
// A tiny synchronous key-value interface, backed by MMKV or similar fast storage in the app.
export interface FlagCache {
  getString(key: string): string | undefined;
  set(key: string, value: string): void;
}

export type Flags = {
  newCheckout: boolean;
  liveChatEnabled: boolean;     // kill switch: on by default, can be turned off remotely
  searchRankingVariant: 'control' | 'semantic';
};

// Compiled-in defaults: the app must be correct with these alone.
const DEFAULTS: Flags = {
  newCheckout: false,
  liveChatEnabled: true,
  searchRankingVariant: 'control',
};

const CACHE_KEY = 'flags.v1';

export function loadCachedFlags(storage: FlagCache): Flags {
  const raw = storage.getString(CACHE_KEY);
  if (!raw) return DEFAULTS;
  try {
    return { ...DEFAULTS, ...(JSON.parse(raw) as Partial<Flags>) };
  } catch {
    return DEFAULTS;
  }
}

export async function refreshFlags(
  storage: FlagCache,
  userId: string,
  signal: AbortSignal,
): Promise<Flags> {
  try {
    const response = await fetch(`https://config.example.com/flags?user=${encodeURIComponent(userId)}`, { signal });
    if (!response.ok) return loadCachedFlags(storage);
    const remote = (await response.json()) as Partial<Flags>;
    if (signal.aborted) return loadCachedFlags(storage);  // a cancelled refresh must not write the cache
    const merged = { ...DEFAULTS, ...remote };
    storage.set(CACHE_KEY, JSON.stringify(merged));
    return merged;
  } catch {
    return loadCachedFlags(storage);                 // offline, timeout, bad JSON: keep last known values
  }
}

// Stable bucketing for percentage rollouts evaluated on the client:
// the same user and flag always land in the same bucket from 0 to 99.
export function bucket(userId: string, flagKey: string): number {
  let hash = 0x811c9dc5;                             // FNV-1a 32-bit offset basis
  for (const char of `${flagKey}:${userId}`) {
    hash ^= char.charCodeAt(0);
    hash = Math.imul(hash, 0x01000193);              // FNV prime
  }
  return (hash >>> 0) % 100;
}
```

The flags are typically exposed to components through a context or a small store, read synchronously after the first load, and refreshed on foreground.

### A release health gate

```typescript
// scripts/rollout-gate.ts: run by CI on a schedule during a staged rollout.
type Health = { crashFreeSessions: number; anrRate: number; sessions: number };

interface HealthSource {
  forRelease(release: string): Promise<Health>;
}
interface RolloutControl {
  halt(reason: string): Promise<void>;
  advance(toPercent: number): Promise<void>;
}

const STAGES = [1, 5, 20, 50, 100];
const MIN_SESSIONS = 5_000;          // do not judge on too little data

export async function evaluate(
  candidate: string,
  baseline: string,
  currentPercent: number,
  health: HealthSource,
  rollout: RolloutControl,
): Promise<void> {
  const [now, before] = await Promise.all([health.forRelease(candidate), health.forRelease(baseline)]);
  if (now.sessions < MIN_SESSIONS) return;            // wait for more data

  // Compare against the previous release, not only against a fixed number.
  if (now.crashFreeSessions < before.crashFreeSessions - 0.05 || now.crashFreeSessions < 99.7) {
    await rollout.halt(`crash-free ${now.crashFreeSessions}% vs ${before.crashFreeSessions}%`);
    return;
  }
  if (now.anrRate > Math.max(0.47, before.anrRate * 1.2)) {
    await rollout.halt(`ANR rate ${now.anrRate}%`);
    return;
  }
  const next = STAGES.find((stage) => stage > currentPercent);
  if (next) await rollout.advance(next);
}
```

`HealthSource` wraps your crash service's API and `RolloutControl` wraps the Play Developer API or the OTA service. Apple's phased release has fixed daily steps, so there the gate can only pause, resume or release to everyone. Keeping them behind interfaces makes the gate testable with fakes.

## Pitfalls and interview traps

> [!TRAP]
> "Our JS stack traces are unreadable, so the crash tool is broken." Almost always the source map is missing, from a different build, or not composed with the Hermes map. Use debug IDs, upload maps from the build that shipped, and upload maps for every OTA update.

> [!TRAP]
> "Crashlytics covers JavaScript crashes." It records them with JS stacks, but it has no JavaScript source map upload, so release stacks remain unsymbolicated. Teams that rely on JS errors often use Sentry for that reason.

> [!TRAP]
> "One error boundary at the root is enough." It catches render errors, but it turns every widget bug into a full-screen failure, and it does not catch event handler or async errors at all. Place boundaries per screen or feature, and report async errors explicitly.

> [!TRAP]
> "Version 3.4.0 has a crash spike, so 3.4.0 is bad." With OTA updates, 3.4.0 may run three different bundles. Tag events with the update ID, channel and runtime version, and compare per update.

> [!TRAP]
> "We have 99.5 percent crash-free users, so we are fine." Absolute numbers hide regressions and hide who is affected. Compare against the previous release, and look at crash-free sessions, ANR rate and specific devices too. Android vitals also judge per device model.

> [!WARNING]
> Session replay and network breadcrumbs can capture tokens, personal data and payment details. Mask by default, scrub headers and bodies, and review what reaches the dashboard.

> [!WARNING]
> A crash on launch can stop the OTA update mechanism from ever fetching a fix. Keep update checks early, use a crash-on-launch rollback strategy, and know that a store release is the only fix for native or early-startup crashes.

> [!TRAP]
> "Feature flags are free." Every flag doubles a code path. Without owners, expiry dates and cleanup, flags become dead code and untested combinations.

> [!SENIOR]
> A senior answer ties observability to decisions: which metric gates each rollout stage, who is paged, which lever (flag, OTA, store release) fixes which kind of failure, and how the team learns from incidents. It also covers cost (sampling), privacy (scrubbing, consent) and ownership (each team owns its screens' dashboards and alerts).

## Interview questions

### Q1. Walk through what happens between a JavaScript exception in production and a readable stack trace on your dashboard.

The exception, for example from a press handler or a timer, escapes our code and reaches React Native's global handler, set through `ErrorUtils`. The crash SDK has wrapped that handler, so it receives the error first, with the `isFatal` flag. It builds an event with the JS stack, breadcrumbs, tags and device context, writes it to disk, then calls the previous handler, which in a release build terminates the app through the native exceptions manager.

On the next launch the SDK sends the stored event. At that point the stack is a list of positions in the Hermes bytecode bundle. The server looks up the source map using the debug ID embedded in the bundle at build time; that map was composed from Metro's map and the Hermes map and uploaded by the build or the OTA publish step. With it, the frames become TypeScript file names, lines and function names, and the issue is grouped with similar events.

If any link is missing (map not uploaded, uploaded from another build, not composed for Hermes) the stack stays unreadable, which is the most common observability failure in React Native.

### Q2. How do JavaScript errors and native crashes differ in capture and symbolication?

JavaScript errors are caught by the global JS handler, by error boundaries, or explicitly with `captureException`. Their stacks reference the bundle, so they need source maps, composed for Hermes, matched by debug ID.

Native crashes (a Swift force unwrap, a Kotlin exception, a segmentation fault in C++) are caught by the SDK's native signal and exception handlers, written to disk at crash time and sent on the next launch. Their stacks reference machine code, so they need dSYMs on iOS, R8 mapping files for Kotlin and Java, and native symbol files for C++ on Android, including React Native's own and library C++ code.

The practical difference: JS maps change with every bundle, including every OTA update, while native symbols change only with store builds. A complete setup uploads both automatically in CI and verifies one symbolicated event per release.

### Q3. Sentry or Firebase Crashlytics for a React Native app?

It depends on what we need from JavaScript. Crashlytics is free, solid for native crashes, records JS errors with stacks and non-fatal promise rejections, and fits if we already use Firebase. But it has no JavaScript source map upload, so release JS stacks stay unsymbolicated, and performance monitoring is a separate product.

Sentry symbolicates JS through source maps and debug IDs, handles native crashes too, and adds tracing with app start, TTID and TTFD, slow and frozen frames, profiling, session replay and logs, with release health per version. It costs money at volume, so sampling matters.

For an app where most product code is JavaScript, which is most React Native apps, I would choose Sentry for errors and performance. If budget forces Crashlytics, I would at least archive composed source maps per build so we can symbolicate important issues offline.

### Q4. What is a debug ID and why did it replace release-based source map matching?

A debug ID is a unique identifier injected into the bundle and its source map at build time, by Sentry's Metro plugin in React Native. Every event from that bundle carries the ID, and the server looks up the map with the same ID.

The old approach matched by release name, distribution and file name. It broke often: a release name changed between build and upload, two builds used the same name, or an OTA update reused a binary's release name with a different bundle. Debug IDs tie the map to the actual bytes that shipped, so matching works regardless of naming, and OTA update maps can be uploaded without a release at all, which matters because one update can serve several binary versions.

### Q5. What does this error boundary catch, and what does it miss?

```tsx
<Sentry.ErrorBoundary fallback={<CrashScreen />}>
  <App />
</Sentry.ErrorBoundary>
```

It catches errors thrown while rendering any component in `App`, in lifecycle methods and in constructors below it. It shows the fallback and reports the error.

It misses errors in event handlers (an `onPress` that throws), in asynchronous code (a rejected promise in an effect, a `setTimeout` callback), in native code, and in the boundary itself. Those go to the global handler or the rejection tracker. It is also too coarse: a bug in one small widget replaces the whole app with `CrashScreen`. I would add boundaries per screen or feature, with a retry button that calls `resetError`, keep the root one as a last resort, and make sure async errors in data hooks are reported through the data layer.

### Q6. How do OTA updates complicate crash reporting, and what do you do about it?

A binary version can run several JavaScript bundles: the embedded one and any updates downloaded afterwards. So "version 4.2.0 crashes" is ambiguous, and source maps for the embedded bundle do not match an update.

I tag every event with the update ID, channel and runtime version from `expo-updates` (or the equivalent in another OTA system), upload source maps for each update as part of the publish job, and build dashboards per update, not just per binary. Release health per update lets us roll back an update quickly. I also watch for launch crashes after an update, because an update that crashes early can prevent the next update from being fetched; that is why OTA systems have rollback to the embedded bundle and why update checks happen early in startup.

### Q7. Which performance metrics would you track from real users, and how?

App start (cold and warm), because it captures native initialisation, bytecode loading and the first render, and it regresses with every new dependency. Per-screen time to initial display and time to full display, so we know which screens are slow to appear and which are slow to become useful. Slow and frozen frames per screen, for jank. Network spans per endpoint template. And ANR and app hang rates, because stores use them in ranking.

In Sentry, `reactNavigationIntegration` creates a transaction per navigation and can measure TTID automatically, and `Sentry.TimeToFullDisplay` with a `record` prop or `Sentry.reportFullyDisplayed()` marks when real content is shown. I sample traces (10 percent is a common start) to control cost, and I look at p75 and p95, not averages. I also compare with the store dashboards (Android vitals, Xcode Organizer), which cover every user.

### Q8. What is the difference between analytics and telemetry, and why keep them separate?

Analytics measures user behaviour for product decisions: funnels, retention, experiment outcomes. Telemetry measures system behaviour for engineering decisions: crashes, latency, errors, logs.

They differ in almost everything: consumers (product managers versus engineers), retention and sampling (analytics needs complete funnels; telemetry can be sampled), privacy (analytics may need consent and App Tracking Transparency on iOS when tracking across apps; telemetry must be scrubbed), and tools. Mixing them produces analytics events like `error_happened` that nobody owns, or crash dashboards polluted with business events. I keep separate SDKs or at least separate pipelines, a typed event catalogue for analytics, and a shared pseudonymous user ID so we can correlate when needed.

### Q9. How would you design feature flags for a React Native app?

Start with safe defaults compiled into the app, so it behaves correctly offline and before the first fetch. Cache the last known values in fast storage such as MMKV, so cold starts are synchronous and consistent. Fetch fresh values on launch and on foreground with a timeout, and apply them at a safe moment, typically the next screen, to avoid UI flipping under the user.

For percentage rollouts, use stable bucketing on a hash of user ID and flag key, so users do not switch variants; most vendors do this server-side. Expose flags through a context or store with typed keys. Record the active variants as tags on crash events and as properties on analytics events, so we can see if a variant crashes more or converts better. And every flag has an owner and an expiry, with a lint or dashboard that lists stale flags. Kill switches are the exception: permanent, defaulting to "on", owned by the on-call team.

### Q10. A flag, an OTA update or a store release: how do you choose the fix for a production problem?

By what is broken and where. If the broken behaviour is behind a flag, turning it off is fastest and safest, minutes and fully reversible. If the bug is in JavaScript with no flag, an OTA update or a rollback to the previous update fixes it within hours as users relaunch, provided the fix is compatible with the native runtime version. If the bug is in native code, needs a native dependency change, or crashes so early that the update mechanism never runs, only a store release fixes it: I halt the staged rollout, ship a hotfix with expedited review if needed, and use a minimum version gate if the bad build is dangerous.

The deeper answer is preparation: new risky features ship behind flags, OTA is set up with rollback and code signing, and the team knows which lever applies before the incident.

### Q11. A new release shows a crash spike two hours after reaching 5 percent of users. What do you do?

First, stop the spread: halt the Play staged rollout and pause the App Store phased release; if it is an OTA update, pause or roll it back. Then assess: is the crash new in this release, how many users and sessions, which devices and OS versions, which screen, JS or native, and what changed in the diff.

Then mitigate: if the code path is behind a flag, turn it off and confirm the crash rate drops. If it is a JS bug, prepare an OTA fix or roll back the update. If it is native, prepare a hotfix build. Communicate in the incident channel with regular updates, including support so they can answer users. After the fix ships through the same health gates, write a blameless review: why tests missed it, why it was not behind a flag, and whether the gate should have halted it automatically at 1 percent.

### Q12. What crash-free target would you set, and how would you use it?

For a mature consumer app I would aim for about 99.9 percent crash-free sessions and 99.5 percent or better crash-free users, and keep Android user-perceived crash and ANR rates well below Google's bad behaviour thresholds of 1.09 and 0.47 percent, including per device model where the threshold is 8 percent. For payments or health apps I would set stricter targets.

The number is a service level objective, not a vanity metric. I use it three ways: as a release gate (a release below target, or notably worse than the previous one, halts automatically), as an error budget (when we are below target, reliability work takes priority over features for the next sprint), and as a trend per team, since teams own their screens' crashes. I also watch the regression relative to the previous release, because 99.9 to 99.8 doubles the crash rate.

### Q13. How do you keep logs and breadcrumbs useful without leaking data or costing a fortune?

Structure and discipline. All logging goes through one wrapper with levels; production sends warnings and errors and keeps info lines only as breadcrumbs attached to errors. Logs are structured with attributes (`screen`, `orderId`, `attempt`) rather than formatted strings, so they are searchable. `console.*` is stripped from release builds.

For privacy, the SDK runs with default PII off, `beforeSend` and `beforeBreadcrumb` remove tokens, query strings and bodies, and session replay masks text and images. For cost, I sample traces and replays, rate-limit noisy errors at the source, and fix or ignore known noisy issues (network offline errors, user cancellations) so they do not consume quota. Then I review the dashboard regularly, because the best scrubbing rules drift as code changes.

### Q14. How would you detect and investigate ANRs and app hangs in a React Native app?

Detection: Sentry's ANR detection on Android and app hang tracking on iOS, plus the store dashboards, Android vitals for ANR rate per device and Xcode Organizer for hangs. These all report the main thread's stack at the time of the hang.

In React Native the main thread blocks for familiar reasons: synchronous native module calls doing heavy work on the main thread, large synchronous storage reads at startup, huge layout passes, heavy native view creation in long lists, or a synchronous JSI call waiting on something slow. A busy JS thread usually causes jank and unresponsive touches rather than an ANR, because the main thread itself stays free, so a JS-heavy problem shows up as JavaScript stalls (Sentry's stall tracking) and slow TTID instead.

Investigation: group by main-thread stack, look for our native modules or library frames, reproduce with the profilers from the Debugging and Profiling Tools topic, and move the work off the main thread (a background queue in the native module, async APIs, lazy initialisation).

### Q15. How do you build an automated release health gate?

A scheduled CI job during the rollout. It reads crash-free sessions and users, ANR rate and maybe startup p75 for the candidate release and the previous one from the crash service's API, waits until there is enough data (a minimum number of sessions), and compares: absolute thresholds as a floor, plus a relative threshold against the baseline. If healthy, it advances the stage (1, 5, 20, 50, 100 percent) through the Play Developer API or the OTA service; Apple's phased release advances by itself on fixed days, so there the gate only pauses or resumes it. If not, it halts and pages the release owner with the numbers.

I keep the metric source and rollout control behind interfaces so the logic is unit-tested with fakes. I also include business metrics where possible (checkout conversion), because a release can be crash-free and still broken. The value is consistency: rollouts no longer depend on someone watching dashboards on a Friday night.

### Q16. As a lead, how would you make release quality a team habit?

Ownership, automation and rituals. Ownership: each feature team owns the crashes, performance and alerts for its screens, with dashboards filtered by a `team` or `screen` tag. Automation: symbol and source map upload in CI, health gates on every staged rollout and OTA update, flags required for risky changes, and a release checklist that includes checking one symbolicated event.

Rituals: a short weekly review of top crashes and slow screens with an owner per item, an error budget that shifts priorities when we miss the SLO, and blameless reviews after every incident with tracked actions. I also make the data visible: release health in the team channel after each rollout stage. Over time the conversation changes from "who broke it" to "what in our system let it through".

## Problem solving

### Problem 1: Diagnose three production reports

You receive these three issues from the latest release. For each, say what kind of failure it is, the likely cause and the fix.

1. A JS issue: `TypeError: Cannot read property 'map' of undefined` at `index.android.bundle:1:982113`, no file names, 4 percent of sessions on the newest OTA update only.
2. A native iOS crash: `EXC_BAD_ACCESS` in `-[RNSScreen viewDidDisappear:]`, after rapid back navigation, iOS only.
3. Android: ANR rate jumped from 0.2 to 0.9 percent; the main thread stack shows `SharedPreferences` reads and a large JSON parse inside a native module during `onCreate`.

#### Solution

1. **Unsymbolicated JS error from an OTA update.** The stack is unreadable because the update's source maps were not uploaded (or not composed for Hermes). Upload them (`npx @sentry/expo-upload-sourcemaps dist` for EAS Update) and add that step to the publish job. The error itself is likely an API field missing for some users; with the map, the frame will point to a component reading `data.items.map`. Mitigation: roll back the update now, then fix with a guard and a schema check at the API boundary, and add an error boundary at screen level so one bad response does not crash the app.
2. **Native crash in a navigation library during a fast transition.** It is a memory access error in native screen code, so a JS fix cannot help directly. Check the library's changelog for a fix and upgrade, or work around by preventing double navigation (debounce back actions). Because it is native, the fix ships in a store release; halt the rollout if it is new in this version. Ensure dSYMs for the build were uploaded so the full native stack is visible.
3. **Main-thread blocking at startup on Android.** Synchronous storage reads and JSON parsing in a native module's initialisation run on the main thread during `onCreate`. Move the work to a background thread, make the module lazy (TurboModules load on first use), or switch to faster storage. Verify with the Android Studio profiler and watch the ANR rate in Android vitals and Sentry after the hotfix, which needs a store release.

### Problem 2: Design observability for a new React Native app

You are the lead for a new food delivery app on React Native with Expo and EAS Update. Design the observability and release quality setup for launch.

#### Solution

- **Errors:** Sentry with the Expo config plugin and `getSentryExpoConfig` for debug IDs; source maps uploaded by EAS Build and by the `eas update` CI job; dSYMs and Android mapping files uploaded by the plugin. Tags for update ID, channel, runtime version, flag variants and `team`. Screen-level error boundaries; data layer reports handled API errors with context but drops expected ones (offline, cancelled).
- **Privacy:** `sendDefaultPii` off, `beforeSend` and `beforeBreadcrumb` scrubbing, replay only on error with full masking, pseudonymous user ID, consent before analytics.
- **Performance:** navigation integration with TTID; TTFD on the restaurant list, menu, basket and order tracking screens; app start; slow and frozen frames; trace sampling at 10 percent, raised temporarily for investigations.
- **Logs:** one logger wrapper; production sends warnings and errors as logs and info as breadcrumbs; `console.*` stripped.
- **Analytics:** typed event catalogue for the order funnel (browse, add to basket, checkout, payment, order placed), screen tracking from the navigation container, separate pipeline from telemetry.
- **Flags:** a vendor or in-house service with compiled defaults, MMKV cache and stable bucketing; kill switches for live tracking, chat and promotions; every flag with an owner and expiry.
- **Release quality:** staged rollouts on both stores and percentage rollouts for OTA updates; an automated gate on crash-free sessions (floor 99.7 percent and no more than 0.05 points below baseline), ANR rate and checkout conversion; minimum version gate; on-call rotation and an incident playbook.
- **Ownership:** dashboards per team, weekly top-issues review, SLO of 99.9 percent crash-free sessions with an error budget policy.

```mermaid
flowchart LR
  A["App: errors, traces, logs, events"] --> B["Sentry"]
  A --> C["Analytics pipeline"]
  D["CI: builds and OTA publishes"] --> E["Maps and symbols upload"]
  E --> B
  B --> F["Release health gate"]
  F --> G["Advance or halt rollout"]
  B --> H["Alerts to on-call"]
```

## Recap

- Failures come in several kinds: uncaught JS exceptions, render errors, unhandled rejections, native crashes, ANRs and hangs, and memory kills. Each is captured differently.
- In release builds, a fatal JS exception goes through the global `ErrorUtils` handler, which crash SDKs wrap, then terminates the app natively. An uncaught render error skips that handler, so use boundaries and a current crash SDK.
- Error boundaries catch render errors only; place them per screen and report async errors explicitly.
- Readable JS stacks need composed Hermes source maps matched by debug ID, uploaded for every build and every OTA update. Native crashes need dSYMs, R8 mappings and NDK symbols.
- Sentry symbolicates JS and adds tracing, TTID and TTFD, frames, replay and logs; Crashlytics is free and good for native crashes but has no JS source map upload.
- Tag events with app version, OTA update ID, channel, runtime version and flag variants. Scrub PII and mask replays.
- Track app start, TTID, TTFD, slow and frozen frames, network spans and ANR rate; watch Android vitals thresholds (1.09 percent crashes, 0.47 percent ANRs) and Xcode Organizer.
- Keep analytics (typed, consented) separate from telemetry.
- Flags fix behaviour in minutes, OTA fixes JS in hours, store releases fix native code in days; pick the lever by failure type.
- Staged rollouts with automated health gates, a minimum version gate, a rehearsed incident playbook and an SLO with an error budget make release quality a habit.
