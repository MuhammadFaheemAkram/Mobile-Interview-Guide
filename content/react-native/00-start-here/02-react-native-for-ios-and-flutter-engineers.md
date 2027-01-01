---
title: React Native for iOS and Flutter Engineers
summary: A precise concept map from SwiftUI, UIKit and Flutter to React and React Native, covering the UI model, rendering pipeline, state, lifecycle, threading, navigation, native interop, tooling and release, plus the mental-model shifts and traps native engineers fall into.
level: core
tags: [react-native, concept-map, swiftui, uikit, flutter, mental-model, onboarding]
checked: 2026-12-23
---

## Overview

If you already know SwiftUI, UIKit and Flutter well, you know most of what React Native is trying to do. React is a declarative UI library with a tree of components, local state, a diffing step and keys, which is the same family of ideas as SwiftUI views and Flutter widgets. React Native then does what UIKit does at the bottom: it creates and updates real platform views. The details that differ are exactly the ones interviews probe, because they are where experienced engineers from other stacks write subtle bugs.

This page is a bridge. It gives you side-by-side tables for every layer (language, UI model, rendering pipeline, re-render rules, lifecycle, state, concurrency, threading, lists, layout, navigation, native interop, tooling, testing and release), then the same small screen written three ways, then the traps that catch native and Flutter engineers. Each later topic in the track goes deeper; this page tells you where your intuition is right and where it is wrong.

Three sentences to hold on to before the tables:

1. **React is like Flutter's widget layer, not like SwiftUI's dependency tracking.** When a component renders, all of its children render too unless they are memoized, the same way a Flutter `build` creates new child widgets. SwiftUI instead tracks which properties `body` read and compares view inputs.
2. **React Native is like UIKit at the bottom, not like Flutter.** Flutter paints every pixel with its own engine. React Native creates `UIView` and `android.view.View` objects and sets their properties, so you get native text input, scrolling physics and accessibility for free, and native quirks too.
3. **TypeScript looks like Swift and Dart but runs as JavaScript.** There are no value types for objects, equality is by reference, closures capture a specific render's values, numbers are 64-bit floats, and there is no built-in task cancellation.

## How it works under the hood

### One paragraph on each model

**SwiftUI.** A `View` is a value type describing UI. SwiftUI keeps the real state (`@State`, `@Observable` objects) outside the struct, in storage tied to the view's identity in the hierarchy. An attribute graph records which properties each `body` read; when one changes, only the dependent `body` re-evaluates. SwiftUI compares the new view values with the old ones and updates the underlying UIKit and Core Animation layers. Identity is structural (position in the hierarchy) or explicit (`.id()`, `ForEach` identifiers).

**Flutter.** A `Widget` is an immutable configuration. The framework keeps three trees: widgets (configuration, rebuilt freely), elements (the long-lived instances that hold `State` and identity) and render objects (layout and paint). `setState` marks an element dirty; on the next frame its `build` runs and returns new widgets, which the element diffs against the old ones by runtime type and key. Render objects lay out with box constraints and paint into layers, and the engine rasterises them with Impeller. No platform views are involved unless you embed one.

**React Native.** A component is a JavaScript function that returns elements, plain objects describing what should be on screen. React keeps the real instances (called fibers) that hold state and hooks, keyed by position and `key`. A state update schedules a re-render of that component and, by default, all of its descendants. React diffs the new element tree against the previous one (reconciliation) and hands the result to the Fabric renderer through JSI. Fabric builds an immutable shadow tree in C++, lays it out with Yoga (a Flexbox engine), computes the minimal set of mutations and applies them to real native views on the UI thread.

### The layer map

| Layer | SwiftUI and UIKit | Flutter | React Native |
| --- | --- | --- | --- |
| Language | Swift | Dart | TypeScript, run as JavaScript |
| Runtime in release | Native machine code | Dart AOT machine code | Hermes bytecode, compiled at build time, run by the Hermes VM |
| UI description | `View` structs, `body` | `Widget` objects, `build` | Function components returning JSX elements |
| Long-lived instance holding state | Attribute graph storage tied to identity | `Element` plus `State` | Fiber node with its hooks list |
| Layout engine | SwiftUI layout protocol, Auto Layout in UIKit | Render objects with box constraints | Yoga Flexbox in C++ (part of Fabric) |
| What is drawn | UIKit views and Core Animation layers | Flutter's own layers rasterised by Impeller | Native `UIView` and Android `View` objects |
| Bridge to platform code | None needed, direct calls | Platform channels, Pigeon, FFI, direct interop | JSI: TurboModules, Fabric native components, Expo Modules |
| Package manager | Swift Package Manager, CocoaPods | pub | npm, Yarn, pnpm, plus SPM or CocoaPods and Gradle for native code |
| Dev loop | Xcode previews, rebuild | Hot reload, hot restart | Fast Refresh, reload |

### Concept map: the UI model

| Concept | SwiftUI | Flutter | React and React Native |
| --- | --- | --- | --- |
| Unit of UI | `struct X: View` | `StatelessWidget`, `StatefulWidget` | `function X(props) { return <View /> }` |
| Inputs | Stored properties, `init` | Constructor fields | `props` object (typed with an interface or type) |
| Output | `var body: some View` | `Widget build(BuildContext)` | The return value of the function: JSX |
| Children | `@ViewBuilder content: () -> Content` | `child`, `children` | `props.children` or named props of type `ReactNode` |
| Grouping without a container | `Group` | No direct equivalent (use a list of widgets in a parent) | Fragment `<>...</>` |
| Conditional UI | `if` in a `ViewBuilder` | `if` in collection literals, ternaries | `cond && <X />`, ternaries, early `return null` |
| Lists in code | `ForEach(items) { }` | `children: items.map(...).toList()` | `items.map(item => <Row key={item.id} />)` |
| Identity hint | `.id(value)`, `Identifiable` | `Key`, `ValueKey`, `ObjectKey`, `GlobalKey` | `key` prop on an element in a list or any element |
| Reset state by identity | Change `.id()` | Change the key | Change the `key` |
| Primitive text | `Text("Hi")` | `Text('Hi')` | `<Text>Hi</Text>`: all text must be inside `<Text>` |
| Container | `VStack`, `HStack`, `ZStack` | `Column`, `Row`, `Stack` | `<View>` with Flexbox (`flexDirection: 'column'` by default) |
| Styling | Modifiers | Widget properties and wrapper widgets | `style` prop with a `StyleSheet` object |
| Environment values | `@Environment` | `InheritedWidget`, `Theme.of(context)` | Context: `createContext`, `use(Context)` or `useContext` |
| Imperative handle to a view | `UIViewRepresentable` coordinator, `FocusState` | `GlobalKey`, controllers | `ref` (a prop in React 19), DOM-like node APIs since 0.82 |
| Error fallback UI | No built-in boundary | `ErrorWidget.builder` | Error boundary (still a class component) |

> [!NOTE]
> **Coming from Flutter or iOS:** the closest one-line mapping is "a React component is a Flutter `StatelessWidget` whose `build` can call hooks to get state". There is no separate `State` class: `useState` gives the function a slot of state stored on the fiber, found by call order. That is why hooks must be called in the same order on every render.

### Concept map: the rendering pipeline

| Step | SwiftUI | Flutter | React Native (Fabric) |
| --- | --- | --- | --- |
| Trigger | A tracked dependency changes | `setState`, an `InheritedWidget` change, an animation tick | A state setter, a context change, a store subscription, a parent re-render |
| Scheduling | Coalesced into the next run loop transaction | Element marked dirty, `scheduleFrame` | Update queued on a lane (priority), batched per event |
| Describe | Re-evaluate `body` of affected views | `build` dirty elements | Call component functions (render phase), JS thread |
| Diff | Compare view values by identity | `Widget.canUpdate`: same runtime type and key | Reconciliation: same element type and key keeps the fiber |
| Layout | SwiftUI layout pass | `performLayout` with constraints | Yoga in C++ during commit, by default on the JS thread |
| Apply | Update UIKit views and layers | Paint into layers | Mount: create, update, insert and remove native views on the UI thread |
| Draw | Core Animation render server | Raster thread with Impeller | The platform draws native views (Core Animation, Android RenderThread) |

```mermaid
flowchart LR
  subgraph RN["React Native"]
    A1["State setter"] --> A2["Render on JS thread"]
    A2 --> A3["Commit: shadow tree and Yoga"]
    A3 --> A4["Mount on UI thread"]
    A4 --> A5["Native views draw"]
  end
  subgraph FL["Flutter"]
    B1["setState"] --> B2["build on UI isolate"]
    B2 --> B3["layout and paint"]
    B3 --> B4["Raster thread, Impeller"]
  end
```

Two consequences matter in interviews. First, the React render phase is pure computation in JavaScript: no native views are touched until commit and mount, so React can pause, discard or restart a render (concurrent rendering) without visible tearing. Second, because Fabric's shadow tree is in C++ and accessible synchronously through JSI, React Native can measure layout and run `useLayoutEffect` before the frame is shown, which the legacy asynchronous bridge could not do reliably.

### Concept map: when does UI code re-run?

This is the most important row-by-row comparison on the page, because the defaults differ.

| Question | SwiftUI | Flutter | React |
| --- | --- | --- | --- |
| Does own state change re-run it? | Yes, if `body` read that state | Yes, `setState` rebuilds the element | Yes, if the new value is not `Object.is` equal to the old one |
| Does a parent re-run re-run the child? | Child `init` runs; `body` runs only if the child's inputs changed | Yes, a new widget instance rebuilds the child, unless the same instance (for example `const`) is passed | Yes, unless the child is wrapped in `memo` and its props are shallow-equal, or it receives the very same element object (for example `children` passed from above, or an element the React Compiler cached) |
| Does a prop with the same contents count as unchanged? | Inputs compared by value where possible | Widgets compared by identity, then `canUpdate` | Props compared shallowly by reference: a new object or function is "changed" |
| Does reading a shared value subscribe? | Yes, Observation tracks reads automatically | Only via `InheritedWidget` dependency or a listener | Only via `useContext` or `use(Context)`, or a store hook such as `useSyncExternalStore` |
| How to skip work | Usually automatic | `const` constructors, splitting widgets, selectors | Move state down, `memo`, `useMemo`, `useCallback`, or the React Compiler, selectors |

> [!TRAP]
> **"React only re-renders a component when its props change."** False, and the single most common misconception. A component re-renders when its parent re-renders, whatever its props are, unless it is memoized or the parent passes the very same element object (as with `children`). Props equality only matters for memoized components. Flutter engineers usually get this right instinctively; SwiftUI engineers usually get it wrong.

### Concept map: hooks and lifecycle

| Need | SwiftUI | Flutter | React |
| --- | --- | --- | --- |
| Local state | `@State` | Field in `State<T>` plus `setState` | `useState` |
| State with transitions | A reducer in TCA, or a method on an `@Observable` model | Cubit or Bloc | `useReducer` |
| Mutable value that does not re-render | A reference held outside `body`, `@State` holding a class | A plain field in `State<T>` | `useRef` (`ref.current`) |
| Derived value cached | Computed property; memoised in a model | Computed in `build` or cached in `State` | `useMemo`, or just compute it (React Compiler caches it) |
| Stable callback identity | Not needed | Not needed (methods are stable) | `useCallback`, or the React Compiler |
| Run when first shown | `.onAppear`, `.task` | `initState` | `useEffect(fn, [])` |
| Run when an input changes | `.onChange(of:)`, `.task(id:)` | `didUpdateWidget`, `didChangeDependencies` | `useEffect(fn, [input])` |
| Cleanup on removal | `.onDisappear`, `.task` cancellation | `dispose` | The function returned from the effect |
| Before paint, measure and adjust | `onGeometryChange`, `GeometryReader` | Post-frame callback, `RenderBox` size | `useLayoutEffect` with `ref.current.measure` or `getBoundingClientRect` |
| Async work tied to lifetime | `.task` (auto-cancelled) | `initState` plus manual cancel in `dispose` | `useEffect` plus `AbortController`, or TanStack Query |
| Read latest value in a callback without re-subscribing | Not an issue | Not an issue | `useEffectEvent` (React 19.2), or a ref |
| Inherited value | `@Environment` | `InheritedWidget`, `Provider` | Context with `use(Context)` |
| External store subscription | `@Observable` | `ValueListenableBuilder`, `StreamBuilder`, `ref.watch` | `useSyncExternalStore`, or the library's hook |
| Screen visible or hidden | `.onAppear` in a `NavigationStack` | `RouteAware`, visibility detector | `useFocusEffect` or `useIsFocused` from React Navigation |
| App foreground or background | `scenePhase` | `AppLifecycleListener` | `AppState`, and `useAppState()` since React Native 0.89 |

The lifecycle in React is expressed as effects rather than methods, which changes how you think about it:

```mermaid
sequenceDiagram
  participant R as React
  participant C as Component
  participant N as Native views
  R->>C: render with props and state
  C-->>R: elements
  R->>N: commit and mount changes
  R->>C: run layout effects
  N-->>N: frame shown
  R->>C: run effects
  Note over R,C: on the next change, cleanup of the old effect runs first, then the new effect
  R->>C: on unmount, run all cleanups
```

> [!NOTE]
> **Coming from Flutter or iOS:** do not translate `initState` to `useEffect(..., [])` and `dispose` to its cleanup and stop there. An effect is "keep this external thing in sync with these values". When the values change, React runs the cleanup and then the effect again. In development, `<StrictMode>` (you wrap the app in it yourself) deliberately mounts, unmounts and remounts components once, so every effect must be safe to run, clean up and run again. SwiftUI's `.task(id:)` is the closest equivalent: cancel the old work, start new work when the id changes.

### Concept map: state management

| Kind of state | SwiftUI | Flutter | React Native |
| --- | --- | --- | --- |
| Local UI state | `@State` | `StatefulWidget`, `ValueNotifier` | `useState`, `useReducer` |
| Shared across a subtree | `@Environment` with an `@Observable` model | `InheritedWidget`, Provider | Context, often with `useReducer` |
| Global client state | `@Observable` singletons injected via environment, TCA store | Riverpod, Bloc | Zustand, Redux Toolkit, Jotai, MobX |
| Atom-style fine-grained state | Observation tracks properties automatically | Riverpod providers | Jotai atoms, Legend State |
| Server cache (fetch, cache, refetch, invalidate) | Hand-written repositories, or SwiftData | Riverpod `FutureProvider`, hand-written repositories | TanStack Query, RTK Query, Apollo for GraphQL |
| Forms | `@State` plus validation | `Form`, `TextEditingController`, `reactive_forms` | react-hook-form with zod |
| Navigation state | `NavigationPath` | go_router state | React Navigation or Expo Router state, URL-like paths |
| Persisted small values | `@AppStorage`, `UserDefaults` | `shared_preferences` | MMKV, AsyncStorage, `expo-secure-store` for secrets |

| Library | Closest analogue | Why |
| --- | --- | --- |
| Redux Toolkit | Bloc, TCA | Single store, actions or events, reducers, middleware, time-travel devtools |
| Zustand | Riverpod `Notifier`, a small `@Observable` store | Small store with selectors, no providers needed, outside-React access |
| Jotai | Riverpod providers | Atoms that compose and derive, fine-grained subscriptions |
| MobX | SwiftUI Observation, MobX for Dart | Observable objects with automatic dependency tracking |
| TanStack Query | No direct core equivalent; closest is a Riverpod `AsyncNotifier` with caching | Caching, deduplication, background refetch, invalidation for server data |

The state management section covers each in depth. The key mindset shift: React's built-in state compares by reference, so updates must create new objects. Libraries hide this (Redux Toolkit uses Immer, MobX uses proxies), but the rule underneath does not change.

### Concept map: the language

| Topic | Swift | Dart | TypeScript and JavaScript |
| --- | --- | --- | --- |
| Type system | Nominal | Nominal | Structural: any object with the right shape fits, types erased at runtime |
| Value types | `struct`, `enum` copied on assignment | Only primitives and records behave like values | Only primitives are values. Objects and arrays are always shared references |
| Equality | `==` via `Equatable`, `===` identity | `==` overridable, `identical` | `===` is identity for objects; no overridable equality. Avoid `==` (coercion) |
| Absence | `Optional<T>`, `nil` | Nullable `T?`, `null` | `null` and `undefined`, `T \| undefined`, `?.` and `??` |
| Sum types | `enum` with associated values | `sealed` classes, patterns | Discriminated unions: `{ status: 'loading' } \| { status: 'ok'; data: T }` |
| Enums | `enum` | `enum` | Union of string literals preferred; TS `enum` exists but is discouraged |
| Interfaces | `protocol` | Abstract class, `interface` modifier | `interface` or `type`, satisfied by shape |
| Extensions | `extension` | `extension` | None for types; use functions. Never patch built-in prototypes |
| Errors | Typed `throws`, `Result` | Exceptions, any object | `throw` anything; `catch (e: unknown)`; many teams use result objects |
| Generics | Reified, with constraints | Reified | Erased at runtime, constraints with `extends` |
| Immutability | `let`, value semantics | `final`, `const` | `const` only freezes the binding; `readonly`, `as const`, `Object.freeze` |
| Numbers | `Int`, `Double`, exact integer types | `int`, `double` | One `number` (64-bit float); `BigInt` for large integers |
| Concurrency | Tasks, actors, structured concurrency | Futures, isolates | Promises on one thread, async/await, no built-in cancellation |
| Memory | ARC, retain cycles | Tracing GC | Tracing GC (Hermes); leaks come from subscriptions and timers kept alive |

> [!TRAP]
> **Structural typing hides runtime bugs.** TypeScript checks shapes at compile time only. A JSON response typed as `User` is not validated at runtime: `as User` is a promise you made to the compiler, not a check. Use a schema validator such as zod at the network boundary, the same way you would use a `Codable` decoder that throws on bad input.

### Concept map: concurrency

| Topic | Swift concurrency | Dart | JavaScript in React Native |
| --- | --- | --- | --- |
| Threads your code runs on | Main actor plus the cooperative pool | One isolate per event loop; more via `Isolate.run` | One JS thread for the main runtime; worklet runtimes for UI-thread code |
| Future value | `Task<T, Error>`, `async let` | `Future<T>` | `Promise<T>` |
| Awaiting | `await` suspends the task, frees the thread | `await` yields to the event loop | `await` yields to the event loop, resumes as a microtask |
| Microtasks | Not a concept | Microtask queue before the event queue | Microtask queue (promise jobs) drained before the next task |
| Parallelism | Task groups, actors on the pool | Isolates with message passing | None on the JS thread. Native threads via native modules, worklet runtimes, or background threads in libraries |
| Data races | Prevented at compile time in Swift 6 | Impossible within an isolate | Impossible within one runtime; logical races between async operations remain |
| Cancellation | Cooperative, built in, propagates | No built-in cancellation for futures | `AbortController` and `AbortSignal`, passed explicitly |
| Structured concurrency | Yes | No | No: an un-awaited promise lives on; cancel in effect cleanup |
| Unhandled errors | Propagate through `try await` | Zone errors | Unhandled promise rejections: a warning in development, silent in release unless your crash reporter tracks them |

Dart engineers have an advantage here: Dart's event loop with its microtask and event queues is almost the same model as JavaScript's. Swift engineers must unlearn two things. There is no parallelism on the JS thread, so a long synchronous loop freezes every JavaScript-driven interaction. And there is no automatic cancellation, so every effect that starts async work must cancel or ignore it in its cleanup.

### Concept map: threads

| Thread | iOS app | Flutter (since 3.29 on iOS and Android) | React Native (New Architecture) |
| --- | --- | --- | --- |
| Platform main thread | UIKit, SwiftUI, touches, layout | Platform main thread, also runs the Dart UI isolate | UI thread: native views, touches, mount phase, native-driven animations, Reanimated worklets |
| Your application code | Main actor plus pool | Dart UI isolate on the main thread | JS thread: React render, effects, event handlers, business logic |
| Layout | Main thread | UI isolate | Yoga during commit, by default on the JS thread for React updates |
| Drawing | Render server process | Raster thread | Native drawing (Core Animation, Android RenderThread) |
| Heavy work | Pool, `@concurrent`, `Task.detached` | `Isolate.run` | Native module threads, worklet runtimes, splitting work across frames |

```mermaid
flowchart TD
  T["Touch on screen"] --> U["UI thread receives event"]
  U --> J["JS thread runs onPress"]
  J --> R["React render on JS thread"]
  R --> C["Commit: shadow tree and Yoga layout"]
  C --> M["Mount on UI thread"]
  M --> D["Native views draw the frame"]
```

The practical difference from Flutter: in React Native the JavaScript thread is **not** the main thread. If JavaScript is busy for 500 ms, native scroll views still scroll and native-driven animations keep running, but `onPress` handlers, JavaScript-driven animations and state updates wait. In Flutter since 3.29, a long Dart task blocks the platform main thread as well. In UIKit, the same freeze blocks touches, scrolling and layout. This is why React Native performance work separates "JS frame rate" from "UI frame rate" in its tools.

### Concept map: lists, layout and styling

| Topic | UIKit and SwiftUI | Flutter | React Native |
| --- | --- | --- | --- |
| Long list | `UICollectionView` with cell reuse, `List` | `ListView.builder`, slivers | `FlatList` (virtualised: mounts a window, unmounts the rest); FlashList (recycles views like cells) |
| Item identity | Diffable data source identifiers, `Identifiable` | Keys in builders | `keyExtractor` or `key` |
| Sections | Supplementary views, `Section` | Slivers, grouped lists | `SectionList`, FlashList with headers |
| Layout model | Auto Layout constraints, SwiftUI propose-and-accept | Constraints down, sizes up, parent positions | Flexbox via Yoga: `flexDirection` defaults to `column`, `flexShrink` to 0, `alignContent` to `flex-start` |
| Units | Points | Logical pixels | Density-independent points (dp on Android, points on iOS) |
| Style inheritance | Environment modifiers cascade (`.font`) | `DefaultTextStyle`, `Theme` | None, except text styles inherited by nested `<Text>` |
| Safe areas | `safeAreaInset`, layout guides | `SafeArea`, `MediaQuery.padding` | `react-native-safe-area-context` |
| Screen size | Size classes, `GeometryReader` | `MediaQuery`, `LayoutBuilder` | `useWindowDimensions`, `onLayout` |
| Platform branching | `#if os(iOS)` | `Platform.isIOS`, `defaultTargetPlatform` | `Platform.OS`, `Platform.select`, `.ios.tsx` and `.android.tsx` files |

### Concept map: navigation

| Concept | SwiftUI and UIKit | Flutter | React Native |
| --- | --- | --- | --- |
| Stack | `NavigationStack`, `UINavigationController` | `Navigator`, go_router | Native stack navigator from React Navigation, backed by `react-native-screens` (real `UINavigationController` and Android fragments) |
| Tabs | `TabView`, `UITabBarController` | `NavigationBar`, `StatefulShellRoute` | Bottom tabs navigator; native tabs in Expo Router and by default in React Navigation 8 (pre-release) |
| Declarative routes | `NavigationPath` with values | go_router route table | Static config in React Navigation 7, or files in Expo Router |
| File-based routing | None | None in core | Expo Router: files under `app/` become routes |
| Typed parameters | Value types in the path | go_router typed routes | `RootStackParamList` types, typed routes in Expo Router |
| Deep links | `onOpenURL`, universal links | go_router with app links | `linking` config, or automatic in Expo Router |
| Screen appeared | `onAppear` | `RouteAware` | `useFocusEffect`, `focus` and `blur` listeners |

### Concept map: native interop

| Need | iOS | Flutter | React Native |
| --- | --- | --- | --- |
| Call platform code | Direct | `MethodChannel` (async messages), Pigeon (typed channels), FFI and direct interop (sync) | TurboModule: typed TypeScript spec, Codegen, sync or async calls over JSI |
| Typed contract | Swift types | Pigeon schema | TypeScript spec file read by Codegen, or Expo Modules API definitions |
| Embed a native view | `UIViewRepresentable` in SwiftUI | `PlatformView` (`UiKitView`, `AndroidView`) | Fabric native component, or an Expo module `View` |
| Stream events to UI code | Delegates, `AsyncStream` | `EventChannel` | Event emitters on TurboModules, Expo module events |
| Shared C++ | Swift and C++ interop | FFI | C++ TurboModules, JSI host objects, Nitro Modules |
| Ergonomic module layer | Not needed | Plugin packages, federated for multi-platform | Expo Modules API in Swift and Kotlin |
| Embed in an existing native app | Not applicable | Add-to-app | Brownfield integration |

> [!NOTE]
> **Coming from Flutter or iOS:** JSI is closest to Dart FFI, not to platform channels. With JSI, JavaScript holds references to C++ objects (host objects) and calls their functions directly and synchronously, with no serialisation. The legacy bridge was the platform channel model: asynchronous, batched, JSON-serialised messages. The move from bridge to JSI is the same kind of change as moving from `MethodChannel` to FFI or Flutter's direct native interop.

Embedding a native view is also cheaper than in Flutter. A Flutter `PlatformView` has to composite a native view into Flutter's own rendering, which has real performance and gesture costs. In React Native every view is already native, so a Fabric native component is just one more view in the hierarchy.

### Concept map: tooling, testing and release

| Concern | iOS | Flutter | React Native |
| --- | --- | --- | --- |
| Project generation | Xcode templates | `flutter create` | `npx create-expo-app`, or the Community CLI |
| Generated native projects | Not applicable | `ios/` and `android/` committed | Expo Continuous Native Generation: `ios/` and `android/` generated from config with `npx expo prebuild`; bare apps commit them |
| Native config as code | Xcode build settings, xcconfig | Manual edits | Config plugins |
| Bundler | Xcode build system | `flutter` tool | Metro bundles JavaScript; Xcode and Gradle build the shell |
| Inner loop | Previews, rebuild | Hot reload keeps state | Fast Refresh keeps state for function components |
| Debugger | Xcode, LLDB, Instruments | Flutter DevTools | React Native DevTools (Chrome DevTools frontend), plus Xcode and Android Studio for native |
| Unit tests | Swift Testing, XCTest | `flutter_test` | Jest with `@react-native/jest-preset` |
| Component tests | ViewInspector, snapshot tests | Widget tests | React Native Testing Library |
| End-to-end | XCUITest | `integration_test`, Patrol | Detox, Maestro |
| Cloud builds | Xcode Cloud | Codemagic | EAS Build, or any CI with fastlane |
| Code updates without review | Not allowed for native code | Third-party (for example Shorebird) | EAS Update or a self-hosted CodePush server for JavaScript and assets |
| Crash reporting | Crashlytics, Sentry, MetricKit | Crashlytics, Sentry | Sentry with JavaScript source maps and native symbols, or Crashlytics (native symbols only) |

> [!WARNING]
> An OTA update can change JavaScript and assets only. Anything that changes native code (a new native module, a native library upgrade, a permission in `Info.plist`) needs a new store build. Expo's runtime version and fingerprint exist to stop an OTA bundle reaching a binary whose native code does not match it. Microsoft App Center, which hosted CodePush, was retired on 31 March 2025.

## Code examples

### The same screen three ways: search with debounce and cancellation

A search field and a list. Typing waits 300 ms, cancels (or ignores) the previous request and shows results. This one example exercises state, lifecycle, async work, cancellation and lists in all three frameworks.

SwiftUI: `.task(id:)` restarts and cancels automatically when the query changes.

```swift
import SwiftUI

struct Product: Identifiable, Decodable, Sendable {
    let id: String
    let title: String
}

struct ProductAPI {
    func search(_ query: String) async throws -> [Product] {
        var components = URLComponents(string: "https://api.example.com/products")!
        components.queryItems = [URLQueryItem(name: "q", value: query)]
        let (data, _) = try await URLSession.shared.data(from: components.url!)
        return try JSONDecoder().decode([Product].self, from: data)
    }
}

struct ProductSearchView: View {
    @State private var query = ""
    @State private var products: [Product] = []
    private let api = ProductAPI()

    var body: some View {
        List(products) { product in
            Text(product.title)
        }
        .searchable(text: $query)
        .task(id: query) {
            // A new query cancels this task, which cancels the sleep and the request.
            try? await Task.sleep(for: .milliseconds(300))
            guard !Task.isCancelled else { return }
            if let result = try? await api.search(query) {
                products = result
            }
        }
    }
}
```

Flutter: a `State` object holds the timer and a generation counter; `dispose` cleans up.

```dart
import 'dart:async';
import 'package:flutter/material.dart';

class ProductSearchPage extends StatefulWidget {
  const ProductSearchPage({super.key, required this.api});
  final ProductApi api;

  @override
  State<ProductSearchPage> createState() => _ProductSearchPageState();
}

class _ProductSearchPageState extends State<ProductSearchPage> {
  List<Product> _products = const [];
  Timer? _debounce;
  int _generation = 0; // Futures cannot be cancelled, so ignore stale results.

  void _onChanged(String query) {
    _debounce?.cancel();
    final generation = ++_generation; // Any older request is now stale.
    _debounce = Timer(const Duration(milliseconds: 300), () async {
      try {
        final result = await widget.api.search(query);
        if (!mounted || generation != _generation) return;
        setState(() => _products = result);
      } catch (e) {
        debugPrint('Search failed: $e'); // Show an error state in real code.
      }
    });
  }

  @override
  void dispose() {
    _debounce?.cancel();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    return Column(
      children: [
        TextField(onChanged: _onChanged),
        Expanded(
          child: ListView.builder(
            itemCount: _products.length,
            itemBuilder: (context, i) => ListTile(
              key: ValueKey(_products[i].id),
              title: Text(_products[i].title),
            ),
          ),
        ),
      ],
    );
  }
}
```

React Native: the query is state; an effect keeps "the results" in sync with "the query" and cleans up the timer and the request when the query changes or the screen unmounts.

```tsx
import { useEffect, useState } from 'react';
import { FlatList, StyleSheet, Text, TextInput, View } from 'react-native';

type Product = { id: string; title: string };

async function searchProducts(query: string, signal: AbortSignal): Promise<Product[]> {
  const url = `https://api.example.com/products?q=${encodeURIComponent(query)}`;
  const response = await fetch(url, { signal });
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  return (await response.json()) as Product[]; // Validate with zod in real code.
}

export function ProductSearchScreen() {
  const [query, setQuery] = useState('');
  const [products, setProducts] = useState<Product[]>([]);

  useEffect(() => {
    const controller = new AbortController();
    const timer = setTimeout(() => {
      searchProducts(query, controller.signal)
        .then((result) => {
          // An abort may come too late to stop the body, so check again.
          if (!controller.signal.aborted) setProducts(result);
        })
        .catch((error: unknown) => {
          // Aborting rejects the promise; that is expected, not an error.
          // Check the signal: Expo's fetch doesn't use the name AbortError.
          if (controller.signal.aborted) return;
          console.warn('Search failed', error);
        });
    }, 300);

    // Cleanup runs before the next effect (query changed) and on unmount.
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [query]);

  return (
    <View style={styles.container}>
      <TextInput
        value={query}
        onChangeText={setQuery}
        placeholder="Search products"
        style={styles.input}
      />
      <FlatList
        data={products}
        keyExtractor={(item) => item.id}
        renderItem={({ item }) => <Text style={styles.row}>{item.title}</Text>}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1 },
  input: { padding: 12, borderBottomWidth: StyleSheet.hairlineWidth },
  row: { padding: 12 },
});
```

Notice the shapes. SwiftUI gives you cancellation for free. Flutter needs a counter because futures cannot be cancelled. React Native has a real cancellation primitive (`AbortController`) but you must wire it into the effect cleanup yourself. In production you would usually let TanStack Query handle caching, deduplication and cancellation (you pass its `signal` to `fetch`), as the state management section shows.

### State is a snapshot, and updates must be new objects

These two behaviours surprise almost every Flutter and SwiftUI engineer.

```tsx
import { useState } from 'react';
import { Button, Text, View } from 'react-native';

export function CartBadge() {
  const [count, setCount] = useState(0);
  const [items, setItems] = useState<string[]>([]);

  const addTwice = () => {
    // `count` is the value from this render. Both calls compute 0 + 1.
    setCount(count + 1);
    setCount(count + 1);
    console.log(count); // Still 0: state does not change until the next render.

    // Correct: updater functions receive the latest queued value.
    // setCount((c) => c + 1); setCount((c) => c + 1);
  };

  const addItemWrong = () => {
    items.push('apple'); // Mutates the existing array...
    setItems(items); // ...same reference, Object.is says "unchanged", no re-render.
  };

  const addItemRight = () => {
    setItems((prev) => [...prev, 'apple']); // New array, React sees a change.
  };

  return (
    <View>
      <Text>{count} / {items.length}</Text>
      <Button title="Add twice" onPress={addTwice} />
      <Button title="Add item (wrong)" onPress={addItemWrong} />
      <Button title="Add item (right)" onPress={addItemRight} />
    </View>
  );
}
```

Compare with Flutter, where `setState(() => _count++); print(_count);` prints the new value because the field is mutated synchronously and `setState` only marks the element dirty, and `_items.add('apple')` inside `setState` works for the same reason. In SwiftUI, `items.append("apple")` on `@State` works because arrays are value types: the mutation produces a new value and the change is observed.

### Stale closures

A closure in a component captures the values of the render that created it. If an effect with an empty dependency list starts an interval, the interval keeps calling the first render's closure forever.

```tsx
import { useEffect, useState } from 'react';
import { Text } from 'react-native';

export function Stopwatch() {
  const [seconds, setSeconds] = useState(0);

  useEffect(() => {
    // Bug: this closure captured seconds === 0, so it always sets 1.
    // const id = setInterval(() => setSeconds(seconds + 1), 1000);

    // Fix: use the updater form, which does not read the captured value.
    const id = setInterval(() => setSeconds((s) => s + 1), 1000);
    return () => clearInterval(id);
  }, []);

  return <Text>{seconds}s</Text>;
}
```

Swift has the same capture rules, but SwiftUI hides them because `@State` reads go through storage, not a captured copy. In Flutter, a closure reads the `State` field, which is always current. In React, each render has its own constant `seconds`, so a closure from an old render sees an old value.

### Reference equality in dependency arrays

```tsx
import { useEffect, useMemo, useState } from 'react';

type Filters = { category: string; inStock: boolean };

declare function loadProducts(filters: Filters): void;

export function useProducts(category: string) {
  // Bug: a new object every render, so the effect runs after every render.
  // const filters = { category, inStock: true };

  // Fix 1: depend on primitives instead of the object.
  // useEffect(() => loadProducts({ category, inStock: true }), [category]);

  // Fix 2: keep the object identity stable while its inputs are unchanged.
  const filters = useMemo<Filters>(() => ({ category, inStock: true }), [category]);

  useEffect(() => {
    loadProducts(filters);
  }, [filters]);
}
```

In Swift, two `Equatable` structs with the same contents are equal; in Dart, `const` objects are canonicalised. In JavaScript, `{ a: 1 } === { a: 1 }` is `false`. React compares dependencies, props of memoized components, and state with `Object.is`, so a freshly created object or function always counts as changed. The React Compiler removes most of these cases by memoizing automatically, but you still need to understand the rule to debug the cases it skips.

### Calling native code: one capability, three contracts

Flutter with Pigeon declares an interface in Dart and generates channel code. React Native has two common equivalents: a TurboModule spec in TypeScript read by Codegen, or an Expo module defined in Swift and Kotlin.

A TurboModule spec. Codegen reads this file at build time and generates the C++ and native interfaces you implement in Objective-C++ (usually a thin adapter around a Swift class) and in Kotlin:

```typescript
// specs/NativePower.ts
import type { TurboModule } from 'react-native';
import { TurboModuleRegistry } from 'react-native';

export interface Spec extends TurboModule {
  // Synchronous: returns directly over JSI, keep it cheap.
  isLowPowerMode(): boolean;
  // Asynchronous: resolved from native code, can do slow work off the JS thread.
  getThermalState(): Promise<string>;
}

export default TurboModuleRegistry.getEnforcing<Spec>('NativePower');
```

The same capability with the Expo Modules API, which needs no spec file:

```swift
import ExpoModulesCore

public class PowerModule: Module {
  public func definition() -> ModuleDefinition {
    Name("Power")

    // Called synchronously from JavaScript.
    Function("isLowPowerMode") { () -> Bool in
      ProcessInfo.processInfo.isLowPowerModeEnabled
    }
  }
}
```

```kotlin
package expo.modules.power

import android.content.Context
import android.os.PowerManager
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

class PowerModule : Module() {
  override fun definition() = ModuleDefinition {
    Name("Power")

    Function("isLowPowerMode") {
      val context = appContext.reactContext ?: return@Function false
      val power = context.getSystemService(Context.POWER_SERVICE) as PowerManager
      power.isPowerSaveMode
    }
  }
}
```

```typescript
// The JavaScript side of the Expo module.
import { requireNativeModule } from 'expo';

type PowerModule = { isLowPowerMode(): boolean };

export const Power = requireNativeModule<PowerModule>('Power');
```

The writing of Turbo Native Modules, Fabric components and Expo modules is covered in the Native Modules & Integration section; the point here is the mapping. A Pigeon interface, a TurboModule spec and an Expo module definition all give you a typed contract and generated or reflected glue. The difference is the transport: Pigeon messages are asynchronous, while JSI calls can return synchronously.

## Pitfalls and interview traps

These are the mental-model shifts that experienced native and Flutter engineers most often get wrong in React Native interviews and code reviews.

> [!TRAP]
> **Mutating state.** `state.items.push(x)` followed by `setState(state)` does nothing, because React compares with `Object.is` and the reference did not change. Always produce a new object or array: spread, `map`, `filter`, `toSorted`, `with`, or Immer inside a library. Flutter's `setState(() => list.add(x))` and SwiftUI's value-type `append` both train the opposite habit.

> [!TRAP]
> **Reading state right after setting it.** A state value is a constant for the whole render. After `setCount(count + 1)`, `count` still has the old value in that function. Use the updater form for sequential updates and compute the next value into a local variable if you need it immediately.

> [!TRAP]
> **Stale closures in intervals, listeners and callbacks.** Any function created during a render sees that render's values. Subscriptions created once (`useEffect(..., [])`) keep the first render's values. Fix with updater functions, correct dependencies, a ref holding the latest value, or `useEffectEvent` in React 19.2 and later.

> [!TRAP]
> **Objects and functions in dependency arrays.** A new object or arrow function is created on every render, so an effect that depends on it runs every render, and a memoized child that receives it re-renders every time. Depend on primitives, memoize, or let the React Compiler handle it.

> [!TRAP]
> **Assuming the JS thread is the main thread.** Swift engineers say "update UI on the main thread"; in React Native you never touch native views from JavaScript directly. Your code runs on the JS thread and React's commit and mount move changes to the UI thread. Blocking the JS thread delays every handler and JavaScript-driven animation, but native scrolling and UI-thread animations keep going.

> [!TRAP]
> **Expecting cancellation to happen by itself.** There is no `Task` that is cancelled when a view disappears. An un-awaited promise finishes even after the component unmounts. Use `AbortController` in effect cleanup, ignore stale results, or use TanStack Query, which ignores stale results for you and cancels if you pass its `signal` to `fetch`.

> [!TRAP]
> **Expecting a child to skip rendering when its props are unchanged.** That is SwiftUI's behaviour, not React's. Without `memo` (or the React Compiler), a child re-renders with its parent.

> [!TRAP]
> **Index keys in dynamic lists.** Like a Flutter list without keys, React matches children by position when keys are indexes. Inserting at the top moves state (text input contents, expanded rows) to the wrong item. Use stable IDs from the data.

> [!TRAP]
> **Conditional hooks.** Hooks are stored in a list on the fiber and matched by call order. `if (loggedIn) { useEffect(...) }` shifts every later hook when the condition changes: React throws ("Rendered more hooks than during the previous render") or gives a hook the wrong state. There is no equivalent constraint in SwiftUI or Flutter, which use named fields.

> [!TRAP]
> **Text outside `<Text>`.** A string directly inside a `<View>` is an error in React Native: since 0.89 it logs an error in development and draws nothing in release (older versions threw). Unlike the web or Flutter's `DefaultTextStyle`, text styles also do not cascade from a `View`; they only inherit through nested `<Text>` elements.

> [!TRAP]
> **Flexbox defaults from the web or from SwiftUI stacks.** `flexDirection` is `column`, `flexShrink` is 0, and an element does not grow to fill space unless it has `flex: 1` or `flexGrow`. A `ScrollView` inside a parent with no bounded height, or a missing `flex: 1` on a screen container, are the classic "my list does not scroll" bugs.

> [!TRAP]
> **Trusting TypeScript types at runtime.** `const user = (await res.json()) as User` performs no validation. Validate at the boundary with zod or similar, and treat `unknown` as the honest type of anything from the network or storage.

> [!WARNING]
> **Strict Mode double rendering is not a bug.** In development, a tree wrapped in `<StrictMode>` renders components twice and mounts, unmounts and remounts them once to surface impure renders and missing cleanups. Engineers from other stacks sometimes "fix" the double effect by adding flags. The right fix is an effect that cleans up correctly. Production builds do not double-invoke.

> [!SENIOR]
> When you lead native or Flutter engineers onto React Native, encode these traps in tooling rather than in a wiki: `eslint-plugin-react-hooks` with `rules-of-hooks` and `exhaustive-deps` as errors, the React Compiler's lint rules, TypeScript `strict` mode with `noUncheckedIndexedAccess`, a zod schema per API response, and a short review checklist (state mutation, effect cleanup, keys, work on the JS thread). Most mistakes then fail CI instead of reaching review.

## Interview questions

### Q1. Explain React Native to an experienced iOS engineer in two minutes.

React Native lets you write your UI as React components in TypeScript, and renders them as real UIKit views on iOS and real Android views on Android. You describe the UI declaratively, much like SwiftUI: a component is a function of its props and state that returns a tree of elements. When state changes, React re-runs the affected components on a JavaScript thread, diffs the result against the previous tree, and the Fabric renderer applies the minimal set of changes to native views on the main thread, after laying them out with Yoga, a C++ Flexbox engine.

JavaScript and native code talk through JSI, a C++ interface that lets JavaScript hold references to native objects and call them synchronously. Native capabilities are exposed as TurboModules with typed TypeScript specs from which Codegen generates the native interfaces, and custom native views as Fabric components. The JavaScript runs on Hermes, an engine that compiles to bytecode at build time.

For an iOS engineer, the useful framing is: SwiftUI's declarative model on top, UIKit's real views at the bottom, a C++ layer in between, and a single JavaScript thread for your app logic instead of the main actor. You still use Xcode for builds, signing, extensions, native modules and profiling.

### Q2. How does a React re-render compare with Flutter's `build` and SwiftUI's `body`?

All three re-run a description function and diff the result, but they decide what to re-run differently.

React re-runs a component when its own state changes, when a context it reads changes, or when its parent re-renders. The last rule is the important one: children re-render by default whatever their props, unless the child is memoized and its props are shallowly equal by reference, or the parent passes the same element object, as with `children`. Flutter is similar: `setState` rebuilds the element and its `build` creates new child widgets, which rebuild unless you reuse the same instance, for example with a `const` constructor. SwiftUI is different: it tracks which properties each `body` read and compares view inputs, so a child's `body` usually does not run if its inputs did not change.

So React and Flutter are "re-run the subtree unless you opt out", while SwiftUI is "re-run only the dependents". In practice that is why React developers care about where state lives and about memoization, and why the React Compiler matters: it automatically memoizes components and values so that React behaves more like SwiftUI without manual `memo`, `useMemo` and `useCallback`. The cost of a re-render in React Native is JavaScript time; it only becomes native work if props of native views actually change.

### Q3. What in React Native corresponds to Flutter's three trees?

The mapping is close but not one to one.

Flutter's **widget tree** corresponds to React **elements**: the immutable objects your components return (`<View style={...} />` compiles to an element). Both are cheap, recreated on every build or render, and thrown away.

Flutter's **element tree** corresponds to React's **fiber tree**: the long-lived instances that hold state, hooks, effects and identity, and against which new elements are reconciled by type and key.

Flutter's **render object tree** corresponds to Fabric's **shadow tree** in C++: nodes that carry layout information, laid out by Yoga. Fabric's shadow tree is immutable; each commit creates a new version by cloning changed nodes, which makes it safe to read from several threads.

The extra layer is the **native view tree**: real `UIView` and Android `View` objects created and updated in the mount phase. Flutter has nothing equivalent because it paints with its own engine; its layer tree is drawn by the raster thread directly.

### Q4. Map `useState`, `useEffect`, `useRef`, `useMemo` and context to Flutter and SwiftUI.

`useState` is a slot of local state stored on the fiber, like a field on Flutter's `State` object combined with `setState`, or SwiftUI's `@State`. The difference is that the value you read is a snapshot for this render, and you replace it rather than mutate it.

`useEffect` synchronises the component with something outside React after the commit. With an empty dependency list it behaves like `initState` plus a cleanup in `dispose`; with dependencies it is closer to `didUpdateWidget` or SwiftUI's `.task(id:)`, because React cleans up and re-runs it when a dependency changes.

`useRef` gives a mutable box that survives renders and does not trigger re-renders, like a plain field in a Flutter `State` class that you change without `setState`. It is also how you get a handle to a native view, like a `GlobalKey` or a UIKit outlet.

`useMemo` caches a computed value until its inputs change, like a memoised computed property; `useCallback` is `useMemo` for functions. Both exist mainly because of reference equality; Flutter and Swift rarely need them.

Context is React's dependency injection through the tree, like `InheritedWidget` or SwiftUI's `@Environment`. Components that read a context re-render when its value changes, which is why large apps split contexts or use a store with selectors.

### Q5. Why does `items.push(x); setItems(items)` not re-render, when the equivalent works in Flutter and SwiftUI?

React decides whether state changed by comparing the old and new values with `Object.is`. Arrays are reference types in JavaScript, so `push` mutates the existing array and `setItems(items)` passes the same reference. React sees an identical value and bails out of the update.

In Flutter, `setState` does not compare anything: it runs your callback, which mutates the field, and unconditionally marks the element dirty. In SwiftUI, `[String]` is a value type, so `append` produces a new value written back into `@State` storage, and the change is detected.

The fix is to create a new array: `setItems(prev => [...prev, x])`. The broader rule is immutability for anything React compares, which includes state, context values, props of memoized components and dependency arrays. Libraries make this ergonomic: Redux Toolkit uses Immer so you write "mutating" code against a draft that produces a new object, and MobX uses observable proxies instead of comparisons.

### Q6. What does this print?

```tsx
import { useEffect, useState } from 'react';
import { Button } from 'react-native';

export function Counter() {
  const [count, setCount] = useState(0);

  useEffect(() => {
    console.log('effect', count);
  }, [count]);

  const onPress = () => {
    setCount(count + 1);
    setCount(count + 1);
    console.log('press', count);
  };

  console.log('render', count);
  return <Button title="Add" onPress={onPress} />;
}
```

On mount it prints `render 0` then `effect 0`. In development with Strict Mode you also see a second `render 0` and the effect runs again after a simulated remount; I would mention that and then describe production behaviour.

On one press it prints `press 0`, because `count` is the value from the render that created `onPress`. Both setters compute `0 + 1`, they are batched into one update, and the component re-renders once with `count === 1`, printing `render 1`, then `effect 1`. The count goes to 1, not 2. With `setCount(c => c + 1)` twice it would go to 2. In Flutter the equivalent code would print the new value immediately, which is exactly the habit to unlearn.

### Q7. What is wrong with this code?

```tsx
import { useEffect, useState } from 'react';
import { Text } from 'react-native';

type Message = { id: string; text: string };
declare const socket: {
  on(event: 'message', cb: (m: Message) => void): void;
  off(event: 'message', cb: (m: Message) => void): void;
};

export function ChatLog({ roomId }: { roomId: string }) {
  const [messages, setMessages] = useState<Message[]>([]);

  useEffect(() => {
    socket.on('message', (m) => {
      messages.push(m);
      setMessages(messages);
    });
  }, []);

  return <Text>{messages.length} messages in {roomId}</Text>;
}
```

There are four problems. First, the state is mutated and set with the same reference, so the component never re-renders. Second, the listener captured the first render's `messages`, a stale closure; with the mutation it happens to see the same array, which hides the bug until someone fixes the mutation. Third, there is no cleanup: the listener is never removed, so it leaks and keeps calling `setMessages` after unmount, and in Strict Mode development two listeners are registered. Fourth, `roomId` is used to describe the subscription but is not a dependency; when the room changes, the old subscription stays.

The fixed version keeps a named handler, uses the updater form, removes the listener in the cleanup, and depends on `roomId`. This socket has no per-room channel, so real code would also join the room, or filter by it, inside the effect, and the parent would pass `key={roomId}` so the old room's messages do not stay:

```tsx
useEffect(() => {
  const onMessage = (m: Message) => setMessages((prev) => [...prev, m]);
  socket.on('message', onMessage);
  return () => socket.off('message', onMessage);
}, [roomId]);
```

A Swift engineer would recognise problem three as a missing `cancel()` on an `AnyCancellable` or a task that is never cancelled; the other three are specific to React's snapshot and reference model.

### Q8. Is the JavaScript thread the main thread? What happens when it is blocked, compared with Flutter and iOS?

No. In React Native your JavaScript, including React's render phase, event handlers and effects, runs on a dedicated JS thread. Native views live on the platform UI thread, and Fabric lays the new tree out with Yoga during the commit, by default also on the JS thread, before the mount phase applies the changes on the UI thread.

If the JS thread is blocked for 500 ms, native components keep working: a `ScrollView` still scrolls, native-driven `Animated` animations and Reanimated worklets still run on the UI thread, and the system does not see the app as hung. But every `onPress`, every JavaScript-driven animation, every state update and every response handler waits, so the app feels frozen from the user's point of view in most interactions. DevTools shows this as JS frame drops while UI frames stay at 60 or 120.

In Flutter since 3.29 on iOS and Android, the Dart UI isolate runs on the platform main thread, so a long Dart task blocks both Flutter frames and the platform thread, and can trigger an ANR on Android. In UIKit and SwiftUI, blocking the main thread freezes touches, scrolling and layout, and the watchdog may kill the app. The fix is similar in spirit everywhere: keep the UI-handling thread free, and move heavy work elsewhere; in React Native that means native modules with their own threads, worklet runtimes, or splitting work into chunks.

### Q9. How does JavaScript concurrency compare with Swift concurrency and Dart isolates?

JavaScript in React Native is single-threaded per runtime with an event loop: a call stack, a macrotask queue (timers, I/O callbacks, native events) and a microtask queue (promise continuations) that is drained after each task. `async`/`await` is syntax over promises; `await` yields to the loop and resumes the function as a microtask. This is almost exactly Dart's model.

Compared with Swift: there is no parallelism on the JS thread, so there are no data races on JavaScript objects and no need for actors or `Sendable`. But logical races remain: two requests can resolve out of order, a response can arrive after the user left the screen, and state can change between `await` points. There is no structured concurrency and no built-in cancellation; you pass an `AbortSignal` explicitly and cancel in effect cleanups.

Compared with Dart isolates: there is no isolate equivalent in core React Native. For parallel work you use native threads through native modules, worklet runtimes (Reanimated's UI runtime, and `react-native-worklets` for running functions on other runtimes), or libraries that create background JavaScript runtimes. The senior point is choosing between them: a native module is best for heavy, well-defined work such as image processing or crypto; worklets are best for per-frame UI work; chunking with `setTimeout` or `requestIdleCallback` is enough for moderate JavaScript work.

### Q10. How do JSI and TurboModules compare with Flutter platform channels, FFI and Swift-Objective-C interop?

JSI is a C++ API that the JavaScript engine exposes. Native code can install host objects and host functions into the JavaScript runtime, so JavaScript holds direct references to C++ objects and calls them synchronously, passing values without JSON serialisation. That makes it closest to Dart FFI or Flutter's direct native interop, not to platform channels.

TurboModules are the structured layer on top. You write a TypeScript spec, Codegen generates C++ and platform interfaces, and you implement them in Objective-C++ (often a thin adapter that forwards to Swift) and in Kotlin or Java. Modules load lazily on first use. Methods can be synchronous (return directly over JSI) or asynchronous (return a promise resolved from native code, possibly on another thread). That is similar to Pigeon generating typed code from a schema, except Pigeon's transport is still asynchronous messages.

The legacy bridge was the platform channel model: asynchronous, batched, serialised messages, with all modules initialised at startup. Swift and Objective-C interop is different again: both compile to native code and call each other directly, with no runtime boundary to design for. The senior trade-off with JSI is that synchronous calls are a sharp tool: a slow synchronous native method blocks the JS thread, so expensive work should still be asynchronous.

### Q11. How does embedding a native view compare: Fabric component, Flutter `PlatformView`, `UIViewRepresentable`?

In SwiftUI, `UIViewRepresentable` wraps a UIKit view and its coordinator; it is cheap because SwiftUI already renders through UIKit.

In Flutter, a `PlatformView` must combine a native view with Flutter's own rendering. Depending on the platform and mode, that means hybrid composition or texture-based approaches, with costs in performance, memory and gesture handling, because the native view is not drawn by Flutter's own engine.

In React Native, every view is already native, so a Fabric native component is just another node in the shadow tree that mounts a `UIView` or Android `View`. You define props, events and commands in a TypeScript spec, Codegen generates the glue, and Yoga lays it out like any other view. That is why wrapping a native map, video player or SwiftUI view is a common and relatively cheap pattern in React Native; for a SwiftUI or Compose view you host it inside the native component's view. The Native Modules & Integration section shows the full code.

### Q12. FlatList versus Flutter `ListView.builder` versus `UICollectionView`: what is the same and what is not?

All three render only what is near the viewport, but they manage off-screen items differently.

`UICollectionView` reuses cells: a cell that scrolls off is put in a reuse pool and reconfigured for a new index. Flutter's `ListView.builder` builds children lazily and disposes elements that leave the cache extent (with optional keep-alive), and widgets are cheap to recreate.

`FlatList` is a virtualised list built in JavaScript on top of `ScrollView`. It renders a window of items around the viewport (`windowSize`, measured in screen heights), mounts new items as you scroll and unmounts those far away, replacing them with spacer views. It does not recycle: each new item is a fresh mount of React components and native views, which is expensive for complex rows and can show blank areas during fast scrolls because rendering happens on the JS thread asynchronously from native scrolling.

FlashList from Shopify recycles views like `UICollectionView`, so scrolling reuses existing component instances with new props. Version 2 is built for the New Architecture and no longer needs size estimates. For long or complex lists, FlashList is the default recommendation, with stable keys, memoized row components and no per-row inline objects in either case.

### Q13. How does React Native layout compare with Flutter's constraints and SwiftUI's layout?

React Native uses Flexbox, implemented by Yoga in C++. Every `View` is a flex container whose `flexDirection` defaults to `column`. Children have `flexShrink: 0` and do not grow unless they have `flex` or `flexGrow`. Sizes are density-independent points. There is no cascade except text style inheritance inside nested `<Text>`.

Flutter passes constraints down, sizes up and lets the parent position: a single-pass protocol that makes "unbounded height" errors explicit. Yoga computes a similar result for flex layouts, but it does not complain; an unbounded child just takes its content size, which is why a list without `flex: 1` on its parent silently does not scroll.

SwiftUI proposes sizes to children, which choose their own sizes, and stacks distribute space by layout priority and flexibility. The mapping that helps: `VStack` and `Column` are a `View` with the default column direction; `HStack` and `Row` are `flexDirection: 'row'`; `Spacer` and `Expanded` are `flex: 1`; `ZStack` and `Stack` are children with `position: 'absolute'`. Because Fabric's layout runs synchronously in C++, you can measure views in `useLayoutEffect` before paint.

### Q14. Map React Native state libraries to what you know from Flutter and iOS.

Start with the kind of state, not the library. Local UI state is `useState` or `useReducer`, like `StatefulWidget` and `@State`. Server state, meaning data fetched from an API that needs caching, refetching and invalidation, is best handled by TanStack Query or RTK Query; there is no direct equivalent in core Flutter or SwiftUI, which is why many native apps hand-write repository caches.

For global client state: Redux Toolkit is the Bloc and TCA family, with one store, actions, reducers and middleware, very predictable and great tooling, more ceremony. Zustand is a small store with selector-based subscriptions, close to a Riverpod `Notifier` or a small `@Observable` model. Jotai is atom-based and composable, the closest to Riverpod's provider graph. MobX tracks reads automatically like SwiftUI Observation.

A typical modern React Native stack is TanStack Query for server state, Zustand or Redux Toolkit for a small amount of global client state, local state everywhere else, react-hook-form for forms, and MMKV for persistence. The senior decision is less about the library and more about keeping server state out of the client store, which removes most of the code people used to write in Redux.

### Q15. How does navigation in React Native compare with `NavigationStack` and go_router?

React Navigation is the standard library. Its native stack navigator uses `react-native-screens` to render each screen in a real native container: `UINavigationController` on iOS and fragments on Android. So you get native transitions, back gestures and large titles, like UIKit. There is also a JavaScript stack for fully custom transitions. Tabs, drawers and nesting compose navigators as components. React Navigation 7 is the current stable major and adds a static configuration API with better typing; version 8 is in pre-release and makes native bottom tabs the default.

Expo Router is built on React Navigation and adds file-based routing: files in `app/` become routes, layouts define navigators, and every screen has a URL, so deep links work automatically and routes can be typed. That makes it the closest thing to go_router's declarative routes, with the URL model of web routing.

Compared with `NavigationStack`: a screen also stays mounted when you push on top of it, but React has no `onAppear` that fires again when you come back. "Screen appeared" is a focus event (`useFocusEffect`), not a mount effect. Parameters must be serialisable for deep linking and state persistence.

### Q16. Fast Refresh, Hermes bytecode and release builds: how do they compare with Flutter and native?

In development, Metro serves the JavaScript bundle to the app. Fast Refresh re-executes changed modules and re-renders, preserving the state of function components when the edit is safe; it is the equivalent of Flutter's hot reload. Like hot reload, it cannot apply native changes, which need a rebuild.

In release, Metro bundles the JavaScript, and the Hermes compiler turns it into bytecode at build time. The app ships the bytecode, so startup skips parsing and compiling JavaScript on the device, and Hermes can map the bytecode lazily from disk. Hermes V1 has been the default engine since React Native 0.84. Compared with Dart AOT and Swift, this is still an interpreted bytecode VM rather than native machine code, so raw compute in JavaScript is slower; in practice most UI work is dominated by rendering and native work, and heavy compute belongs in native code anyway.

The upside of shipping bytecode is OTA updates: the JavaScript bundle can be replaced without a store release, which Flutter and native apps cannot do natively.

### Q17. What can you ship over the air in React Native, and what can you not?

You can ship anything that lives in the JavaScript bundle and its assets: component code, business logic, styles, images and other bundled assets. You cannot ship native code: new or upgraded native modules, changes to `Info.plist` or `AndroidManifest.xml`, new permissions, new entitlements, a new React Native version, or anything that requires recompiling Swift, Objective-C, Kotlin or C++.

The mechanism: the app binary embeds a bundle; an update service (EAS Update, or another OTA service since App Center and its CodePush were retired in March 2025) publishes new bundles, and the app downloads one and loads it on a later launch or on demand. The key safety tool is compatibility: Expo's runtime version, often computed from a fingerprint of the native project, ensures a bundle only goes to binaries with matching native code. A bundle that needs a native module the binary does not have can crash at launch.

Policy matters too: store rules allow interpreted code updates as long as they do not change the app's primary purpose or bypass review for new features in a misleading way. A senior release process uses OTA for fixes and small changes, with staged rollouts, monitoring and a fast rollback to the previous or embedded bundle, and still ships native changes through phased store releases.

### Q18. You lead a team of experienced iOS and Flutter engineers moving to React Native. What are the biggest risks, and how do you mitigate them?

The biggest risks are not React Native APIs but habits that are correct elsewhere and wrong here.

First, the React mental model: mutating state, stale closures, effects without cleanup, objects in dependency arrays, and expecting SwiftUI-style re-render skipping. I would mitigate with a short internal course built from real code, plus tooling: the hooks ESLint rules as errors, the React Compiler and its lint rules, TypeScript strict mode, and zod at API boundaries.

Second, threading: treating the JS thread like the main thread, doing heavy work in handlers, or driving animations through React state. I would set performance budgets (JS frame drops on a reference mid-range Android device) and teach Reanimated and native modules early.

Third, the opposite risk: underusing their native strength. Native engineers sometimes avoid writing native modules because React Native feels like a JavaScript world. I would make them the owners of the native boundary, the build system and the release pipeline, where they add value from day one.

Fourth, ecosystem hygiene: React Native ships a minor every two months, and libraries vary in quality. I would set a dependency policy (maintenance, New Architecture support, native code size) and an upgrade cadence, and use Expo CNG so native projects are generated rather than hand-edited.

I would measure progress with defect categories in reviews and incidents: if "effect cleanup" and "state mutation" findings drop over three months, the training worked.

### Q19. A team knows both Flutter and React Native well. When would you choose React Native over Flutter?

I would choose React Native when one or more of these is true. The company has a React web product and wants to share people, tooling, design tokens or business logic packages with it. The product benefits from native platform controls and behaviour, such as text input, accessibility, navigation transitions and system styling, more than from pixel-identical branding. The team needs frequent JavaScript OTA updates for fast iteration within store rules. Or the app needs to embed many native views (maps, video, platform SDK views), which is cheaper in React Native because every view is already native.

I would choose Flutter when the product is a heavily branded, custom-drawn UI that must look identical everywhere, when the app also targets desktop and embedded with the same rendering, when consistent animation performance on low-end devices matters more than native look, or when the team prefers Dart's AOT compilation and tooling.

Both are mature in 2026, so the honest answer often comes down to the organisation: who you can hire locally, what code already exists, and which ecosystem has the critical SDKs your product needs. I would write that analysis as an ADR with a time-boxed spike on the riskiest feature in each framework.

### Q20. What bugs does TypeScript's structural typing produce that a Swift engineer would not expect?

Three common ones. First, unvalidated external data: TypeScript types are erased at runtime, so `as Order` on a JSON response is a claim, not a check. A field that is `null` from the server where the type says `string` crashes far from the network layer. Swift's `Decodable` would fail at decode time. The fix is runtime validation with zod or a similar schema, deriving the type from the schema.

Second, accidental compatibility: two types with the same shape are interchangeable, so a `UserId` string and an `OrderId` string mix silently. Swift would use distinct types. TypeScript's fix is branded types, an intersection with a phantom property, which the advanced TypeScript topic covers.

Third, excess and missing properties in object spreads and optional fields: a typo such as `setUser((prev) => ({ ...prev, emial: 'x' }))` compiles, because TypeScript only reports extra properties when the literal is assigned directly to a declared type, not when a callback returns it, and optional properties hide `undefined`. Strict compiler options such as `exactOptionalPropertyTypes` and `noUncheckedIndexedAccess`, plus discriminated unions for state, close most of these gaps.

### Q21. What does an iOS or Flutter background give you that many React Native engineers lack?

The native boundary and the platform. Many React Native engineers come from the web and are less comfortable with Xcode build settings, signing, Gradle, native crash logs, Instruments and Android Studio profiling, background execution limits, push notification extensions, widgets and app lifecycle edge cases. Those are exactly where React Native apps have their hardest production incidents.

A native or Flutter engineer can write and debug Turbo Native Modules and Fabric components in Swift and Kotlin, symbolicate a native crash that the JavaScript crash reporter shows as a generic error, profile the UI thread separately from the JS thread, and judge when a feature should be native. They also bring architecture and release habits from mature native teams: modularisation, phased releases, performance budgets.

The senior way to say this in an interview is not "I know native so I know React Native", but "I bring native depth to the hardest parts of React Native, and I have done the work to be fluent in React and TypeScript, which I can show you."

## Problem solving

### Problem 1: Translate a Flutter countdown to React Native

Translate this Flutter widget into an idiomatic React Native component. It must stop the timer when removed, restart when `seconds` changes, and call `onDone` once.

```dart
class Countdown extends StatefulWidget {
  const Countdown({super.key, required this.seconds, required this.onDone});
  final int seconds;
  final VoidCallback onDone;

  @override
  State<Countdown> createState() => _CountdownState();
}

class _CountdownState extends State<Countdown> {
  late int _left = widget.seconds;
  Timer? _timer;

  @override
  void initState() {
    super.initState();
    _start();
  }

  @override
  void didUpdateWidget(Countdown old) {
    super.didUpdateWidget(old);
    if (old.seconds != widget.seconds) {
      _timer?.cancel();
      _left = widget.seconds;
      _start();
    }
  }

  void _start() {
    _timer = Timer.periodic(const Duration(seconds: 1), (t) {
      setState(() => _left--);
      if (_left == 0) {
        t.cancel();
        widget.onDone();
      }
    });
  }

  @override
  void dispose() {
    _timer?.cancel();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) => Text('$_left');
}
```

#### Solution

`initState`, `didUpdateWidget` and `dispose` collapse into one effect keyed on `seconds`. The callback is read through `useEffectEvent` (React 19.2) so a new `onDone` function from the parent does not restart the timer, and the updater form avoids a stale closure.

```tsx
import { useEffect, useEffectEvent, useState } from 'react';
import { Text } from 'react-native';

type CountdownProps = { seconds: number; onDone: () => void };

export function Countdown({ seconds, onDone }: CountdownProps) {
  const [left, setLeft] = useState(seconds);

  // Always calls the latest onDone without being a dependency of the effect.
  const handleDone = useEffectEvent(() => onDone());

  useEffect(() => {
    setLeft(seconds); // Restart from the new value (like didUpdateWidget).
    let remaining = seconds;

    const id = setInterval(() => {
      remaining -= 1;
      setLeft(remaining);
      if (remaining <= 0) {
        clearInterval(id);
        handleDone();
      }
    }, 1000);

    return () => clearInterval(id); // Like dispose, and before every restart.
  }, [seconds]);

  return <Text>{left}</Text>;
}
```

Notes an interviewer will look for. The local `remaining` variable avoids reading a stale `left` and avoids calling `onDone` inside a state updater, which must stay pure (Strict Mode calls updaters twice in development). An alternative that avoids resetting state inside an effect is for the parent to render `<Countdown key={seconds} ... />`, which remounts the component when `seconds` changes, the same as changing a Flutter key. Both are acceptable; say which you prefer and why. Recent versions of the hooks lint rules also flag synchronous state updates inside effects, which is one more reason many teams prefer the `key` approach. On React versions before 19.2, store `onDone` in a ref updated in an effect instead of `useEffectEvent`.

### Problem 2: Find the native-intuition bugs

This component was written by an experienced iOS engineer. Find at least five problems and fix them.

```tsx
import { useEffect, useState } from 'react';
import { FlatList, Text, View } from 'react-native';

type Order = { id: string; total: number; status: string };

export function Orders({ userId }: { userId: string }) {
  const [orders, setOrders] = useState<Order[]>([]);
  const options = { userId, includeArchived: false };

  useEffect(() => {
    fetch(`https://api.example.com/users/${options.userId}/orders`)
      .then((r) => r.json())
      .then((data) => setOrders(data as Order[]));
  }, [options]);

  const sorted = orders.sort((a, b) => b.total - a.total);

  return (
    <View>
      Orders
      <FlatList
        data={sorted}
        keyExtractor={(_, index) => String(index)}
        renderItem={({ item }) => <Text>{item.total}</Text>}
      />
    </View>
  );
}
```

#### Solution

1. `options` is a new object every render and is the effect's dependency, so the effect runs after every render, and each `setOrders` causes another render: an infinite request loop. Depend on `userId`.
2. No cancellation: if `userId` changes quickly, an older response can arrive last and overwrite the newer one, and responses can arrive after unmount. Use `AbortController` in the cleanup.
3. `orders.sort` sorts the state array in place, mutating state during render. Use `toSorted` (or a copy) and, if expensive, memoize.
4. The bare string `Orders` sits directly inside a `View`: it logs an error in development and is not drawn (before 0.89 it threw). Text must be inside `<Text>`.
5. Index keys: when the order list changes, rows are matched by position. Use `item.id`.
6. The outer `View` has no `flex: 1`, so the `FlatList` may not get a bounded height and will not scroll.
7. The response is cast, not validated, and HTTP errors are ignored. Check `response.ok` and validate.

```tsx
import { useEffect, useMemo, useState } from 'react';
import { FlatList, StyleSheet, Text, View } from 'react-native';
import { z } from 'zod';

const OrderSchema = z.object({ id: z.string(), total: z.number(), status: z.string() });
const OrdersSchema = z.array(OrderSchema);
type Order = z.infer<typeof OrderSchema>;

export function Orders({ userId }: { userId: string }) {
  const [orders, setOrders] = useState<Order[]>([]);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    setError(null);
    setOrders([]); // Never show the previous user's orders.

    (async () => {
      try {
        const response = await fetch(
          `https://api.example.com/users/${encodeURIComponent(userId)}/orders`,
          { signal: controller.signal },
        );
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        const parsed = OrdersSchema.parse(await response.json());
        if (!controller.signal.aborted) setOrders(parsed);
      } catch (e: unknown) {
        if (controller.signal.aborted) return; // Works with Expo's fetch too.
        setError(e instanceof Error ? e.message : 'Unknown error');
      }
    })();

    return () => controller.abort();
  }, [userId]);

  const sorted = useMemo(() => orders.toSorted((a, b) => b.total - a.total), [orders]);

  return (
    <View style={styles.container}>
      <Text>Orders</Text>
      {error ? <Text>{error}</Text> : null}
      <FlatList
        data={sorted}
        keyExtractor={(item) => item.id}
        renderItem={({ item }) => <Text>{item.total}</Text>}
      />
    </View>
  );
}

const styles = StyleSheet.create({ container: { flex: 1 } });
```

In a real app, this whole effect would be a `useQuery` call from TanStack Query, which handles caching, deduplication and, through its `signal`, cancellation. Mention that after showing you can write the effect correctly.

### Problem 3: Place each piece of work on the right thread

A ride-hailing screen shows a native map, a driver marker that moves smoothly every second, an ETA label, a bottom sheet the user can drag, and a route polyline decoded from a long encoded string on each update. For each piece, say where the work should run in React Native and why, and compare with where you would put it in Flutter and iOS.

#### Solution

| Work | React Native | Flutter | iOS |
| --- | --- | --- | --- |
| Map rendering | A native map view through a Fabric component (UI thread) | A `PlatformView` or a Flutter-drawn map | `MKMapView` or a map SDK view on the main thread |
| Receiving location updates | WebSocket in JavaScript, or a native module if updates are frequent or needed in the background | Dart stream, background service for background updates | `URLSessionWebSocketTask` or the SDK, off the main actor |
| Smooth marker movement | Animate on the UI thread: the map SDK's own marker animation, or Reanimated shared values; never a `setState` per frame | `AnimationController` on the UI isolate | Core Animation or the SDK's animated coordinate |
| ETA label | React state updated once per message, in a small subscribed component | `ValueListenableBuilder` or a selector | `@Observable` property |
| Draggable bottom sheet | Gesture Handler plus Reanimated worklets on the UI thread | Gesture detector and animation on the UI isolate | `UISheetPresentationController` or a pan gesture |
| Polyline decoding | Native module or a worklet runtime if long; otherwise decode once per update and memoize | `Isolate.run` if long | A `@concurrent` function off the main actor |

The principle to state: anything that must update every frame stays on the UI thread without crossing into React; anything that changes once per network message can go through React state, but in a narrowly subscribed component; anything CPU-heavy leaves the JS thread. This shows the interviewer you understand React Native's three-thread model rather than treating it like a single main thread.

## Recap

- React is like Flutter's widget layer (re-render the subtree unless you opt out); React Native's bottom layer is like UIKit (real native views); TypeScript runs as JavaScript.
- Elements map to widgets, fibers to elements, Fabric's C++ shadow tree to render objects, plus a real native view tree that Flutter does not have.
- A component re-renders on its own state change, a context change or a parent render; props equality only matters for memoized components. The React Compiler automates most memoization.
- State is a per-render snapshot compared with `Object.is`: never mutate, use updater functions, expect stale closures in long-lived callbacks.
- Effects replace lifecycle methods: synchronise with external systems, clean up every time, survive Strict Mode's remount in development.
- One JS thread with an event loop like Dart's; no parallelism, no data races, no built-in cancellation; use `AbortController` and native or worklet threads for heavy work.
- The JS thread is not the UI thread: blocked JavaScript freezes handlers and JS animations, not native scrolling or UI-thread animations.
- JSI is the FFI-like synchronous C++ interface; TurboModules and Fabric components are typed, Codegen-driven layers on top; Expo Modules is the ergonomic Swift and Kotlin alternative.
- Flexbox via Yoga, `column` by default, no style cascade except nested text; FlashList recycles like `UICollectionView`, FlatList virtualises without recycling.
- OTA updates ship JavaScript and assets only; native changes still need a store release, and runtime versions keep bundles and binaries compatible.
