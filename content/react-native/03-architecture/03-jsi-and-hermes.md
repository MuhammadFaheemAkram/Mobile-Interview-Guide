---
title: JSI and Hermes
summary: How JSI lets JavaScript hold and call C++ objects synchronously (host functions, host objects, native state, threading and lifetimes), and how Hermes runs React Native code from precompiled bytecode with the Hades garbage collector, what Hermes V1 changed, and how it compares with JavaScriptCore, V8 and Dart AOT.
level: senior
tags: [react-native, jsi, hermes, cpp, javascript-engine, garbage-collection, performance]
checked: 2026-12-23
---

## Overview

A help article opens in a WebView, and the app injects a small function to make the text fit. The unit test, which runs in Node, is green. On a phone the article does not fit, and the console of the Android WebView shows why:

```text
sent:   (function fitToScreen() { [bytecode] })(); true;
error:  ReferenceError: bytecode is not defined
```

The app had built that string with `fitToScreen.toString()`. In Node this returns the source of the function. The phone's engine runs bytecode and does not keep the source, so it returns a placeholder. A release build does not even contain your source: it ships only the bytecode.

That engine is one of two pieces under every line of JavaScript in the app:

- **Hermes** was built by Meta for React Native. It compiles JavaScript to **bytecode** at build time, so the app starts fast and memory stays low. It has been the default since 0.70, and its new generation, **Hermes V1**, since **0.84** (February 2026).
- **JSI** (JavaScript Interface) is a C++ API over the engine. It exposes **C++ functions and objects to JavaScript**, which can call them **synchronously**, with no serialisation. Fabric, TurboModules, Reanimated, MMKV and Skia are built on it.

Interviewers ask which thread a JSI call runs on, why you cannot call into the runtime from a background thread, and how lifetimes work. On Hermes, they ask what bytecode means for startup and security, why there is no JIT, and what V1 changed.

> [!NOTE]
> **Coming from Flutter or iOS:** JSI is to React Native what `dart:ffi` is to Flutter; platform channels correspond to the legacy bridge. Release Dart is compiled to machine code, while Hermes compiles only to bytecode and interprets it.

## How it works under the hood

### JSI: an engine-neutral C++ interface

`jsi::Runtime` is an abstract C++ class. Each engine provides an implementation: Hermes (the default), JavaScriptCore (maintained by the community as a separate package since core dropped it), and V8 through community projects. React Native's C++ core is written against `jsi::Runtime&`, never against a specific engine, which is why the engine is swappable.

The main types:

| Type | What it represents |
| --- | --- |
| `jsi::Runtime` | One JavaScript runtime (heap plus global object). Not thread-safe |
| `jsi::Value` | Any JS value: undefined, null, boolean, number, string, symbol, BigInt or object. Move-only for references |
| `jsi::String`, `jsi::Symbol`, `jsi::BigInt` | Handles to JS primitives that live in the JS heap |
| `jsi::Object`, `jsi::Array`, `jsi::Function`, `jsi::ArrayBuffer` | Handles to JS objects |
| `jsi::PropNameID` | An interned property name |
| `jsi::HostFunction` | A C++ callable (`std::function`) exposed as a JS function |
| `jsi::HostObject` | A C++ object exposed as a JS object; property access calls C++ `get`/`set` |
| `jsi::NativeState` | C++ state attached to an ordinary JS object, retrievable from C++ |
| `jsi::JSError` | A JS exception, in either direction |

Handles such as `jsi::Object` are not raw pointers into the heap. They are references the engine tracks as GC roots, so the object stays alive while the C++ handle exists, and the GC can still move it.

### Host functions

A host function is a C++ lambda the engine wraps in a JavaScript function object. When JavaScript calls it, the engine calls the lambda **synchronously, on the same thread**, passing the runtime, `this` and the arguments as `jsi::Value`s. Whatever the lambda returns is what JavaScript receives. There is no queue, no batching and no copy of arguments into another format: numbers are read as doubles, strings are read when you ask for them, objects are accessed through handles.

### Host objects

A host object is a C++ class derived from `jsi::HostObject`. Wrapping an instance with `jsi::Object::createFromHostObject` gives JavaScript an object whose property reads call your `get`, property writes call your `set`, and `Object.keys` calls `getPropertyNames`. That is how a C++ object (a database connection, a key-value store, a Skia canvas, a TurboModule) appears to JavaScript as a normal object with methods. The JavaScript object holds a `std::shared_ptr` to the C++ instance; when the JS object is garbage collected, the shared pointer is released.

TurboModules are host objects: `get` returns a host function for each method name, created from the Codegen-generated method table.

### Native state

`jsi::NativeState` lets you attach C++ data to an ordinary JavaScript object (`obj.setNativeState(rt, state)`), and get it back later with `obj.getNativeState<T>(rt)`. Unlike a host object, property access stays in the engine and is fast, because the object is a real JS object with normal properties; the C++ state is only reached when your host functions look it up. This is the better choice when you have many small objects (for example one per geometry point or per image handle) and want JS property access to be cheap.

### The threading rule

A `jsi::Runtime` is **not thread-safe**. Any call that touches it (creating a value, calling a function, reading a property: every JSI method that takes a `Runtime&`) must happen on the thread that owns the runtime, which for the main React Native runtime is the JS thread. So JSI makes calls synchronous **on the JS thread**; it does not make JavaScript multi-threaded.

To do work elsewhere and come back:

1. Copy what you need out of the `jsi::Value`s into plain C++ types on the JS thread.
2. Do the work on your own thread or queue.
3. Schedule a continuation back onto the JS thread with the **`CallInvoker`** (`jsInvoker->invokeAsync([](jsi::Runtime& rt) { ... })`) and touch the runtime only inside it.

React Native's bridging helpers wrap this pattern: `react::AsyncCallback` holds a JS function safely and can be called from any thread, scheduling the actual call on the JS thread. Promises returned by TurboModule async methods use the same mechanism. Reanimated's UI runtime is a **second** `jsi::Runtime` that lives on the UI thread; values move between runtimes by copying, never by sharing handles.

```mermaid
sequenceDiagram
  participant JS as JS thread
  participant HF as Host function in C++
  participant BG as Worker thread
  participant CI as CallInvoker
  JS->>HF: hashFile path, callback
  HF->>HF: copy path into std string, wrap callback
  HF->>BG: start hashing
  HF-->>JS: return undefined immediately
  BG->>BG: read file and compute hash
  BG->>CI: invokeAsync with the result
  CI->>JS: run lambda on JS thread, call callback
```

### Lifetimes

- A `jsi::Value` or `jsi::Object` must not outlive its runtime. Runtimes are torn down on reload (Fast Refresh does not, but a full reload or a dev-menu reload does) and when a host is destroyed. Storing a `jsi::Function` in a global C++ singleton and calling it after a reload is a classic crash.
- Merely **destroying** a `jsi::Value` is the exception to the threading rule: `jsi.h` documents destructors as safe on any thread. What is not safe is destroying it **after the runtime is gone**, which happens easily when a background lambda holds a `shared_ptr<jsi::Function>` across a reload. `AsyncCallback` avoids that by holding the function through a weak reference that React Native clears on teardown.
- In the other direction, the destructor of a host object or of a host function's captures runs when the GC finalises it, possibly on another thread, so it must not touch the runtime and must be thread-safe.
- A host function capturing raw `this` of a host object can outlive that object. Capture a `shared_ptr` (or `weak_ptr`) instead.

### Errors

Throwing `jsi::JSError` from a host function becomes a JavaScript exception at the call site, catchable with `try`/`catch`. Calling a JavaScript function from C++ that throws surfaces as a `jsi::JSError` in C++. Uncaught C++ exceptions of other types also become JS errors in host functions, but crashes in C++ (null dereference, use-after-free) are native crashes: JSI gives you speed and directness, and also C++'s failure modes.

### JSI compared with the alternatives

| | Legacy bridge | JSI | Flutter platform channels | Dart FFI |
| --- | --- | --- | --- | --- |
| Call style | Async, batched | Sync on the JS thread; async built on top | Async messages | Sync on the calling isolate's thread |
| Data passing | Copied into JSON-shaped structures | Direct handles; primitives read in place | Encoded by a codec | Native types and pointers |
| Exposing objects | Not possible | Host objects and native state | Not possible | Pointers, finalizers, `Finalizable` |
| Types | Untyped | Typed when generated by Codegen | Typed with Pigeon | Typed signatures |
| Typical use | History | Modules, renderer, high-performance libraries | Platform APIs | C libraries, performance-critical code |

### Hermes: from source to bytecode

```mermaid
flowchart LR
  A["TypeScript and JSX"] --> B["Babel via Metro"]
  B --> C["One JS bundle"]
  C --> D["hermesc at build time"]
  D --> E["Hermes bytecode .hbc"]
  E --> F["Shipped in the app"]
  F --> G["Hermes VM interprets bytecode"]
```

In a **release** build, the Xcode and Gradle build scripts run the Hermes compiler (`hermesc`) over the Metro bundle. It parses, runs optimisation passes and emits bytecode for Hermes's register-based virtual machine. The app ships the bytecode file (often still named `main.jsbundle` or `index.android.bundle`).

At startup Hermes **memory-maps** the bytecode file. It does not read the whole file into memory or parse anything; pages of bytecode are loaded by the OS when functions first execute. That is the main reason Hermes starts faster and uses less memory than an engine that parses and compiles source on the device.

In **development**, Metro serves plain JavaScript source and Hermes compiles it on the device, lazily (functions are compiled when first called), which is why debug builds are slower and why performance should never be judged on them.

### No JIT, by design

Hermes interprets its bytecode; it does not JIT-compile hot functions to machine code, unlike V8 or JavaScriptCore's higher tiers. On mobile this is a deliberate trade:

- No JIT warm-up and no JIT compiler memory: better startup and a lower footprint.
- Works on iOS, where third-party apps cannot generate executable code at runtime anyway (JavaScriptCore inside an app's own process runs without its JIT for the same reason).
- Peak throughput on long-running hot loops is lower than a JIT engine's. For typical UI code, startup and memory matter more.

Hermes V1 still has no JIT and no JS-to-native compilation; the 0.82 release notes say both ("Static Hermes" and the JIT presented in 2023) are still being tested.

### Hermes V1

Hermes V1 is the next generation of the Hermes compiler and VM. It was experimental in 0.82 and became the default on iOS and Android in **0.84**; apps already using Hermes get it with no configuration change. The published numbers come from Expensify's app in the 0.82 announcement: bundle load time 3.2% faster on a low-end Android device and 9% faster on iOS, and total time to interactive 7.6% faster on Android and 2.5% on iOS. Improvements depend heavily on the app.

Hermes V1 also supports modern syntax natively, including ES6 classes and `let`/`const`, which previously had to be lowered by Babel into older JavaScript. Release notes since then continue that direction: `hermes-stable` is the default Babel transform profile, and in 0.89 the destructuring transform is turned off, and Hermes profiles no longer lower generators, `for...of`, optional chaining, nullish coalescing or optional catch binding in development, matching release. Less lowering means smaller, faster bytecode and stack traces closer to your source.

There is no way back today. 0.84 still documented an opt-out (pinning the legacy `hermes-compiler` package and building React Native from source with `RCT_HERMES_V1_ENABLED=0` on iOS or `hermesV1Enabled=false` on Android), but 0.87 removed legacy Hermes support and both flags.

### Garbage collection: Hades

Hermes's garbage collector is **Hades**, a generational collector:

- A **young generation** where new objects are allocated with a fast bump pointer and collected often. Most objects die young (props objects, closures created during render), so these collections are short.
- An **old generation** collected mostly **concurrently** on a background thread, so long pauses on the JS thread are rare. On 32-bit devices it runs incrementally instead.

What this means in practice: allocation-heavy render code is cheap but not free; very large heaps (huge caches in JS) still cost GC work; and memory problems in React Native are usually **leaks** (listeners never removed, closures holding large objects, caches without bounds), visible in heap snapshots, rather than GC pauses.

### Debugging and profiling

Hermes implements the **Chrome DevTools Protocol**. React Native DevTools (the default debugger since 0.76) connects to Hermes on the device or simulator through Metro's inspector proxy, giving breakpoints, the console, the Memory panel (heap snapshots and allocation timelines) and the Performance panel (the Hermes sampling profiler together with React's tracks and, since 0.89, a Frames track).

Release crashes from JavaScript arrive as bytecode offsets; Hermes produces **source maps** during the build (the compiler composes them with Metro's), and crash tools such as Sentry use them to symbolicate stack traces back to your TypeScript. Uploading those maps for every build and over-the-air update is part of a release pipeline.

### Language support and quirks

- Hermes targets modern JavaScript; Babel (through Metro's `hermes-stable` profile) lowers whatever Hermes does not support natively. Check the Hermes language feature docs before relying on very new proposals.
- `with` statements are not supported.
- `Function.prototype.toString()` returns a placeholder instead of the source in bytecode builds, so libraries that parse a function's source text do not work. Reanimated avoids this by extracting worklets at build time with its Babel plugin.
- `Intl` support is provided by Hermes on both platforms but historically lagged browsers; check the specific API (for example a particular `Intl.DateTimeFormat` option) on a device before depending on it.
- `globalThis.HermesInternal` exists only on Hermes; `HermesInternal.getRuntimeProperties()` reports version information.

### Bytecode, versions and over-the-air updates

Hermes bytecode has a **version**, and a VM only runs bytecode produced by a compatible compiler. That matters for over-the-air updates: an update bundle must be compiled with the same Hermes as the native binary it will run on. Tools such as EAS Update tie updates to a **runtime version** (often derived from a fingerprint of the native project) for exactly this reason. Shipping a bundle compiled with a different Hermes to an older binary fails to load.

### Hermes compared with other engines

| | Hermes (V1) | JavaScriptCore | V8 | Dart AOT (Flutter) |
| --- | --- | --- | --- | --- |
| Shipped form | Bytecode compiled at build time | Source, parsed on device | Source, optionally with a code cache | Machine code |
| Execution | Interpreter, no JIT | Interpreter, JIT tiers not available to apps on iOS | Interpreter plus JIT tiers | Native code |
| Startup | Fast (mmap bytecode) | Slower (parse and compile) | Slower without snapshots | Fast |
| Memory | Low | Higher | Higher | Low |
| Peak throughput | Lower on hot loops | Moderate on iOS | High where JIT is allowed | High |
| React Native status | Default since 0.70, V1 default since 0.84 | Community package | Community projects | Not applicable |
| Debugging | CDP, React Native DevTools | Safari Web Inspector | CDP | Dart DevTools |

## Code examples

### Installing a host function

```cpp
// MathJSI.cpp: expose a synchronous C++ function to JavaScript.
#include <jsi/jsi.h>

using namespace facebook;

// Must be called on the JS thread with the app's runtime, for example from
// a C++ TurboModule method (see the TurboModules and Codegen topic).
void installMathBindings(jsi::Runtime& rt) {
  auto clamp = jsi::Function::createFromHostFunction(
      rt,
      jsi::PropNameID::forAscii(rt, "__clamp"),
      3,  // declared parameter count, used for Function.length
      [](jsi::Runtime& rt,
         const jsi::Value& /*thisValue*/,
         const jsi::Value* args,
         size_t count) -> jsi::Value {
        // Validate: JavaScript can pass anything.
        if (count != 3 || !args[0].isNumber() || !args[1].isNumber() ||
            !args[2].isNumber()) {
          throw jsi::JSError(rt, "__clamp(value, min, max) expects three numbers");
        }
        const double value = args[0].asNumber();
        const double lo = args[1].asNumber();
        const double hi = args[2].asNumber();
        return jsi::Value(value < lo ? lo : (value > hi ? hi : value));
      });

  // Attach to the global object so JavaScript can call globalThis.__clamp(...)
  rt.global().setProperty(rt, "__clamp", std::move(clamp));
}
```

```typescript
// jsi-globals.d.ts: give the global a TypeScript type.
declare global {
  // Installed by native code at startup; undefined if installation failed.
  var __clamp: ((value: number, min: number, max: number) => number) | undefined;
}
export {};
```

```typescript
// Usage: a direct synchronous call, no promise, no serialisation.
const clamped = globalThis.__clamp?.(scrollY, 0, maxOffset) ?? 0;
```

Globals are the simplest way to show the mechanism. In an app you would normally expose such functions as a C++ TurboModule with a Codegen spec, which gives typing, lazy loading and a documented install path.

### A host object with shared ownership

```cpp
// CounterHostObject.h: a C++ object that JavaScript sees as { value, increment() }.
#include <jsi/jsi.h>
#include <atomic>
#include <memory>

using namespace facebook;

class CounterHostObject : public jsi::HostObject,
                          public std::enable_shared_from_this<CounterHostObject> {
 public:
  jsi::Value get(jsi::Runtime& rt, const jsi::PropNameID& name) override {
    const auto prop = name.utf8(rt);
    if (prop == "value") {
      return jsi::Value(static_cast<double>(value_.load()));
    }
    if (prop == "increment") {
      // Capture a weak reference, not raw `this`: the JS function may be
      // stored by JavaScript and called after the host object is gone.
      std::weak_ptr<CounterHostObject> weakSelf = shared_from_this();
      return jsi::Function::createFromHostFunction(
          rt, name, 0,
          [weakSelf](jsi::Runtime&, const jsi::Value&, const jsi::Value*, size_t) {
            if (auto self = weakSelf.lock()) {
              self->value_.fetch_add(1);
            }
            return jsi::Value::undefined();
          });
    }
    return jsi::Value::undefined();
  }

  void set(jsi::Runtime& rt, const jsi::PropNameID& name, const jsi::Value&) override {
    throw jsi::JSError(rt, "Counter." + name.utf8(rt) + " is read-only");
  }

  std::vector<jsi::PropNameID> getPropertyNames(jsi::Runtime& rt) override {
    return jsi::PropNameID::names(rt, "value", "increment");
  }

 private:
  // Atomic because native code on other threads might also update it.
  std::atomic<int64_t> value_{0};
};

// Creating the JS object: the JS object keeps the shared_ptr alive.
inline jsi::Object makeCounter(jsi::Runtime& rt) {
  return jsi::Object::createFromHostObject(rt, std::make_shared<CounterHostObject>());
}
```

Note that `get` creates a new function object on every `counter.increment` access. For hot paths, cache the function or use a plain JS object with `NativeState` and a few host functions.

### Doing work off the JS thread and calling back safely

```cpp
// HashModule.cpp: start work on a background thread, resolve on the JS thread.
#include <jsi/jsi.h>
#include <ReactCommon/CallInvoker.h>
#include <react/bridging/Bridging.h>  // react::AsyncCallback
#include <string>
#include <thread>

using namespace facebook;

std::string sha256OfFile(const std::string& path);  // pure C++, no JSI

void hashFileAsync(jsi::Runtime& rt,
                   const jsi::Value& pathValue,
                   jsi::Function onDone,
                   std::shared_ptr<react::CallInvoker> jsInvoker) {
  // 1. On the JS thread: copy inputs into plain C++ values.
  std::string path = pathValue.asString(rt).utf8(rt);

  // 2. AsyncCallback holds the JS function safely and, when called from any
  //    thread, schedules the real call on the JS thread via the CallInvoker.
  react::AsyncCallback<std::string> callback(rt, std::move(onDone), std::move(jsInvoker));

  // 3. Off the JS thread: no jsi:: calls allowed here.
  //    (Real code would use a shared thread pool, not a detached thread.)
  std::thread([path = std::move(path), callback = std::move(callback)]() mutable {
    callback.call(sha256OfFile(path));
  }).detach();
}
```

The same shape, done by hand, would capture a `std::shared_ptr<jsi::Function>` and call `jsInvoker->invokeAsync([fn](jsi::Runtime& rt) { fn->call(rt, ...); })`. The trap is that this `shared_ptr` can outlive the runtime when the app reloads while the work is running, and destroying a `jsi::Function` after its runtime is gone is a crash. The bridging helper handles that for you: it only holds the function weakly. In a TurboModule, returning a promise from an async method gives you the same guarantees with less code.

### Checking the engine and version at runtime

```tsx
// Hermes exposes a global HermesInternal object; other engines do not.
type HermesInternalType = { getRuntimeProperties?: () => Record<string, unknown> };

export function engineInfo(): string {
  const hermes = (globalThis as { HermesInternal?: HermesInternalType }).HermesInternal;
  if (!hermes) return 'Not Hermes';
  const props = hermes.getRuntimeProperties?.() ?? {};
  // 'OSS Release Version' identifies the Hermes build (V1 builds report a V1 version).
  return `Hermes ${String(props['OSS Release Version'] ?? 'unknown')}`;
}
```

### Compiling bytecode by hand

```bash
# Build a release bundle with Metro (what the Xcode and Gradle scripts do for you).
npx react-native bundle \
  --platform android \
  --dev false \
  --entry-file index.js \
  --bundle-output build/index.android.bundle \
  --sourcemap-output build/index.android.bundle.map

# Compile it to Hermes bytecode with optimisations and a source map.
# The hermesc binary ships with React Native's Hermes packages; its path depends
# on the version and platform, so check node_modules for your setup.
hermesc -emit-binary -O \
  -output-source-map \
  -out build/index.android.hbc \
  build/index.android.bundle
```

You rarely run this yourself, but knowing it exists helps when debugging over-the-air update pipelines or comparing bundle sizes.

## Pitfalls and interview traps

> [!TRAP]
> "JSI makes React Native multi-threaded." JSI makes calls **synchronous**, on the JS thread. A `jsi::Runtime` must only be used from its own thread. Parallelism comes from doing C++ work on other threads and posting results back through the `CallInvoker`, or from separate runtimes such as Reanimated's UI runtime.

> [!WARNING]
> Reading or creating a `jsi::Value`, or calling a `jsi::Function`, off the JS thread corrupts the runtime or crashes, often only under load and often far from the real cause. Copy data into plain C++ types before leaving the JS thread, and use `AsyncCallback` or the `CallInvoker` to come back.

> [!TRAP]
> "Hermes compiles JavaScript to native code." It compiles to **bytecode** and interprets it. There is no JIT and, in Hermes V1, no JS-to-native compilation yet. The startup win comes from shipping precompiled bytecode that is memory-mapped, not from machine code.

> [!TRAP]
> "Hermes bytecode protects my code." Bytecode is harder to read than minified JavaScript but it can be disassembled and decompiled with public tools. Never ship secrets in the bundle; obfuscation is a speed bump, not security.

> [!WARNING]
> Storing a `jsi::Function` or `jsi::Object` in a C++ singleton and using it after a JS reload crashes, because the runtime it belonged to was destroyed. Tie JSI handles to the lifetime of the runtime or the module that owns them, and clear them on invalidation.

> [!TRAP]
> "Debug builds show the app is slow, so Hermes is slow." Debug builds run unoptimised source with lazy compilation on the device, plus development checks. Always measure performance on a release build on a real, preferably low-end, device.

> [!TRAP]
> Sending a large array of numbers to native code as a JavaScript array and assuming JSI made it free. Each element is a `jsi::Value` that native code must read one by one. For bulk binary data use an `ArrayBuffer` (or a typed array over one) so native code can read the bytes directly.

> [!WARNING]
> An over-the-air update bundle compiled with a different Hermes version than the installed binary will not load. Keep runtime versions strict and compile updates with the same React Native and Hermes as the binary.

## Interview questions

### Q1. What is JSI?

JSI, the JavaScript Interface, is a C++ API that abstracts a JavaScript engine. It defines `jsi::Runtime` and value types like `jsi::Value`, `jsi::Object` and `jsi::Function`, and engines such as Hermes implement it. With it, C++ code can create and read JavaScript values, call JavaScript functions, and expose its own functions and objects to JavaScript as host functions and host objects.

The point for React Native is that JavaScript holds direct references to C++ objects and calls them synchronously, in place of the old bridge's serialised asynchronous messages. Fabric's shadow nodes and TurboModules are both reached from JavaScript through JSI, and libraries like Reanimated, MMKV and Skia are built directly on it.

### Q2. What are host functions and host objects?

A host function is a C++ callable wrapped as a JavaScript function: when JavaScript calls it, the engine invokes the C++ lambda synchronously on the same thread with the arguments as `jsi::Value`s, and returns whatever the lambda returns.

A host object is a C++ object derived from `jsi::HostObject` that appears to JavaScript as an object. Every property read calls its `get`, every write calls `set`, and enumerating keys calls `getPropertyNames`. Typically `get` returns host functions for method names, so JavaScript sees an object with methods backed by C++. The JS object holds a `shared_ptr` to the C++ instance, so the instance lives as long as JavaScript references it. TurboModules are host objects built this way from Codegen-generated method tables.

### Q3. Which thread does a JSI call run on? Can I call into the runtime from a background thread?

A JSI call runs on whatever thread makes it, and for the main runtime that must be the JS thread, because `jsi::Runtime` is not thread-safe. When JavaScript calls a host function, the C++ code runs on the JS thread, blocking JavaScript until it returns.

So no: you must not use the runtime from a background thread. The only thing JSI allows there is dropping a handle, and only while the runtime is still alive. The pattern is to copy inputs into plain C++ types, do the work on your own thread, and post the result back with the `CallInvoker`'s `invokeAsync`, which runs a lambda with the runtime on the JS thread. `react::AsyncCallback` and TurboModule promises wrap that pattern. The UI thread can run JavaScript only in a different runtime, which is what Reanimated's worklets do.

### Q4. How is JSI different from the bridge?

The bridge was a message queue: calls were recorded, batched, flushed every few milliseconds, converted into JSON-shaped native structures, and executed asynchronously on other threads, with results returning the same way. Nothing could be shared; everything was copied.

JSI is a direct in-process interface: JavaScript holds references to C++ objects and calls into them synchronously, with values read in place. Asynchronous behaviour is something you build on top (promises resolved through the `CallInvoker`), not a constraint. That enables synchronous layout reads in Fabric, lazy TurboModules, sharing native objects like a database handle with JavaScript, and per-frame interop for animation libraries.

### Q5. How does JSI compare with Flutter's platform channels and Dart FFI?

Platform channels are the conceptual equivalent of the legacy bridge: asynchronous messages encoded with a codec, sent from the Dart UI isolate to the platform thread and back. Pigeon adds code generation for type safety, which is the role Codegen plays for TurboModules.

Dart FFI is the closer match to JSI: a synchronous call from Dart into C on the calling isolate's thread, with typed signatures, no serialisation and the ability to pass pointers. The differences are in direction and richness: JSI is built around exposing C++ **objects** to JavaScript (host objects with property access, native state), whereas FFI is built around binding C **functions** and structs into Dart. Both share the same rule: synchronous calls block the calling thread, so keep them short.

### Q6. What is wrong with this C++ code?

```cpp
void startTimer(jsi::Runtime& rt, jsi::Function callback) {
  std::thread([&rt, cb = std::make_shared<jsi::Function>(std::move(callback))] {
    std::this_thread::sleep_for(std::chrono::seconds(1));
    cb->call(rt, jsi::Value(42));
  }).detach();
}
```

It calls into the runtime from a background thread: `cb->call(rt, ...)` runs JavaScript on a thread that does not own the runtime, which can corrupt the heap or crash. It also captures `rt` by reference, which dangles if the runtime is torn down (for example on reload) within that second. And if a reload destroys the runtime in that second, the `jsi::Function` held by the `shared_ptr` outlives it, so even destroying it is unsafe.

The fix is to schedule the call on the JS thread through the `CallInvoker`, ideally with `react::AsyncCallback`, which holds the function weakly so that a call after teardown does nothing, and to drop the captured runtime reference entirely because the invoker supplies the runtime when the lambda runs.

### Q7. When would you use a host object and when `NativeState`?

A host object is right when the whole object is backed by C++: every property access goes through C++ `get`/`set`, which is flexible (computed properties, lazy method creation) but costs a C++ call per access, and the object cannot have ordinary JS properties.

`NativeState` attaches C++ data to a normal JS object. Property access stays inside the engine and is fast, and C++ host functions retrieve the native state when they need it. I prefer it for many small objects or when JavaScript reads properties often: for example image handles with `width`/`height` as normal properties and a C++ pixel buffer attached as native state. Host objects suit fewer, richer objects like a database connection or a module.

### Q8. How do lifetimes work between JavaScript objects and C++ objects in JSI?

In one direction, C++ handles like `jsi::Object` keep JavaScript objects alive: the engine treats them as roots, so while the handle exists the GC will not collect the object. Those handles must be released before the runtime is destroyed.

In the other direction, a host object or native state is held by the JavaScript object through a `shared_ptr`. When the GC collects the JavaScript object, the reference is dropped, and the C++ object is destroyed when no other `shared_ptr` holds it. Destruction timing is therefore non-deterministic, controlled by the GC, and the destructor may run on another thread, so it must not touch the runtime. If a C++ resource must be released promptly (a file handle, a camera session), expose an explicit `close()` method rather than relying on the GC, the same advice as with finalizers in any managed language.

### Q9. What is Hermes and why did Meta build it?

Hermes is a JavaScript engine designed for React Native on mobile. General-purpose engines like V8 and JavaScriptCore are optimised for browsers: they parse source on the device and use JIT compilers for peak throughput, which costs startup time and memory, and on iOS third-party apps cannot use a JIT anyway.

Hermes moves parsing and compilation to build time: the app ships bytecode that the VM memory-maps and interprets. That gives faster startup (time to interactive) and lower memory. The engine itself is small too, so Android apps got smaller, although compressed bytecode is a little larger than compressed source. All of this matters far more for a mobile app than peak throughput on hot loops. It also brought a concurrent generational GC tuned for mobile and first-class debugging through the Chrome DevTools Protocol. It has been React Native's default engine since 0.70.

### Q10. Why does Hermes not have a JIT? Is that a problem?

Three reasons. A JIT needs warm-up time and memory for its compiler and generated code, which hurts startup and footprint, the metrics Hermes prioritises. iOS does not let third-party apps map memory as writable and executable, so a JIT could not run there anyway. And most React Native JavaScript is UI orchestration that runs briefly, not long hot loops where a JIT shines.

It is a problem only for CPU-heavy JavaScript: image processing, large data transformations, crypto. The answer there is not to wait for a JIT but to move that work to native code through JSI or a TurboModule, or to a worklet runtime. Meta has said JIT and JS-to-native compilation are being worked on, but Hermes V1, the default since 0.84, includes neither.

### Q11. What is Hermes V1 and what changed for apps?

Hermes V1 is the next generation of the Hermes compiler and virtual machine. It shipped as an experimental opt-in in 0.82 and became the default on both platforms in 0.84. Apps already on Hermes got it automatically.

The changes are performance and language support: better execution speed and lower memory overall, and in the Expensify measurements published with 0.82, single-digit percentage improvements in bundle load time and time to interactive on both platforms. It supports modern syntax such as ES6 classes and `let`/`const` natively, so Babel lowers less code; 0.89 continued this with the `hermes-stable` transform profile and fewer transforms in development. What it does not have yet is a JIT or Static Hermes-style compilation to native code. 0.84 still allowed opting out with package overrides and a build from source; 0.87 removed the legacy engine, so on current versions Hermes V1 is the only Hermes.

### Q12. Explain Hermes's garbage collector.

Hermes uses Hades, a generational collector. New objects are allocated in a young generation with a fast bump allocator; when it fills, a short collection copies the surviving objects to the old generation. Because most objects created during a render die immediately, young collections are cheap.

The old generation is collected mostly concurrently on a background thread (incrementally on 32-bit devices), so the JS thread rarely sees long pauses. In practice this means GC pauses are rarely the cause of React Native jank; allocation volume still costs CPU, and memory growth usually comes from leaks: subscriptions never removed, closures retaining large data, unbounded caches. Heap snapshots in React Native DevTools' Memory panel are how you find them.

### Q13. Does bytecode make the app's JavaScript secure or obfuscated?

No. Hermes bytecode is a compact, documented-enough format, and public tools can disassemble and decompile it into readable JavaScript-like code. It raises the effort compared with minified source, which is a small benefit, but it is not a security boundary.

Anything shipped in the bundle (API keys, feature flag logic, endpoints) should be assumed public. Secrets belong on a server; client-side checks are for UX, not enforcement; and if the threat model calls for it, add native-level protections (certificate pinning, integrity checks, App Attest or Play Integrity) on top. This is covered in more depth in the security topic.

### Q14. What does this print on Hermes in a release build, and why might a library break because of it?

```typescript
function add(a: number, b: number) {
  return a + b;
}
console.log(add.toString());
```

On engines that keep source, it prints the function's source text. On Hermes running bytecode, `Function.prototype.toString` cannot return the original source, so it returns a placeholder such as `function add(a0, a1) { [bytecode] }` rather than the code.

Libraries that relied on reading a function's source at runtime, for example to serialise it and run it elsewhere, break under Hermes. That is why Reanimated uses a Babel plugin to extract worklet code at build time instead of calling `toString()` at runtime. In an interview this shows you understand what "the source is not shipped" implies.

### Q15. How do you debug and profile JavaScript running in Hermes?

Hermes speaks the Chrome DevTools Protocol, and React Native DevTools, the default debugger since 0.76, connects to it through Metro's inspector proxy. That gives breakpoints and stepping in the real on-device runtime, the console, the Memory panel for heap snapshots and allocation sampling, and the Performance panel, which records the Hermes sampling profiler alongside React's component tracks and, since 0.89, a Frames track.

For release builds, JavaScript crashes are reported as bytecode locations and symbolicated with the source maps produced during the build, so the pipeline must upload them for every binary and every over-the-air update. The old remote debugging mode that ran JavaScript in a desktop browser is gone; it could never work with synchronous JSI calls.

### Q16. What is the relationship between Hermes bytecode versions and over-the-air updates?

The Hermes VM in the installed binary can only execute bytecode produced by a compatible compiler. An OTA update is a new JavaScript bundle, usually compiled to bytecode by the update pipeline, so it must be compiled with the same Hermes as the binary it targets. Combine that with native module compatibility (the JS must match the native modules present) and you get the concept of a **runtime version**: a key that says which binaries an update may be installed on.

EAS Update enforces this with runtime versions, often computed from a fingerprint of the native project. When we upgrade React Native, and therefore Hermes, the runtime version changes, and updates for the old binaries must be built from the old toolchain. Getting this wrong produces updates that fail to load, which is why OTA pipelines need strict versioning and canary rollouts.

### Q17. Compare Hermes with JavaScriptCore and V8 for a React Native app.

Hermes ships precompiled bytecode, memory-maps it and interprets it without a JIT; it wins on startup, memory and app size, and is the only engine the core team builds and tests against. JavaScriptCore parses source at runtime; inside a third-party iOS app it runs without its JIT, and on Android it must be bundled; it is now maintained by the community as a separate package. V8 has the best peak throughput where a JIT is allowed (Android), but higher memory and startup cost, and is only available through community projects.

For almost every app the answer is Hermes. I would consider another engine only for a measured, specific need, such as heavy CPU-bound JavaScript on Android where V8's JIT pays off, and I would weigh that against losing first-party support, tooling, and alignment with the React Native release cycle.

### Q18. A teammate wants to pass a 10 MB image buffer from native code to JavaScript through a TurboModule as a number array. What do you say?

That it is the wrong shape for the data. A JavaScript array of 10 million numbers means creating millions of `jsi::Value`s, a large JS heap allocation, and GC pressure, and every element read on the way back costs a JSI call. JSI removes serialisation of the call, not the cost of representing data as JS objects.

Better options, in order: do not send pixels to JavaScript at all (process them natively and send a file URI or a small result); if JavaScript must see bytes, use an `ArrayBuffer` so the data is one contiguous block JavaScript can view with a typed array; for repeated access from native-backed libraries, keep the buffer in C++ and expose a host object or native state with the operations JavaScript needs. Skia and vision-camera frame processors follow the last pattern.

### Q19. As a tech lead, when would you allow a team to write custom JSI C++ code rather than a regular TurboModule or Expo module?

Rarely, and with a clear reason. Custom JSI code is C++ that touches the runtime directly: it is powerful, but threading and lifetime bugs crash the app natively, it needs C++ review skills the team may not have, and it is harder to test and maintain across React Native upgrades.

I would allow it when there is a measured need that the higher-level tools cannot meet: very high call frequency where per-call overhead matters, exposing a C++ library with rich objects (a database, a rendering engine), or zero-copy data access. Even then I would wrap it as a C++ TurboModule with a Codegen spec rather than ad hoc globals, isolate it in its own package with an owner, add thread and lifetime rules to the code review checklist, and test it with reload and teardown scenarios. For ordinary platform features, a TurboModule in Swift or Kotlin, or the Expo Modules API, is the right default.

### Q20. Why is JSI engine-agnostic, and does that matter in practice?

It is a design choice: React Native's C++ core, Fabric and TurboModules are written against the abstract `jsi::Runtime`, so the engine can be replaced without changing them. Historically that allowed Hermes, JavaScriptCore and V8 to coexist, and it lets companies with special requirements use another engine.

In practice almost everyone uses Hermes, and the core team builds and tests against it, so engine choice is not a daily concern. It matters in two places: library authors should write against JSI and not against Hermes-specific APIs, so their code works anywhere; and senior engineers should know that JavaScript engine features (Intl coverage, newer syntax) differ, so behaviour should be verified on the engine you ship, not in Node or a browser.

## Problem solving

### Problem 1: Design a synchronous key-value store binding

You need a key-value store that JavaScript can read synchronously during render (for feature flags and small settings), backed by a C++ storage engine. Describe the JSI design, including threading, data types and what must not be synchronous.

#### Solution

- **Shape**: a C++ TurboModule (or host object) exposing `getString(key)`, `getNumber(key)`, `getBoolean(key)`, `set(key, value)`, `delete(key)`, and `getAllKeys()`. Typed through a Codegen spec so JavaScript gets real TypeScript signatures.
- **Reads are synchronous**: the storage engine keeps data memory-mapped or cached in memory, so a read is a hash lookup taking microseconds. That makes it safe to call on the JS thread during render. This is how MMKV works.
- **Writes**: update the in-memory copy synchronously so the next read sees it, and persist to disk either synchronously if the engine is memory-mapped and cheap, or on a background thread with a write queue.
- **Threading**: the C++ store is guarded by a mutex or uses a lock-free structure, because native code on other threads may also read it. All `jsi::` calls stay on the JS thread.
- **Data types**: only strings, numbers and booleans (and maybe `ArrayBuffer` for binary). Larger objects are JSON-encoded by the caller; this keeps the binding simple and makes the cost visible.
- **What must not be synchronous**: anything that could block on I/O for unbounded time, migrations of large datasets, and encryption key retrieval from the Keychain or Keystore (which can block). Those are async methods returning promises.
- **Lifecycle**: one store instance per runtime, released on invalidation so a reload does not keep stale handles.

### Problem 2: Find the bugs

```cpp
class Downloader : public jsi::HostObject {
 public:
  jsi::Value get(jsi::Runtime& rt, const jsi::PropNameID& name) override {
    if (name.utf8(rt) == "start") {
      return jsi::Function::createFromHostFunction(rt, name, 2,
        [this](jsi::Runtime& rt, const jsi::Value&, const jsi::Value* args, size_t) {
          auto url = args[0].asString(rt).utf8(rt);
          onProgress_ = std::make_shared<jsi::Function>(args[1].asObject(rt).asFunction(rt));
          std::thread([this, &rt, url] {
            for (int p = 0; p <= 100; p += 10) {
              onProgress_->call(rt, jsi::Value(p));
            }
          }).detach();
          return jsi::Value::undefined();
        });
    }
    return jsi::Value::undefined();
  }
 private:
  std::shared_ptr<jsi::Function> onProgress_;
};
```

#### Solution

1. **Calls into the runtime from a background thread**: `onProgress_->call(rt, ...)` runs on the detached thread. It must be scheduled on the JS thread through a `CallInvoker` or an `AsyncCallback`.
2. **Captures `rt` by reference** in a thread that may outlive the runtime (reload, teardown): a dangling reference.
3. **Captures raw `this`** in both the host function and the thread. If JavaScript drops the downloader and the GC collects it, the thread uses a destroyed object. Use `enable_shared_from_this` and capture a `shared_ptr` or `weak_ptr`.
4. **No argument validation**: `args[0]` and `args[1]` are read without checking `count`; a call with missing arguments reads past the end of `args` and crashes natively instead of throwing a JS error. (Arguments of the wrong type do throw, but with a generic message.) Check and throw `jsi::JSError`.
5. **Shared mutable `onProgress_`**: a second `start` call replaces it while the first thread still uses it, a data race. Keep the callback per download, captured by the work item.
6. **JSI handle lifetime**: the `jsi::Function` lives in a member that the thread can keep using after a reload, when its runtime is gone. Hold it through `AsyncCallback` and drop it when the download finishes.
7. **Design**: a progress stream like this is better expressed as a TurboModule with typed events or a callback created through the bridging helpers, plus a cancel method.

### Problem 3: Explain a startup regression

After upgrading React Native, release-build startup on Android improved, but a QA engineer reports that a debug build "takes 6 seconds to open the first screen" and wants to block the release. How do you respond, and what do you measure instead?

#### Solution

Explain that debug builds are not representative: Metro serves untransformed-for-release source over the network, Hermes compiles functions lazily on the device instead of running precompiled optimised bytecode, development-only checks and warnings run (prop type validation in libraries, Strict Mode double rendering), and the debugger connection adds overhead. A debug build can be several times slower than release, and the ratio changes between versions.

What to measure: cold start and time to interactive on a **release** build (or Android's `debugOptimized` build type for quicker iterations with C++ optimisations on), on a representative low-end device, averaged over several runs with the app process killed between runs. Use production telemetry for the real distribution. If the debug build regressed badly, it is still worth a look for developer productivity (for example a huge module evaluated at startup), but it is not a release blocker.

## Recap

- **JSI** is an engine-neutral C++ API: C++ can expose host functions, host objects and native state to JavaScript, and JavaScript calls them **synchronously** with no serialisation.
- A `jsi::Runtime` is **single-threaded**: touch it only on its thread; use the `CallInvoker` or `AsyncCallback` to return from background work.
- Watch lifetimes: no JSI handles in singletons across reloads, no raw `this` captures, explicit `close()` for scarce resources.
- JSI is to React Native what Dart FFI is to Flutter; the legacy bridge was the equivalent of platform channels; Codegen plays Pigeon's role.
- **Hermes** ships **bytecode** compiled at build time and memory-maps it: fast startup, low memory, **no JIT**. Debug builds compile lazily on device and are not representative.
- **Hermes V1** is the default since 0.84: faster VM and compiler, native ES6 classes and `let`/`const`, still no JIT or Static Hermes compilation.
- **Hades** is a generational, mostly concurrent GC; memory problems are usually leaks, found with heap snapshots.
- Bytecode is not security; OTA bundles must be compiled for the binary's Hermes and runtime version; symbolicate with source maps.
