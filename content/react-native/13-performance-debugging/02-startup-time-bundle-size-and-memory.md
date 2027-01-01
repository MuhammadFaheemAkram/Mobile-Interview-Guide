---
title: Startup Time, Bundle Size & Memory
summary: What happens between the icon tap and an interactive React Native screen, how Hermes bytecode, inline requires and lazy loading cut startup, how to find bundle bloat with Expo Atlas and source maps, and how to find and fix memory leaks on the JS heap and in native code.
level: senior
tags: [react-native, performance, startup, tti, hermes, bundle-size, metro, inline-requires, expo-atlas, memory, leaks]
checked: 2026-12-23
---

## Overview

A banking app needs 3.4 seconds to show its login screen on a mid-range Android phone. The screen has two text fields and a button, so nobody can explain the wait. A startup trace can: 600 ms of it go to a chart library that only the statements screen uses.

```tsx
// RootNavigator.tsx
import { LoginScreen } from './LoginScreen';
import { StatementsScreen } from './StatementsScreen'; // imports the chart library
```

In an Expo project with default settings, both files run before the first render, together with everything they import. Users pay for the charts at every cold start, even on days when they never open a statement. How do you keep the screen in the app and its cost out of the startup?

After rendering, senior interviews ask about three things:

1. **Startup**: how long from the user tapping the icon to a screen they can use? React Native adds a phase that native apps do not have: loading and running the JavaScript bundle.
2. **Size**: how big is the app to download, and how big is the JS bundle that must be loaded at startup? These are related but not the same thing.
3. **Memory**: how much does the app use, does it grow over time, and will the OS kill it? An out-of-memory kill often produces no crash report, so it hides as "users say the app restarts".

A senior answer breaks startup into phases, names the tool that measures each one, and explains why Hermes bytecode and lazy module evaluation matter. It also covers leak investigations, measurement in production, and how to stop the numbers from creeping back up.

> [!NOTE]
> **Coming from Flutter or iOS:** a Flutter release build compiles Dart ahead of time to machine code, so there is no "load the program" phase beyond mapping the snapshot. A native iOS app has pre-main (dyld, initialisers) and post-main work. React Native has the native phases of both platforms **plus** creating a JS runtime, loading Hermes bytecode and evaluating the modules your entry point imports. Most React Native startup wins come from that extra phase.

## How it works under the hood

### The phases of a cold start

```mermaid
flowchart LR
  A["Process start and native init"] --> B["Create Hermes runtime"]
  B --> C["Load bytecode bundle"]
  C --> D["Evaluate modules and registerComponent"]
  D --> E["runApplication: first React render"]
  E --> F["Commit, layout, mount"]
  F --> G["First frame"]
  G --> H["Data loaded: interactive"]
```

1. **Native launch.** The OS creates the process. On iOS this includes dyld loading frameworks and static initialisers before `main`, then the app and scene delegates. On Android, `Application.onCreate` and the first `Activity`. Anything third-party SDKs do here (crash reporters, analytics, push, maps) is paid before React Native even starts.
2. **React Native host setup.** The React host is created, the Hermes runtime is initialised and core infrastructure (the scheduler, the Fabric renderer, the TurboModule registry) is set up. In bridgeless mode (always on in 0.89) there is no bridge to initialise. TurboModules are loaded lazily on first use, so a module you never touch at startup costs nothing (covered in the TurboModules & Codegen topic).
3. **Bundle load.** In a release build, the bundle is **Hermes bytecode**, compiled at build time. Hermes memory-maps the file and reads pages on demand, so there is no parsing or compilation on the device.
4. **Module evaluation.** The bundle is a registry of module factory functions. Requiring the entry file runs its factory, which requires its dependencies, and so on. Every module reached through static imports from the entry runs its **top-level code** now: creating objects, registering things, building style sheets, initialising SDKs. `AppRegistry.registerComponent` runs during this phase.
5. **First render.** Native calls `runApplication`; React renders the root component tree on the JS thread, Fabric commits, Yoga lays out and the UI thread mounts native views.
6. **First frame, then interactive.** The first frame is often a splash or skeleton. The app is **interactive** when real content is shown and responds to input, which usually depends on network or storage.

### Metrics and what they mean

| Metric | Measures | Where it comes from |
| --- | --- | --- |
| Cold start | Process not running, caches cold | Platform launch metrics, device benchmarks |
| Warm start | iOS: the process ended recently and much is still in memory. Android: usually the process is alive but the activity is created again | Platform launch metrics |
| Hot start / resume | App in the background, brought forward | Mostly a resume, not a launch; no bundle load |
| Bundle load | Loading and evaluating the JS bundle | Marks around the run of the JS bundle |
| Time to first render | Native launch end to root component's first render | Marks in your app |
| TTID (Android time to initial display) | Process start to first frame | Logcat "Displayed" line, Android vitals |
| TTI / TTFD (time to full display) | Until the app is usable | Only your app knows: you must signal it, for example `reportFullyDrawn()` on Android |

Libraries such as `react-native-performance` expose marks like `nativeLaunchStart`, `runJsBundleStart`, `runJsBundleEnd` and `contentAppeared`, which split native launch, bundle load and first render. On iOS, MetricKit's `MXAppLaunchMetric` and the Xcode Organizer give production launch histograms; on Android, Android vitals and the "Displayed" and "Fully drawn" Logcat lines do.

> [!WARNING]
> Time zero is never the icon tap. On iOS, prewarming can start your process before the user taps, and on Android a background process start (a push, a broadcast receiver) can make "cold start" look long or short. Use platform-defined metrics for launch, and your own marks for the parts after the bundle starts running.

### Why Hermes bytecode helps

Without precompilation, a JS engine must read the source, parse it into an AST and compile it before running anything: a cost proportional to bundle size. Hermes moves that to build time. The release bundle is bytecode, and Hermes:

- **Skips parsing and compiling on device.** Startup cost no longer scales with the total size of the code, only with what you execute.
- **Memory-maps the bytecode file.** Pages are read when touched, and the OS can drop them under memory pressure and read them again, because they are clean file-backed pages.
- **Uses less memory** than JIT engines, which keep compiled machine code and profiling data.

Hermes V1 is the default engine since React Native 0.84. In **development**, Metro serves plain JavaScript and Hermes compiles it on the device, which is one reason development startup is much slower than release and should never be used for startup numbers. The engine itself is covered in the JSI & Hermes topic.

> [!TRAP]
> "Hermes bytecode makes the bundle smaller." Not necessarily. Bytecode files are often larger than the minified JavaScript they came from. The gain is that the device does not parse or compile it, and that it is loaded on demand. Bytecode also compresses less well than JavaScript text, so the download gets larger too, not smaller.

### Module evaluation is the hidden cost

Static `import` statements are hoisted: when module A imports B, C and D at the top, all three are evaluated before A's body runs. From the entry file, the transitive import graph of your whole app can be evaluated before the first render, including screens the user will not open in this session.

Three ways to defer it:

- **Inline requires.** A Metro transform that moves `require` calls from the top of a module to where the imported binding is first used. The module is then evaluated on first use instead of at startup. With the React Native Community CLI, `require` calls are inlined automatically; Expo projects do not inline them by default, and you enable it with `inlineRequires: true` in `getTransformOptions` in `metro.config.js`.
- **`React.lazy` and dynamic `import()`.** Lazy-load screen-level components so adding a screen does not add to startup. The component's module runs the first time it renders.
- **Manual `require`** inside a function, for an expensive module needed only in one code path.

What happens to `import()` depends on the mode. In **development**, Metro can serve each lazy `import()` as a separate bundle on demand, which speeds up the development server (0.89 with Metro 0.88 cut dev server memory for each lazy bundle by about 95%). In a **native release build**, the code is still in the single bundle by default; the saving is that it is **not evaluated** until needed. Expo Router's async routes work the same way: on native they are experimental and development only, and production native builds load routes synchronously.

> [!TRAP]
> "Lazy loading reduces the bundle size." On native, usually not: everything is still in one bytecode file. Lazy loading reduces **startup work** (module evaluation) and memory for code never run. Splitting into separately downloaded chunks is a web technique.

The catch with all three: **module side effects**. If a module patches a global, registers a handler or initialises an SDK at the top level, deferring its evaluation changes when (or whether) that happens. Code that relied on evaluation order can break. Keep modules side-effect free and put initialisation in explicit functions that you call on purpose.

### Startup work in your own code

After the bundle, most slow startups are self-inflicted. The usual list:

- **Synchronous storage reads** of large blobs, such as rehydrating a 5 MB persisted Redux state before the first render.
- **Waterfalls**: refresh token, then fetch the user, then fetch feature flags, then fetch the home feed, one after another.
- **SDK initialisation** in `Application.onCreate`, the app delegate or at module top level: analytics, crash reporting, payments, maps, chat, A/B testing, each a few tens of milliseconds.
- **Fonts and assets** loaded before showing anything.
- **Rendering the whole app** at once: tab navigators that mount every tab, a home screen with several heavy carousels.
- **Polyfills** for things Hermes already supports.

The fixes are a strategy, not one trick: render a useful shell from cached data immediately, fetch in parallel, defer everything that is not needed for the first screen until after the first frame or idle time, lazy-load screens, and move SDK initialisation to first use where the SDK allows it.

### Native startup costs

React Native apps are native apps, so native startup advice applies:

- **iOS**: every dynamic framework costs launch time. `use_frameworks!` in a Podfile (projects still on CocoaPods) turns pods into dynamic frameworks; prefer static linking unless a library requires dynamic. Avoid work in `+load` and static initialisers. Since 0.84, React Native's iOS core ships as **precompiled binaries** by default; that speeds up builds, not launch.
- **Android**: keep `Application.onCreate` lean, use R8 in release, avoid synchronous disk or network work on the main thread during launch, and consider Baseline Profiles for your own Kotlin code paths.
- Measure native launch separately from JS. If native launch is 600 ms before the first JS runs, no amount of inline requires will fix it.

### Bundle size and app size

"Size" means two different things, and interviewers notice when you mix them up:

| | JS bundle size | App download and install size |
| --- | --- | --- |
| What it is | The Hermes bytecode file built by Metro | Store package: native code per CPU architecture, assets, fonts, the JS bundle |
| Affects | Startup (what gets evaluated), memory, OTA update download size | Install conversion, update size, storage |
| Analyse with | Expo Atlas, source-map-explorer on the bundle's source map | Android Studio APK Analyzer, Play Console size reports, App Store Connect size report, App Thinning size report |
| Typical bloat | Whole libraries for one function, date libraries with every locale, barrel files, duplicated package versions, large JSON or SVG inlined as JS, polyfills | Unused native libraries, every ABI in one APK, uncompressed images, full icon fonts, debug symbols shipped |

On Android, publish an **Android App Bundle** so each device downloads only its CPU architecture and screen density, and enable R8 minification and resource shrinking (`enableProguardInReleaseBuilds` and `shrinkResources` in `android/app/build.gradle`). On iOS, App Thinning delivers only the slices and assets a device needs.

**Tree shaking.** Metro historically did not remove unused exports. Expo CLI offers tree shaking as an opt-in feature built on its ES module support (`experimentalImportSupport` has been on by default in Expo since SDK 54); check its current status for your SDK before relying on it. In any toolchain, prefer direct imports (`import debounce from 'lodash/debounce'`) and libraries that are modular by design.

**Analysing a bundle.**

- **Expo Atlas** visualises every module in the bundle with its size and why it was included. Run the dev server with `EXPO_ATLAS=true` (add `--no-dev` to see production mode) and open it from the dev tools plugin menu, or export and open the file with `npx expo-atlas`.
- **source-map-explorer** works for any Metro bundle: build the release bundle with a source map and point the tool at both files (with `--no-border-checks`, or it rejects Metro's map). It attributes bytes to source files and packages.

### Memory: where it goes

An RN app's memory is the sum of several pools, and each has its own tool:

| Pool | What lives there | Tool |
| --- | --- | --- |
| JS heap (Hermes) | Objects, arrays, closures, strings, caches in JS | DevTools Memory panel: heap snapshots, allocation timeline |
| Native views | The mounted view hierarchy, including screens kept alive in stacks | Xcode view debugger and Memory Graph, Android Studio Layout Inspector |
| Images | Decoded bitmaps: width x height x 4 bytes each | Instruments Allocations, Android Studio Memory Profiler |
| Native modules and SDKs | Caches, buffers, native objects held by JS references | Xcode Memory Graph, Instruments Leaks, Android heap dump, LeakCanary |
| Bytecode | Memory-mapped, clean, reclaimable pages | Usually not your problem |

Hermes uses a generational, mostly concurrent garbage collector (Hades). Short-lived objects are cheap; objects that survive go to the old generation and are collected less often. A JS **leak** is memory that is still **reachable** from a root (a global, a module-level variable, a live closure, a registered listener) but no longer needed. The GC cannot free reachable memory, however old.

Common React Native leak sources:

- Subscriptions not removed: `AppState`, `Keyboard`, `Dimensions`, `NetInfo`, `Linking`, event emitters from native modules, WebSocket handlers. In React, a missing effect cleanup.
- Timers: a `setInterval` never cleared keeps its closure, and everything the closure references, alive.
- Module-level caches without a bound: a `Map` of user id to profile that grows forever, memoisation helpers with no eviction.
- Navigation stacks: screens under the top of a native stack stay mounted. Pushing "Product" 50 times without popping keeps 50 product screens, their state and their images alive.
- Closures capturing large objects: a callback stored in a global registry that captured an entire API response.
- Native side: a native module holding a strong reference to a callback or view, or a retain cycle in Swift or Objective-C code, which the JS heap tools cannot see.

> [!NOTE]
> **Coming from Flutter or iOS:** the JS heap behaves like the Dart heap: garbage collected, leaks are reachable-but-unwanted objects, and the snapshot-compare workflow in the DevTools Memory panel is the same idea as Flutter DevTools' memory diff or Instruments' Mark Generation. Native leaks in modules are classic ARC retain cycles on iOS and found with the Memory Graph Debugger.

### OS limits

- **iOS** terminates apps that exceed a per-device memory limit (jetsam). There is no crash log in the usual sense; MetricKit's `MXAppExitMetric` and the Organizer report memory-limit terminations.
- **Android** kills background processes first, and a foreground app that exhausts the Java heap throws `OutOfMemoryError`, often while decoding a bitmap. Native memory (including Hermes and image buffers in newer Android versions) counts towards the process total that the low-memory killer watches.

Both platforms warn before killing. React Native surfaces the iOS memory warning through `AppState`'s `memoryWarning` event, which is the place to drop caches. On Android, React Native 0.89 does not send that event: the equivalent signal is `onTrimMemory` in native code, which you would have to forward to JavaScript yourself.

## Code examples

### Lazy-load heavy screens

```tsx
import { lazy, Suspense, type ComponentType } from 'react';
import { ActivityIndicator } from 'react-native';
import { createNativeStackNavigator } from '@react-navigation/native-stack';

// These modules (and everything they import) are not evaluated at startup.
// They run the first time the screen renders.
const ReportsScreen = lazy(() => import('./screens/ReportsScreen'));
const SettingsScreen = lazy(() => import('./screens/SettingsScreen'));

import { HomeScreen } from './screens/HomeScreen'; // first screen: keep it eager

const Stack = createNativeStackNavigator();

function withSuspense<P extends object>(Component: ComponentType<P>) {
  return function Suspended(props: P) {
    return (
      <Suspense fallback={<ActivityIndicator style={{ flex: 1 }} />}>
        <Component {...props} />
      </Suspense>
    );
  };
}

const LazyReports = withSuspense(ReportsScreen);
const LazySettings = withSuspense(SettingsScreen);

export function RootStack() {
  return (
    <Stack.Navigator>
      <Stack.Screen name="Home" component={HomeScreen} />
      <Stack.Screen name="Reports" component={LazyReports} />
      <Stack.Screen name="Settings" component={LazySettings} />
    </Stack.Navigator>
  );
}
```

The screen modules must have a default export for `lazy`. Keep them free of top-level side effects, or lazy loading will change when those side effects run.

### Enable inline requires in an Expo project

```javascript
// metro.config.js
const { getDefaultConfig } = require('expo/metro-config');

const config = getDefaultConfig(__dirname);

config.transformer.getTransformOptions = async () => ({
  transform: {
    // Expo's default. This function replaces the default one, so repeat it.
    experimentalImportSupport: true,
    // Move require() calls to the point of first use, so modules are
    // evaluated lazily instead of all at startup.
    inlineRequires: true,
  },
});

module.exports = config;
```

If a module must run early because of side effects (polyfills, a global error handler), keep it out of inlining with `inlineRequires: { blockList: { ... } }` or `nonInlinedRequires`, as the React Native docs describe, or better, make its initialisation explicit.

### Remove module side effects

```typescript
// Before: analytics.ts runs network setup and reads storage the moment
// anything imports it, even a type-only helper.
//
// import { Analytics } from 'some-analytics-sdk';
// export const analytics = new Analytics({ key: API_KEY }); // side effect at import time

// After: nothing happens at import time. The app decides when to initialise.
import type { Analytics as AnalyticsClient } from 'some-analytics-sdk';

let client: AnalyticsClient | null = null;

export async function initAnalytics(apiKey: string): Promise<void> {
  if (client) return;
  // Load the SDK module only when we initialise it.
  const { Analytics } = await import('some-analytics-sdk');
  // ??= because a second call may have finished while this one was loading.
  client ??= new Analytics({ key: apiKey });
}

export function track(event: string, props?: Record<string, unknown>): void {
  // Events before init are dropped here; a real implementation would queue them.
  client?.track(event, props);
}
```

### Defer non-critical work until after the first screen

```tsx
import type { ReactNode } from 'react';
import { NavigationContainer } from '@react-navigation/native';
import { initAnalytics } from './analytics';

function runWhenIdle(task: () => void, timeoutMs = 2000): () => void {
  // requestIdleCallback runs when the JS thread has spare time;
  // the timeout guarantees it runs eventually on a busy device.
  const id = requestIdleCallback(task, { timeout: timeoutMs });
  return () => cancelIdleCallback(id);
}

export function App({ children }: { children: ReactNode }) {
  return (
    <NavigationContainer
      onReady={() => {
        // The navigator has rendered its first screen.
        performance.mark('app:first-screen');
        runWhenIdle(() => {
          initAnalytics(ANALYTICS_KEY).catch(reportError);
          prefetchSecondaryData().catch(reportError);
          warmImageCache().catch(reportError);
        });
      }}
    >
      {children}
    </NavigationContainer>
  );
}

declare const ANALYTICS_KEY: string;
declare function prefetchSecondaryData(): Promise<void>;
declare function warmImageCache(): Promise<void>;
declare function reportError(error: unknown): void;
```

### Show cached content first, refresh in parallel

```tsx
import { useEffect, useState } from 'react';
import { createMMKV } from 'react-native-mmkv';

const storage = createMMKV({ id: 'home-cache' });

type Feed = { items: { id: string; title: string }[]; fetchedAt: number };

export function useHomeFeed() {
  // MMKV reads are synchronous and fast for small values, so the first
  // render can already show yesterday's feed instead of a spinner.
  const [feed, setFeed] = useState<Feed | null>(() => {
    const cached = storage.getString('feed');
    return cached ? (JSON.parse(cached) as Feed) : null;
  });

  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;

    async function loadFeed() {
      try {
        const res = await fetch('https://api.example.com/feed', { signal });
        if (!res.ok) return; // an error body must not replace the cached feed
        const fresh = (await res.json()) as Feed;
        if (signal.aborted) return;
        storage.set('feed', JSON.stringify(fresh));
        setFeed(fresh);
        performance.mark('home:fresh-content'); // our own TTI signal when there was no cache
      } catch {
        /* offline or aborted: keep cached content; surface errors elsewhere */
      }
    }

    // Start both together instead of a waterfall: neither depends on the other,
    // and a failed flags request does not throw the feed away.
    void loadFeed();
    void loadFlags(signal);
    return () => controller.abort();
  }, []);

  return feed;
}

declare function loadFlags(signal: AbortSignal): Promise<void>; // handles its own errors
```

The MMKV API shown (`createMMKV`) is the v4 API; older code uses `new MMKV()`. Storage choices are covered in the Storage topic.

### Analyse the bundle

```bash
# Expo: record bundle information while running a production-mode dev server
EXPO_ATLAS=true npx expo start --no-dev
# then press Shift+M in the terminal and open Expo Atlas from the dev tools plugins

# Expo: analyse an exported release bundle
EXPO_ATLAS=true npx expo export --platform android
npx expo-atlas .expo/atlas.jsonl

# Community CLI: build a release bundle with a source map, then explore it
npx react-native bundle \
  --platform android \
  --dev false \
  --entry-file index.js \
  --bundle-output /tmp/index.android.bundle \
  --sourcemap-output /tmp/index.android.bundle.map
# Without the flag the tool stops at Metro's map with "generated column Infinity"
npx source-map-explorer /tmp/index.android.bundle /tmp/index.android.bundle.map --no-border-checks
```

Analyse the JavaScript bundle before Hermes compilation: the source map maps JS bytes to files, which is what you want to attribute size to packages.

### Shrink the Android package

```groovy
// android/app/build.gradle
def enableProguardInReleaseBuilds = true // R8 minification for release

android {
    buildTypes {
        release {
            minifyEnabled enableProguardInReleaseBuilds
            shrinkResources enableProguardInReleaseBuilds // remove unused resources
            proguardFiles getDefaultProguardFile("proguard-android-optimize.txt"), "proguard-rules.pro"
            signingConfig signingConfigs.release
        }
    }
}
```

Libraries that use reflection need keep rules; test release builds after enabling R8, because missing rules crash only in release.

### A leak and its fix

```tsx
import { useEffect, useState } from 'react';
import { AppState } from 'react-native';

// Leak 1: a module-level cache that grows forever.
const profileCache = new Map<string, Profile>(); // every profile ever viewed stays reachable

// Fix: a small LRU cache with a hard limit.
class LruCache<K, V> {
  private map = new Map<K, V>();
  constructor(private readonly limit: number) {}
  get(key: K): V | undefined {
    const value = this.map.get(key);
    if (value !== undefined) {
      this.map.delete(key); // move to most recently used
      this.map.set(key, value);
    }
    return value;
  }
  set(key: K, value: V): void {
    this.map.delete(key);
    this.map.set(key, value);
    if (this.map.size > this.limit) {
      const oldest = this.map.keys().next().value as K; // Map keeps insertion order
      this.map.delete(oldest);
    }
  }
  clear(): void {
    this.map.clear();
  }
}
export const profiles = new LruCache<string, Profile>(200);

// Leak 2: a listener and an interval without cleanup.
// Pass a stable onTick (useCallback): a new function on every render restarts the interval.
export function usePolling(onTick: () => void) {
  const [state, setState] = useState<string | null | undefined>(AppState.currentState);

  useEffect(() => {
    const sub = AppState.addEventListener('change', setState);
    // Drop caches when the OS warns about memory (iOS memory warnings).
    const memorySub = AppState.addEventListener('memoryWarning', () => profiles.clear());
    return () => {
      sub.remove(); // without this, every mount adds another listener
      memorySub.remove();
    };
  }, []);

  useEffect(() => {
    if (state !== 'active') return; // do not poll in the background
    const id = setInterval(onTick, 30_000);
    return () => clearInterval(id); // without this, the closure and onTick live forever
  }, [state, onTick]);
}

type Profile = { id: string; name: string; avatarUrl: string };
```

## Pitfalls and interview traps

> [!TRAP]
> "I measured startup in development and it was 4 seconds." Development builds load unminified JavaScript from Metro, compile it on device, run development checks and render twice in Strict Mode. Startup numbers only mean something in a release build, on a real device, ideally a mid-range Android phone.

> [!TRAP]
> "We lazy-load screens, so our bundle is smaller." On native, `import()` code stays in the single bundle in release. Lazy loading saves startup evaluation time and memory for code never run. To make the bundle smaller you must remove code.

> [!TRAP]
> "Hermes bytecode is smaller than JavaScript." Often it is larger. Hermes wins on startup because there is no parsing or compiling on device and the file is memory-mapped.

> [!WARNING]
> Inline requires and lazy loading change the order and timing of module evaluation. A module that sets up a global, patches `console` or registers a background task at top level may run later or never. Make side effects explicit before turning these on, and test release builds.

> [!TRAP]
> "Our splash screen hides startup, so startup is fine." A splash screen held until data loads moves the problem: the platform's time to initial display looks good while time to interactive is bad. Measure TTI with your own signal and show cached content early.

> [!TRAP]
> "The JS heap is 40 MB, so the app uses 40 MB." The JS heap is one pool. Decoded images, native views and SDK buffers are often larger. A 4000 x 3000 photo decoded at full size is about 48 MB on its own. Look at the process footprint in Xcode or Android Studio, not only the JS heap.

> [!WARNING]
> Screens under the top of a native stack stay mounted. Deep linking into "product, related product, related product..." can keep dozens of screens with images alive. Cap the depth, use `push` versus `navigate` deliberately, or replace screens when it makes sense.

> [!TRAP]
> "Leaks are not possible in a garbage-collected language." Garbage collection frees unreachable memory. A forgotten listener, interval, global cache or closure keeps memory reachable, so it is never freed.

## Interview questions

### Q1. Walk me through what happens during a React Native cold start.

The OS starts the process and the native side runs first: on iOS dyld, static initialisers and the app and scene delegates; on Android `Application.onCreate` and the first activity. Third-party SDKs initialised there are paid now.

Then React Native creates the React host and the Hermes runtime, and sets up the renderer and the TurboModule registry; in bridgeless mode there is no bridge, and TurboModules load lazily on first use. Hermes memory-maps the precompiled bytecode bundle. Requiring the entry module evaluates it and everything it statically imports, transitively, which is where large apps spend a lot of time, and `registerComponent` runs. Native calls `runApplication`, React renders the root tree, Fabric commits, Yoga lays out and the UI thread mounts views, giving the first frame. Interactive comes later, when real data is on screen. I would measure each of those phases separately, because the fixes are completely different.

### Q2. Why does Hermes improve startup?

Because it moves parsing and compiling from the device to the build. A traditional engine reads the whole bundle, parses it into an AST and compiles it before running anything, so startup grows with total code size. Hermes ships bytecode, compiled by `hermesc` at build time. On device, Hermes memory-maps the file and reads only the pages it touches, so startup grows with what you execute, not with what you ship. It also has no JIT, so there is no warm-up or compiled-code memory, which suits mobile devices with limited memory.

The nuance: Hermes V1 is the default since 0.84, and it does not make the bundle smaller. In development Hermes compiles plain JavaScript on device, so development startup tells you nothing about release.

### Q3. What are inline requires and why do they help?

Metro bundles every module as a factory function, and a module runs the first time something requires it. Static imports are hoisted to the top, so importing a screen at the top of the navigator file evaluates that screen and its whole dependency tree at startup.

The inline requires transform rewrites `require` calls so they happen where the imported binding is first used. A module imported by a settings screen is then evaluated when the settings screen first uses it. That cuts startup work without changing your source. The Community CLI inlines `require` calls automatically; in Expo you enable `inlineRequires: true` in `metro.config.js`.

The risk is side effects: if a module does work at top level that other code silently depends on, deferring it changes behaviour. That is why I pair inline requires with a rule that modules have no top-level side effects.

### Q4. What is the difference between lazy loading on the web and in a React Native release build?

On the web, `import()` usually creates a separate chunk that the browser downloads on demand, so lazy loading reduces the initial download. In a React Native release build, the code for `import()` is in the same single bytecode bundle by default. Nothing is downloaded later. What lazy loading saves is **evaluation**: the module's top-level code, and everything it imports, does not run until the lazy component renders or the import executes.

In development, Metro can serve lazy imports as separate bundles, which makes the dev server faster; Expo Router's async routes on native are development only. So I describe `React.lazy` in React Native as a startup and memory optimisation, not a download optimisation.

### Q5. How do you measure startup time properly?

Break it into phases and use the right source for each. For native launch I use platform metrics: Android vitals and the Logcat "Displayed" line for time to initial display, and on iOS MetricKit launch histograms and the Organizer. For the JS phases I use marks: native launch start, bundle run start and end, first content rendered, and my own "interactive" mark when real data is on screen, from a library like `react-native-performance` or `performance.mark`. On Android, calling `reportFullyDrawn()` at that point feeds the platform's time to full display.

For local investigation, a release build on a mid-range Android device, cold start after force stop, repeated several times with medians. For regression protection, an automated benchmark on real devices in CI or nightly. And always compare TTI with first render: a big gap means work after render (data waterfalls); a small gap means bundle load or native launch dominate.

### Q6. A cold start takes 3.5 seconds on a mid-range Android phone. How do you bring it down?

First measure the split. Suppose native launch is 700 ms, bundle load and module evaluation 1,100 ms, first render 400 ms, and data to interactive 1,300 ms.

Native: profile `Application.onCreate` and move SDK initialisation to first use or after the first frame; remove unused native libraries. Module evaluation: profile it with the Hermes sampling profiler or the Performance panel, enable inline requires, lazy-load every screen except the first, and remove top-level side effects; large wins usually come from a few heavy modules such as a charting library or a giant translations JSON imported eagerly. First render: render a light shell, do not mount all tabs, defer carousels. Data: show cached content from storage synchronously, parallelise requests instead of waterfalls, and avoid blocking on a token refresh when the cached token is still valid.

Then lock it in with a startup benchmark in CI and a production dashboard. Getting 3.5 s to under 2 s in that kind of app is realistic.

### Q7. How do you find what is in the JS bundle?

With a bundle analyser that maps bytes back to source files and packages. In Expo, Expo Atlas: run with `EXPO_ATLAS=true`, in production mode with `--no-dev` or on an export, and browse modules by size, see why each was included and spot duplicates. In a Community CLI app, build a release bundle with `--sourcemap-output` and run `source-map-explorer` on the bundle and its map.

What I look for: one big library used for one function, date or i18n libraries bundling every locale, two versions of the same package, large JSON or SVG compiled into JS, polyfills that Hermes does not need, and barrel files that pull in a whole folder. Then I fix by importing directly, replacing libraries, deduplicating versions in the lockfile or moving data out of the bundle.

### Q8. What is the difference between JS bundle size and app size, and which matters more?

The JS bundle is the Hermes bytecode file. Its size affects how much can be evaluated at startup, memory, and the download size of OTA updates. App size is the store package: native code for each architecture, assets, fonts and the bundle. It affects install conversion, update downloads and storage.

Which matters more depends on the problem. For startup, it is not bundle size directly but how much of it runs at startup. For store conversion in markets with expensive data, app size matters a lot; there the wins are usually native: Android App Bundles so devices get only their architecture and density, R8 and resource shrinking, removing unused native SDKs, compressing images and subsetting fonts. For OTA-heavy teams, bundle size matters because every update downloads it.

### Q9. What does this module do to startup, and how would you fix it?

```typescript
// i18n.ts
import en from './locales/en.json';
import de from './locales/de.json';
import ar from './locales/ar.json';
import ja from './locales/ja.json';
// ...30 more locales

export const translations = { en, de, ar, ja /* ... */ };
```

Every locale's JSON is compiled into the bundle and, because these are static imports in a module the app imports at startup, all of them are evaluated and turned into objects at startup, even though the user needs one. That costs evaluation time and memory.

I would load only the active locale: a map of locale to a function that requires the file, `{ en: () => require('./locales/en.json'), ... }`, and call it once the locale is known. That still keeps all locales in the bundle; if bundle size also matters, ship only the default locale in the bundle and download others on demand, cached in storage, or deliver them with the OTA update for that language.

### Q10. How do you find a memory leak in the JavaScript heap?

I reproduce it with a repeatable action, for example opening and closing a screen ten times, and use the Memory panel in React Native DevTools. Take a heap snapshot at a baseline, do the action several times, force a garbage collection, take a second snapshot, repeat the action, and take a third. Then compare snapshots: objects allocated between the first and second snapshots that are still alive in the third are leak candidates.

For a candidate, the **Retainers** view shows the path from a GC root to the object, which is the answer: a listener registered on a module-level emitter, an interval's closure, a module-level `Map`, a navigation state holding params. The allocation timeline is useful too, to see memory that grows with each repetition. Then I fix the reference, usually a missing effect cleanup or an unbounded cache, and repeat the test to confirm the growth is gone.

### Q11. The JS heap is stable but the app is still killed for memory. What next?

Then the memory is outside the JS heap, and I look at the whole process. On iOS, Xcode's memory gauge and Instruments Allocations show the footprint; the Memory Graph Debugger shows native objects and retain cycles. On Android, Android Studio's Memory Profiler shows Java, native and graphics memory separately and can take a heap dump; LeakCanary catches leaked activities and views in debug builds.

The usual culprits: images decoded at full resolution (a camera photo can be 48 MB as a bitmap), too many screens kept mounted in navigation stacks, a native SDK cache, video players not released, or a native module holding strong references to callbacks or views. Fixes: request or resize images to display size and use a caching image library with memory limits, pop or replace screens, release native resources in cleanup, and listen for memory warnings to drop caches.

### Q12. What is wrong with this code?

```tsx
function LiveScore({ matchId }: { matchId: string }) {
  const [score, setScore] = useState<Score | null>(null);
  useEffect(() => {
    const socket = new WebSocket(`wss://scores.example.com/${matchId}`);
    socket.onmessage = e => setScore(JSON.parse(e.data));
    setInterval(() => socket.send('ping'), 10_000);
  }, [matchId]);
  return <ScoreView score={score} />;
}
```

The effect has no cleanup. Each time `matchId` changes or the component unmounts, the old socket stays open and keeps calling `setScore` on an unmounted or wrong instance, and the interval keeps running forever with a closure that holds the socket. Navigating between ten matches leaves ten sockets and ten intervals alive: a memory leak, wasted battery and data, and possible stale updates showing the wrong match.

The fix is to return a cleanup that clears the interval and closes the socket, and to ignore messages after cleanup:

```tsx
useEffect(() => {
  const socket = new WebSocket(`wss://scores.example.com/${matchId}`);
  let active = true;
  socket.onmessage = e => {
    if (active) setScore(JSON.parse(String(e.data)) as Score);
  };
  const ping = setInterval(() => {
    if (socket.readyState === WebSocket.OPEN) socket.send('ping'); // send throws while connecting
  }, 10_000);
  return () => {
    active = false;
    clearInterval(ping);
    socket.close();
    setScore(null); // do not show the old match's score under the new one
  };
}, [matchId]);
```

### Q13. How do images affect memory, and what do you do about it?

A decoded image takes width times height times four bytes, regardless of the file size. A 12-megapixel photo is about 48 MB decoded, even if the JPEG is 3 MB. Showing a grid of full-resolution photos as thumbnails can use hundreds of megabytes and get the app killed.

So I request images at display size from the server or a CDN, use a library like `expo-image` that downsamples and has memory and disk caches with limits, avoid keeping many large images mounted (virtualised grids, popping screens), and clear the memory cache on memory warnings. For user-picked photos, I resize them before display or upload. Images are covered in detail in the Images, Media & Assets topic.

### Q14. What is the startup cost of third-party SDKs and how do you control it?

Each SDK can cost tens to hundreds of milliseconds: native initialisation in `Application.onCreate` or the app delegate, reading configuration from disk, starting threads, sometimes network calls, and on the JS side evaluating its module and any top-level setup. Ten SDKs initialised eagerly is a common reason a React Native app starts slowly.

Control it with a policy: an inventory of SDKs with an owner and a measured startup cost, a rule that SDKs initialise lazily or after the first frame unless they must run first (a crash reporter is the usual exception, since it must catch startup crashes), and a review step for adding new ones. Measure the cost of each with a startup trace before and after. Removing an SDK nobody uses any more is the cheapest optimisation there is.

### Q15. How do you measure and reduce startup cost from rehydrating persisted state?

Measure the time from bundle start to "store ready" with marks; in many apps it is hundreds of milliseconds because a large serialised state is read from AsyncStorage asynchronously and parsed in one go before anything renders.

Reductions: persist less (only what must survive restarts, not server data that a query cache can refetch); split the persisted state so the first screen needs only a small part; use a fast synchronous store like MMKV for small, critical values so the first render can use them immediately; rehydrate the rest after the first frame; and for large data, use a database and query what the screen needs instead of loading everything into memory. A persisted server cache can be rehydrated lazily per query.

### Q16. How would you set and enforce startup and size budgets for a large team?

Pick a small number of metrics that reflect user experience: cold start to interactive on a reference mid-range Android device (p50 and p90), JS bundle size, and Android and iOS download size. Set budgets from current numbers with a margin, and agree them with product, because a budget is a trade-off conversation.

Enforce them automatically: CI builds a release bundle and fails or warns when bundle size grows by more than a threshold, with an Expo Atlas or source-map-explorer report attached so the author sees which package caused it; a nightly device benchmark measures startup and posts trends; production dashboards show startup by release and device class. New dependencies go through a light review that includes size and startup impact. The key is that the person who added 300 KB finds out in their pull request, not three months later.

### Q17. Startup got 400 ms slower after an upgrade. How do you find out why?

Compare like for like: release builds of the old and new versions on the same device, cold start, several runs, with the same phase marks. That tells me which phase regressed. If native launch regressed, I take native traces (Instruments App Launch, an Android Studio system trace) of both and compare initialisation. If bundle evaluation regressed, I compare Hermes sampling profiles of startup and bundle analyses for size changes, looking for a dependency that now pulls in more code, a module that lost its lazy loading, or a configuration change such as inline requires being turned off by a new Metro config. If first render regressed, the React performance tracks show which components got slower.

Then I bisect if needed: upgrades often bring many changes at once, so reverting pieces in a branch narrows it quickly.

### Q18. How does Flutter's or a native app's startup compare, and how do you explain the difference to a product manager?

A Flutter release build runs AOT-compiled Dart, and a native app runs compiled Swift or Kotlin, so neither has a phase where it loads and evaluates a JavaScript program. React Native adds runtime creation, bytecode loading and module evaluation. With Hermes, bytecode, lazy modules and a lean first screen, that extra phase is usually a few hundred milliseconds on mid-range Android, and the bigger costs are usually shared by all three: native SDK initialisation, data waterfalls and rendering too much at once.

To a product manager I would say: the framework adds a modest, fixed cost that we control with good engineering; most of our startup time is in things we chose, like SDKs and network calls, and here are the three changes that would save the most, with numbers.

## Problem solving

### Problem 1: Make startup lazy without breaking anything

Your `index.js` imports `App`, which imports every screen, a 400 KB charting library used on one screen, a full date library with all locales, and `services/analytics.ts`, which initialises the SDK at the top level. Lay out the changes and the order you would make them in.

#### Solution

1. **Measure first.** Add `performance.mark` at bundle start, first render and interactive; record a release cold start on a mid-range Android device and a Hermes sampling profile of startup to see which modules cost the most.
2. **Remove top-level side effects.** Change `analytics.ts` to export an `initAnalytics()` function and call it after the first screen with `requestIdleCallback`. Search for other modules that do work at import time (polyfills, global handlers) and make their initialisation explicit in the entry file, in a deliberate order.
3. **Lazy-load screens.** Convert all screens except the first to `React.lazy(() => import(...))` with a `Suspense` fallback. The charting library is now evaluated only when its screen opens.
4. **Enable inline requires** if your toolchain does not already, and test the release build end to end, especially startup, background tasks and deep links that open non-initial screens.
5. **Fix the date library**: replace it with `Intl` APIs that Hermes supports, or import a modular library's functions directly and load only the active locale.
6. **Measure again** and add a CI check: bundle size budget and a startup benchmark.

```typescript
// index.js stays tiny and explicit about what runs first
import { AppRegistry } from 'react-native';
import { installGlobalErrorHandler } from './src/bootstrap/errors'; // must run first, on purpose
import { App } from './src/App';
import { name as appName } from './app.json';

// Static imports above are evaluated before this line runs. With inline
// requires, App's module graph is evaluated later, when the callback below runs.
installGlobalErrorHandler();
AppRegistry.registerComponent(appName, () => App);
```

### Problem 2: Find the leak from a heap comparison

You open and close a "Chat thread" screen 10 times. The heap snapshot comparison shows 10 retained `ChatThreadScreen` fibers, 10 arrays of messages and 10 closures named `onMessage`. The retainer path of each closure is: `(GC roots)` > `chatSocket` (module-level) > `listeners` (Set) > `onMessage`. Explain and fix.

#### Solution

A module-level socket client keeps a `Set` of listeners. The screen adds `onMessage` when it mounts and never removes it. The closure captures the screen's state setter and its props, which keep the component's fiber, its message array and everything they reference reachable. Ten visits, ten listeners, ten screens' worth of memory, and every incoming message calls ten setters on unmounted components.

```tsx
import { useEffect, useState } from 'react';

type ChatMessage = { id: string; threadId: string; text: string };

// The socket client returns an unsubscribe function: make that the contract.
export const chatSocket = {
  listeners: new Set<(m: ChatMessage) => void>(),
  subscribe(listener: (m: ChatMessage) => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  },
};

export function useThreadMessages(threadId: string) {
  const [messages, setMessages] = useState<ChatMessage[]>([]);

  useEffect(() => {
    const unsubscribe = chatSocket.subscribe(m => {
      if (m.threadId === threadId) setMessages(prev => [...prev, m]);
    });
    return unsubscribe; // removes the listener on unmount and when threadId changes
  }, [threadId]);

  // After a switch of thread, the old thread's messages must not show under the new one.
  return messages.filter(m => m.threadId === threadId);
}
```

Verify by repeating the 10 visits and comparing snapshots: no retained `ChatThreadScreen` after closing. To catch the class of bug, add a development-only warning when a listener set grows past a threshold, and a test that mounts and unmounts the hook and asserts the set is empty.

### Problem 3: Budget a size regression

A pull request adds a PDF viewer library. CI reports the JS bundle grew by 1.2 MB and the Android download size by 9 MB. The feature is used by 3% of users. What do you recommend?

#### Solution

Break the numbers down first. The 9 MB download growth is almost certainly native: the library ships native PDF rendering for several CPU architectures. With an Android App Bundle, each device downloads only its own architecture, so check the per-device size in the Play Console or with bundletool, not the universal APK. The 1.2 MB JS growth affects OTA update size and, if imported eagerly, startup.

Options, from cheapest:

- **Lazy-load the screen** so the JS is never evaluated for the 97% who do not use it. This removes the startup cost but not the size.
- **Use the platform**: open PDFs with the system viewer or a web view, which costs almost nothing, if the product requirement allows it.
- **Pick a lighter library**, ideally one that uses the platform's built-in PDF renderers (PDFKit on iOS, `PdfRenderer` on Android) through a thin native module.
- **Accept the cost** if the feature is strategic, and record it against the size budget so the next addition is weighed against it.

The recommendation I would give: use the system viewer for the first release, measure usage, and invest in an in-app viewer only if the data shows it matters. The point in the interview is that size is a product trade-off, decided with numbers, not a fight between engineering and product.

## Recap

- Cold start = native launch, runtime creation, bytecode load, module evaluation, first render, then data to interactive. Measure each phase; the fixes differ.
- Hermes (V1, default since 0.84) precompiles to bytecode and memory-maps it: no parse or compile on device. It does not make the bundle smaller.
- Static imports evaluate the whole import graph at startup. Defer with inline requires (CLI default; enable in Expo), `React.lazy`/`import()` and manual `require`. Remove top-level side effects first.
- On native, lazy loading saves evaluation, not download: release builds ship one bundle. Expo Router async routes are dev-only on native.
- Most startup time is self-inflicted: SDK initialisation, storage rehydration, network waterfalls, rendering too much. Show cached content, parallelise, defer after the first frame.
- JS bundle size and app size are different. Analyse the bundle with Expo Atlas or source-map-explorer; shrink the app with App Bundles, R8, resource shrinking and fewer native SDKs.
- Memory = JS heap + native views + decoded images + native modules. Leaks are reachable-but-unneeded objects: missing cleanups, timers, unbounded caches, deep navigation stacks.
- Find JS leaks with the DevTools Memory panel (three snapshots, retainers); native leaks with Xcode Memory Graph, Instruments and Android Studio's profiler or LeakCanary. Drop caches on `memoryWarning` (iOS) or `onTrimMemory` (Android, native).
- Enforce budgets in CI and dashboards so regressions are caught in the pull request.
