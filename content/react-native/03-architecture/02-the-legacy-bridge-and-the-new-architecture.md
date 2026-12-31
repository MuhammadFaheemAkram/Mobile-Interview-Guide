---
title: The Legacy Bridge and the New Architecture
summary: How the old asynchronous bridge worked and why it limited React Native, what the New Architecture replaced it with, the timeline from 0.68 to New-Architecture-only 0.82 and legacy code removal, the interop layer, and how to plan a migration.
level: advanced
tags: [react-native, architecture, bridge, new-architecture, jsi, fabric, turbomodules, migration]
checked: 2026-12-23
---

## Overview

One line in an old checkout screen carries the comment "do not remove": `setTimeout(() => setHintVisible(true), 60)`. A new developer removes it and shows the hint at once. Now it flashes in the top left corner of the screen and then jumps under the promo code field, where it belongs.

```tsx
<View onLayout={(e) => setTop(e.nativeEvent.layout.y + e.nativeEvent.layout.height)}>
  <PromoCodeField />
</View>
{hintVisible && <Hint style={{ position: 'absolute', top }} />}
```

The 60 ms hid a limit of the old architecture. JavaScript could learn the position of a view only from an asynchronous message, and by the time it had answered with the right `top`, the hint was already on screen in the wrong place.

That message travelled over **the bridge**, which connected JavaScript and native code for React Native's first seven years: an asynchronous, batched queue that serialised every call into JSON-like data. It also caused laggy gestures, slow startup with many native modules, no type safety between the two sides, and no way to support React's concurrent rendering.

The **New Architecture** replaced it with **JSI** (a C++ interface for direct, synchronous calls), **TurboModules** (lazily loaded, typed native modules), **Fabric** (a C++ renderer with immutable trees) and **Codegen** (native types generated from TypeScript specs), all in **bridgeless mode** with a web-aligned **event loop**. A layout effect can now read a position before the frame is shown.

The rollout took years: opt-in from 0.68 (2022), bridgeless by default inside it in 0.74, on by default in 0.76 (October 2024), legacy architecture frozen in 0.80 and last allowed in 0.81, and **the only architecture since 0.82** (October 2025). Since then legacy code has been removed step by step (0.84 dropped it from iOS builds by default, 0.89 removed most `RCTBridge` initialisers), but the **interop layer**, which runs old-style modules and components, remains.

Interviewers ask *why* the bridge was a bottleneck and *what exactly* replaced each part. Senior candidates are also asked how to migrate a large app: dependencies, sequencing, risk, and what the interop layer does not cover.

> [!NOTE]
> **Coming from Flutter or iOS:** The legacy bridge is Flutter's platform channels used for *everything*, including UI. JSI is closer to Dart FFI, and Codegen plays the role of Pigeon.

## How it works under the hood

### The legacy architecture in one picture

```mermaid
flowchart LR
  subgraph JSSide["JS thread"]
    A["React and your code"] --> B["MessageQueue"]
  end
  subgraph Native["Native side"]
    C["Bridge in C++"] --> D["Native modules"]
    C --> E["UIManager"]
    E --> F["Shadow thread: Yoga layout"]
    F --> G["Main thread: create and update views"]
  end
  B -- "batched serialised calls" --> C
  C -- "batched serialised events and callbacks" --> B
```

The legacy architecture used three main threads:

| Thread | Role |
| --- | --- |
| JS thread | Ran the bundle in JavaScriptCore (later Hermes), React, and the `MessageQueue` |
| Shadow thread | Held a mutable shadow tree per root, ran Yoga, and computed which views to create or update |
| Main thread | Created and updated views, handled touches |

Native modules ran on their own queues: on iOS each module got a serial dispatch queue by default (or the main queue if it asked for it); on Android they shared a native modules thread.

### How a call crossed the bridge

1. JavaScript called `NativeModules.Storage.getItem('token')`. `NativeModules` was a JavaScript object built at startup from a **module config** the native side sent over: module names, method names and constants, for every registered module.
2. The call was not executed. `MessageQueue` appended it to a queue as numbers and arguments: module ID, method ID, an array of arguments and, for callbacks or promises, callback IDs.
3. The queue was **flushed** to native either when native code called into JavaScript (the pending queue was returned as part of that call) or when at least 5 ms had passed since the last flush.
4. On the native side the batch was decoded, each argument converted from the engine's values into dynamic native structures (`folly::dynamic` in C++, `NSDictionary`/`NSArray` on iOS, `ReadableMap`/`ReadableArray` on Android), and each call dispatched to the module's queue.
5. The result travelled back the same way: native called a JavaScript callback ID with serialised arguments, which waited in a queue on the JS thread.

```mermaid
sequenceDiagram
  participant JS as JS thread
  participant MQ as MessageQueue
  participant BR as Bridge
  participant MOD as Module queue
  JS->>MQ: getItem token, store callback id
  MQ->>MQ: wait for flush, up to 5 ms or next native call
  MQ->>BR: batch of module id, method id, args
  BR->>MOD: decode args and dispatch
  MOD->>BR: result for callback id
  BR->>JS: invoke callback with serialised result
```

It is often called "the JSON bridge". Strictly, values were not always turned into JSON strings; they were converted into dynamic, JSON-shaped data on the other side. The costs were the same: every value copied, no shared references, functions only as one-shot callback IDs, no way to pass a native object, and work proportional to payload size on both threads.

### How rendering crossed the bridge

The legacy renderer, informally called **Paper**, used React's **mutation mode**. As React committed, it sent UI operations over the bridge to the `UIManager` module:

- `createView(tag, viewName, rootTag, props)`
- `updateView(tag, viewName, props)`
- `manageChildren(...)` and `setChildren(...)`

The shadow thread applied them to a **mutable** shadow tree, ran Yoga, and enqueued view operations for the main thread. Three asynchronous hops separated a state change from the screen: JS to shadow thread, shadow thread to main thread, and back for any event. JavaScript referred to views by integer **tags**.

### What the bridge could not do well

| Problem | Why it happened | What users saw |
| --- | --- | --- |
| Asynchronous-only communication | Every call went through the queue | `measure` and `onLayout` arrived later, so content rendered then jumped |
| Serialisation cost | Every argument copied and converted twice | Large payloads (lists, images as base64) clogged both threads |
| Shared, single queue | All modules and UI operations used one channel | A burst of analytics calls could delay UI updates |
| Eager startup | Module metadata collected at startup, many modules created eagerly | Startup grew with every native dependency |
| No type safety | Arguments were untyped dynamic values | Runtime crashes on wrong argument types, separate hand-written JS and native signatures |
| JS-driven gestures and scroll effects | A frame needed JS to receive the event and send back a change | Lag and stutter for anything tracking a finger |
| No concurrent rendering | Mutation mode applied operations as soon as React committed, with no consistent snapshot | Transitions and Suspense could not be supported |
| Duplicated platform logic | UIManager and layout glue written separately in Objective-C and Java | Platform inconsistencies, double maintenance |

There were escape hatches: `setNativeProps` to update a view without a render, the native driver for Animated (serialise the animation graph once, run it natively), and **blocking synchronous methods** (`RCT_EXPORT_BLOCKING_SYNCHRONOUS_METHOD` on iOS, `@ReactMethod(isBlockingSynchronousMethod = true)` on Android). Synchronous methods worked only because the bridge was implemented in C++ in-process, and they broke **remote JS debugging**, which ran the JavaScript in the desktop browser's V8 rather than on the device.

### The New Architecture: what replaced what

| Legacy piece | Replacement | What changed |
| --- | --- | --- |
| Bridge and `MessageQueue` | **JSI** | JavaScript holds references to C++ objects and calls them directly, synchronously, with no serialisation |
| `NativeModules` with module config at startup | **TurboModules** | Lazy loading on first access, typed specs, C++ core, sync and async methods |
| Hand-written native signatures | **Codegen** | Generates C++ interfaces and platform glue from TypeScript or Flow specs at build time |
| Paper and the `UIManager` module | **Fabric** | Immutable C++ shadow trees, render/commit/mount, synchronous layout, concurrent React support, shared across platforms |
| Bridge initialisation, `RCTBridge`, `CatalystInstance` | **Bridgeless mode** | A runtime with no bridge object: `RCTHost` on iOS, `ReactHost` on Android |
| Ad hoc scheduling of JS work | **The event loop** | A well-defined order of tasks, microtasks and rendering steps aligned with the HTML standard |

Each replacement has its own topic in this section (JSI and Hermes, Fabric and Yoga, TurboModules and Codegen, bridgeless mode and the event loop). The essential shift is from **message passing** to **shared references**: JavaScript now holds pointers to C++ shadow nodes and module objects through JSI, so it can call them directly and read results immediately.

### The timeline

| Version | Date | Milestone |
| --- | --- | --- |
| Announced | 2018 | Re-architecture work begins |
| 0.59 to 0.60 | 2019 | JSI lands in core; Hermes arrives on Android in 0.60 |
| 0.68 | March 2022 | New Architecture available as opt-in |
| 0.70 | 2022 | Hermes becomes the default engine |
| 0.73 | December 2023 | Bridgeless mode available experimentally |
| 0.74 | April 2024 | Bridgeless by default under the New Architecture, Yoga 3.0, batched `onLayout` updates |
| 0.76 | October 2024 | **New Architecture on by default**, React Native DevTools |
| 0.80 | 2025 | Legacy architecture **frozen**: no new features or fixes for it |
| 0.81 / Expo SDK 54 | 2025 | **Last versions that allow** the legacy architecture |
| 0.82 | October 2025 | **New Architecture only**: `newArchEnabled=false` and `RCT_NEW_ARCH_ENABLED=0` are ignored. Experimental Hermes V1. DOM-like node APIs on refs |
| 0.84 | February 2026 | Hermes V1 default; legacy architecture code no longer included in iOS builds by default; legacy Android classes removed |
| 0.88 | October 2026 | W3C-style event dispatching by default |
| 0.89 | December 2026 | `bridgelessEnabled` switches removed ("bridgeless is always enabled"); `RCTBridge` initialisers, `RCTModuleData` and more removed on iOS |

### The interop layer

A migration of this size could not require every library to be rewritten first, so React Native ships **interop layers**:

- **TurboModule interop**: legacy native modules written with `RCT_EXPORT_MODULE` / `ReactContextBaseJavaModule` and `@ReactMethod` still load in bridgeless mode. The runtime wraps them so JavaScript can call them through `NativeModules` or `TurboModuleRegistry`.
- **Fabric interop**: legacy native components written as view managers (`RCTViewManager`, `SimpleViewManager`) and used with `requireNativeComponent` still render. Fabric wraps them in a legacy component host.

The interop layer has known limits that interviewers like:

- It does **not support custom shadow nodes**: a legacy component with its own shadow view (for custom measurement) will not lay out correctly.
- Legacy components running through it **cannot take part in concurrent features**; the 0.76 announcement states that without migrating native components you cannot use concurrent features.
- APIs that depended on the bridge object itself (`RCTBridge` instance access, `bridge.uiManager`, `UIManager.dispatchViewManagerCommand` with integer tags, some `findNodeHandle` patterns) may behave differently or are gone.
- Synchronous behaviour, threading assumptions and event names can differ.

With 0.82 the core team said the interop layers would stay "for the foreseeable future", and the removal of legacy code so far (0.84, 0.89) has kept them in place. They are not permanent: since 0.88 an iOS app can opt in to compiling them out (`RCT_REMOVE_LEGACY_MODULE_INTEROP`, `RCT_REMOVE_LEGACY_COMPONENT_INTEROP`), and the changelog says that will become the default in a future release.

### Detecting the runtime from JavaScript

Some libraries still branch on the architecture. Bridgeless sets a global flag, `global.RN$Bridgeless`, and Fabric is detectable through `global.nativeFabricUIManager`. In 0.82 and later both are always present; code that branches on them is dead weight and a candidate for deletion.

### What a migration actually involves

For an app moving from an old version to 0.82 or later, the work splits into four tracks:

1. **Upgrade React Native** to 0.81 first (the last version where you can switch back), using the Upgrade Helper diff for native templates.
2. **Audit dependencies** for New Architecture support: the React Native Directory marks compatibility, and Expo's `expo-doctor` checks it for Expo projects. Replace abandoned libraries; upgrade the rest.
3. **Migrate your own native code**: native modules to TurboModules with Codegen specs, view managers to Fabric native components with Codegen, and remove uses of bridge-only APIs.
4. **Fix behaviour changes** in JavaScript: layout timing (effects versus layout effects), `setNativeProps` usage, event ordering assumptions, measuring via callbacks, and any code relying on batched-update quirks.

Then enable the New Architecture on 0.81, ship it, stabilise, and only then move to 0.82 and beyond, where there is no switch back.

## Code examples

### A legacy module call versus a TurboModule call

```tsx
// Legacy: NativeModules is an untyped object built from the module config.
// A typo or wrong argument type fails only at runtime, on the native side.
import { NativeModules } from 'react-native';

const token = await NativeModules.SecureStore.getItem('token'); // any
```

```tsx
// New Architecture: a typed spec in specs/NativeSecureStore.ts.
// Codegen reads this file at build time and generates the C++ glue.
import type { TurboModule } from 'react-native';
import { TurboModuleRegistry } from 'react-native';

export interface Spec extends TurboModule {
  getItem(key: string): Promise<string | null>;
  setItem(key: string, value: string): Promise<void>;
  // Synchronous: returns directly through JSI. Only for cheap, non-blocking reads.
  isAvailable(): boolean;
}

// getEnforcing throws a clear error if the module is not linked,
// instead of failing later with "undefined is not a function".
export default TurboModuleRegistry.getEnforcing<Spec>('SecureStore');
```

```tsx
import NativeSecureStore from './specs/NativeSecureStore';

if (NativeSecureStore.isAvailable()) {
  const token = await NativeSecureStore.getItem('token'); // string | null
}
```

The full end-to-end module (Codegen configuration, Objective-C++ and Kotlin implementations) is in the TurboModules and Codegen topic and the native integration section.

### What a bridge batch looked like

For intuition only, the legacy `MessageQueue` sent batches shaped like parallel arrays:

```json
[
  [12, 12, 4],
  [3, 7, 1],
  [["token"], ["analytics", {"screen": "Home"}], [42, {"opacity": 0.5}]],
  1873
]
```

Module IDs, method IDs, argument lists and a call ID counter. Every object in the third array was copied and converted on the native side. `MessageQueue.spy(true)` let you log this traffic, which was the classic way to discover that an app sent thousands of messages per second.

### Old and new native component usage

```tsx
// Legacy: view manager looked up by name at runtime, props untyped.
import { requireNativeComponent } from 'react-native';
const LegacyGradient = requireNativeComponent<any>('RNGradientView');
```

```tsx
// New Architecture: specs/GradientViewNativeComponent.ts, read by Codegen.
import type { CodegenTypes, ViewProps } from 'react-native';
import { codegenNativeComponent } from 'react-native';

export interface NativeProps extends ViewProps {
  startColor: string;
  endColor: string;
  angle?: CodegenTypes.WithDefault<CodegenTypes.Float, 0>;
}

export default codegenNativeComponent<NativeProps>('GradientView');
```

Older specs import these from `react-native/Libraries/...`. Such deep imports are deprecated and have had no types by default since the Strict TypeScript API became the default in 0.87; use the root exports shown here. The Fabric native components topic goes further.

### The opt-out that no longer works

```diff
 # android/gradle.properties on React Native 0.82 or later
-newArchEnabled=false
+# Ignored since 0.82: the New Architecture is the only architecture.
```

```bash
# iOS on 0.82 or later: the variable is ignored, the app still runs the New Architecture.
RCT_NEW_ARCH_ENABLED=0 bundle exec pod install
```

### A legacy module that still runs through the interop layer

```objectivec
// RNLegacyClipboard.m: a legacy module. It still works in 0.89 through the
// TurboModule interop layer, but it has no Codegen spec, no type safety,
// and cannot offer typed synchronous methods.
#import <React/RCTBridgeModule.h>
#import <UIKit/UIKit.h>

@interface RNLegacyClipboard : NSObject <RCTBridgeModule>
@end

@implementation RNLegacyClipboard

RCT_EXPORT_MODULE();

// Run methods on the main queue because UIPasteboard access is UI-adjacent.
- (dispatch_queue_t)methodQueue {
  return dispatch_get_main_queue();
}

RCT_EXPORT_METHOD(getString:(RCTPromiseResolveBlock)resolve
                  rejecter:(RCTPromiseRejectBlock)reject) {
  resolve([UIPasteboard generalPasteboard].string ?: @"");
}

@end
```

## Pitfalls and interview traps

> [!TRAP]
> "The New Architecture made React Native synchronous." It made synchronous calls **possible**. JavaScript is still single-threaded, rendering is still scheduled by React, mounting still happens on the main thread, and most native module methods should still be asynchronous. A synchronous TurboModule method that does disk I/O blocks the JS thread exactly like a busy loop.

> [!TRAP]
> "JSI replaced the bridge, so the New Architecture is just JSI." JSI is the foundation, but the user-visible wins come from Fabric (consistent immutable trees, synchronous layout, concurrent rendering), TurboModules (lazy loading), Codegen (type safety) and the event loop model. Name all of them.

> [!TRAP]
> "You can still turn the New Architecture off with `newArchEnabled=false`." Not since 0.82: the flag is ignored. 0.81 and Expo SDK 54 were the last versions where the legacy architecture could be enabled.

> [!WARNING]
> The interop layer does not mean "every old library works". Libraries with custom shadow nodes, libraries reaching into `RCTBridge` or `UIManager` internals, and libraries relying on bridge timing can break or misbehave. Since 0.89 removed most `RCTBridge` initialisers and accessors, libraries that still construct or query a bridge object fail to compile. Test each native dependency on the target version.

> [!TRAP]
> "The bridge serialised to JSON strings." Close enough for a conversation, but the precise version is that values were converted into JSON-shaped dynamic structures (`folly::dynamic`, `NSDictionary`, `ReadableMap`) with the same copy cost. Saying that precisely shows you looked inside.

> [!TRAP]
> "Remote JS debugging in Chrome is how you debug React Native." Remote debugging ran your JavaScript in the desktop browser's V8, not on the device. It was fundamentally incompatible with synchronous native calls and JSI, which is why it was deprecated and removed. React Native DevTools connects to Hermes on the device instead.

> [!WARNING]
> Upgrading straight from an old legacy-architecture app to 0.82 or later removes your fallback. Migrate on 0.81 with the New Architecture enabled, ship and stabilise there, then upgrade.

## Interview questions

### Q1. How did the legacy bridge work?

JavaScript and native code ran on different threads and communicated only by messages. On the JavaScript side `NativeModules` was an object built at startup from a module config that native code sent: module names, method names and constants. Calling a native method did not execute it; `MessageQueue` recorded the module ID, method ID and arguments in a queue. The queue was flushed to native when native next called into JavaScript or after at least 5 ms. Native code decoded the batch, converted arguments into dynamic structures like `NSDictionary` or `ReadableMap`, and dispatched each call to the module's queue. Results came back the same way, as callback IDs with serialised arguments.

Rendering used the same channel: React's legacy renderer sent `createView`, `updateView` and `manageChildren` operations to the `UIManager` module, which updated a mutable shadow tree on a shadow thread, ran Yoga, and scheduled view updates on the main thread.

### Q2. What were the concrete problems with the bridge?

Five main ones. It was **asynchronous only**, so layout could not be read synchronously and anything tracking a gesture needed round trips. It **copied and converted every value**, so big payloads were expensive on both threads. It was **one shared channel**, so unrelated traffic delayed UI updates. **Startup** scaled with the number of native modules because their metadata was collected up front and many were created eagerly. And there was **no type safety**: JavaScript and native signatures were maintained by hand and mismatches crashed at runtime.

On top of that, the renderer could not support concurrent React because it streamed UI mutations as React committed them, without a consistent snapshot that could be prepared and abandoned. That ruled out transitions and Suspense on native.

### Q3. Name the parts of the New Architecture and what each replaces.

**JSI** replaces the bridge as the communication mechanism: a C++ API through which JavaScript holds references to C++ objects and calls them synchronously. **TurboModules** replace legacy native modules: lazily loaded, with a C++ core, typed, and able to expose sync and async methods. **Codegen** replaces hand-written glue: it generates C++ interfaces and platform bindings from TypeScript specs. **Fabric** replaces the legacy renderer: immutable C++ shadow trees, a render/commit/mount pipeline, synchronous layout and support for concurrent React. **Bridgeless mode** removes the bridge object and its initialisation entirely. And the **event loop** gives the JS thread a well-defined, web-aligned ordering of tasks, microtasks and rendering.

### Q4. Why is "JSI makes everything faster" an incomplete answer?

Because JSI removes serialisation and enables synchronous calls, but speed depends on what you do with them. A synchronous call into slow native code is now a blocking call on the JS thread. Large data still has to be converted into JavaScript values unless you use host objects or array buffers that avoid copies. And most user-visible improvements come from what JSI enabled rather than from JSI itself: Fabric's consistent trees and synchronous layout, lazy module loading in TurboModules, and concurrent rendering.

A senior answer adds that real-world results vary: some apps saw large startup wins from lazy modules, others saw little difference until they also removed JS-driven animations and heavy bridge traffic. The architecture removes a ceiling; it does not optimise your app for you.

### Q5. What was the timeline of the New Architecture, and where are we in December 2026?

Work started in 2018 and JSI landed in 0.59. The New Architecture was opt-in from 0.68 in 2022; Hermes became the default engine in 0.70. 0.74 made bridgeless the default when the New Architecture was on, and 0.76 in October 2024 turned the New Architecture on by default. 0.80 froze the legacy architecture, and 0.81 and Expo SDK 54 were the last versions where it could be enabled. Since 0.82 in October 2025 the New Architecture is the only architecture and the opt-out flags are ignored.

Since then legacy code has been deleted progressively: 0.84 stopped including it in iOS builds by default, and 0.89, the current release, removed the bridgeless switches and many `RCTBridge` APIs. The interop layers that let old-style modules and components run are still in place.

### Q6. What is the interop layer, and what are its limits?

It is compatibility code that lets modules and components written for the legacy architecture run on the New Architecture without being rewritten. Legacy native modules are wrapped so JavaScript can call them in bridgeless mode, and legacy view managers are wrapped in a host component so Fabric can mount them.

The limits: custom shadow nodes are not supported, so components with custom native measurement misbehave; wrapped legacy components cannot participate in concurrent features; code that reaches into the bridge object or `UIManager` internals may break, and much of that surface was removed in 0.84 and 0.89; and timing differences (layout, events) can expose hidden assumptions. It is a bridge for migration, not a reason to never migrate: it is still on by default in 0.89, but flags to compile it out already exist and are announced as a future default.

### Q7. How did `measure` and `onLayout` change between the architectures, and why does it matter?

In the legacy architecture layout was computed on the shadow thread, so JavaScript could only learn it asynchronously: `onLayout` events and `measure` callbacks arrived after the views were already on screen. Any UI that depended on measured sizes rendered once in a wrong position and then corrected itself.

In Fabric layout is computed during the commit and stored in the immutable shadow tree, so JavaScript can read it synchronously. In a `useLayoutEffect`, `ref.current.getBoundingClientRect()` (available since 0.82) or `measure` returns the committed layout, and a state update made there is applied before the frame is shown. Tooltips, popovers and auto-sizing headers stop flickering. Since 0.74 `onLayout` updates are also batched, so several layout events arrive together rather than triggering separate renders.

### Q8. Why could the legacy renderer not support concurrent React?

Concurrent React prepares new trees in the background, may pause or abandon that work when something more urgent arrives, and shows a result only when it is complete. That needs a renderer where preparing a tree has no visible side effects until a single atomic commit.

The legacy renderer used React's mutation mode: during commit React sent `createView` and `updateView` operations over the bridge, and they were applied to a mutable shadow tree as they arrived. There was no separate "next tree" that could be built and discarded, and no way to keep two versions alive. Fabric uses React's persistent mode with immutable trees: React clones nodes to build the next tree, and if it abandons the render, the clones are simply dropped while the committed tree stays intact.

### Q9. What did blocking synchronous methods in the legacy architecture do, and why were they discouraged?

`RCT_EXPORT_BLOCKING_SYNCHRONOUS_METHOD` on iOS and `@ReactMethod(isBlockingSynchronousMethod = true)` on Android let JavaScript call a native method and get the return value immediately, bypassing the asynchronous queue. They worked because the bridge was C++ in the same process.

They were discouraged for two reasons. They blocked the JS thread while native code ran, and if that native code in turn waited on the main thread, which might itself be waiting on JavaScript, the app could deadlock. And they broke remote debugging, where JavaScript ran in a desktop browser and could not make a synchronous call into the device. In the New Architecture synchronous methods are first class through JSI and typed by Codegen, but the first concern still applies: keep them cheap.

### Q10. What is wrong with this upgrade plan? "We're on 0.72 with the legacy architecture. We'll upgrade straight to 0.89 and fix whatever breaks."

It removes every fallback. From 0.82 the legacy architecture cannot be enabled, so the team would face the React Native upgrade, the New Architecture behaviour changes, and every dependency's New Architecture readiness at once, with no way to isolate which change caused a bug.

The safer plan: upgrade step by step to 0.81 on the legacy architecture, shipping along the way; audit and upgrade dependencies; migrate your own native modules and components; turn the New Architecture on in 0.81 and ship that as its own release with monitoring; then upgrade to 0.82 and onward. Each step is releasable and each risk is separated. For a large app I would also run the New Architecture build in parallel in internal builds before it reaches users.

### Q11. How would you audit a large app's dependencies before a New Architecture migration?

List every package with native code (anything with an `ios/` or `android/` folder, a podspec or a Gradle module). For each one check the React Native Directory's New Architecture flag and the library's changelog, and for Expo projects run `npx expo-doctor`, which reports incompatible packages. Classify them: supports the New Architecture natively, works through the interop layer, broken, or abandoned.

Then act by risk. Upgrade the supported ones. For interop-only ones, check whether they use custom shadow nodes or bridge internals, and test the screens that use them. Replace abandoned libraries or fork and migrate them if they are small. I would put the list in a tracking document with owners, because on a big app this is a multi-team effort, and I would prioritise libraries used on critical flows such as login, checkout and the home feed.

### Q12. What changes for your own native module code when migrating?

On iOS, the module conforms to the generated spec protocol and is exposed as a TurboModule (in Objective-C++ it implements `getTurboModule:` returning the generated JSI binding), and its methods match the TypeScript spec exactly. On Android, the Kotlin class extends the generated abstract spec class. On the JavaScript side, `NativeModules.X` becomes an import of the typed spec module created with `TurboModuleRegistry.getEnforcing`.

Things to revisit: constants (exported through a typed `getConstants`), events (typed event emitters in specs in recent versions, or the existing emitter pattern), threading (decide explicitly where each method runs), and any use of the bridge object to reach other modules or the UI manager. Codegen then catches signature mismatches at build time instead of at runtime.

### Q13. What does "bridgeless" mean exactly?

It means the runtime is created without the legacy bridge object (`RCTBridge` on iOS, `CatalystInstance` on Android). Instead a host (`RCTHost` on iOS, `ReactHost` on Android) creates the JavaScript runtime, installs JSI bindings for Fabric and TurboModules, loads the bundle and manages surfaces. The calls that used to go through the bridge's message queue (timers, module calls, events, error reporting) go through JSI-based mechanisms instead.

It was the last pillar to land: available experimentally in 0.73 and on by default under the New Architecture in 0.74. Since 0.82 it is effectively always on, and 0.89 removed the `bridgelessEnabled` configuration options with the note that bridgeless is always enabled. Details are in the bridgeless mode and event loop topic.

### Q14. How does the New Architecture change what you can do with gestures and animations?

Two ways. Synchronous access through JSI lets libraries like Reanimated and Gesture Handler run JavaScript worklets on the UI thread and update view properties in the same frame as the touch, instead of round-tripping through the JS thread. And Fabric's ability to commit C++ state updates from any thread, plus the shared animation backend introduced in 0.85 and on by default in 0.89, lets animations update the shadow tree and views coherently, including layout properties with `useNativeDriver: true` in 0.89.

Under the bridge, the best you could do was serialise an Animated graph to the native side once and let it run, with no way to involve JavaScript logic per frame.

### Q15. A library you depend on has not been updated for two years and uses a legacy view manager with a custom shadow view. What do you do?

First confirm the impact: run it on the target version and test the screens that use it. If it uses a custom shadow view for measurement, the interop layer will not handle its layout correctly, so expect sizing bugs.

Options, in order: find a maintained alternative or a maintained fork; if the library is small, fork it and migrate it to a Fabric native component with a Codegen spec, implementing measurement through Fabric's C++ state or a custom C++ shadow node; if it is large and critical, isolate it behind your own interface so you can swap the implementation, and plan the migration as a project. What I would not do is pin the whole app to 0.81 for one component; staying on unsupported versions costs security fixes, store requirements (the iOS 27 SDK `SceneDelegate` requirement is handled from 0.88), and every other library's updates.

### Q16. How do you justify a New Architecture migration to leadership when nothing looks broken?

By making the cost of not migrating concrete. React Native supports only the latest three minors (0.87 to 0.89 today), so 0.81 already gets no fixes, and new OS SDK requirements such as the iOS 27 scene lifecycle force an upgrade under time pressure. Libraries have moved on: Reanimated 4, current navigation versions and many others require the New Architecture. New hires expect current tooling.

Then the benefits: measurably better startup from lazy modules and Hermes V1, removal of layout flicker, access to concurrent React and modern animation APIs, and typed native interfaces that reduce crash classes. And the plan: staged, releasable steps with monitoring, a dependency audit with owners, and a rollback point before 0.82. Leadership responds to risk, cost and sequencing, not to architecture diagrams.

### Q17. What breaks in JavaScript code, not native code, when moving to the New Architecture?

Mostly timing assumptions. Code that read layout in `useEffect` or relied on `onLayout` arriving after first paint can render differently because layout is now available earlier and `onLayout` is batched. Code using `setNativeProps` heavily may behave differently: Fabric commits the change to the shadow tree without React knowing, and it sticks until React sends a new value for that same prop. Code relying on legacy event ordering or on `unstable_batchedUpdates` (a no-op since 0.86) may need changes. Code that measured with integer tags via `findNodeHandle` and `UIManager` should move to refs and the DOM-like node APIs.

Also, concurrent React is now real: Strict Mode double rendering, transitions and Suspense behave as on the web, so components with side effects during render show their bugs.

### Q18. How would you explain the New Architecture to a Flutter engineer in one minute?

"The old React Native talked to native code like Flutter's platform channels, but for everything, including the UI: asynchronous messages encoded on one side and decoded on the other. The New Architecture replaced that with JSI, which is like Dart FFI: JavaScript holds direct references to C++ objects and calls them synchronously. On top of JSI sit TurboModules, typed native modules generated from TypeScript specs, which is the Pigeon idea built into the framework, and Fabric, a C++ renderer whose shadow tree plays the role of Flutter's render tree, except it is immutable and cloned on every update so it can be built on one thread and mounted on another. The big difference that remains is the last step: Fabric creates platform views, whereas Flutter paints its own pixels."

### Q19. As a lead, how would you structure a New Architecture migration for a team of 20 engineers across several feature teams?

I would run it as a platform project with a small core team and clear stages. Stage one: the core team upgrades React Native to 0.81 on the legacy architecture, builds the dependency inventory with owners, and sets up a New Architecture build flavour in CI. Stage two: feature teams own their screens: they test with the New Architecture build, fix JavaScript timing issues, and report library problems; the core team migrates shared native modules and replaces or forks libraries. Stage three: internal dogfooding, then a staged production rollout with crash-free rate, startup time and key flows monitored against the legacy build.

Governance matters as much as code: a freeze on adding new native dependencies without a New Architecture check, a weekly status on the inventory, and an explicit decision point before upgrading past 0.81, where rollback disappears.

### Q20. Is anything from the bridge era still relevant in a 2026 interview?

Yes, three things. Understanding why the bridge was slow explains every design decision in the New Architecture, and interviewers use it to test depth. Many production apps and libraries still contain legacy patterns (`NativeModules`, `requireNativeComponent`, `setNativeProps`, integer view tags) running through the interop layer, and maintaining them requires knowing what they assumed. And the core lessons transfer: minimise traffic between threads, avoid serialising large data, keep per-frame work off the JS thread. Those were survival rules under the bridge and are still good engineering with JSI.

## Problem solving

### Problem 1: Count the hops

In the legacy architecture, a user drags a slider implemented in JavaScript: on each move event, JavaScript computes a new thumb position and sets it with state. List every thread hop between the finger moving and the thumb moving on screen, and explain why it lagged. Then describe how the same interaction is built in a 2026 app.

#### Solution

Legacy path for one move event:

1. Main thread receives the touch and serialises the event.
2. Hop to the JS thread through the bridge queue (waiting for a flush).
3. JavaScript handles the event, sets state, React renders and commits, `UIManager.updateView` is queued.
4. Hop to native through the bridge (another flush, argument conversion).
5. Shadow thread updates the shadow tree and runs Yoga.
6. Hop to the main thread to apply the view update.

At least three asynchronous hops and two serialisations per event, each subject to whatever else was in the queue. At 60 Hz that easily exceeded a frame, so the thumb trailed the finger.

In 2026: use Gesture Handler for the pan gesture and Reanimated for the position. The gesture callback runs as a worklet on the UI thread, updates a shared value, and `useAnimatedStyle` applies the transform in the same frame, with no JS thread involvement. JavaScript only receives the final value (for example on gesture end) to update React state.

### Problem 2: Classify the dependencies

You inherit an app on 0.81 with the legacy architecture and these native dependencies. For each, say what you would check and the likely action.

1. A popular navigation library, latest major.
2. A charting library that wraps native chart views with a custom shadow node for measuring labels.
3. An in-house analytics module written with `RCT_EXPORT_MODULE` and `@ReactMethod`, fire-and-forget methods only.
4. A camera library last released three years ago.
5. A library that calls `[bridge moduleForClass:]` in its native code.

#### Solution

1. Navigation, latest major: almost certainly supports the New Architecture; check the release notes and upgrade. Low risk.
2. Chart with custom shadow node: the interop layer does not support custom shadow nodes, so labels will measure wrongly. Look for a New Architecture release; otherwise replace it (a Skia-based chart is a common choice) or migrate it to a Fabric component. High risk, plan early.
3. In-house analytics module: works through the TurboModule interop layer, but migrate it to a TurboModule with a Codegen spec for type safety and lazy loading. Low risk, low effort; good first migration for the team to learn on.
4. Abandoned camera library: treat as broken until proven otherwise. Replace with a maintained library (for example `expo-camera` or a maintained community camera library). Camera is usually a critical flow, so test on real devices.
5. Library calling `moduleForClass:` on the bridge: in bridgeless mode there is no bridge, and 0.89 removed many `RCTBridge` accessors, so this breaks or fails to compile on later versions. Upgrade, patch to use the module registry provided to TurboModules, or replace.

### Problem 3: Write the rollout plan

Your app has 2 million monthly users. The New Architecture build passes QA on 0.81. Write a short rollout plan with metrics and rollback criteria.

#### Solution

- **Release 1 (0.81, New Architecture on)**: ship to internal users and beta testers for one to two weeks.
- **Staged store rollout**: on Google Play, a staged rollout at percentages you choose (1%, 5%, 20%, 50%, 100% over about two weeks); on the App Store, phased release, which follows Apple's fixed seven-day schedule and can be paused.
- **Metrics compared with the previous release**: crash-free sessions and users (native and JS errors separately), ANRs on Android and hangs on iOS, cold start time (p50 and p90), time to interactive on the home screen, frame drops on the main feed, conversion on the critical funnel.
- **Rollback criteria**: crash-free users dropping by more than an agreed threshold (for example 0.2 points), any new top-five crash, p90 startup regression above an agreed budget, or a funnel drop beyond normal variance. Rollback is halting the rollout and shipping the previous code as a new build with a higher build number, because neither store lets you push an old binary back to users; over-the-air updates cannot switch architecture because it is a native build setting.
- **Only after release 1 is at 100% and stable**: upgrade to 0.82 or later, where rollback to the legacy architecture is no longer possible.

## Recap

- The **legacy bridge** batched calls into a queue, flushed at most every few milliseconds, and copied every value into JSON-shaped native structures. It was asynchronous only, untyped and shared by modules and UI.
- The legacy renderer used React's **mutation mode** with a mutable shadow tree on a shadow thread, so layout reads were asynchronous and concurrent React was impossible.
- The **New Architecture** is JSI, TurboModules, Codegen, Fabric, bridgeless mode and the event loop. The core shift is from message passing to shared references.
- Timeline: opt-in in 0.68, bridgeless default in 0.74, default in 0.76, frozen in 0.80, last allowed in 0.81, **only architecture since 0.82**, progressive removal of legacy code in 0.84 and 0.89.
- The **interop layer** runs legacy modules and view managers but not custom shadow nodes or concurrent features; bridge-object APIs are disappearing.
- Synchronous calls are possible, not free: keep them cheap and keep I/O asynchronous.
- Migrate on 0.81 with the New Architecture enabled, roll out in stages with metrics, then move past 0.82.
