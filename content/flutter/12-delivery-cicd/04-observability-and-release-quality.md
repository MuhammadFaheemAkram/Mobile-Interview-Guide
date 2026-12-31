---
title: Observability & Release Quality
summary: Crash reporting with symbols, structured logging, analytics design, performance and jank monitoring, feature flags and experiments, release health metrics and incident response when you cannot roll back.
level: senior
tags: [flutter, observability, crashlytics, sentry, analytics, feature-flags, remote-config, release-health, incident-response]
checked: 2026-12-23
---

## Overview

Once an app is in users' hands, you see it only through what it reports. **Observability** is the ability to answer "what is happening in production and why" from crash reports, logs, metrics, traces and analytics, without shipping a new build to find out.

Mobile adds two hard constraints. Users run many versions at once, on thousands of device models and network conditions you never tested. And you **cannot roll back a binary**: a bad release stays on devices until users update. That makes observability, feature flags and a rehearsed incident process the real safety net. Senior interviews focus on how you wire error capture correctly in Flutter, which metrics define release health, how flags and experiments are designed, and what you do in the first hour of a bad release.

## How it works under the hood

### Where Flutter errors come from

```mermaid
flowchart TD
  A["Error in build, layout, paint or gesture callbacks"] --> B["FlutterError.onError"]
  C["Uncaught async error in the root zone, timers, futures"] --> D["PlatformDispatcher.instance.onError"]
  E["Error in another isolate"] --> F["Isolate error listener"]
  G["Native crash in Kotlin, Swift or C"] --> H["Native crash handler of the SDK"]
  B --> R["Crash reporter: Crashlytics or Sentry"]
  D --> R
  F --> R
  H --> R
```

1. **Framework errors** (exceptions during build, layout, paint, or in callbacks the framework invokes) are caught by the framework and routed to **`FlutterError.onError`**. By default it prints to the console; in release the app keeps running, often showing a grey error widget.
2. **Uncaught asynchronous errors** (a Future that throws with nobody awaiting it, a timer callback) reach **`PlatformDispatcher.instance.onError`**. Returning `true` marks the error as handled.
3. Errors in **other isolates** need an error listener on that isolate.
4. **Native crashes** (a plugin's Kotlin or Swift code, or C code through FFI) are caught by the crash SDK's native handler, not by Dart.

Missing any one of these leaves a class of crashes invisible.

### Symbolication

Release builds are AOT-compiled and, ideally, obfuscated with `--split-debug-info`. A raw Dart stack trace then contains addresses and obfuscated names. The crash reporter needs the **Dart symbol files** for that exact build (per architecture) to turn them back into file names and line numbers, plus **dSYMs** for iOS native frames and the **R8 mapping file** for Android Kotlin and Java frames. Uploading all three in the release pipeline, keyed by build number, is part of building a release, not an afterthought.

### Metrics that define release health

| Metric | What it tells you | Typical target or reference |
| --- | --- | --- |
| Crash-free users | Share of users without a crash in a period | 99.5% minimum, 99.9% or better for mature apps |
| Crash-free sessions | Share of sessions without a crash | Usually higher than crash-free users |
| User-perceived crash rate (Android vitals) | Play's view of crashes | Play's bad behaviour threshold is 1.09% |
| User-perceived ANR rate (Android vitals) | App not responding while the user waits | Play's bad behaviour threshold is 0.47% |
| Cold start time | Time from launch to first useful frame | Tracked at p50 and p90 per device tier |
| Slow and frozen frames | Jank users feel | Share of frames over 16 ms and over 700 ms |
| Release adoption | Share of active users on the new version | Drives how fast fixes reach users |
| API error rate by app version | Client-server compatibility | Spikes for one version point to a client bug |

Exceeding Play's bad behaviour thresholds can reduce your app's visibility on Google Play, which makes ANRs and crashes a business metric, not only an engineering one. Since merged threads (Flutter 3.29), long synchronous work in Dart runs on the platform main thread, so heavy Dart work can now contribute directly to ANRs on Android.

### Feature flags and remote config

A **feature flag** is a runtime switch evaluated per user or device, served by a remote config or flag service. Types:

| Flag type | Purpose | Lifetime |
| --- | --- | --- |
| Release toggle | Merge unfinished work, launch independently of the binary | Weeks; removed after full rollout |
| Kill switch | Turn off a feature or integration in an incident | Long-lived, for risky features |
| Experiment | A/B test variants | Duration of the experiment |
| Ops or config | Tune timeouts, polling intervals, limits | Long-lived |
| Permission or entitlement | Enable features for certain users or markets | Long-lived |

Good flag systems use **deterministic bucketing** (hash of user ID plus flag key), so a user stays in the same group across sessions; ship **safe defaults** in the binary for offline first launch; and activate new values at a safe moment (for example next launch or a screen boundary) so UI does not change under the user.

## Code examples

### Wiring crash reporting (Crashlytics)

```dart
import 'dart:isolate';
import 'dart:ui';

import 'package:firebase_core/firebase_core.dart';
import 'package:firebase_crashlytics/firebase_crashlytics.dart';
import 'package:flutter/foundation.dart';
import 'package:flutter/services.dart' show appFlavor;
import 'package:material_ui/material_ui.dart';

Future<void> main() async {
  WidgetsFlutterBinding.ensureInitialized();
  await Firebase.initializeApp(options: DefaultFirebaseOptions.currentPlatform);

  final crashlytics = FirebaseCrashlytics.instance;
  await crashlytics.setCrashlyticsCollectionEnabled(!kDebugMode);

  // 1. Framework errors: build, layout, paint, gesture callbacks.
  FlutterError.onError = crashlytics.recordFlutterFatalError;

  // 2. Uncaught async errors that escape to the root zone.
  PlatformDispatcher.instance.onError = (error, stack) {
    crashlytics.recordError(error, stack, fatal: true);
    return true; // Handled: do not also print as unhandled
  };

  // 3. Errors outside the Flutter context that reach the root isolate's own listener.
  // Isolates you spawn need their own: pass a port as `onError` to Isolate.spawn.
  Isolate.current.addErrorListener(
    RawReceivePort((List<dynamic> pair) async {
      await crashlytics.recordError(pair.first, StackTrace.fromString(pair.last.toString()), fatal: true);
    }).sendPort,
  );

  // Attach context that helps triage, never personal data.
  await crashlytics.setCustomKey('flavor', appFlavor ?? 'unknown');

  runApp(const RidesApp());
}
```

`DefaultFirebaseOptions` comes from the FlutterFire CLI, and `RidesApp` is your root widget. Native crashes are captured by the Crashlytics native SDK automatically.

### Sentry alternative with performance tracing

```dart
import 'package:sentry_flutter/sentry_flutter.dart';

Future<void> main() async {
  await SentryFlutter.init(
    (options) {
      options.dsn = const String.fromEnvironment('SENTRY_DSN'); // A DSN is a public identifier
      options.environment = const String.fromEnvironment('APP_ENV', defaultValue: 'dev');
      options.tracesSampleRate = 0.1; // Sample 10% of transactions to control cost
      options.beforeSend = (event, hint) => scrubPersonalData(event); // Redact before upload
    },
    // Runs the app inside Sentry's error handling.
    appRunner: () => runApp(const RidesApp()),
  );
}
```

`scrubPersonalData` stands for your own redaction function. Sentry's `SentryNavigatorObserver` adds route transactions and breadcrumbs, and the `sentry_dart_plugin` uploads Dart symbols and source context in CI.

### Uploading symbols in the release pipeline

```bash
# Build with split debug info, then upload the Dart symbols for this exact build.
flutter build appbundle --release --flavor prod \
  --obfuscate --split-debug-info=build/symbols/android \
  --build-number="$BUILD_NUMBER"

firebase crashlytics:symbols:upload --app="$FIREBASE_ANDROID_APP_ID" build/symbols/android

# Keep symbols as a CI artifact too, keyed by build number, for manual symbolication:
# flutter symbolize -i stack.txt -d build/symbols/android/app.android-arm64.symbols
```

### Structured logging with context

```dart
import 'package:flutter/foundation.dart';

enum LogLevel { debug, info, warning, error }

/// One logging facade for the app. Sinks decide what leaves the device.
final class Log {
  Log(this._sinks);
  final List<LogSink> _sinks;

  void event(
    LogLevel level,
    String message, {
    Map<String, Object?> fields = const {},
    Object? error,
    StackTrace? stack,
  }) {
    if (kReleaseMode && level == LogLevel.debug) return; // Drop noise in release
    final record = LogRecord(
      level: level,
      message: message,
      fields: {
        ...fields,
        'session_id': Session.currentId, // Correlates with backend logs
        'app_version': AppInfo.version,
      },
      error: error,
      stack: stack,
      time: DateTime.now().toUtc(),
    );
    for (final sink in _sinks) {
      sink.write(record); // Console in debug; crash breadcrumbs and a log backend in release
    }
  }
}

// Usage: a stable message plus structured fields, no string interpolation of data.
// log.event(LogLevel.warning, 'quote_request_failed', fields: {'status': 503, 'attempt': 2, 'request_id': id});
```

`LogSink`, `LogRecord`, `Session` and `AppInfo` stand for small types of your own. Passing a request ID header to the backend and logging it on both sides lets you follow one user action across client and server.

### Typed analytics events

```dart
/// A tracking plan in code: every event is a typed class, reviewed like an API.
sealed class AnalyticsEvent {
  const AnalyticsEvent();
  String get name;
  Map<String, Object> get params;
}

final class RideRequested extends AnalyticsEvent {
  const RideRequested({required this.productType, required this.etaSeconds, required this.surge});
  final String productType; // From a fixed set, e.g. economy, comfort
  final int etaSeconds;
  final bool surge;

  @override
  String get name => 'ride_requested'; // object_action, snake_case

  @override
  Map<String, Object> get params => {'product_type': productType, 'eta_s': etaSeconds, 'surge': surge ? 1 : 0};
  // Only strings and numbers: Firebase Analytics rejects bool values.
}

abstract interface class Analytics {
  void track(AnalyticsEvent event);
}
```

### Feature flags with safe defaults

```dart
/// Flags the app knows about, with defaults compiled into the binary.
enum Flag<T extends Object> {
  newCheckout<bool>(false),
  checkoutKillSwitch<bool>(false),
  quotePollingSeconds<int>(5);

  const Flag(this.defaultValue);
  final T defaultValue;
}

abstract interface class FlagSource {
  /// Values activated at the last safe point (for example app start), never mid-screen.
  Object? valueOf(String key);
}

final class Flags {
  Flags(this._source);
  final FlagSource _source;

  T get<T extends Object>(Flag<T> flag) {
    final value = _source.valueOf(flag.name);
    return value is T ? value : flag.defaultValue; // Wrong type or missing: fall back safely
  }

  bool get useNewCheckout => get(Flag.newCheckout) && !get(Flag.checkoutKillSwitch);
}
```

Backends like Firebase Remote Config, LaunchDarkly, Statsig or an in-house service plug in behind `FlagSource`.

### Production jank monitoring

```dart
import 'package:flutter/scheduler.dart';

/// Counts slow and frozen frames in production and reports aggregates, not every frame.
void monitorFrames(void Function(int slow, int frozen, int total) report) {
  var slow = 0, frozen = 0, total = 0;
  SchedulerBinding.instance.addTimingsCallback((timings) {
    for (final t in timings) {
      total++;
      // Build and raster run in parallel on two threads, so each has its own 16 ms
      // budget. totalSpan (vsync to raster end) can exceed it with no dropped frame.
      final build = t.buildDuration.inMilliseconds;
      final raster = t.rasterDuration.inMilliseconds;
      if (t.totalSpan.inMilliseconds > 700) {
        frozen++;
      } else if (build > 16 || raster > 16) {
        slow++;
      }
    }
    if (total >= 600) {
      report(slow, frozen, total); // About 10 s of continuous motion at 60 fps
      slow = frozen = total = 0;
    }
  });
}
```

On 90 or 120 Hz devices the frame budget is smaller; derive it from the display refresh rate when you need precision.

## Pitfalls and interview traps

> [!TRAP]
> "We set `FlutterError.onError`, so all crashes are reported." That handler only sees errors the framework catches. Uncaught async errors need `PlatformDispatcher.instance.onError`, other isolates need their own listeners, and native crashes are captured by the SDK's native side. A senior answer names all four paths.

> [!TRAP]
> "We can roll back the release." Not on devices. Halting a rollout stops more users from getting it, but existing users keep the bad build. The real levers are remote flags and kill switches, server-side fixes, Shorebird patches for Dart code, a hotfix release, and, for severe cases, a forced update.

> [!WARNING]
> Obfuscated release builds without uploaded symbols give you crash reports nobody can read, usually discovered during an incident. Upload Dart symbols, dSYMs and R8 mappings in the same pipeline step that builds the release, and alert if an upload fails.

> [!TRAP]
> "Our crash-free rate is 99.8%, so the release is healthy." Aggregates hide regressions. A new version can be at 97% while old versions pull the average up, and a crash on one popular device model or on the checkout screen matters more than its share suggests. Compare by app version, device tier, OS and key flow.

> [!WARNING]
> Flags that are never removed become permanent branches nobody tests. Every release toggle needs an owner and an expiry; remove it once fully rolled out, and keep a dashboard of stale flags.

## Interview questions

### Q1. How do you capture all errors in a Flutter app?

Four paths. Set **`FlutterError.onError`** for framework errors in build, layout, paint and callbacks. Set **`PlatformDispatcher.instance.onError`** for uncaught asynchronous errors and return `true` after reporting. Add **error listeners for other isolates** you spawn, or catch inside them and send errors back. And rely on the crash SDK's **native handlers** for Kotlin, Swift and C crashes. I also replace the release error widget with something friendlier through `ErrorWidget.builder`, and make sure errors carry context: app version, flavor, route, and breadcrumbs of recent actions, never personal data.

### Q2. Why do you need symbol uploads, and what exactly do you upload?

Release builds compiled with `--obfuscate --split-debug-info` produce stack traces with obfuscated names and addresses. To make them readable, the crash reporter needs the **Dart symbol files** for that exact build and architecture, the **dSYMs** for iOS native frames, and the **R8 mapping file** for Android Kotlin and Java frames. I upload all of them in the release pipeline, keyed by build number, keep them as CI artifacts, and fail or alert the pipeline if an upload fails. Missing symbols are usually discovered in the middle of an incident, which is the worst time.

### Q3. Crashlytics or Sentry?

Both capture Dart, native and ANR-like issues and support symbol uploads. **Crashlytics** is free, integrates with the Firebase stack (Analytics, Remote Config, App Distribution, Performance), and has good velocity alerts for regressions. **Sentry** offers richer context (breadcrumbs, attachments, source context), performance tracing with transactions and spans, flexible data scrubbing, self-hosting, and a unified view with backend errors if the backend also uses Sentry. I choose based on the rest of the stack and data residency requirements, and I avoid running two crash reporters at once because their native handlers can interfere.

### Q4. How do you design structured logging for a mobile app?

One logging facade with levels and **structured fields** instead of interpolated strings, so logs can be filtered and aggregated. Every record carries session ID, app version, build number and a request ID that is also sent to the backend, so client and server logs correlate. Sinks decide what leaves the device: debug logs only to the console in development; warnings and errors as breadcrumbs attached to crash reports; selected events to a log backend with sampling. Sensitive fields are redacted at the facade level. For hard-to-reproduce bugs, an on-demand upload of a local rolling log file, triggered by support with user consent, is extremely valuable.

### Q5. How do you design analytics events?

Start from the questions the business needs answered, then define a **tracking plan**: event names in a consistent `object_action` style (`ride_requested`, `payment_failed`), a fixed set of properties with types and allowed values, and no personal data or free text. Implement it as typed classes or generated code, so events are compile-checked and reviewed like API changes. Version events when meaning changes instead of silently reusing names. Log exposure events for experiments at the moment users actually see a variant. Respect consent, and keep the platform's privacy declarations in sync with what you collect.

### Q6. What do you monitor for performance in production?

**Cold and warm start time** at p50 and p90, segmented by device tier and OS; **slow and frozen frames** on key screens using frame timing callbacks or a performance SDK; **ANR rate** from Android vitals, which matters more since the Dart UI isolate shares the main thread; **network latency and error rates** per endpoint and app version; **memory** warnings and out-of-memory terminations; and app size per release. Each has a budget, and dashboards compare the latest version to the previous one. Firebase Performance, Sentry performance, or a custom pipeline over `addTimingsCallback` all work; the key is segmenting by version and device tier.

### Q7. How do you use feature flags to release safely?

Every significant feature ships **dark** behind a release toggle, so code can merge on the release train before the feature is ready. Rollout is gradual: internal users, then a small percentage, then larger cohorts, watching crash-free rate, errors and business metrics per cohort. Risky features and third-party integrations keep a **kill switch** after launch. Flags have safe compiled-in defaults, deterministic bucketing by user, values activated at safe points, an owner and an expiry date. And flags are part of testing: CI runs key tests with the flag on and off until the old path is deleted.

> [!SENIOR]
> Flags are the closest thing mobile has to rollback, so treat the flag system as production infrastructure. It needs high availability with cached values on device, an audit log of who changed what, permissions so not everyone can flip production kill switches, and a cleanup process so flag debt does not accumulate. Tie release health dashboards to flag changes as well as app versions, because many incidents are caused by a flag flip, not a deploy.

### Q8. How do you run an A/B test correctly in a mobile app?

Define a **hypothesis**, one **primary metric**, and **guardrail metrics** (crash rate, latency, cancellations) before starting. Compute the sample size and duration needed to detect the effect you care about. Assign users deterministically and stably, and log **exposure** when the variant is actually rendered, not when the flag is fetched, otherwise you dilute results with users who never saw it. Avoid stopping early when results look good. Account for app version adoption: variants only exist in builds that contain the code. And remove the losing variant afterwards, so the experiment does not turn into permanent complexity.

### Q9. Which metrics tell you a release is healthy?

**Crash-free users and sessions** for the new version compared with the previous one, **ANR and crash rates** against Play's bad behaviour thresholds (1.09% user-perceived crash rate and 0.47% user-perceived ANR rate), **startup time** and **frozen frames** by device tier, **API error rates** for that app version, **business funnels** like request-to-ride conversion and payment success, **adoption** speed, and **store ratings and support tickets** mentioning the release. I set go or no-go thresholds for each rollout step in advance, so the decision to continue or halt is not made under pressure.

### Q10. A new release is crashing for 3% of users. Walk me through your first hour.

**Minute 0 to 10**: confirm the signal by version, device and OS, and halt the rollout (pause the Play staged rollout and the App Store phased release) so no new users get it. Open an incident channel with an incident lead. **10 to 30**: identify the crashing path from symbolicated traces and breadcrumbs. If the crash is in a flagged feature, flip the **kill switch**. If it is triggered by a server response, fix or roll back on the server. If it is a Dart bug and Shorebird is set up, prepare a **patch**. **30 to 60**: prepare a hotfix release from the release branch, test it on the affected devices, and request expedited review on iOS if needed. Communicate status to support and stakeholders. If the crash causes data loss or a security issue, plan a **forced update** through the minimum supported version check. Afterwards, a blameless post-mortem: why did beta testing and the first rollout step not catch it?

### Q11. How do forced updates work, and when do you use them?

The app checks a **minimum supported version** at startup, from remote config or an API. If the installed version is below it, the app blocks usage with a screen that sends users to the store; on Android, Play's in-app updates API can run an immediate update flow. A softer variant recommends an update but allows continuing. Use the hard version only for security issues, breaking backend changes or data corruption, because it interrupts every affected user. Build the check into the app long before you need it, since an app without it cannot be forced to update later, and make the check itself fail open with a cached threshold so a config outage does not lock out all users.

### Q12. How do you make the client resilient to backend changes so fixes do not need app releases?

Design for **server-driven control**: remote config and flags for behaviour, server-provided copy and layouts for frequently changing content (server-driven UI in a constrained, versioned schema), tolerant parsing that ignores unknown fields and handles unknown enum values with a fallback, API versioning with the app sending its version so the server can adapt responses, and timeouts and retry policies that are remotely tunable. Combined with observability per app version, this lets most production problems be mitigated on the server within minutes while a proper fix goes through the release train.

## Recap

- Capture errors on all paths: `FlutterError.onError`, `PlatformDispatcher.instance.onError`, other isolates, native crash handlers.
- Upload Dart symbols, dSYMs and R8 mappings for every release build; keep them as artifacts.
- Structured logs with session and request IDs correlate client and server; never log personal data.
- Analytics from a typed tracking plan with `object_action` names and no free text.
- Monitor startup, slow and frozen frames, ANRs, API errors and memory by version and device tier.
- Release health: crash-free users and sessions, Play's 1.09% crash and 0.47% ANR thresholds, funnels and adoption.
- Feature flags with safe defaults, deterministic bucketing, kill switches, owners and expiry dates.
- A/B tests need a hypothesis, primary and guardrail metrics, sample size and exposure logging.
- You cannot roll back a binary: halt rollout, flip flags, fix server-side, patch Dart, hotfix, force update when necessary.
