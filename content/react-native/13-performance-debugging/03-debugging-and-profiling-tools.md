---
title: Debugging & Profiling Tools
summary: The React Native toolbox layer by layer, React Native DevTools and its Console, Sources, Network, Performance and Memory panels, the Hermes sampling profiler, native profilers and Perfetto, LogBox, release-build symbolication, and what replaced Flipper and Chrome remote debugging.
level: advanced
tags: [react-native, debugging, profiling, devtools, hermes, perfetto, instruments, android-studio, logbox, source-maps, symbolication, flipper]
checked: 2026-12-23
---

## Overview

A React Native app runs code in three places: **JavaScript** on the Hermes runtime, **C++** in the renderer and TurboModules, and **native** Swift, Objective-C, Kotlin and Java on the platform. A bug or a slow frame can come from any of them, so a senior engineer needs a tool for each layer and the judgement to pick the right one first.

| Layer | Question | Main tool |
| --- | --- | --- |
| JavaScript and React | Why is this value wrong, which component re-rendered, where did time go on the JS thread? | React Native DevTools (Console, Sources, Network, Performance, Memory, React Components, React Profiler) |
| Native iOS | Crash in a native module, main-thread hang, view hierarchy, native memory | Xcode debugger, view debugger, Memory Graph, Instruments |
| Native Android | Crash, ANR, frame drops on the UI thread, native memory | Android Studio debugger, Layout Inspector, Profiler (system trace, CPU, memory), Perfetto |
| Production | What happened on a user's device? | Crash reporting with symbolicated JS and native stacks, performance monitoring, logs |

The tooling has changed a lot in a few years, and interviewers check that you know the current state:

- **React Native DevTools** is the built-in debugger, based on the Chrome DevTools frontend and connected directly to Hermes. It has been the default since 0.76 and ships as a desktop app since 0.83.
- **Chrome remote JS debugging** (running your JS inside Chrome's engine) was deprecated and removed: it ran code on a different engine and made synchronous native calls impossible, which the New Architecture relies on.
- **Flipper** support was removed from new projects in **0.74**; using it for React Native features is unsupported. The recommended replacement is React Native DevTools for JavaScript and Xcode and Android Studio for native.
- **0.83** added the Performance and Network panels for all apps and stable Web Performance APIs. **0.89** adds a **Frames track** with optional screenshots to the Performance panel, WebSocket events in the Network panel and **React DevTools 8** with a **Suspense** panel.

> [!NOTE]
> **Coming from Flutter or iOS:** React Native DevTools covers roughly what Flutter DevTools does for Dart (inspector, CPU profiler, memory, network, logging), and React DevTools is the React equivalent of Flutter's widget inspector with rebuild tracking. What it does not replace is Instruments or Android Studio: native code, the UI thread and the render server are still debugged with the platform tools you already know.

## How it works under the hood

### How DevTools connects to your app

React Native DevTools speaks the **Chrome DevTools Protocol** (CDP), the same protocol the Chrome DevTools frontend uses for web pages. Hermes implements a CDP agent inside the runtime. The development server (Metro with React Native's dev middleware) proxies the connection between the frontend and the app.

```mermaid
sequenceDiagram
  participant UI as DevTools frontend
  participant Dev as Dev server
  participant App as App on device
  participant H as Hermes CDP agent
  UI->>Dev: Open inspector WebSocket
  Dev->>App: Forward to the target app
  App->>H: Deliver CDP command such as set breakpoint
  H-->>App: Pause JS thread at breakpoint
  App-->>Dev: Debugger paused event with call frames
  Dev-->>UI: Show paused state and scope
```

Consequences worth saying in an interview:

- **Your code runs on the device, in Hermes**, exactly as in production, not in a desktop engine. Timing, `Intl` support and synchronous JSI calls behave the same.
- **A breakpoint pauses the JS thread only.** The UI thread keeps running, so native scrolling and native-driven animations continue while JS is paused, and anything waiting on JS stalls.
- **Debugging features are disabled in release builds**: no Dev Menu, no LogBox, no DevTools. Release problems need logs, crash reporting, profilers and source maps.
- Since CDP is an open protocol, the 0.89 release notes point out that the same features are available to other tools and automated agents that speak CDP.

Open DevTools by pressing `j` in the terminal running Metro (or the Expo CLI), or with "Open DevTools" in the Dev Menu. Open the Dev Menu by shaking the device, with `Ctrl` + `Cmd` + `Z` in the iOS Simulator, or `Cmd` + `M` / `Ctrl` + `M` in the Android emulator.

### The panels

| Panel | What it does | Notes |
| --- | --- | --- |
| **Console** | Logs, filtering, evaluating expressions in the running app, inspecting objects | When DevTools is open, LogBox hides non-fatal errors; treat the Console as the source of truth |
| **Sources** | Browse source files (via source maps), set breakpoints and logpoints, step through code | A `debugger;` statement reaches the device immediately through Fast Refresh |
| **Network** | Requests from `fetch`, `XMLHttpRequest`, `WebSocket` and `<Image>`: headers, timings, response previews, and the **Initiator** call stack | WebSocket events since 0.89. No response mocking or throttling yet. Response previews use an on-device buffer of about 100 MB |
| **Performance** | Record a session: JS CPU samples, React performance tracks, network events and User Timings on one timeline | Frames track and Screenshots toggle since 0.89. Annotations (shift-drag) to label spans |
| **Memory** | Heap snapshots, comparison between snapshots, allocation timeline | The JS heap only, not native memory |
| **React Components** | Inspect and edit the component tree, props, state and hooks | "Highlight updates when components render" in settings |
| **React Profiler** | Record commits, flamegraph and ranked views, why each component rendered | Development builds |
| **React Suspense** | Every `<Suspense>` boundary, the order they revealed in, and what each was suspended by | New in React DevTools 8, which ships with 0.89 |

The **Network panel** records requests automatically while DevTools is open. Expo apps had a separate Expo Network panel; Expo SDK 59 switches to the core implementation, so requests through `expo/fetch`, `expo-image` and `expo-asset` appear in the same panel.

The **Performance panel** is the most useful addition for senior work. A single recording shows:

- **JavaScript samples**: a flame chart of the JS thread.
- **React performance tracks**: the Scheduler track (render passes split into Update, Render, Commit and Remaining Effects, by priority lane, with cascading updates flagged) and the Components track (component render durations).
- **Network** events on a track, linked to the Network panel (HTTP requests; WebSocket events show only in the Network panel).
- **User Timings** from your own `performance.mark` and `performance.measure`.
- **Frames** (0.89): each frame's duration, and with Screenshots on, a filmstrip of changed frames, so you can see layout shifts and dropped frames against the work that caused them.

### Other in-app tools

- **LogBox** shows warnings and errors in the app during development. Fatal errors such as a syntax error open a full-screen view that cannot be dismissed until the code is fixed. Errors show a notification with a count; warnings show a banner prompting you to open DevTools. `LogBox.ignoreLogs([...])` silences specific noisy messages (for example from a third-party library), and `LogBox.ignoreAllLogs()` silences everything for demos.
- **Perf Monitor** (Dev Menu > Show Perf Monitor) shows the JS and UI frame rates live.
- **Element Inspector** (Dev Menu) lets you tap a view to see its component, styles and box model.
- **Fast Refresh** keeps component state across edits; a full reload resets it. Errors in render show in LogBox and recover after the fix.

### The Hermes sampling profiler

Hermes can record a **sampling CPU profile**: it periodically records the JS call stack, which shows where JS time goes with low overhead. Ways to use it:

- **The Performance panel** in DevTools is the everyday way: record, interact, stop.
- **The old Dev Menu route is gone.** Older guides describe "Enable Sampling Profiler" in the Dev Menu followed by `npx react-native profile-hermes`. The Community CLI removed that command in 0.75, and 0.89 no longer has the menu item. Record in the Performance panel instead.
- **In release builds**, where DevTools is not available, a library such as Margelo's `react-native-release-profiler` exposes `startProfiling()` and `stopProfiling()`; its CLI processes the saved profile so you can open it in Speedscope, the Perfetto UI or Chrome's tracing view. Profiling release builds avoids development-only overhead that makes some code look slow when it is not.

A sampling profiler shows where time is spent, not how many times something ran. A function that takes 0.1 ms but runs 5,000 times per scroll and one that takes 500 ms once can look similar. Use User Timings or counters to understand frequency.

### Native profilers and Perfetto

When the JS thread is not the problem, or you need to see JS and native together, use the platform tools.

**iOS: Xcode and Instruments.**

- **Xcode debugger** (LLDB) for native crashes and breakpoints in native modules. Run the app from Xcode, or attach to the running process.
- **View debugger** to inspect the native view hierarchy that Fabric mounted: useful for "why is this view on top" and to check how much view flattening removed.
- **Memory Graph Debugger** for native retain cycles and leaked objects.
- **Instruments**: Time Profiler (CPU on all threads, including the JS thread, where Hermes frames show as interpreter functions without your JS names), Animation Hitches (late frames, commit versus render), Hangs, Allocations and Leaks, System Trace (thread states and blocking) and App Launch. These are the same instruments a native iOS engineer uses; they are covered in the iOS track's Performance & Instruments topic.

**Android: Android Studio and Perfetto.**

- **Debugger** for Kotlin and Java, plus native (C++) debugging with LLDB.
- **Layout Inspector** for the native view tree.
- **Profiler**: "Capture System Activities" records a system trace of every thread; "Find CPU Hotspots (Java/Kotlin Recording)" shows where native time goes; the memory profiler shows Java, native and graphics memory and takes heap dumps. Run the app as **profileable** for accurate results (a release-like build with `<profileable android:shell="true" />`).
- **Perfetto**: system traces can be exported from Android Studio and opened in the Perfetto UI, which handles large traces well and supports SQL queries over trace data. Since 0.89, React Native's C++ `TraceSection` markers appear in Perfetto and systrace captures, so renderer work is labelled. The standalone `systrace` tool has been removed from Android platform tools; the Android Studio Profiler and Perfetto replace it.

Reading an Android system trace for a React Native app, the threads to find are the **UI thread** (your package name: `Choreographer`, `traversals`), the **JS thread** (named `mqt_v_js` in the New Architecture, `mqt_js` in older apps and guides), and the **RenderThread** (`DrawFrame`, `queueBuffer`). Turn on VSync highlighting to see frame boundaries. Work crossing frame boundaries on the JS thread means a JS problem; on the UI thread or RenderThread it means a native rendering problem.

```mermaid
flowchart TD
  S["Symptom reported"] --> R{"Reproducible in a dev build?"}
  R -->|Yes| L{"Which layer?"}
  R -->|No, release only| P["Release logs, crash reports, source maps, release profiler"]
  L -->|JS logic or React| D["React Native DevTools"]
  L -->|Slow frames| F{"JS FPS or UI FPS low?"}
  L -->|Native crash or module| N["Xcode or Android Studio debugger"]
  F -->|JS| PP["Performance panel and React Profiler"]
  F -->|UI| I["Instruments or Android system trace in Perfetto"]
```

### Release builds: source maps and symbolication

Release JavaScript is compiled to Hermes bytecode, and sometimes minified first (the standard Android and iOS build scripts skip minification for Hermes). A production JS stack trace therefore looks like `p@1:132161`: a function name, shortened if the bundle was minified, and an offset into the bundle instead of your file and line. To turn it back into `App.tsx:54 initializeMap`, you need the **source map** for that exact build.

- **Android**: source maps are on by default; the Hermes flags in `android/app/build.gradle` include `-output-source-map`.
- **iOS**: source maps are off by default; set `SOURCEMAP_FILE` in the "Bundle React Native code and images" build phase.
- Hermes builds produce a **composed** source map (Metro's map combined with the Hermes compiler's map); 0.89 made composing them at least ten times faster for large bundles.
- Locally, `npx metro-symbolicate <map> < stacktrace.txt` symbolicates a trace. In practice, a crash reporter such as Sentry takes the maps (and iOS dSYMs, Android R8 mapping files and native debug symbols) as a CI upload step and symbolicates automatically. Firebase Crashlytics takes only the native files: it has no upload for a React Native app's JavaScript source maps.

The source map must match the exact build. With OTA updates, every update is a new bundle with its own map, so the upload must be part of the update pipeline too. This is covered further in the Observability & Release Quality topic.

### Comparing with Instruments and Flutter DevTools

| Need | React Native | iOS native | Flutter |
| --- | --- | --- | --- |
| Inspect UI tree | React Components panel, Element Inspector, native view debuggers | Xcode view debugger | Flutter Inspector |
| Find unnecessary rebuilds | Highlight updates, React Profiler, React tracks | SwiftUI instrument, `_printChanges` | Track widget rebuilds, rebuild stats |
| CPU profile of app code | Performance panel (Hermes samples), Hermes sampling profiler | Time Profiler | CPU Profiler |
| Frame timing | Perf Monitor, Frames track (0.89), native traces | Animation Hitches | Performance view frame chart (UI and raster threads) |
| Memory | Memory panel for JS heap, platform tools for native | Allocations, Leaks, Memory Graph | Memory view with snapshot diff |
| Network | Network panel | Network instrument, proxy tools | Network view |
| Production profiling | Release profiler library, APM, `PerformanceObserver` | MetricKit, Organizer | Profile mode, APM |

The structural difference: Flutter and native apps have one runtime per platform to profile. React Native has the JS runtime plus the platform, so you often need **two tools at once**, for example the Performance panel for JS and a Perfetto trace for the UI thread, and the skill is correlating them.

## Code examples

### Breakpoints, logpoints and inspecting values

```tsx
import { useState } from 'react';
import { Button, Text, View } from 'react-native';

export function ValidateCartButton({ cartId }: { cartId: string }) {
  const [status, setStatus] = useState<'idle' | 'pending' | 'error'>('idle');

  async function submit() {
    setStatus('pending');
    try {
      const res = await fetch(`https://api.example.com/carts/${cartId}/validate`, { method: 'POST' });
      if (!res.ok) {
        // Pauses here when DevTools is open; no effect when it is closed.
        // Remove before committing, or use a conditional breakpoint in Sources instead.
        debugger;
        setStatus('error');
        return;
      }
      setStatus('idle');
    } catch (error) {
      // console.error shows in the Console with a stack; LogBox shows it on device
      // when DevTools is closed.
      console.error('cart validation failed', { cartId, error });
      setStatus('error');
    }
  }

  return (
    <View>
      <Button title="Check my basket" onPress={submit} disabled={status === 'pending'} />
      {status === 'error' ? <Text>Something went wrong</Text> : null}
    </View>
  );
}
```

The request appears in the Network panel with its timing and response, and the Initiator tab points back to `submit`.

### User Timings that show up in the Performance panel

```typescript
// Marks and measures appear in the Performance panel's Timings track next to
// the JS flame chart and React tracks. They are cheap and also work in release.
export async function loadOrderHistory(userId: string): Promise<Order[]> {
  performance.mark('orders:start');

  const res = await fetch(`https://api.example.com/users/${userId}/orders`);
  performance.mark('orders:response');

  const json = (await res.json()) as unknown;
  const orders = parseOrders(json); // suspect: large payload parsing on the JS thread
  performance.mark('orders:parsed');

  performance.measure('orders:network', 'orders:start', 'orders:response');
  performance.measure('orders:parse', 'orders:response', 'orders:parsed');
  return orders;
}

type Order = { id: string; total: number };
declare function parseOrders(json: unknown): Order[];
```

### A global JS error handler for release diagnostics

```typescript
// Catches uncaught JS errors that would otherwise show a red box in development
// or crash the app in release. Crash SDKs install a handler like this for you;
// this shows the mechanism.
// ErrorUtils is a React Native global; its type comes with the react-native package.
export function installGlobalErrorHandler(report: (e: Error, fatal: boolean) => void): void {
  const previous = ErrorUtils.getGlobalHandler();
  ErrorUtils.setGlobalHandler((error, isFatal) => {
    // Report first: after the previous handler runs, a fatal error may terminate the app.
    report(error, Boolean(isFatal));
    previous(error, isFatal); // keep React Native's default behaviour (LogBox, crash)
  });
}
```

This handler does not see errors thrown while rendering or in effects: since React 19, React Native sends those straight to its native exceptions manager. Catch them with an error boundary per screen, which can show a fallback instead of crashing (covered in the Component Patterns & Error Boundaries topic).

### Profiling a release build

```tsx
import { useEffect } from 'react';
import { startProfiling, stopProfiling } from 'react-native-release-profiler';

// A hidden QA menu entry or a remote flag starts a profile around a scenario
// in a release build, where DevTools is not available.
export function useProfileScenario(enabled: boolean, scenario: () => Promise<void>) {
  useEffect(() => {
    if (!enabled) return;
    let cancelled = false;

    (async () => {
      startProfiling();
      try {
        await scenario();
      } finally {
        // true: save to the device's Downloads folder so QA can share it.
        const path = await stopProfiling(true);
        if (!cancelled) console.log('Hermes profile saved to', path);
      }
    })().catch(error => console.error('profiled scenario failed', error));

    return () => {
      cancelled = true;
    };
  }, [enabled, scenario]);
}
```

```bash
# Android: copy the newest profile from Downloads
adb pull "/sdcard/Download/$(adb shell ls -t /sdcard/Download | grep cpuprofile | head -1)" ./profile.cpuprofile

# Android and iOS: convert the copied file, with the source map of that build.
# Without the map, version 0.4.5 stops on React Native 0.89 (ERR_PACKAGE_PATH_NOT_EXPORTED).
npx react-native-release-profiler --local ./profile.cpuprofile --sourcemap-path ./index.android.bundle.map
```

Open the converted file in Speedscope, the Perfetto UI or a Chrome-compatible Performance panel. Load source maps for readable function names where the tool supports it.

### Making Android builds profileable

```xml
<!-- android/app/src/main/AndroidManifest.xml -->
<manifest xmlns:android="http://schemas.android.com/apk/res/android">
  <application android:name=".MainApplication">
    <!-- Lets Android Studio's profiler and Perfetto attach to a release-like build
         without the overhead of a debuggable build. Do not ship it to production
         unless you need field profiling. -->
    <profileable android:shell="true" />
  </application>
</manifest>
```

### Source maps and symbolication

```groovy
// android/app/build.gradle: on by default, shown for completeness
react {
    hermesFlags = ["-O", "-output-source-map"]
}
```

```diff
# Xcode > Build Phases > "Bundle React Native code and images"
+ export SOURCEMAP_FILE="$(pwd)/../main.jsbundle.map"

  WITH_ENVIRONMENT="../node_modules/react-native/scripts/xcode/with-environment.sh"
```

```bash
# Symbolicate a release stack trace saved to a file
npx metro-symbolicate android/app/build/generated/sourcemaps/react/release/index.android.bundle.map < stacktrace.txt

# Or straight from logcat
adb logcat -d | npx metro-symbolicate android/app/build/generated/sourcemaps/react/release/index.android.bundle.map
```

Check which map path your build printed: Metro logs where it wrote the source map, and the generated and intermediate paths differ between setups.

### Silencing a known third-party warning

```typescript
import { LogBox } from 'react-native';

// Only for warnings you cannot fix (inside a dependency), with a ticket to remove.
// Never ignore your own warnings: they usually point at real bugs.
if (__DEV__) {
  LogBox.ignoreLogs([
    'SomeLibrary: deprecated prop `foo`', // tracked in ENG-1234
  ]);
}
```

## Pitfalls and interview traps

> [!TRAP]
> "I debug React Native in Chrome." Chrome remote debugging ran your JavaScript in Chrome's engine on your computer, not in Hermes on the device. Timing, APIs and synchronous native calls differed, and it cannot work with JSI-based modules. It was deprecated and removed; React Native DevTools debugs the real Hermes runtime on the device.

> [!TRAP]
> "We use Flipper for network and layout inspection." Flipper's React Native integration was removed from new projects in 0.74 and is unsupported. The Network panel, React Components panel and native tools replace it. An interviewer will read an answer centred on Flipper as several years out of date.

> [!TRAP]
> "The app is slow in DevTools, so it is slow." Development builds are much slower than release, and an attached debugger and profiler add overhead. Use development tools to find causes; measure durations in release builds, with release profiling where needed.

> [!WARNING]
> A paused breakpoint stops the JS thread but not the UI thread. Timers, network responses and native events queue up and fire at once when you resume, which can cause behaviour you would never see in normal use. For timing-sensitive bugs, prefer logpoints and User Timings over breakpoints.

> [!TRAP]
> "Time Profiler shows the JS functions." In Instruments or a native trace, Hermes frames appear as interpreter internals without your JS function names. Use the Hermes profiler or the DevTools Performance panel for JS, and native profilers for native code and thread states.

> [!WARNING]
> A source map is valid for exactly one build. Uploading maps manually, or forgetting them for OTA updates, gives you production stack traces nobody can read. Make the upload part of every build and update pipeline, keyed by release and distribution.

> [!TRAP]
> "LogBox shows all errors." When DevTools is open, LogBox hides non-fatal errors and the Console is the source of truth. And in release builds LogBox does not exist: errors go to your crash reporter or nowhere.

> [!WARNING]
> `console.log` calls left in production code slow the JS thread, and logging large objects can block it for many milliseconds. Strip them in release builds with `babel-plugin-transform-remove-console` and use a logger with levels.

## Interview questions

### Q1. What debugging tools does a React Native developer use today, and for what?

React Native DevTools for everything in JavaScript and React: the Console, Sources with breakpoints, the Network panel, the Performance panel with JS samples and React tracks, the Memory panel for heap snapshots, and the React Components, Profiler and, since React DevTools 8 in 0.89, Suspense panels. In-app, LogBox for errors and warnings, the Perf Monitor for JS and UI frame rates and the Element Inspector.

For native code and the UI thread, the platform tools: Xcode's debugger, view debugger, Memory Graph and Instruments on iOS; Android Studio's debugger, Layout Inspector and Profiler on Android, with Perfetto for system traces. For release and production, crash reporting with uploaded source maps and native symbols, a release profiler for Hermes, and APM metrics. Flipper and Chrome remote debugging are history; I would mention them only to explain why they were replaced.

### Q2. How does React Native DevTools connect to the app, and why does that matter?

It uses the Chrome DevTools Protocol. Hermes contains a CDP agent, and the development server proxies a WebSocket between the DevTools frontend, a desktop app since 0.83, and the app running on the device or simulator.

It matters because the code runs where it runs in production: in Hermes, on the device, with real JSI calls and the real event loop. The old Chrome debugger ran your JavaScript in Chrome's engine on the laptop and sent native calls over the network, so timing and behaviour differed and synchronous native calls were impossible. Breakpoints now pause the JS thread on the device while the UI thread keeps running, which you need to remember when debugging timing issues.

### Q3. Why was Chrome remote debugging removed?

Because it debugged the wrong environment. It executed the app's JavaScript in Chrome's V8 on the developer's machine and sent every native call asynchronously over a WebSocket. That meant different engine behaviour from Hermes (APIs, `Intl`, performance), timing that did not match the device, and no way to support synchronous calls. JSI and the New Architecture depend on synchronous calls between JS and C++, so remote debugging could not work with TurboModules or Fabric at all. Direct debugging of Hermes through CDP solved all of those problems, so remote debugging was deprecated and then removed.

### Q4. What happened to Flipper, and what replaces each of its features?

In 0.74, React Native removed the Flipper native libraries and setup from new projects, and using Flipper for React Native features became unsupported. Flipper can still be integrated manually as a native debugging tool, but the team recommends native tooling in Xcode and Android Studio.

The replacements by feature: network inspection is the DevTools Network panel; the React tree is the React Components panel; logs are the Console; layout inspection is the Element Inspector plus Xcode's view debugger and Android Studio's Layout Inspector; databases and shared preferences are inspected with the platform tools or library-specific dev tools; crash and performance inspection are native profilers and the Performance panel. Flipper was also a heavy native dependency that slowed builds, so removing it made projects simpler.

### Q5. What does the Performance panel show, and how do you use it?

A single timeline with JS CPU samples as a flame chart, the React performance tracks, network events and User Timings from `performance.mark` and `measure`. Since 0.89 it also has a Frames track showing each frame's duration, and an optional screenshots filmstrip.

My workflow: reproduce the slow interaction, record, and look first at the Frames track for long frames. For a long frame, I look at what the JS thread was doing at that time: a long React render in the Scheduler track (and which components in the Components track), a cascading update, a long JS function in the flame chart such as JSON parsing, or a network response triggering a big update. My own marks around business steps make the trace readable. If frames are long but the JS thread is idle, the cost is native, and I switch to Instruments or a system trace.

### Q6. How do you profile JavaScript in a release build?

DevTools is not available in release builds, so I use the Hermes sampling profiler through a library such as `react-native-release-profiler`: call `startProfiling()` and `stopProfiling()` around the scenario, then process the saved profile with its CLI and open it in Speedscope, the Perfetto UI or a Chrome-compatible Performance panel, with source maps for readable names.

It is worth it because development builds have overhead that changes the picture: development-only checks, Strict Mode double renders, and no bytecode optimisation. Some hotspots in development disappear in release, and some release-only problems, like a code path behind a production flag, only show there. For continuous production data I add `PerformanceObserver` for long tasks and an APM's profiling feature.

### Q7. When would you use a native profiler instead of React Native DevTools?

When the JS thread is not the bottleneck or the problem is in native code. Examples: scrolling stutters while the Perf Monitor shows JS at 60 FPS; a native module is slow; a hang on the iOS main thread; memory grows while the JS heap is flat; launch is slow before any JS runs.

On iOS I use Instruments: Time Profiler and Animation Hitches for frames, System Trace for a blocked main thread, Allocations and the Memory Graph for native memory, App Launch for launch. On Android I use the Android Studio Profiler's system trace, exported to Perfetto for detailed analysis, and its memory profiler. Often I use both kinds at once: the Performance panel to see what JS did and a native trace to see what the UI thread did in the same seconds.

### Q8. How do you read an Android system trace for a React Native app?

I record with Android Studio's "Capture System Activities" on a profileable build, then open it in Android Studio or Perfetto and turn on VSync highlighting so frame boundaries are visible. Then I find the threads: the UI thread under the package name with `Choreographer` and `traversals` slices, the JS thread named `mqt_v_js` (`mqt_js` before the New Architecture), and the RenderThread with `DrawFrame`.

If the JS thread is busy across frame boundaries, the problem is JavaScript and I go back to the Hermes profile. If the UI thread or RenderThread runs over, it is native: too many views created in one frame, expensive drawing, overdraw or transparency. Since 0.89 React Native's C++ trace sections appear in these traces, so renderer work like commits and layout is labelled. Perfetto's SQL queries help with large traces, for example finding every frame over 16 ms and what ran on the main thread during it.

### Q9. A production crash report shows `p@1:132161` in the stack. What do you do?

That is a frame from a release bundle: `p` is the function's name, so short because this bundle was minified (a standard Hermes build keeps the real name), and `1:132161` is a position in the bundle (a bytecode offset with Hermes), not a line in my code. I need the source map from the exact build or OTA update that crashed. If our crash reporter is set up properly, it symbolicates automatically because CI uploaded the composed Hermes source map with the release identifier. If not, I find the map for that build and run `npx metro-symbolicate` on it with the stack trace.

The real fix is process: source maps on for both platforms (Android by default, iOS via `SOURCEMAP_FILE`), uploaded in CI for every store build and every OTA update, keyed by release and distribution, plus dSYMs and R8 mapping files for native frames. A crash you cannot read is a crash you cannot fix.

### Q10. How do you debug an issue that only happens in release builds?

First, list what differs: Hermes bytecode (and minification where it is on), `__DEV__` false, no development checks, R8 on Android stripping classes, different environment configuration, release signing, real push and deep link setup, and different timing.

Then reproduce locally with a release build (`--mode release` on Android, the Release configuration in Xcode) with source maps on. Read logs: `adb logcat` and the Xcode or Console.app device logs; JS console output is visible there in release unless stripped. Common causes: R8 removed a class used by reflection in a native library (add keep rules), code that depends on `__DEV__` or on module evaluation order changed by inline requires, a missing environment variable, a console statement that accidentally carried side effects, or a timing race hidden by slower development builds. For performance-only differences, profile the release build with a release profiler and native tools.

### Q11. What is LogBox and how do you use it well?

LogBox is the in-app overlay for errors and warnings in development. Fatal errors such as syntax errors show full screen and dismiss themselves once the code is fixed by Fast Refresh or a reload. Console errors show as a notification with a count you can expand; warnings show a banner that points you to DevTools. When DevTools is open, LogBox hides non-fatal errors and the Console is the source of truth.

Using it well means treating warnings as bugs: key warnings, act warnings in tests, deprecation warnings before an upgrade. `LogBox.ignoreLogs` is only for warnings you cannot fix, typically inside a dependency, ideally with a ticket. `ignoreAllLogs` is for demos. LogBox does not exist in release builds, so it is not an error strategy for production.

### Q12. How do you find a native memory leak in a React Native app?

The DevTools Memory panel only sees the JS heap, so if the process footprint grows while the JS heap is stable, I go native. On iOS, I repeat the action (open and close a screen), then use Xcode's Memory Graph Debugger to look for instances that should be gone, such as views, view controllers or module objects, and their retain paths, which usually reveal a retain cycle with a closure or delegate. Instruments Allocations with generation marks shows what accumulates. On Android, the Memory Profiler shows Java, native and graphics memory; a heap dump shows retained objects, and LeakCanary in debug builds automatically reports leaked activities, fragments and views.

React Native specific suspects: native modules that keep strong references to callbacks or emitter listeners, native views from a Fabric component not released on unmount, image caches without limits, and video or map SDK instances not destroyed.

### Q13. How do you debug network problems in React Native?

The DevTools Network panel shows requests from `fetch`, `XMLHttpRequest`, `WebSocket` (since 0.89) and `<Image>`, with headers, timings, response previews and the Initiator stack. It does not yet support throttling or response mocking, so for those I use a proxy such as Charles or Proxyman, or mock at the app level with MSW in tests.

Platform-specific failures are common and invisible in JS: Android blocks cleartext HTTP by default, iOS App Transport Security blocks insecure connections, certificate pinning fails behind a proxy, and emulators reach the host machine at a different address than simulators. For those, device logs show the real error. In production, I log failed requests with status, duration and a correlation id to the APM, never the payload with personal data.

### Q14. How would you compare React Native's tooling with Flutter DevTools and Instruments?

Flutter DevTools is one integrated tool for one runtime: inspector, performance view with UI and raster thread frame charts, CPU profiler, memory with snapshot diffs, network and logging. Instruments is the deepest profiling suite for native iOS, covering every thread and system service.

React Native DevTools is now close to Flutter DevTools for the JS side: the Performance panel combines JS samples, React tracks, network and, since 0.89, frames; the Memory panel diffs heap snapshots; React DevTools covers inspection and rebuild tracking. The structural difference is that React Native has two worlds, JS and native, so for UI-thread and native work you still need Instruments or Android Studio and Perfetto. The skill is knowing which world a symptom belongs to and correlating traces across both, which is less often needed in Flutter.

### Q15. What is wrong with this debugging approach?

```tsx
function FeedScreen() {
  const items = useFeed();
  console.log('FeedScreen render', JSON.stringify(items));
  return <FeedList items={items} />;
}
```

It logs the entire feed, serialised, on every render. `JSON.stringify` of a large array is expensive and runs on the JS thread, so the logging itself causes dropped frames, and the output is too big to read. If it ships, release builds pay that cost too unless console calls are stripped, and it may log personal data to device logs.

Better options: React DevTools to see renders and props, the Profiler to see why it renders, a breakpoint or a logpoint in Sources to inspect `items` when needed, or a short log of the count and ids under `__DEV__`. And `babel-plugin-transform-remove-console` in release builds as a safety net.

### Q16. Your team gets a report "the app freezes for a few seconds when opening a chat" from some Android users. How do you investigate end to end?

First production data: does our APM or Android vitals show ANRs or frozen frames on that screen, on which devices and versions? An ANR means the Android main thread was blocked for about five seconds, which points to native work on the UI thread. Frozen frames (over 700 ms) also mean the main thread or rendering was held up. If neither shows, suspect a long JS task: the main thread stays free, so Android records nothing, but the app does not react to taps.

Then reproduce on a similar device with a release build and a realistic account (lots of messages). Record the Performance panel in a development build to see JS work, and a release Hermes profile to confirm. In parallel, capture a system trace to see the UI thread. Typical findings: parsing thousands of messages on the JS thread when the screen opens, a synchronous storage read on the main thread in a native module, or mounting a huge list without virtualisation. After the fix, add a `performance.measure` around opening the chat and a `PerformanceObserver` for long tasks on that screen, and watch the metric in the next release.

### Q17. How do you set up debugging and observability for a large React Native team?

Standardise so everyone can debug the same way:

- Development: React Native DevTools as the default, a documented workflow for Performance, Memory and React Profiler, Expo Atlas or source-map-explorer in CI for bundle changes, and native profiler guides for the platform team.
- Builds: source maps on for both platforms, profileable Android builds for QA, and a hidden QA menu that can start a release profile and export logs.
- Production: one crash reporter with JS and native symbolication uploaded by CI for every build and OTA update, APM with startup, screen load and frame metrics, `PerformanceObserver` for long tasks, structured logs with correlation ids, and release health dashboards with alerting.
- Process: an on-call rotation that owns crash triage, a "no unreadable stack traces" rule, and post-mortems that add a metric or a test so the same issue is caught earlier next time.

### Q18. How do you decide whether a crash is a JS error or a native crash, and what changes in how you handle it?

The crash report tells you. A JS error has a JS stack (after symbolication, file and line in your TypeScript) and is reported through React Native's JS error handling; in release, an unhandled fatal JS error terminates the app, while non-fatal ones may only be logged. A native crash has a native stack: a signal like `SIGABRT` or `EXC_BAD_ACCESS` on iOS, or a Java exception or native tombstone on Android, symbolicated with dSYMs, R8 mappings and native symbols.

Handling differs. JS errors are often fixable with an OTA update if the fix is JS-only, and error boundaries can contain render errors to one screen. Native crashes need a store release, and often come from native modules, threading (UI work off the main thread), or invalid values crossing from JS, which means adding validation on the JS side and defensive checks in the module. Some crashes span both: a JS exception thrown inside a native callback, or a TurboModule throwing back into JS, so I look at both halves of the stack.

## Problem solving

### Problem 1: Choose the tools for three reports

For each report, say which tool you open first and what you expect to see.

1. "Typing in the search box lags on Android."
2. "The product list stutters while scrolling, but the Perf Monitor shows JS at 60 FPS."
3. "Memory grows by about 30 MB every time a user opens and closes the photo viewer; the JS heap stays flat."

#### Solution

1. **React DevTools with Highlight updates, then the React Profiler** in React Native DevTools. Expect large parts of the screen re-rendering per keystroke, for example search state at the screen root or a context carrying the query. Confirm durations with the Performance panel and fix by colocating state and deferring the results with `useDeferredValue`.
2. **A native trace.** On Android, a system trace in Android Studio or Perfetto with VSync highlighting; on iOS, Instruments with Animation Hitches and Time Profiler. Since JS is fine, expect the UI thread or RenderThread running over frame boundaries: creating complex row views, large images decoding, shadows or transparency. Fixes: recycling with FlashList, simpler row hierarchies, images at display size.
3. **Native memory tools**: Xcode Memory Graph and Instruments Allocations with generations, or the Android Studio Memory Profiler and a heap dump. Expect decoded bitmaps or a native image view retained after the viewer closes, perhaps a native module holding the view, or an image cache without a limit. Fix the retention, downsample images, set cache limits and clear on memory warnings.

### Problem 2: Make production stack traces readable

Your crash reporter shows only unreadable JS stacks for an app that ships store releases every two weeks and OTA updates several times a week. Design the pipeline.

#### Solution

```yaml
# Sketch of CI steps (GitHub Actions style); the upload command depends on your crash reporter.
jobs:
  release-build:
    steps:
      - run: npm ci
      # Android: Hermes source map output is on by default; iOS: SOURCEMAP_FILE is set
      # in the bundle build phase so both platforms produce composed maps.
      - run: ./scripts/build-release.sh --platform all
      - name: Upload JS source maps and native symbols
        run: |
          ./scripts/upload-symbols.sh \
            --release "$APP_VERSION+$BUILD_NUMBER" \
            --android-map android/app/build/generated/sourcemaps/react/release/index.android.bundle.map \
            --ios-map build/main.jsbundle.map \
            --dsyms build/dSYMs \
            --r8-mapping android/app/build/outputs/mapping/release/mapping.txt

  ota-update:
    steps:
      - run: npm ci
      - name: Publish update and capture its id
        run: ./scripts/publish-update.sh > update.json
      - name: Upload source maps for this update
        run: |
          ./scripts/upload-symbols.sh \
            --release "$APP_VERSION+$BUILD_NUMBER" \
            --dist "$(jq -r .updateId update.json)" \
            --maps dist/_maps
```

The rules behind it:

- Every bundle that can reach a user (store build or OTA update) has its maps uploaded **by CI**, never by hand.
- Maps are keyed so the crash reporter matches a crash to the exact bundle: release version plus a distribution or update id, which the app reports with every crash.
- Native symbols (dSYMs, R8 mapping, native debug symbols) are uploaded too, because many crashes are partly native.
- Source maps are not shipped inside the app, and uploads use a CI secret.
- A CI check fails the release if the upload step fails, and a weekly dashboard tracks the share of unsymbolicated crashes, which should be zero.

### Problem 3: Diagnose from a Performance panel recording

A recording of tapping "Load more" on a feed shows: a 15 ms network request, then a 180 ms JS task. Inside it, the flame chart shows `JSON.parse` at 60 ms, `normalizeFeed` at 70 ms, and a React render of 50 ms in which every `FeedCard` rendered, including the 40 already on screen. The Frames track shows 11 dropped frames. Explain and propose fixes.

#### Solution

Everything happens in one long task on the JS thread, so the UI cannot get fresh frames from React for 180 ms (about 11 frames at 60 Hz). Three costs:

1. **`JSON.parse` 60 ms**: the page is too large. Ask the API for smaller pages, fewer fields, or a leaner format; parsing is unavoidable on the JS thread for `fetch().json()`, so size is the lever.
2. **`normalizeFeed` 70 ms**: an expensive transformation on every page. Optimise the algorithm (it is probably quadratic, for example searching arrays inside loops; use a `Map`), normalise only the new page, or move it off the JS thread to a worklet runtime or native code if it is still large.
3. **Render 50 ms with every card re-rendering**: the existing 40 cards re-rendered because the whole array was rebuilt with new objects, or because cards are not memoised and the list re-renders them. Keep existing item objects stable when appending (`[...prev, ...newItems]` with the old objects untouched), use FlashList with stable keys and memoised or compiled rows.

Also break up the work: append the new page with `startTransition` so React can yield, and if parsing plus normalising cannot be made small, process in chunks across frames. Re-record after each change; the target is no frame over 16.67 ms on the reference device, with the load-more spinner smooth throughout. Add `performance.measure` marks for parse and normalise so the numbers are tracked in production.

## Recap

- Three layers, three toolsets: React Native DevTools for JS and React, Xcode and Instruments for iOS native, Android Studio and Perfetto for Android native. Production needs crash reporting, symbolication and APM.
- React Native DevTools speaks CDP directly to Hermes on the device; default since 0.76, desktop app since 0.83. Breakpoints pause only the JS thread.
- Panels: Console, Sources, Network (fetch, XHR, WebSocket since 0.89, Image; Initiator; no throttling or mocking yet), Performance (JS samples, React tracks, network, User Timings, Frames and screenshots since 0.89), Memory (JS heap), React Components, React Profiler, React Suspense (React DevTools 8 in 0.89).
- Chrome remote debugging was removed because it ran JS in the wrong engine and could not support synchronous JSI calls. Flipper's React Native integration was removed in 0.74.
- Hermes sampling profiler: Performance panel in development, `react-native-release-profiler` for release builds (the old `profile-hermes` command is gone); view in Speedscope, Perfetto or Chrome.
- Android traces: find the UI thread, `mqt_v_js` (older: `mqt_js`) and RenderThread, use VSync highlighting; C++ trace sections appear in Perfetto since 0.89. Standalone systrace is gone.
- Release stacks like `p@1:132161` need the exact composed source map: on by default on Android, `SOURCEMAP_FILE` on iOS, `metro-symbolicate` locally, CI uploads for every build and OTA update.
- LogBox is development only; when DevTools is open the Console is the source of truth. Strip `console` calls in release.
