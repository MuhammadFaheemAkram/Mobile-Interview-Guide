---
title: How React Native Works
summary: The big picture of a React Native app in the New Architecture, from JSX to real UIView and android.view.View objects, which thread does what, and how render, commit and mount turn a state change into pixels.
level: core
tags: [react-native, architecture, threads, fabric, rendering, jsi, hermes]
checked: 2026-12-23
---

## Overview

The heart button on the restaurant page is broken, says the bug report. The tester opened the page and tapped the heart four times. Nothing changed, although the page scrolled smoothly the whole time. Two seconds later the heart flipped on and off, and ended where it had started.

```tsx
useEffect(() => {
  setIndex(buildSearchIndex(menu)); // about two seconds on this phone
}, [menu]);
```

The button works. All four taps were waiting for the JavaScript thread, which was busy building the index. Scrolling runs on another thread and never noticed.

React Native lets you describe a native app's UI in JavaScript (in practice TypeScript) with React, and renders **real platform views**: `UIView` subclasses on iOS and `android.view.View` subclasses on Android. It is not a WebView, and it does not compile your JavaScript into Swift or Kotlin. Interviewers like to unpack that:

- **Where does my code run?** On the JavaScript thread, inside the **Hermes** engine embedded in the app.
- **Who creates the views?** **Fabric**, a C++ renderer, builds a shadow tree; the platform layer creates and updates the native views on the main thread.
- **Who decides where views go?** Yoga, a C++ Flexbox layout engine, during the commit.
- **How does JavaScript talk to native code?** Through **JSI**, a C++ interface that lets JavaScript hold references to C++ objects and call them synchronously. The old asynchronous JSON "bridge" is gone: the New Architecture is the only one since React Native 0.82, and bridgeless mode is always on since 0.89.

This topic is the map. Each part has its own deep dive later in this section.

> [!NOTE]
> **Coming from Flutter or iOS:** Flutter draws every pixel itself with its own engine (Impeller) and never creates a `UIButton`. React Native sits closer to SwiftUI: React produces a description, and the platform's own view classes do the drawing. The difference from SwiftUI is that the description lives in a JavaScript runtime on its own thread, with a C++ layer between it and UIKit.

## How it works under the hood

### The layers of a React Native app

A shipped React Native app is a normal iOS or Android app with extra pieces linked in.

```mermaid
flowchart TB
  A["Your TypeScript and React code"] --> B["React reconciler in JS"]
  B --> C["JSI: C++ interface to the JS engine"]
  C --> D["Fabric renderer in C++"]
  C --> E["TurboModules in C++, Swift, Kotlin"]
  D --> F["Yoga layout in C++"]
  D --> G["Host views: UIView and android.view.View"]
  E --> H["Platform APIs: camera, storage, sensors"]
  I["Hermes engine"] --- C
```

| Layer | Written in | What it does |
| --- | --- | --- |
| Your app code | TypeScript, compiled to JavaScript by Babel via Metro | Components, hooks, state, business logic |
| React | JavaScript | Reconciles component trees, schedules renders, runs effects |
| The React Native JS layer | JavaScript | Core components (`View`, `Text`, `ScrollView`), `AppRegistry`, Animated, event handling |
| Hermes | C++ | Runs the JavaScript. Executes precompiled bytecode in release builds |
| JSI | C++ | Engine-agnostic API that lets C++ expose functions and objects to JavaScript, and call into JavaScript |
| Fabric | C++ with thin platform layers | Builds the shadow tree, runs layout, diffs trees, produces view mutations |
| Yoga | C++ | Computes Flexbox layout for every shadow node |
| TurboModules | C++, Objective-C++, Swift, Kotlin | Native modules (storage, haptics, your own code) exposed to JS through JSI |
| Host platform | UIKit, Android View system | Draws, handles touches, scrolls, runs accessibility |

The design principle since 2018 has been to move shared logic into C++ so iOS and Android run the same renderer, the same layout engine and the same module system, and only the last step (creating real views and calling platform APIs) is platform specific.

### Threads

The React Native documentation describes two threads that matter to the renderer, plus a background pool for other work:

| Thread | What runs there | What blocks it |
| --- | --- | --- |
| **Main thread** (UI thread) | Everything UIKit or Android Views require: creating and updating views (the mount phase), touch handling, scrolling, platform animations, native-driver animations, accessibility | Heavy native work, slow synchronous TurboModule methods called from the main thread, too many view mutations in one frame |
| **JavaScript thread** | Hermes: your components, React's render phase, event handlers, effects, timers, promises. In the default configuration it also runs the commit, including Yoga layout | Long synchronous JavaScript: big JSON parsing, sorting large arrays, expensive renders, synchronous native calls that wait |
| **Background threads** | Network I/O, image decoding, file access, TurboModule work that dispatches itself off the JS thread | Rarely the bottleneck for UI |

The renderer is built so that the commit can run on **any** thread. The render pipeline documentation describes layout as able to run on a background thread, and C++ state updates (for example `ScrollView` reporting its content offset) commit directly from the main thread. That is only safe because every tree in the renderer is immutable, a point that comes back in the Fabric topic.

Two rules follow, and they explain most React Native performance issues:

1. **JavaScript is single-threaded.** One JS thread runs all your React code. If a press handler spends 300 ms sorting an array, no other JavaScript runs for 300 ms: no re-render, no timer, no JS-driven animation frame.
2. **Only the main thread touches views.** JavaScript never holds a `UIView`. It holds references to C++ shadow nodes, and Fabric mounts the changes on the main thread.

### From JSX to native views

Take a small component:

```tsx
function Greeting({ name }: { name: string }) {
  return (
    <View style={{ padding: 16 }}>
      <Text>Hello, {name}</Text>
    </View>
  );
}
```

1. **Compile time.** Babel (run by Metro) compiles JSX into calls to the `jsx()` runtime function. `<View style={...}>` becomes `jsx(View, { style: ..., children: ... })`. The output is plain JavaScript, bundled by Metro and, for release builds, compiled into Hermes bytecode.
2. **Render phase, in JavaScript.** React calls `Greeting`, which returns **React elements**: plain objects that say "a `View` with these props, containing a `Text`". React keeps going until only **host components** remain. Host components are the ones the renderer knows how to create natively (`View`, `Text`, `Image`, `ScrollView`, your Fabric native components). `Greeting` itself never reaches native code: there is no shadow node for a composite component.
3. **Render phase, in C++.** For each host component React calls into Fabric through JSI (`createNode`, `appendChild` on the global `nativeFabricUIManager` host object). Fabric creates an immutable **shadow node** in C++ for each one: a `ViewShadowNode` and a `ParagraphShadowNode` for the text. React's fiber for each host component keeps a pointer to its shadow node.
4. **Commit phase.** When React finishes the render, it calls `completeRoot`. Fabric runs **Yoga** over the new shadow tree to compute every node's frame (text is measured by calling into the platform's text layout), then **promotes** the tree as the next tree to mount.
5. **Mount phase, on the main thread.** Fabric diffs the previously mounted tree against the new one and produces a minimal list of mutations (`Create`, `Insert`, `Update`, `Remove`, `Delete`). (On Android the diff itself currently runs just before this, on the thread that committed; applying the mutations is always main-thread work.) View flattening removes views that only affect layout. The platform layer applies the mutations: it creates a `UIView` (iOS) or `ViewGroup` (Android), sets the props, and positions it at the frame Yoga computed.
6. **The OS draws.** Core Animation or Android's RenderThread composites the real views. React Native does not paint pixels itself.

```mermaid
sequenceDiagram
  participant JS as JS thread
  participant CPP as Fabric in C++
  participant UI as Main thread
  participant OS as OS compositor
  JS->>JS: render components to elements
  JS->>CPP: create and clone shadow nodes via JSI
  JS->>CPP: completeRoot starts the commit
  CPP->>CPP: Yoga layout and tree promotion
  CPP->>UI: schedule mount with the new tree
  UI->>UI: diff, flatten, apply view mutations
  UI->>OS: views are composited and drawn
```

### Updates: from a tap to new pixels

1. The finger touches the screen. The **main thread** receives the touch from UIKit or Android, hit-tests the native views, and finds the target.
2. Fabric's event emitter for that view dispatches the event to the **JS thread**. Since React Native 0.88 events travel through a W3C-style `EventTarget` path with capture and bubble phases.
3. Your `onPress` handler runs and calls `setCount(c => c + 1)`.
4. React schedules a render. Updates from discrete events (taps, key presses) are high priority and batched.
5. React re-renders the affected components, **clones** only the shadow nodes whose props changed (unchanged subtrees are shared), commits, and Fabric mounts an `Update` mutation on the main thread.
6. The changed `UIView` property is set, and the next frame shows it.

Every step after 1 is asynchronous from the main thread's point of view: the main thread is never waiting for JavaScript during scrolling. That is why scrolling stays smooth even when the JS thread is busy, and why anything that must track a finger at 60 or 120 fps (gestures, scroll-linked effects) is driven on the main thread by native-driver Animated, Reanimated worklets or Gesture Handler. Those are covered in the animations section.

### Native modules

Calling a platform API looks like calling a JavaScript function:

```tsx
import NativeHaptics from './specs/NativeHaptics';
NativeHaptics.impact('light');
```

`NativeHaptics` is a **TurboModule**. Its TypeScript spec is run through **Codegen** at build time to generate C++ glue, so the call goes JavaScript to C++ to Objective-C++ or Kotlin through JSI, without serialising to JSON. Synchronous methods return a value directly; asynchronous methods return a promise. Modules are loaded lazily on first use rather than at startup. The details are in the TurboModules and Codegen topic, and writing one end to end is in the native integration section.

### Startup, from tap on the icon to first frame

```mermaid
sequenceDiagram
  participant OS as Operating system
  participant N as Native app code
  participant RH as React host
  participant JS as JS thread
  participant UI as Main thread
  OS->>N: launch process, run app and scene delegate or Application
  N->>RH: create the React Native factory or host
  RH->>JS: start Hermes on the JS thread
  JS->>JS: load bundle, bytecode in release
  JS->>JS: AppRegistry.registerComponent runs
  RH->>JS: run the root component for the surface
  JS->>JS: first render and commit
  JS->>UI: first mount
  UI->>OS: first frame shown
```

The expensive parts are usually loading and evaluating the bundle (Hermes bytecode makes this much cheaper than parsing source), the first render of a large tree, and any synchronous work at module top level. Startup is covered in depth in the performance section.

### Surfaces

The thing React Native renders into is a **surface**: a root native view (an `RCTSurfaceHostingView`-backed root view on iOS, a `ReactSurfaceView` on Android) bound to a component registered with `AppRegistry`. An app usually has one surface for the whole screen, but brownfield apps (an existing native app that embeds React Native screens) can host several surfaces at once, each with its own React root sharing one JS runtime. Brownfield integration is covered in the native integration section.

### What runs where: the cheat sheet

| Work | Thread |
| --- | --- |
| Your component functions, hooks, `useEffect`, `setTimeout`, promises | JS |
| React reconciliation and shadow node creation | JS |
| Yoga layout and tree promotion (commit) | JS by default; designed to run on any thread |
| Diffing and view flattening | Part of mounting; prepared off or on the main thread depending on platform |
| Creating and updating `UIView` / `View` objects | Main |
| Touch handling, native scrolling | Main |
| `Animated` with `useNativeDriver: true`, Reanimated worklets on the UI runtime | Main (UI) |
| Image downloading and decoding | Background |
| Synchronous TurboModule methods | The caller's thread (usually JS) |
| Asynchronous TurboModule methods | Wherever the module dispatches them |

### Frame budgets

At 60 Hz a frame lasts 16.7 ms; at 120 Hz (ProMotion iPhones, many Android flagships) it lasts 8.3 ms. React Native has **two** budgets that can fail independently:

- **UI frames**: the main thread must finish its frame work in time. Blown by heavy mounts, expensive native views, layout thrash in native code, or main-thread module work.
- **JS frames**: the JS thread must finish a render and commit in time for JS-driven updates to appear on the next frame. Blown by heavy renders or long handlers.

The React Native DevTools Performance panel (React Native 0.89 added a Frames track) and the old perf monitor show both. A screen can scroll at 120 fps while its JS-driven counter updates at 10 fps, and the reverse is also possible.

> [!NOTE]
> **Coming from Flutter or iOS:** The JS thread plays the role of Flutter's UI thread where Dart runs `build`, and the main thread plays the role of Flutter's platform thread. React Native has no raster thread of its own because the operating system composites the native views. In iOS terms, imagine your SwiftUI `body` evaluated on a background serial queue, with a C++ engine turning the result into UIKit calls batched onto the main thread.

## Code examples

### The entry point

```tsx
// index.js: the file Metro starts from (entry point name set by the native side)
import { AppRegistry } from 'react-native';
import App from './src/App';
import { name as appName } from './app.json';

// Registers a component under a name. Native code asks for "MyApp" when it
// creates a surface; this function runs on the JS thread during bundle evaluation.
AppRegistry.registerComponent(appName, () => App);
```

Expo projects using Expo Router register the root for you through `expo-router/entry`, but the mechanism underneath is the same `AppRegistry` call.

### The native side on iOS (simplified)

The template creates a `RCTReactNativeFactory`. Since React Native 0.88 it does so in a `SceneDelegate`, because apps built with the iOS 27 SDK (Xcode 27) fail to launch without the `UIScene` lifecycle. Templates from 0.79 to 0.87 made the same calls in `AppDelegate`, with `launchOptions` instead of `connectionOptions`. This is an abridged sketch to show the shape; take the real files from the Upgrade Helper.

```swift
import UIKit
import React
import React_RCTAppDelegate
import ReactAppDependencyProvider

// Listed under UIApplicationSceneManifest in Info.plist.
final class SceneDelegate: RCTDefaultReactNativeFactoryDelegate, UIWindowSceneDelegate {
  var window: UIWindow?
  private var reactNativeFactory: RCTReactNativeFactory?  // stored, or it is deallocated

  func scene(
    _ scene: UIScene,
    willConnectTo session: UISceneSession,
    options connectionOptions: UIScene.ConnectionOptions
  ) {
    guard let windowScene = scene as? UIWindowScene else { return }
    // Codegen-generated provider: tells the runtime which TurboModules
    // and Fabric components exist in this app.
    dependencyProvider = RCTAppDependencyProvider()
    reactNativeFactory = RCTReactNativeFactory(delegate: self)

    window = UIWindow(windowScene: windowScene)
    // Starts Hermes on the JS thread, loads the bundle and mounts the
    // component registered as "MyApp" into a root view in this window.
    reactNativeFactory?.startReactNative(
      withModuleName: "MyApp",
      in: window,
      connectionOptions: connectionOptions
    )
  }

  override func bundleURL() -> URL? {
    #if DEBUG
    // Development: Metro serves the bundle over HTTP.
    RCTBundleURLProvider.sharedSettings().jsBundleURL(forBundleRoot: "index")
    #else
    // Release: the precompiled bundle (Hermes bytecode) shipped inside the app.
    Bundle.main.url(forResource: "main", withExtension: "jsbundle")
    #endif
  }
}
```

### Seeing the two threads: a blocked JS thread

```tsx
import { useEffect, useRef, useState } from 'react';
import { Animated, Pressable, ScrollView, Text, View } from 'react-native';

// Synchronous CPU work: blocks the JS thread for roughly `ms` milliseconds.
function blockFor(ms: number) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    // busy wait: nothing else in JavaScript can run meanwhile
  }
}

export function ThreadDemo() {
  const [ticks, setTicks] = useState(0);
  const spin = useRef(new Animated.Value(0)).current;

  // A JS timer: its updates need the JS thread every 100 ms.
  useEffect(() => {
    const id = setInterval(() => setTicks(t => t + 1), 100);
    return () => clearInterval(id);
  }, []);

  // A native-driver animation: after start(), it runs on the UI side
  // without needing the JS thread for each frame.
  useEffect(() => {
    const loop = Animated.loop(
      Animated.timing(spin, { toValue: 1, duration: 1000, useNativeDriver: true }),
    );
    loop.start();
    return () => loop.stop();
  }, [spin]);

  const rotate = spin.interpolate({ inputRange: [0, 1], outputRange: ['0deg', '360deg'] });

  return (
    <ScrollView>
      <Text>JS ticks: {ticks}</Text>
      <Animated.View style={{ width: 40, height: 40, backgroundColor: 'teal', transform: [{ rotate }] }} />
      <Pressable onPress={() => blockFor(3000)}>
        <Text>Block the JS thread for 3 seconds</Text>
      </Pressable>
      {Array.from({ length: 50 }, (_, i) => (
        <View key={i} style={{ height: 60 }}>
          <Text>Row {i}</Text>
        </View>
      ))}
    </ScrollView>
  );
}
```

After pressing the button, for three seconds: the tick counter freezes, the square keeps spinning, and the list keeps scrolling. Then the counter moves on: on Android it jumps, because the missed ticks were queued, and on iOS it continues from where it stopped. This is the single most useful demo for explaining React Native's threading in an interview.

### Reading layout synchronously before paint

The New Architecture lets you read layout from the committed shadow tree synchronously, so a tooltip can be positioned before the user ever sees it in the wrong place.

```tsx
import { useLayoutEffect, useRef, useState } from 'react';
import { Text, View, type ViewInstance } from 'react-native';

export function Tooltip({ text }: { text: string }) {
  const anchorRef = useRef<ViewInstance>(null);
  const [top, setTop] = useState<number | null>(null);

  useLayoutEffect(() => {
    // Runs after commit, before the result is shown. Since React Native 0.82
    // native refs are DOM-like element nodes with getBoundingClientRect().
    const rect = anchorRef.current?.getBoundingClientRect();
    if (rect) setTop(rect.height + 8); // just below the anchor; applied before paint
  }, []);

  return (
    <View>
      <View ref={anchorRef} style={{ height: 44 }}>
        <Text>Anchor</Text>
      </View>
      {top !== null && (
        <View style={{ position: 'absolute', top }}>
          <Text>{text}</Text>
        </View>
      )}
    </View>
  );
}
```

In the legacy architecture the equivalent used `onLayout` or `measure` callbacks that arrived asynchronously, so the tooltip rendered once in the wrong place and then jumped.

## Pitfalls and interview traps

> [!TRAP]
> "React Native compiles JavaScript into native code." It does not. Your JavaScript is compiled to Hermes **bytecode**, which an interpreter in the app executes. What is native is the UI: real platform views. Contrast Flutter, which compiles Dart ahead of time to machine code but draws its own pixels.

> [!TRAP]
> "React Native renders in a WebView." That describes Cordova and Ionic's classic model. React Native creates `UIView` and `android.view.View` objects. You can check in Xcode's view debugger or Android Studio's Layout Inspector.

> [!TRAP]
> "Async code runs in the background." `async`/`await`, promises and `setTimeout` all run on the **same** JS thread. Making a CPU-heavy function `async` does not move it off the JS thread; it only delays when it starts. Real parallelism needs native code, a worklet runtime or a multithreading library.

> [!TRAP]
> "Every component becomes a native view." Composite components (your `Card`, `Screen`, `Row`) never reach native code. Only host components produce shadow nodes, and view flattening then removes many layout-only `View`s from the native hierarchy. The docs cite 600 to 1000 shadow nodes becoming around 200 host views.

> [!WARNING]
> Long work in an event handler delays everything that depends on JavaScript, including a `Pressable`'s pressed style, because `Pressable`'s visual feedback is driven by React state on the JS thread. Users perceive this as "the button didn't react". Defer the heavy work to a later task or move it off the JS thread. A transition does not help, because `startTransition` runs its callback immediately.

> [!TRAP]
> "The bridge serialises my calls to JSON." That was the legacy architecture. Since 0.82 the New Architecture is the only one, calls go through JSI, and since 0.89 bridgeless mode is always on and most `RCTBridge` APIs are removed. Saying "the bridge" about a 2026 app is a red flag unless you are describing history.

> [!TRAP]
> Thinking the JS thread and the main thread are the same. On both platforms JavaScript runs on its own thread. A frozen JS thread does not freeze scrolling, and a frozen main thread does not stop JavaScript (it just cannot show the result).

## Interview questions

### Q1. Explain, end to end, how React Native puts a component on the screen.

At build time Metro bundles my TypeScript, Babel turns JSX into `jsx()` calls, and for release the bundle is compiled into Hermes bytecode. At runtime the native app starts Hermes on a dedicated JS thread and loads the bundle, and `AppRegistry` gives the native side a root component for the surface.

Then there are three phases. In the **render** phase React calls my components and reduces them to host components like `View` and `Text`; for each one it calls into Fabric through JSI, which creates an immutable C++ shadow node. In the **commit** phase Fabric runs Yoga to compute layout for every node and promotes the new tree as the next one to mount. In the **mount** phase, on the main thread, Fabric diffs the new tree against the one on screen, flattens layout-only views, and applies a minimal set of mutations to real `UIView` or Android `View` objects. The operating system then composites those views.

On updates the same pipeline runs, but React clones only the shadow nodes that changed and shares the rest, so the diff produces just a few `Update` mutations.

### Q2. Is React Native a WebView? Does it compile to native code?

Neither. It is not a WebView: the UI is made of the platform's own view classes, so a `Text` is a real text view and a `ScrollView` uses `UIScrollView` on iOS. And it does not compile JavaScript to machine code: Hermes compiles JavaScript to bytecode ahead of time, and an interpreter in the app runs it. Hermes V1, the default since 0.84, still has no JIT and no JS-to-native compilation; those are announced as future work.

So the honest one-liner is "native UI, interpreted JavaScript logic, with a C++ core in between". That is the trade-off against Flutter, which compiles Dart to machine code but renders its own pixels instead of using platform views.

### Q3. Which threads does a React Native app use, and what runs on each?

The **main thread** owns all views: it mounts the changes Fabric produces, handles touches and native scrolling, and runs native-driver animations and Reanimated UI worklets. The **JS thread** runs Hermes: all my components, hooks, event handlers, timers and promises, React's render phase and, in the default configuration, the commit with Yoga layout. Various **background threads** do networking, image decoding, file I/O and whatever native modules dispatch.

The detail that makes it senior: the renderer is designed so that commit can happen on any thread. A C++ state update, such as a `ScrollView` reporting its offset, commits from the main thread and skips the render phase entirely, and the docs describe the renderer as able to run the whole pipeline synchronously on the UI thread for an urgent event (an ordinary tap is still queued to the JS thread). That flexibility is safe only because shadow trees are immutable: two threads can hold different versions of a tree without locks, and a commit that loses a race simply retries.

### Q4. What happens to the app when the JS thread is blocked for two seconds?

Everything that needs JavaScript stops: React cannot re-render, so state changes do not appear; `setTimeout` and `setInterval` callbacks wait; JS-driven animations freeze; event handlers queue up; `Pressable`'s pressed style does not change. Network responses arrive in native code but their JavaScript callbacks wait.

What keeps working is everything on the main thread: native scrolling, native-driver animations, Reanimated worklets on the UI runtime, gestures handled natively, system UI like the keyboard. When the thread frees up, queued events and timers run in a burst, which is why a jank report often says "it froze and then jumped".

The fix depends on the cause: split work into chunks, use a transition so urgent updates win, move parsing or crypto into native code or a worklet runtime, or avoid the work entirely (memoisation, virtualised lists).

### Q5. What is the difference between "JS FPS" and "UI FPS"?

They measure two independent loops. UI FPS is how often the main thread produces a frame; it drops when mounting is heavy, a native view is expensive to draw, or native code blocks the main thread. JS FPS is how often the JS thread can complete its frame work; it drops when renders or handlers take longer than a frame.

They diverge all the time. A long list can scroll at 120 UI FPS while the JS thread is busy rendering rows, which shows up as blank cells rather than stutter. A JS-driven animation can stutter at full UI FPS because its frames never arrive. When diagnosing, I first decide which loop is failing, using the React Native DevTools Performance panel (with the Frames track added in 0.89), the Hermes sampling profiler for JS, and Xcode Instruments or Perfetto for the main thread.

### Q6. Walk me through startup, from tapping the icon to the first frame.

The OS launches the process and runs the native entry point: `AppDelegate` and, since 0.88, `SceneDelegate` on iOS, `Application` and `MainActivity` on Android. The template creates the React Native factory (or `ReactHost` on Android), which starts Hermes on the JS thread and loads the bundle: in release, a bytecode file that Hermes can map into memory and execute without parsing. Evaluating the bundle runs every module's top-level code, including `AppRegistry.registerComponent`.

Native code then asks for the registered component to be run into a surface. React renders the first tree, Fabric commits it with Yoga layout, the main thread mounts all the views, and the first frame appears. TurboModules are loaded lazily the first time JavaScript touches them, so a module that the first screen does not use costs nothing here.

The usual startup costs are bundle evaluation (large dependency graphs, heavy top-level code), the first render of a big tree, and synchronous work in native initialisation. Inline requires, a smaller first screen and deferring non-critical modules are the levers.

### Q7. What is a host component and what is a composite component? Why does the difference matter?

A **host component** is one the renderer knows how to create on the platform: `View`, `Text`, `Image`, `TextInput`, `ScrollView`, or a custom Fabric native component. A **composite component** is any function component I write that returns other components.

Only host components reach native code. React calls my composite components to get elements, keeps their state and hooks in its fiber tree, but never creates a shadow node for them. So the cost model is: composite components cost JavaScript time when they render; host components additionally cost shadow nodes, layout work and, unless flattened, native views. It also explains debugging: Xcode's view debugger shows `RCTViewComponentView` and `RCTParagraphComponentView`, never my component names.

### Q8. Where does layout happen, and why is it not done by UIKit or Android's layout system?

Layout happens in C++ in **Yoga**, during the commit, over the shadow tree. Yoga implements Flexbox, so the same style object produces the same frames on both platforms. Only the final frames are handed to the native views; the native views do not run Auto Layout or Android's `measure`/`layout` for React Native content.

Doing it in C++ gives three things: identical layout on iOS and Android, the ability to compute layout off the main thread, and synchronous access to layout from JavaScript (`getBoundingClientRect` in a layout effect). The exception is content only the platform can measure, chiefly text: Yoga calls a measure function that asks the platform's text layout engine for the size of the paragraph under the given constraints.

### Q9. What does splitting the pipeline into render, commit and mount buy you?

It separates the work by which thread may do it and by when it is allowed to become visible. Render is React's job and can be interrupted: React can start rendering a low-priority transition, abandon it when an urgent update arrives, and nothing is lost because nothing was mounted. Commit produces a complete, laid-out, immutable tree, so the next tree is always consistent; there is never a half-updated UI. Mount is the only phase that touches views, and it applies a minimal diff on the main thread.

This split is what lets the New Architecture support React's concurrent features (transitions, Suspense) and synchronous layout reads. The legacy renderer streamed UI operations to native as React produced them, so it could neither abandon work nor guarantee a consistent snapshot.

### Q10. How does a tap become a state update and then new pixels?

The touch arrives on the main thread from UIKit or Android, and the view hierarchy is hit-tested. Fabric's event emitter for the target view sends the event to the JS thread; since 0.88 it travels through a W3C-style capture and bubble path, so `stopPropagation` behaves as on the web. My `onPress` runs and calls a state setter. React batches the update, renders the affected components, clones the changed shadow nodes, commits with layout, and Fabric schedules a mount. On the main thread the diff yields a few `Update` mutations, which set properties on existing views, and the next frame shows the change.

The latency is one hop to JS, the JS work, and one hop back. With a free JS thread that is comfortably within a frame or two. With a busy JS thread the tap waits in the queue, which is the most common cause of "unresponsive buttons".

### Q11. What appears on screen while this handler runs, and why?

```tsx
function Checkout() {
  const [submitting, setSubmitting] = useState(false);

  const onPress = () => {
    setSubmitting(true);
    const receipt = buildReceipt(cart); // takes 800 ms of synchronous work
    submit(receipt);
  };

  return (
    <Pressable onPress={onPress}>
      <Text>{submitting ? 'Submitting…' : 'Pay now'}</Text>
    </Pressable>
  );
}
```

The text does not change to "Submitting…" until after `buildReceipt` finishes. `setSubmitting(true)` only schedules a render; React renders when the handler returns and the JS thread is free. For 800 ms the button looks dead, and the pressed style may also stick because it too is driven from JavaScript.

Fixes, in order of preference: make `buildReceipt` cheaper or move it to native or a worker runtime; or let the "Submitting…" state commit first by deferring the heavy work to a later task (for example a `setTimeout(..., 0)`), so the UI updates before the thread is blocked. An effect that reacts to `submitting` is too early: after a press React runs effects before the new text is on screen. Wrapping the heavy work in `startTransition` does not help here: transitions make React's *rendering* interruptible, not arbitrary synchronous code.

### Q12. Where do native modules run, and how does a call from JavaScript reach Swift or Kotlin?

A TurboModule is a C++ object exposed to JavaScript through JSI. Codegen generates, from my TypeScript spec, the C++ code that converts JS values to native types and calls the Objective-C++ or Kotlin implementation (Swift through an Objective-C++ shim or the Expo Modules API). A synchronous method runs on the calling thread, which is the JS thread, and its return value comes straight back. An asynchronous method returns a promise; the native side does the work wherever it chooses (a background queue, the main thread for UIKit work) and resolves the promise, which schedules the continuation back on the JS thread.

Modules are created lazily on first access, unlike the legacy architecture where module metadata was gathered at startup. The design rule I follow: synchronous methods only for cheap, non-blocking reads; anything that does I/O is asynchronous.

### Q13. Why can JavaScript not manipulate a `UIView` directly, even with JSI?

UIKit and the Android view system are main-thread only, and JavaScript runs on another thread. JSI makes calls synchronous, but synchronous on the JS thread: if JavaScript reached into a `UIView` it would race with the main thread. So the architecture gives JavaScript an immutable description (the shadow tree) and lets the main thread apply changes at a safe point in its frame.

You can run code on the UI thread from JavaScript's point of view with Reanimated worklets: functions copied to a separate JS runtime that lives on the UI thread. That is how gesture-driven animations update view properties every frame without waiting for the JS thread. It is a deliberate, narrow escape hatch, not a way to manipulate arbitrary views.

### Q14. How is text rendered and laid out?

`<Text>` becomes a paragraph shadow node whose content is an attributed string built from nested `Text` children. Yoga cannot measure text, so the paragraph shadow node has a measure function that calls the platform's text layout system (`NSLayoutManager`/TextKit on iOS, Android's text layout on Android) with the width constraint, and gets back a size. That measurement happens during the commit, which is why huge amounts of text can make commits expensive.

The consequences: text must be inside `<Text>` (a bare string inside a `View` is an error), nested `Text` is a single native text view with spans rather than nested views, and font scaling with the system text size affects layout because measurement uses the scaled font.

### Q15. What is wrong with this code?

```tsx
function Banner() {
  const ref = useRef<ViewInstance>(null);
  const [height, setHeight] = useState(0);

  useEffect(() => {
    const rect = ref.current?.getBoundingClientRect();
    if (rect) setHeight(rect.height);
  }, []);

  return (
    <View>
      <View ref={ref}><Text>Long promotional text…</Text></View>
      <View style={{ height, backgroundColor: 'gold' }} />
    </View>
  );
}
```

It reads layout in `useEffect`. Effects run after the mount has been scheduled, so the user can see a frame where the gold view has height 0, then a second frame where it jumps to the right size: visible flicker. The read itself is fine (it is synchronous from the committed shadow tree), but the timing is wrong.

Use `useLayoutEffect`: it runs after the commit and before the result is shown, and a state update inside it is processed synchronously so the first visible frame already has the right height. Better still, avoid measuring at all when layout can express it, for example with Flexbox or `aspectRatio`.

### Q16. How does React Native's architecture compare with Flutter's?

Both separate a declarative description of the UI from the objects that do layout and painting, and both run app code on a thread other than the platform's main thread. The differences are in the last mile and in compilation.

| | React Native | Flutter |
| --- | --- | --- |
| App code | JavaScript, Hermes bytecode, interpreted | Dart, AOT-compiled to machine code |
| Description layer | React elements and fibers | Widget and Element trees |
| Layout | Yoga Flexbox over a C++ shadow tree | RenderObject tree, constraints down and sizes up |
| Drawing | Platform views composited by the OS | Flutter's engine paints everything with Impeller |
| Native calls | JSI, synchronous or async, via TurboModules | Platform channels (async messages) or Dart FFI (synchronous C) |
| Look and feel | Native by default, accessibility from the platform | Pixel-identical across platforms, accessibility via a semantics tree |

The senior framing: React Native buys native fidelity and platform integration (text, inputs, accessibility, system behaviours) at the cost of a translation layer and a dependency on two view systems; Flutter buys total rendering control and consistency at the cost of reimplementing platform behaviour. Neither is universally faster; each fails differently.

### Q17. What is a surface, and why would an app have more than one?

A surface is a root native view bound to a component registered with `AppRegistry`, with its own React root and its own shadow tree. A greenfield app usually has one. A brownfield app, an existing native app that embeds some React Native screens, often creates a surface per screen or per embedded widget, all sharing one Hermes runtime and one JS thread.

That sharing is the design point to mention: multiple surfaces are cheap in memory because they share the runtime and the bundle, but they also share one JS thread, so a heavy screen can slow down an unrelated embedded widget. Teams with many embedded surfaces therefore watch JS thread time globally, not per screen.

### Q18. A product manager asks why the app "freezes for a second" when a screen opens. How do you investigate?

First decide which thread freezes. If scrolling and system animations still work while content does not update, the JS thread is busy; if nothing moves at all, the main thread is blocked. I would capture a trace with the React Native DevTools Performance panel to see JS tasks, React renders and the Frames track, and if the main thread is suspect, Instruments' Time Profiler or Perfetto on Android.

Typical JS-side causes on screen open: rendering a huge non-virtualised list, synchronous parsing of a large cached payload, many components subscribing to a global store and re-rendering, or heavy top-level work in a lazily required module. Typical main-side causes: mounting thousands of views at once, expensive native components (maps, video), or synchronous native module calls doing I/O on the main thread. The fix follows the cause; the senior point is to measure before guessing, and to add a regression check (a startup or screen-transition metric in CI or in production monitoring) once fixed.

### Q19. When is React Native's architecture the wrong fit?

When the core of the product is a continuous, frame-by-frame computation that must touch the UI every frame and cannot be expressed as declarative animations or worklets, for example a custom game loop, a complex camera pipeline with real-time effects, or a very custom rendering engine. Those want native code or a dedicated renderer (React Native can host it as a native component, or use Skia).

It is also a weaker fit when the team has no capacity to own native code at all yet depends on many uncommon platform features, because every gap becomes a native module to write and maintain. It is a strong fit for product apps with forms, lists, feeds and standard navigation, shared business logic with web, and teams that value over-the-air updates. A senior answer names the specific risk and the mitigation (a native module, a brownfield split, Skia) rather than declaring a winner.

### Q20. How would you explain React Native's performance model to a team of experienced native engineers joining the project?

I would give them three rules. One: there are two budgets, the JS thread and the main thread, and they fail independently; always ask which one is failing. Two: JavaScript is single-threaded and does not preempt itself, so a long synchronous function blocks rendering, timers and handlers; `async` does not help. Three: anything that tracks a finger or runs every frame should not round-trip through the JS thread, so use native-driver Animated, Reanimated worklets and Gesture Handler.

Then I would map their intuitions: React's render is like SwiftUI's `body` or Flutter's `build`, cheap and repeatable; Fabric's mount is like batching UIKit updates on the main thread; Yoga replaces Auto Layout. And I would show them the tools: the React DevTools Profiler for wasted renders, the Hermes sampling profiler for JS hotspots, and Instruments or Perfetto for the native side, so that they debug with evidence from day one.

## Problem solving

### Problem 1: Annotate the threads

For each numbered line, say which thread runs it in a default React Native 0.89 app.

```tsx
function Profile({ userId }: { userId: string }) {
  const [user, setUser] = useState<User | null>(null);      // 1

  useEffect(() => {
    fetch(`https://api.example.com/users/${userId}`)        // 2
      .then(r => r.json())                                  // 3
      .then(setUser);                                       // 4
  }, [userId]);

  return user ? <Text>{user.name}</Text> : <ActivityIndicator />; // 5
}
```

And where are the `UIActivityIndicatorView` and the text view created?

#### Solution

1. JS thread: the component body runs during React's render phase.
2. The `fetch` call starts on the JS thread; the HTTP request itself is performed by native networking code on a background thread.
3. The `.then` callback runs on the JS thread when the response arrives. `r.json()` parses on the JS thread, so a very large payload costs JS time.
4. `setUser` runs on the JS thread and schedules a render, which also runs on the JS thread. (The snippet is trimmed to show threads: real code also aborts the request in the effect cleanup, so an old `userId` cannot overwrite a newer one, and handles errors.)
5. Rendering the elements happens on the JS thread, and so does the creation of shadow nodes and, by default, the commit with Yoga layout.

The native `UIActivityIndicatorView` and the paragraph view are created and updated on the **main thread** during the mount phase. Text measurement for the paragraph happens during the commit by calling the platform's text layout code.

### Problem 2: Diagnose the jank report

Users report: "When the chat screen receives many messages at once, the typing indicator animation stutters, but scrolling the message list is smooth." The typing indicator is an `Animated` loop with `useNativeDriver: false` that animates `opacity` and `translateY`. What is happening and how do you fix it?

#### Solution

Scrolling is smooth, so the main thread is fine. The typing indicator stutters, and it is driven by the JS thread because `useNativeDriver: false` makes Animated compute every frame in JavaScript and send the values through a render or a direct update. When a burst of messages arrives, the JS thread is busy parsing payloads, updating the store and rendering new rows, so animation frames are late.

Fixes:

- Switch the indicator to `useNativeDriver: true`. `opacity` and transforms are supported by the native driver, so after `start()` the animation runs on the UI side without the JS thread. (Since 0.89 even layout props can be animated natively through the shared animation backend.)
- Or implement it with Reanimated, whose worklets run on the UI thread.
- Separately, reduce the burst cost: batch incoming messages, normalise once, make sure only the new rows render (stable keys, memoised row components, a virtualised list), and do heavy parsing off the JS thread if payloads are large.

### Problem 3: Place the work

You are building a receipt scanner. After the camera captures a photo, the app must crop, deskew, run on-device OCR, and show the parsed total with an animated highlight. A junior proposes doing image processing in JavaScript "because it's async". Lay out where each piece should run and why.

#### Solution

- **Capture and image processing (crop, deskew)**: native code on a background thread, exposed through a TurboModule (or an Expo module, or a frame-processor library). JavaScript would block the JS thread, and pixel buffers should not be copied into the JS heap at all. Return a file URI or a small result object, not the image bytes.
- **OCR**: native, using the platform's on-device text recognition (Vision on iOS, ML Kit on Android), asynchronous with a promise. The native side picks the queue.
- **Parsing the OCR text into a total**: JavaScript is fine; it is small string work.
- **Showing the result**: React state update on the JS thread, normal render, commit and mount.
- **Animated highlight**: native-driver Animated or Reanimated, so it stays smooth even if JavaScript is busy handling the result.

The principle: JavaScript coordinates and holds product logic; heavy, data-parallel or per-frame work runs in native code or on the UI runtime, and only small results cross into JavaScript.

## Recap

- React Native runs your JavaScript in Hermes on a dedicated **JS thread** and renders **real native views** created on the **main thread**. It is neither a WebView nor a JS-to-native compiler.
- The pipeline is **render** (React and shadow node creation), **commit** (Yoga layout, tree promotion), **mount** (diff, view flattening, view mutations on the main thread).
- Only **host components** become shadow nodes; composite components exist only in React's fiber tree.
- **JSI** connects JavaScript to C++ synchronously; the asynchronous JSON bridge is gone (New Architecture only since 0.82, bridgeless always on in 0.89).
- A blocked JS thread freezes renders, timers and JS-driven animations, but native scrolling and native-driver animations continue.
- There are **two frame budgets** (JS and UI) that fail independently: identify which one before optimising.
- Layout is Flexbox computed by **Yoga** in C++; text is measured by the platform. Layout can be read synchronously in `useLayoutEffect` with `getBoundingClientRect`.
- Compared with Flutter: React Native uses platform views and interpreted bytecode; Flutter paints its own pixels from AOT-compiled Dart.
