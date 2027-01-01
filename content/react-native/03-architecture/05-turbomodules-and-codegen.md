---
title: TurboModules & Codegen
summary: How the New Architecture finds, loads and calls native modules through JSI, what Codegen generates from a typed TypeScript spec, how C++ TurboModules share one implementation across platforms, and how old modules keep working through the interop layer.
level: advanced
tags: [react-native, new-architecture, turbomodules, codegen, jsi, native-modules, cpp, interop]
checked: 2026-12-23
---

## Overview

Two native specialists review a new module that decrypts notes. The Swift is clean, the Kotlin is clean, and both approve. After the release, people with long notes complain that every button on the screen goes dead while a note opens. The problem is in the one file that nobody commented on:

```typescript
export interface Spec extends TurboModule {
  readNote(path: string): string;
}
```

The return type is a plain `string`, so JavaScript waits on its own thread until the file is read and decrypted. With `Promise<string>` the same native work runs elsewhere, and the buttons keep answering. In a spec, a return type is a threading decision.

A **native module** is code in Swift, Objective-C, Kotlin, Java or C++ that JavaScript can call. You need one when JavaScript must reach something the JS runtime cannot: the Keychain, Bluetooth, a payment SDK, a sensor.

A **TurboModule** is the New Architecture's version. Three ideas define it:

1. **It is called through JSI**, not a message queue. JavaScript calls methods of a C++ host object directly, so calls can be synchronous and arguments are not serialised to JSON.
2. **It is loaded lazily**, the first time JavaScript asks for it.
3. **It has a typed contract.** You write the interface once, as a TypeScript (or Flow) **spec**. At build time **Codegen** generates the C++ glue plus the Objective-C++ protocol and Java abstract class your native code must implement. If the two sides disagree, the native build fails instead of the app crashing at runtime.

Since React Native 0.82 every app uses TurboModules. Old-style modules still run through the **interop layer**, but new code should be written against a spec.

Interviewers ask which thread runs a native call, why lazy loading matters for startup, what Codegen protects you from, and how you would migrate 40 legacy modules in a brownfield app. This topic is the conceptual layer. Writing a module end to end, native UI components, and the Expo Modules API and Nitro have their own topics.

> [!NOTE]
> **Coming from Flutter or iOS:** a TurboModule sits where a **platform channel** or a **Pigeon** API sits, but the transport is closer to **`dart:ffi`**: no message codec and no channel lookup per call. Unlike FFI, the native side is still a normal Swift, Objective-C or Kotlin class with platform APIs available.

## How it works under the hood

### What the old architecture did

To understand the design, start with what it replaced. In the legacy architecture:

- At startup the bridge **registered every native module**, collected its metadata and created many of the instances, whether the app used them or not. Startup cost grew with the number of modules installed.
- JavaScript saw a `NativeModules` object built from **method metadata** each module exported (`RCT_EXPORT_METHOD`, `@ReactMethod`).
- A call such as `NativeModules.Storage.getItem('token', cb)` was **queued** as a message `[moduleId, methodId, args]`, batched, converted to JSON-shaped data, sent over the asynchronous bridge, decoded on the native side and dispatched by reflection. Results came back the same way, through a callback or a promise.
- Types were checked by nobody. If JavaScript sent a number where native expected a string, you found out from a crash report.

The costs were startup time (eager init), latency and CPU (serialisation both ways), no synchronous calls (except an awkward "blocking synchronous method" escape hatch that broke debugging), and type errors at runtime. The legacy bridge and why it was replaced is covered in its own topic; here we focus on the replacement.

### The pieces of a TurboModule

| Piece | Who writes it | What it is |
| --- | --- | --- |
| Spec file, for example `NativeLocalStorage.ts` | You | A TypeScript interface that extends `TurboModule` and is passed to `TurboModuleRegistry` |
| Generated C++ glue (`<Name>JSI` files) | Codegen | A JSI host object whose methods convert `jsi::Value` arguments and call the platform implementation |
| Generated platform interface | Codegen | An Objective-C++ protocol (`NativeLocalStorageSpec`) on iOS, an abstract Java class (`NativeLocalStorageSpec`) on Android, or a C++ base class template for C++ modules |
| Implementation | You | A class that conforms to the generated protocol or extends the generated class |
| Registration | You (or autolinking for libraries) | How the runtime maps the name `"NativeLocalStorage"` to your class: `codegenConfig.ios.modules` on iOS, a `ReactPackage` on Android, a C++ provider for C++ modules |
| TurboModule manager | React Native | Native code that owns the module cache, creates modules on demand and hands out host objects |

### From `getEnforcing` to a native call

When JavaScript evaluates the spec module, this line runs:

```typescript
export default TurboModuleRegistry.getEnforcing<Spec>('NativeLocalStorage');
```

`TurboModuleRegistry` calls into a JSI binding that React Native installed on the global object at startup. The binding asks the native **TurboModule manager** for a module named `NativeLocalStorage`:

1. If the module is already in the manager's cache, it returns the existing host object.
2. Otherwise it looks up the registered class or provider, **creates the instance now** (this is the lazy part), wraps it in the generated C++ host object and caches it.
3. If nothing is registered under that name, `getEnforcing` throws ("could not be found"); `get` returns `null` instead.

From then on, the JavaScript value is a **host object**: a C++ object exposed to Hermes through JSI. Accessing `NativeLocalStorage.getItem` asks the host object for a property, and it returns a **host function**. Calling it runs C++ immediately, on the JS thread.

```mermaid
sequenceDiagram
  participant JS as JS thread
  participant Glue as Generated C++ glue
  participant Native as Swift or Kotlin module
  participant Queue as Module queue
  JS->>Glue: getItem called with a jsi string
  Glue->>Native: convert to NSString or Java String and call
  Native-->>Glue: return value
  Glue-->>JS: convert back to jsi Value, sync result
  JS->>Glue: saveAll returns a Promise
  Glue->>Queue: dispatch call with resolve and reject
  Glue-->>JS: return pending Promise at once
  Queue-->>JS: resolve scheduled on the JS thread via CallInvoker
```

The generated glue does the type conversion that the bridge used to do with JSON, but directly between `jsi::Value` and platform types: `jsi::String` to `NSString *` or `java.lang.String`, a plain object to `NSDictionary` or `ReadableMap`, or to a typed C++ struct when the spec uses an object literal type. On Android the call crosses JNI after the C++ layer.

### Synchronous versus asynchronous methods

The **return type in the spec** decides how a method runs:

| Spec return type | How it runs | Use for |
| --- | --- | --- |
| A value: `string`, `number`, `boolean`, an object type, `T \| null` | **Synchronously on the JS thread.** JavaScript waits for native to return. | Cheap reads: a cached value, a constant, a quick computation |
| `Promise<T>` | **Asynchronously.** The glue returns a pending promise at once; native runs on the module's queue or thread and resolves later | I/O, anything slow, anything that waits for the system |
| `void` | **Fire and forget**, dispatched asynchronously on the platform side | Logging, sending a command where you do not need a result |

Asynchronous work runs off the JS thread: on iOS on the module's method queue (by default one serial queue shared by all TurboModules that do not provide their own `methodQueue`), on Android on the native modules thread. When native resolves the promise, React Native uses a **`CallInvoker`** to schedule the resolution back onto the JS thread, because JSI values may only be touched on the thread that owns the runtime.

> [!WARNING]
> "TurboModules are synchronous" is half the story. They **can** be synchronous, and that is the point of JSI, but a synchronous call blocks the JS thread for as long as native takes. A 30 ms synchronous Keychain read on every render drops frames just as surely as a 30 ms JavaScript loop. Expose slow work as `Promise<T>`.

### Lazy loading and why it matters

In the legacy architecture startup cost grew with the number of modules installed. With TurboModules, a module that the first screen does not touch is not set up during startup. For a large app this removes tens to hundreds of milliseconds from time to interactive, and it keeps startup flat as teams add modules.

Three things still cost startup time:

- **Importing the spec at the top of a module that loads at startup** calls `getEnforcing` during bundle evaluation, which creates the native module. Inline requires (covered in the Metro topic) and keeping native module access behind functions keep this lazy.
- On iOS, a module configured with `unstableRequiresMainQueueSetup: true` in `codegenConfig` is **initialised on the main thread before any JavaScript runs**. The older `requiresMainQueueSetup` returning `YES` keeps creation lazy but moves it to the main thread.
- On iOS, 0.89's generated provider table calls `new` once on every class in `codegenConfig.ios.modules` at the first module lookup, on the JS thread. JavaScript never uses that spare instance, but its `init` runs during startup, even with the main-queue settings above. Keep `init` cheap and touch UIKit in a method that hops to main.

### What Codegen is and when it runs

**Codegen** is a set of scripts in the `react-native` package (the `@react-native/codegen` library) that read spec files and write native source code. It is not a runtime component; it runs at build time, and you can run it by hand to look at the output.

It finds specs from the `codegenConfig` field in `package.json`, starting at `jsSrcsDir`, and recognises them by naming convention:

- **Turbo Native Modules**: files prefixed with `Native`, for example `NativeLocalStorage.ts`.
- **Fabric Native Components**: files suffixed with `NativeComponent`, for example `MapViewNativeComponent.ts`.

For each spec it generates:

1. **C++ glue**: the JSI host object and argument conversion, shared by both platforms.
2. **Platform interfaces**: an Objective-C++ protocol and JSI class on iOS (`<name>.h`, `<name>-generated.mm`), a Java abstract class plus JNI files on Android.
3. For components: props, event emitters, shadow nodes and component descriptors (covered in the Fabric Native Components topic).

When it runs:

| Platform | Trigger | Output location for the app |
| --- | --- | --- |
| Android | The React Native Gradle Plugin runs `generateCodegenArtifactsFromSchema` for the app and every autolinked library during the build | `android/app/build/generated/source/codegen`, and `node_modules/<lib>/android/build/generated/source/codegen` for libraries |
| iOS | Node scripts invoked while installing native dependencies and during the build (`generate-codegen-artifacts.js`). With Swift Package Manager, a build started in Xcode does not notice an edited spec: run `npx react-native spm update`, or build with `run-ios` | `ios/build/generated/ios/ReactCodegen/` |
| Manual | `npx @react-native-community/cli codegen --platform ios` | Wherever `--outputPath` points |

By default a **library does not ship generated code**: the app that installs it runs Codegen at build time, against the app's React Native version. A library can set `includesGeneratedCode: true` to ship generated files instead (useful for prebuilt binaries), at the cost of tying the generated code to the React Native version the library was built with. React Native 0.89 is a good example of that cost: libraries that ship pre-generated Android JNI code fail to build until they regenerate it with 0.89's Codegen.

> [!NOTE]
> **Coming from Flutter or iOS:** Codegen is a build-time generator in the same family as Pigeon, `build_runner`, or Swift macros, but it targets three languages from one source. The spec is the single source of truth, so treat changes to it like changes to a public API: they break native builds on purpose.

### Spec types and what they become

Codegen understands a subset of TypeScript. The common mappings:

| Spec type | Android (Java) | iOS (Objective-C) | Notes |
| --- | --- | --- | --- |
| `string` | `String` | `NSString *` | `string \| null` for nullable |
| `boolean` | `boolean` / `Boolean` | `BOOL` / `NSNumber *` | Boxed type when nullable; on iOS also for synchronous results |
| `number` | `double` / `Double` | `double` / `NSNumber *` | Same as `boolean` |
| `CodegenTypes.Int32`, `CodegenTypes.Float`, `CodegenTypes.Double` | `double` for all three | `NSInteger`, `float`, `double` | Android modules always receive a `double` |
| Object literal type `{ id: string; count: number }` | `ReadableMap` | Generated C++ struct for arguments, `NSDictionary` for results | Preferred over `Object`: typed in TypeScript and on iOS, but still an untyped map on Android |
| `Object` or `CodegenTypes.UnsafeObject` | `ReadableMap` | `NSDictionary *` | Untyped, an escape hatch |
| `Array<T>` / `ReadonlyArray<T>` | `ReadableArray` | `NSArray *` | |
| `Promise<T>` | `com.facebook.react.bridge.Promise` parameter | resolve and reject blocks | Makes the method asynchronous |
| A function type `(value: string) => void` | `Callback` | `RCTResponseSenderBlock` | Prefer promises or events |
| `ArrayBuffer` | `ArrayBuffer` (since 0.88) | `RCTArrayBuffer *` (`NSMutableData *` in 0.87 and 0.88) | Binary data without Base64; see below |
| `CodegenTypes.EventEmitter<T>` (readonly property) | generated `emitOn...` method | generated `emit...` method | Typed events from native to JS |

Two rules prevent most spec errors: prefer **object literal types** to `Object`, because callers are then type-checked and iOS and C++ get a typed struct (on Android you still read fields from a `ReadableMap`, so check them), and keep the spec to **plain data**: no classes, no generic helpers, no imported types that Codegen cannot see through.

C++ and Objective-C TurboModules gained `ArrayBuffer` support in 0.87 and Java ones in 0.88, so binary payloads (image bytes, audio frames, encrypted blobs) no longer need Base64 strings. It works for arguments and synchronous return values; `Promise<ArrayBuffer>` is supported only in C++ modules. For synchronous methods the Java side may **borrow** the JavaScript memory without copying; the borrowed bytes are valid only until the method returns, so a module that keeps them must copy them during the call.

### C++ TurboModules

A TurboModule can be implemented **only in C++**. The spec is the same TypeScript file; Codegen generates a C++ base class template (for a spec named `NativeSampleModule`, the base is `NativeSampleModuleCxxSpec<T>`), and your class derives from it. The same `.cpp` file then runs on iOS, Android, and out-of-tree platforms such as Windows and macOS.

Use a C++ module when:

- You already have a C++ library (an SQLite extension, a crypto or compression library, a game engine core) and want one binding instead of two.
- The work is CPU-bound and platform APIs are not needed.
- You need to touch JSI directly: return `jsi::Object`s, hold `jsi::Function`s, or expose host objects with their own methods.

The price is registration ceremony on each platform (a CMake file and an `OnLoad.cpp` provider on Android, a module provider class named in `codegenConfig` on iOS) and C++ skills on the team. For anything that is mostly platform APIs (permissions, Keychain, camera), a Swift and Kotlin module is simpler.

### Events from native to JavaScript

Native modules often need to push data: a download progress tick, a Bluetooth characteristic change, a push token refresh. The current way is a typed event declared in the spec as a readonly `CodegenTypes.EventEmitter<T>` property. Codegen generates a method on the native base class that you call to emit, and JavaScript subscribes by calling the property as a function, which returns an `EventSubscription` with `remove()`. This replaces the untyped `NativeEventEmitter` plus `RCTEventEmitter` pattern of the old architecture, where event names were strings and payloads unchecked.

### The interop layer: legacy modules on the New Architecture

Most apps that moved to the New Architecture still had old-style modules, their own or in libraries. The **TurboModule interop layer** makes them work without changes:

- A legacy module (`RCT_EXPORT_MODULE` with `RCT_EXPORT_METHOD`, or `ReactContextBaseJavaModule` with `@ReactMethod`) is wrapped at runtime in a generic TurboModule.
- Its methods are discovered by **reflection on the exported method metadata**, not from a spec.
- Arguments are converted with the generic, untyped converters, much like the bridge did. There is no type safety, and you get none of the benefits of typed object literals.
- `NativeModules.MyModule` keeps working in bridgeless mode, so JavaScript call sites do not change.

The interop layer is a migration tool, not a destination. React Native has been removing legacy code release by release (0.87 removed the `useTurboModules` flag because TurboModules are always on; 0.89 removed `RCTModuleData` and more of `RCTBridge`). Libraries that rely on bridge-only APIs inside their native code, rather than just on exported methods, are the ones that break.

## Code examples

### A spec file

```typescript
// specs/NativeSecureStore.ts
// The file name must start with "Native" so Codegen picks it up.
import type { TurboModule, CodegenTypes } from 'react-native';
import { TurboModuleRegistry } from 'react-native';

// Object literal types become typed structs on iOS and C++, and a ReadableMap on Android.
export type StoredItem = {
  key: string;
  value: string;
  updatedAt: CodegenTypes.Double; // epoch milliseconds
};

export type KeyChangedEvent = {
  key: string;
  removed: boolean;
};

export interface Spec extends TurboModule {
  // Synchronous: runs on the JS thread. Only for cheap work (an in-memory cache read).
  getCachedValue(key: string): string | null;

  // Asynchronous: returns at once, native resolves later on its own queue.
  getItem(key: string): Promise<StoredItem | null>;
  setItem(key: string, value: string): Promise<void>;
  removeItem(key: string): Promise<void>;

  // Constants that never change can be exposed as a synchronous method.
  isHardwareBacked(): boolean;

  // Typed event from native to JavaScript.
  readonly onKeyChanged: CodegenTypes.EventEmitter<KeyChangedEvent>;
}

// getEnforcing throws if the native module is not registered; get returns null.
export default TurboModuleRegistry.getEnforcing<Spec>('NativeSecureStore');
```

### The `codegenConfig` that makes Codegen see it

```json
{
  "name": "my-app",
  "codegenConfig": {
    "name": "MyAppSpecs",
    "type": "modules",
    "jsSrcsDir": "specs",
    "android": {
      "javaPackageName": "com.myapp.specs"
    },
    "ios": {
      "modules": {
        "NativeSecureStore": {
          "className": "RCTSecureStore"
        }
      }
    }
  }
}
```

`name` sets the generated file and target names, `type` is `modules`, `components` or `all`, and `jsSrcsDir` is where Codegen starts looking. The `ios.modules` entry tells React Native which Objective-C class provides the module, so no runtime registration macro is needed.

### What the generated interfaces look like

You never edit these files, but reading them is the fastest way to see what you must implement. Simplified:

```objectivec
// ios/build/generated/ios/ReactCodegen/MyAppSpecs/MyAppSpecs.h (simplified)
@protocol NativeSecureStoreSpec <RCTBridgeModule, RCTTurboModule>
- (NSString * _Nullable)getCachedValue:(NSString *)key;
- (void)getItem:(NSString *)key
        resolve:(RCTPromiseResolveBlock)resolve
         reject:(RCTPromiseRejectBlock)reject;
- (void)setItem:(NSString *)key
          value:(NSString *)value
        resolve:(RCTPromiseResolveBlock)resolve
         reject:(RCTPromiseRejectBlock)reject;
- (NSNumber *)isHardwareBacked;
// ... removeItem and the event emitter helpers
@end
```

```java
// android/app/build/generated/source/codegen/java/com/myapp/specs/NativeSecureStoreSpec.java (simplified)
public abstract class NativeSecureStoreSpec extends ReactContextBaseJavaModule implements TurboModule {
  public static final String NAME = "NativeSecureStore";

  public NativeSecureStoreSpec(ReactApplicationContext reactContext) { super(reactContext); }

  @Override public @Nonnull String getName() { return NAME; }

  @ReactMethod(isBlockingSynchronousMethod = true)
  public abstract @Nullable String getCachedValue(String key);

  @ReactMethod
  public abstract void getItem(String key, Promise promise);

  // Generated helper: call it from your Kotlin subclass to emit onKeyChanged.
  protected final void emitOnKeyChanged(ReadableMap value) { /* generated */ }
  // ... the rest of the methods
}
```

Notice how the spec's return type became the native signature: synchronous methods return a value, promise methods gain resolve and reject (iOS) or a `Promise` parameter (Android). Your Swift or Kotlin implementation is written against exactly these shapes, which is why a mismatch is a compile error. The step-by-step implementation, threading choices and error mapping are in the Turbo Native Modules in Practice topic.

### Wrapping the module in a typed JavaScript facade

Screens should not import the raw spec. A thin facade gives you one place for validation, fallbacks, telemetry and test mocks.

```typescript
// src/platform/secureStore.ts
import NativeSecureStore, { type StoredItem } from '../../specs/NativeSecureStore';

export class SecureStoreError extends Error {
  constructor(message: string, readonly code: string, options?: ErrorOptions) {
    super(message, options);
    this.name = 'SecureStoreError';
  }
}

export const secureStore = {
  async get(key: string): Promise<StoredItem | null> {
    try {
      return await NativeSecureStore.getItem(key);
    } catch (cause) {
      // Native rejects with an error object that carries a code; normalise it once here.
      const code = (cause as { code?: string }).code ?? 'E_UNKNOWN';
      throw new SecureStoreError(`Failed to read ${key}`, code, { cause });
    }
  },

  set(key: string, value: string): Promise<void> {
    if (key.length === 0) {
      return Promise.reject(new SecureStoreError('Empty key', 'E_INVALID_KEY'));
    }
    return NativeSecureStore.setItem(key, value);
  },

  // Returns a cleanup function so hooks can subscribe in an effect.
  onKeyChanged(listener: (key: string, removed: boolean) => void): () => void {
    const subscription = NativeSecureStore.onKeyChanged((event) =>
      listener(event.key, event.removed),
    );
    return () => subscription.remove();
  },
};
```

```tsx
// Using the event inside a component.
import { useEffect, useState } from 'react';
import { Text } from 'react-native';
import { secureStore } from '../platform/secureStore';

export function SessionBadge() {
  const [loggedIn, setLoggedIn] = useState<boolean | null>(null);

  useEffect(() => {
    let active = true;
    let changed = false; // an event is newer than the first read, so it wins
    // Subscribe first; the cleanup removes the listener on unmount.
    const unsubscribe = secureStore.onKeyChanged((key, removed) => {
      if (key !== 'session') return;
      changed = true;
      setLoggedIn(!removed);
    });
    secureStore
      .get('session')
      .then((item) => {
        if (active && !changed) setLoggedIn(item !== null);
      })
      // A failed read means "unknown", not "signed out": report it and keep null.
      .catch((error) => console.warn('Session read failed', error));
    return () => {
      active = false;
      unsubscribe();
    };
  }, []);

  if (loggedIn === null) return null;
  return <Text>{loggedIn ? 'Signed in' : 'Signed out'}</Text>;
}
```

### A C++ TurboModule in outline

The same spec style, implemented once in C++:

```typescript
// specs/NativeChecksum.ts
import type { TurboModule } from 'react-native';
import { TurboModuleRegistry } from 'react-native';

export interface Spec extends TurboModule {
  crc32(input: string): number;
}

export default TurboModuleRegistry.getEnforcing<Spec>('NativeChecksum');
```

```cpp
// shared/NativeChecksum.h
#pragma once

#include <AppSpecsJSI.h> // generated by Codegen for codegenConfig name "AppSpecs"
#include <memory>
#include <string>

namespace facebook::react {

// NativeChecksumCxxSpec<T> is generated from the spec; it wires each method to JSI.
class NativeChecksum : public NativeChecksumCxxSpec<NativeChecksum> {
 public:
  explicit NativeChecksum(std::shared_ptr<CallInvoker> jsInvoker)
      : NativeChecksumCxxSpec(std::move(jsInvoker)) {}

  // Runs synchronously on the JS thread: keep it fast.
  double crc32(jsi::Runtime& rt, std::string input);
};

} // namespace facebook::react
```

```cpp
// shared/NativeChecksum.cpp
#include "NativeChecksum.h"
#include <cstdint>

namespace facebook::react {

double NativeChecksum::crc32(jsi::Runtime& /*rt*/, std::string input) {
  uint32_t crc = 0xFFFFFFFFu;
  for (unsigned char byte : input) {
    crc ^= byte;
    for (int bit = 0; bit < 8; ++bit) {
      // Standard reflected CRC-32 polynomial.
      crc = (crc >> 1) ^ (0xEDB88320u & (0u - (crc & 1u)));
    }
  }
  return static_cast<double>(crc ^ 0xFFFFFFFFu);
}

} // namespace facebook::react
```

The registration code differs per platform (a provider function in `OnLoad.cpp` with CMake on Android, an `RCTModuleProvider` class listed in `codegenConfig.ios.modules` on iOS). The point to take into an interview: **one spec, one implementation, two thin registration shims.**

## Pitfalls and interview traps

> [!TRAP]
> "TurboModules made every native call synchronous." No. They made synchronous calls **possible** and removed serialisation. A method is synchronous only if its spec returns a plain value. Methods that return `Promise<T>` are still asynchronous and run on a native queue. A good answer explains that the spec's return type is the switch.

> [!TRAP]
> "Lazy loading means modules load in the background." It means they are created **on first access**, synchronously, on the thread that asked. If the first access happens during startup (a top-level import that calls `getEnforcing`), the module is created during startup anyway.

> [!TRAP]
> "Codegen generates the native implementation." It generates the **interfaces and glue**. You still write the Swift, Objective-C, Kotlin or C++ implementation. Codegen's value is that the compiler now checks your implementation against the JavaScript contract.

> [!WARNING]
> Editing generated files under `build/generated` is lost on the next build. If generated code looks wrong, the spec is wrong, or the library ships stale pre-generated code (`includesGeneratedCode`) built against another React Native version.

> [!TRAP]
> `TurboModuleRegistry.getEnforcing` throwing "could not be found" is rarely a JavaScript problem. Usual causes: the native project was not rebuilt after adding the module (Metro reload does not compile native code), the module name in the spec string does not match the native name, the class is missing from `codegenConfig.ios.modules` or the Android package does not return it, or the app is running in Expo Go, which cannot contain your native code.

> [!WARNING]
> Synchronous methods hold the JS thread. Never do disk I/O, network, Keychain prompts or heavy crypto in a method that returns a plain value. Keep synchronous methods to work measured in microseconds.

> [!TRAP]
> Touching JSI values off the JS thread crashes. In a C++ module, work started on a background thread must hop back with the `CallInvoker` before creating `jsi::Value`s, calling `jsi::Function`s or resolving promises.

> [!SENIOR]
> The interop layer hides risk. A legacy module "works" on the New Architecture, but it has no types, no synchronous path and depends on code React Native is actively deleting. In a migration plan I track every module still on the interop layer as debt with an owner, and I prioritise the ones in startup and hot paths, where typed specs and removing serialisation pay back first.

## Interview questions

### Q1. What is a TurboModule, and how does it differ from a legacy native module?

A TurboModule is a native module exposed to JavaScript through JSI as a C++ host object. JavaScript holds a direct reference to it and calls its methods as host functions. A legacy native module was reached through the bridge: calls were turned into messages, batched, converted to JSON-shaped data, sent asynchronously and dispatched by reflection.

That leads to four differences. First, transport: TurboModule calls convert arguments directly between JSI values and platform types, with no JSON step. Second, synchrony: a TurboModule method can return a value synchronously, because the call is just a C++ function call on the JS thread. Third, loading: TurboModules are created lazily on first access, while the bridge registered every module and created many of them at startup. Fourth, typing: TurboModules are defined by a typed spec that Codegen turns into native interfaces, so mismatches fail the native build instead of crashing at runtime. Since 0.82 this is the only architecture, and old modules run through an interop layer.

### Q2. Walk me through what happens when JavaScript calls `NativeSecureStore.getItem('session')`.

At bundle evaluation the spec file called `TurboModuleRegistry.getEnforcing('NativeSecureStore')`. That went through a JSI binding to the native TurboModule manager, which found the registered class, instantiated it because this was the first access, wrapped it in the Codegen-generated C++ host object, cached it and returned it to JavaScript.

Now `getItem` is a property access on that host object, which returns a host function. Calling it runs the generated C++ glue on the JS thread. Because the spec returns a `Promise`, the glue creates a JavaScript promise, converts the `jsi::String` argument to an `NSString` or a Java `String`, and dispatches the call with resolve and reject to the module's native queue or thread. It returns the pending promise immediately, so JavaScript continues. When native finishes, it calls resolve; React Native schedules the resolution on the JS thread through the `CallInvoker`, and the `await` continues in a later microtask.

If the spec had returned `string | null` instead, all of that would happen synchronously on the JS thread and the call would return the string directly.

### Q3. How does the spec decide whether a method is synchronous or asynchronous?

By its return type. A plain return type (a primitive, an object type, nullable versions of those) makes the method synchronous: it runs on the JS thread and returns the value. `Promise<T>` makes it asynchronous: the glue returns a promise and native runs the work on its own queue. `void` is fire and forget, dispatched asynchronously on the native side.

So the API designer decides, per method, how much they are willing to block the JS thread. My rule is: synchronous only for work that is cached in memory or computed in microseconds; everything that touches disk, network, the Keychain or the system goes through a promise.

### Q4. What exactly does "lazy loading" of TurboModules mean, and how can you accidentally defeat it?

It means the native module instance is created the first time JavaScript asks for it through `TurboModuleRegistry`, not at app startup. The legacy bridge registered every module and created many of them during initialisation, so startup cost scaled with the number of modules installed, used or not.

You defeat it by asking early. If a file imported by your root component imports the spec at the top level, evaluating that file calls `getEnforcing`, and the module is created during startup. On iOS, setting `unstableRequiresMainQueueSetup` forces creation on the main thread before JavaScript runs, and 0.89's provider table runs `init` once for every class in `codegenConfig.ios.modules`, used or not. Fixes are inline requires in Metro, keeping native access behind functions that are only called when needed, and code splitting heavy features so their imports load later.

### Q5. What is Codegen, and what does it generate?

Codegen is a build-time tool shipped with React Native that reads typed spec files, in TypeScript or Flow, and writes native code. For a module spec it generates the C++ JSI glue that converts arguments and return values, an Objective-C++ protocol and JSI class on iOS, and an abstract Java class plus JNI glue on Android. For a component spec it also generates props, event emitter, shadow node and component descriptor code.

It finds specs through `codegenConfig` in `package.json` and by naming convention: `Native` prefix for modules, `NativeComponent` suffix for components. It runs automatically during the Android Gradle build and during iOS dependency installation and build, and you can run it manually with the Codegen CLI to see the generated interfaces before writing native code. It does not generate your implementation; it generates the contract your implementation must satisfy.

### Q6. Why does Codegen matter for reliability, not just convenience?

Because cross-boundary type errors were a classic source of crashes in React Native apps. With the bridge, JavaScript could send `null` where native expected a string, or an object missing a field, and nobody checked until native code dereferenced it in production.

With Codegen, the spec is the single source of truth. The generated protocol or abstract class has the exact signatures, so if the Kotlin implementation takes an `Int` where the spec says `string`, the build fails. Object literal types become typed structs on iOS and in C++ (on Android they arrive as a `ReadableMap`, so there you still check the fields). Nullability is explicit. Library authors have reported fixing long-standing null pointer crashes simply by moving to typed specs. It moves a class of bugs from production crash reports to compile errors.

### Q7. Should a library ship its Codegen output? What are the trade-offs?

By default, no: the app runs Codegen at build time for every autolinked library, using the app's React Native version. That keeps the generated code in sync with the runtime it runs against.

Setting `includesGeneratedCode: true` ships the generated files with the library. Benefits: the implementation always matches the generated interfaces, the app does not depend on running Codegen for that library, and the native part can be shipped prebuilt. The cost is coupling to the React Native version used to generate it. When React Native changes generated code or headers, libraries with shipped output must republish. 0.89 is a concrete example: libraries that ship pre-generated Android JNI code had to regenerate it with 0.89's Codegen before apps could build. For most libraries, letting the app generate is the safer default.

### Q8. Which threads do TurboModule methods run on?

Synchronous methods run on the JS thread, because they are called directly by Hermes through JSI and must return before JavaScript continues.

Asynchronous methods (promises and `void`) run off the JS thread. On iOS each module has a method queue: by default a single serial queue shared by all TurboModules, so one slow method delays the others. A module can return its own queue, for example to use the main queue when it must touch UIKit. On Android they run on the native modules thread. C++ modules are called on the JS thread and must hand work to their own threads explicitly.

Results always come back to the JS thread: promise resolution and event emission are scheduled there through the `CallInvoker`, because JSI values are only valid on the runtime's thread.

### Q9. What is the TurboModule interop layer, and what does it not give you?

It is the compatibility layer that lets legacy native modules, written with `RCT_EXPORT_METHOD` or `@ReactMethod` and no spec, run on the New Architecture. React Native wraps each legacy module in a generic TurboModule, discovers its methods through the exported metadata, and converts arguments with generic, untyped converters. `NativeModules.X` keeps working, so JavaScript call sites do not change.

What it does not give you: type safety, synchronous methods in any clean form, typed events, or the conversion savings of typed specs. It also relies on legacy infrastructure that React Native is removing release by release, so modules that use bridge-only APIs internally (for example reaching into `RCTBridge`) are the ones that break on upgrades such as 0.89. It is a bridge to get migrated, not an end state.

### Q10. When would you write a TurboModule in C++ instead of Swift and Kotlin?

When the logic is platform-independent and the main cost is maintaining two implementations: a shared C++ library you already depend on (SQLite extensions, crypto, compression, a pricing engine), CPU-heavy computation that does not need platform APIs, or code that needs raw JSI, such as returning host objects with their own methods or holding JavaScript functions.

I would not use C++ for modules that are mostly platform APIs: Keychain, permissions, camera, push. You would end up calling into Objective-C and Java from C++ anyway. C++ also raises the bar for the team: memory management, JNI and CMake on Android, and crash debugging in native stacks. So it is a deliberate choice for shared, performance-sensitive cores, not a default.

### Q11. What is wrong with this spec?

```typescript
import type { TurboModule } from 'react-native';
import { TurboModuleRegistry } from 'react-native';
import type { User } from '../models/User'; // a class with methods

export interface Spec extends TurboModule {
  getUser(id: string): Promise<User>;
  readFile(path: string): string;
  configure(options: Object): void;
}

export default TurboModuleRegistry.get<Spec>('UserModule');
```

Several things. `User` is a class from the app's model layer; Codegen only understands plain data types it can see, so the type should be an object literal type declared in the spec. `readFile` returns `string` synchronously, so file I/O would block the JS thread; it should return `Promise<string>`. `configure(options: Object)` is untyped; an object literal type would be checked in TypeScript and give iOS a typed struct. The module name `UserModule` hints at a second problem: Codegen finds module specs by **file name**, which must start with `Native`. The string itself only has to match the name native registers, but using the same `Native...` name for both avoids mistakes. Finally, `get` returns `Spec | null`, so every call site must handle null; if the module is required, `getEnforcing` fails fast at load time with a clear error.

### Q12. How do native modules send events to JavaScript in the New Architecture?

Declare a readonly property typed as `CodegenTypes.EventEmitter<Payload>` in the spec. Codegen generates an emit method on the native base class (for example `emitOnKeyChanged`), and native code calls it with a payload that matches the type. In JavaScript you subscribe by calling the property with a listener; it returns an `EventSubscription`, and you call `remove()` in the effect cleanup.

Compared to the old `NativeEventEmitter` and `RCTEventEmitter` pattern, the event name and payload are typed, there is no string-keyed global event bus to collide on, and the module does not need `addListener` and `removeListeners` boilerplate. The usual React rules apply: subscribe in an effect, clean up on unmount, and do not emit at high frequency without throttling, because each event is a task on the JS thread.

### Q13. Your team says "after moving to the New Architecture our native calls are synchronous, so we can read settings from native on every render." How do you respond?

I would separate "possible" from "wise". A synchronous TurboModule call has no serialisation cost, but it still runs native code on the JS thread, and render functions run often. A settings read that hits `UserDefaults` or `SharedPreferences` is usually cached in memory and fast, but some reads are not: a Keychain query, a file, or a lock contended with another thread. Each one extends every render.

So I would ask for numbers first, then the right shape: read once at startup or on change, put it in state (a store or context), and subscribe to change events from native. If a synchronous getter is justified, it should be backed by an in-memory cache on the native side and documented as such in the spec. Rendering should be a pure function of state, not of native calls.

### Q14. How do you handle errors across the TurboModule boundary?

For asynchronous methods, native rejects the promise with a code, a message and optionally an underlying error. The code is the contract: JavaScript should branch on stable codes (`E_NOT_FOUND`, `E_USER_CANCELLED`), not on message text. I normalise rejections in a JavaScript facade into a typed error class so screens never see raw native errors.

For synchronous methods, a native exception propagates as a JavaScript exception at the call site. In a promise method, Android turns a Java or Kotlin exception thrown by the method call itself into a rejection (not one thrown later on your own thread), but on iOS an Objective-C exception on the module's queue still crashes the app, as does an exception in a `void` method on either platform, a C++ null dereference or a Swift trap. Codegen's typed specs prevent many of those by making nullability explicit, but native code must still validate input it cannot trust, such as paths or sizes. Crash reporting must capture both JavaScript errors and native crashes with symbols, which is covered in the observability topic.

### Q15. What does `TurboModuleRegistry.get` versus `getEnforcing` change in practice?

`getEnforcing` throws when the module is not registered, so a missing native module fails loudly the first time the spec file is evaluated. That is what you want for required modules: the error points at the module name instead of an `undefined is not a function` later.

`get` returns `null`, which you use for optional modules: a feature that only exists on one platform, a module that is absent in some build flavour, or code that must also run in an environment without it (Expo Go during early prototyping, unit tests, the web). Callers then check for null and degrade. Using `get` everywhere just to avoid crashes hides configuration mistakes.

### Q16. How would you plan migrating 40 legacy native modules in a large brownfield app?

First, inventory: for each module, record who owns it, which methods are called, call frequency, whether it is on the startup path, and whether it uses bridge-only APIs internally. The interop layer means nothing has to move on day one, so the plan is about risk and payoff, not a big bang.

Then prioritise. Modules on the startup path and hot paths first, because typed specs and lazy creation pay back there. Modules using deprecated `RCTBridge` or legacy Android APIs next, because upgrades will break them. Third-party modules: upgrade to versions with New Architecture specs or replace them; React Native Directory shows support status.

For each module: write the spec from the existing JavaScript call sites, keep the JavaScript facade API the same so screens do not change, implement against the generated interfaces, delete the old macros, and add tests at the facade level. I would add a lint rule that bans `NativeModules` imports outside the facades, track the remaining interop modules on a dashboard, and make "new modules must have a spec" a review rule from the first week.

### Q17. Does using C++ for a TurboModule make it faster than Swift or Kotlin?

Not automatically. The JSI transport is the same. A Swift or Objective-C module on iOS is already called through C++ glue, and the overhead of crossing into Objective-C is small. On Android, a Kotlin module adds a JNI crossing per call, which matters only for very chatty APIs called thousands of times per second.

C++ wins when the work itself is better in C++ (an existing optimised library), when you need to avoid JNI on a hot path, or when you need direct JSI features such as returning host objects so JavaScript can call into native without copying data out. For a method called a few times per screen, the language choice is about team skills and code sharing, not speed.

### Q18. What changed for binary data in TurboModules with React Native 0.88?

Java TurboModules gained `ArrayBuffer` as a spec type, mapped to a Java `ArrayBuffer` class, which completed the set after C++ and Objective-C modules got it in 0.87. Before that, binary data such as image bytes or encrypted payloads was usually passed as Base64 strings or number arrays, which cost a copy, an encoding step and about a third more memory.

For synchronous methods the Java side can **borrow** the JavaScript buffer without copying. The bytes are only valid until the method returns; after that, accessing them throws. If the module needs the data later, it must copy it during the call. That is a classic lifetime rule from systems programming, and it is a good thing to mention in an interview because it shows you know that zero-copy APIs move responsibility to the native side.

### Q19. How do you test code that depends on a TurboModule?

At three levels. In Jest, the native module does not exist, so I mock the facade module (or the spec module) with `jest.mock` and test screens and hooks against the mock. Testing the facade itself is about error normalisation and argument validation with the spec mocked.

The native implementation gets native unit tests: XCTest for the Swift class, JUnit or Robolectric for the Kotlin class, calling the same methods the generated interface declares. And end-to-end tests on a real build (Detox or Maestro) catch registration problems, threading issues and permission prompts that neither of the other levels can. Mocking strategy for native modules is covered in the testing topics.

### Q20. A senior engineer proposes skipping Codegen and writing the JSI glue by hand "for flexibility". Is that reasonable?

Codegen is optional; you can write host objects by hand, and some high-performance libraries do, or use a generator with a different design such as Nitro Modules. So the proposal is not wrong in principle.

The question is what the team gains and loses. Hand-written JSI gives full control over object lifetimes, return types and threading, which matters for libraries like a database or a camera frame processor. You lose generated type checking against TypeScript, you own every conversion and every thread hop, and each React Native upgrade can change C++ APIs you depend on. For app-level modules owned by product teams, Codegen's contract and boring generated code is the better trade. For a small number of performance-critical, well-staffed libraries, hand-written JSI or a specialised generator can be justified, with tests and an owner.

## Problem solving

### Problem 1: Design the spec for a biometric authentication module

Product wants to know whether biometrics are available, prompt the user to authenticate before showing card details, and react when the user enrols or removes a fingerprint while the app runs. Write the TypeScript spec and explain each decision.

#### Solution

```typescript
// specs/NativeBiometrics.ts
import type { TurboModule, CodegenTypes } from 'react-native';
import { TurboModuleRegistry } from 'react-native';

export type BiometryStatus = {
  available: boolean;
  // 'faceId' | 'touchId' | 'fingerprint' | 'face' | 'iris' | 'none', kept as a string
  // so new native types do not need a spec change.
  kind: string;
  enrolled: boolean;
};

export type AuthResult = {
  success: boolean;
  // Stable code when success is false: 'E_USER_CANCEL', 'E_LOCKOUT', 'E_NOT_ENROLLED'.
  errorCode: string | null;
};

export interface Spec extends TurboModule {
  // Cheap and cached on the native side, but still async: the first call can query the OS.
  getStatus(): Promise<BiometryStatus>;

  // Shows a system prompt and waits for the user: must be async.
  authenticate(reason: string): Promise<AuthResult>;

  // Enrolment changed while the app was running (checked on foreground by native code).
  readonly onEnrollmentChanged: CodegenTypes.EventEmitter<BiometryStatus>;
}

export default TurboModuleRegistry.getEnforcing<Spec>('NativeBiometrics');
```

Decisions to explain:

- **Everything is a promise.** `authenticate` waits for a human; even `getStatus` may query the system the first time. Nothing here belongs on the JS thread synchronously.
- **Cancellation is a result, not an exception.** A user tapping Cancel is expected; returning `success: false` with `E_USER_CANCEL` keeps `try`/`catch` for real failures.
- **Object literal types**, so JavaScript gets precise types and the payload shape is documented in one place.
- **An event** for enrolment changes, so screens can react without polling.
- **A string for `kind`** rather than a union, so adding a new biometry type is a native-only change. In the JavaScript facade, narrow it to a TypeScript union with a fallback.

### Problem 2: "could not be found" after adding a module

A developer adds `NativeSecureStore`, writes the Swift and Kotlin code, reloads the app and gets: `TurboModuleRegistry.getEnforcing(...): 'NativeSecureStore' could not be found`. List the checks in order.

#### Solution

1. **Was the native app rebuilt?** A Metro reload only reloads JavaScript. New native code needs a native build (`npx react-native run-ios` or `run-android`, or a new development build with Expo). In Expo Go it can never work.
2. **Did Codegen see the spec?** Check `codegenConfig.jsSrcsDir` points at the folder, the file name starts with `Native`, and the generated `NativeSecureStoreSpec` appears under `build/generated`. Run the Codegen CLI to confirm.
3. **Do the names match?** The string passed to `getEnforcing` must equal the module name native registers: the key in `codegenConfig.ios.modules` on iOS, and `NAME` returned by `getName()` and by the `ReactPackage` on Android.
4. **Is it registered?** iOS: the class named in `codegenConfig.ios.modules` exists in the target. Android: the package that returns the module is added to the package list or autolinked, and its `ReactModuleInfoProvider` marks it as a TurboModule.
5. **Is it a library?** Check autolinking picked it up (`npx react-native config` lists it) and that iOS dependencies were installed after adding it.
6. **Does it fail on one platform only?** That isolates the registration step for that platform.

### Problem 3: Synchronous or asynchronous?

For each method, choose a synchronous or asynchronous signature and justify it: (a) `getAppVersion()`, (b) `sha256(text)` for 32-byte tokens, (c) `sha256File(path)` for videos up to 2 GB, (d) `getBatteryLevel()`, (e) `isFeatureFlagEnabled(name)` backed by a native SDK that caches flags in memory.

#### Solution

- **(a) Synchronous.** A constant read from the bundle, computed once. Better still, read it once and cache it in JavaScript.
- **(b) Synchronous is acceptable.** Hashing 32 bytes takes microseconds. A C++ module would avoid even the JNI crossing on Android. If the input size is unbounded, make it async.
- **(c) Asynchronous, with progress events and cancellation.** Reading 2 GB from disk takes seconds; doing it on the JS thread freezes the app. Return `Promise<string>`, emit progress through an event, and expose `cancel(jobId)`.
- **(d) Asynchronous.** The OS call is usually fast, but it is a system query with no guarantee; there is no product need to block for it. Combine with an event for changes instead of polling.
- **(e) Synchronous**, if and only if the native SDK guarantees an in-memory read. Document that guarantee in the spec. Flags are read during render, where a promise is awkward; a synchronous cached read is the pragmatic choice. If the SDK might fetch on a miss, expose an async `refresh()` and keep the sync getter cache-only.

## Recap

- A TurboModule is a native module exposed through JSI as a C++ host object: direct calls, no JSON, optional synchronous methods.
- Modules are created lazily on first `TurboModuleRegistry` access and cached; top-level imports and main-queue setup can make them eager again.
- The spec's return type decides behaviour: plain value means synchronous on the JS thread, `Promise<T>` means asynchronous on a native queue, `void` means fire and forget.
- Results and events come back to the JS thread through the `CallInvoker`; JSI values must never be touched from other threads.
- Codegen reads `Native*` spec files from `codegenConfig.jsSrcsDir` at build time and generates C++ glue, an Objective-C++ protocol and a Java abstract class; you write the implementation.
- Prefer object literal types over `Object`, explicit nullability, and promises for anything slow. Typed events use `CodegenTypes.EventEmitter<T>`.
- C++ TurboModules share one implementation across platforms; use them for shared, CPU-bound or JSI-heavy code, not for platform API wrappers.
- Libraries normally let the app run Codegen; shipping generated code ties them to one React Native version (0.89 forced regeneration of shipped Android JNI code).
- The interop layer runs legacy modules without types or sync calls; treat every module still on it as migration debt.
