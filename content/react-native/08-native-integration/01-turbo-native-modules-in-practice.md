---
title: Turbo Native Modules in Practice
summary: Writing a Turbo Native Module end to end in React Native 0.89, from the TypeScript spec and Codegen to a Swift core behind Objective-C++ glue and a Kotlin module, with the threading, promise, event and error rules interviewers probe.
level: advanced
tags: [react-native, turbo-modules, codegen, swift, kotlin, objective-c, native-modules, new-architecture]
checked: 2026-12-23
---

## Overview

A **Turbo Native Module** is a native class (Swift or Objective-C on iOS, Kotlin or Java on Android, or C++ on both) whose methods JavaScript can call through JSI. You describe the module once in a typed TypeScript **spec**, **Codegen** turns that spec into native interfaces and C++ glue, and you implement the interfaces. At runtime the module is created lazily the first time JavaScript asks for it, and calls go through a C++ host object instead of the old asynchronous JSON bridge.

Since React Native 0.82 the New Architecture is the only architecture, so "a native module" now means a Turbo Native Module (or an Expo or Nitro module, covered in the Expo Modules API and Nitro topic). Legacy modules written with `RCT_EXPORT_METHOD` or `@ReactMethod` without a spec still load through the interop layer, but they are untyped and on their way out.

Interviewers for senior roles rarely ask you to recite the spec syntax. They ask you to design a module: which methods are synchronous, which return promises, which thread runs your code, how you push events to JavaScript, how errors cross the boundary, how you write the iOS side in Swift when the generated code is Objective-C++, and how you keep the module from freezing the UI. This topic answers those with a complete, realistic module. The JSI and Codegen machinery underneath is covered in the TurboModules and Codegen topic and the JSI and Hermes topic; here we stay practical.

> [!NOTE]
> **Coming from Flutter or iOS:** a Turbo Native Module is the React Native equivalent of a Flutter plugin built with **Pigeon**. The TypeScript spec plays the role of the Pigeon definition file, Codegen plays the role of the Pigeon generator, and the generated Swift/Kotlin interfaces are what you implement. The big difference is the transport: Pigeon still sends encoded messages over a `BinaryMessenger` and every call is asynchronous, while a Turbo Native Module call goes through JSI directly into C++, so a method can also be **synchronous**, closer to `dart:ffi` than to a `MethodChannel`.

## How it works under the hood

### The pieces and who writes them

```mermaid
flowchart LR
  A["TypeScript spec"] --> B["Codegen"]
  B --> C["C++ JSI glue"]
  B --> D["ObjC protocol and Base class"]
  B --> E["Java abstract Spec class"]
  D --> F["Your ObjC++ module"]
  F --> G["Your Swift core"]
  E --> H["Your Kotlin module"]
  I["JS: TurboModuleRegistry"] --> C
  C --> F
  C --> H
```

| Piece | Written by | Where |
| --- | --- | --- |
| Spec file `NativeDeviceHealth.ts` | You | `specs/` folder named in `codegenConfig.jsSrcsDir` |
| `codegenConfig` in `package.json` | You | App or library `package.json` |
| C++ `NativeDeviceHealthSpecJSI` (iOS) and JNI glue (Android) | Codegen | Build folders, regenerated when the spec changes |
| Objective-C protocol `NativeDeviceHealthSpec` and base class `NativeDeviceHealthSpecBase` | Codegen | iOS build, imported via `<DeviceHealthSpec/DeviceHealthSpec.h>` |
| Java abstract class `NativeDeviceHealthSpec` | Codegen | Android `build/generated/source/codegen` |
| iOS implementation (`.mm`, optionally plus Swift) | You | App target or library pod/package |
| Android implementation and `BaseReactPackage` | You | App module or library |

Codegen runs automatically: on Android as part of the Gradle build (you can run `./gradlew generateCodegenArtifactsFromSchema` once to get IDE completion), on iOS while native dependencies are installed (`pod install` or the Swift Package Manager setup). After you edit a spec, a CocoaPods app regenerates it in the next build. With Swift Package Manager, the default for new 0.89 apps, `npx react-native run-ios` and `build-ios` do that too, but a build started in Xcode does not notice the edit: run `npx react-native spm update` first. The generated code is specific to the React Native version, so the official guidance is **not** to commit it for app modules. Library authors declare a `peerDependencies` range on `react-native` instead.

### The spec is the contract

The spec is a TypeScript interface that extends `TurboModule`, exported through `TurboModuleRegistry`. Codegen only understands a subset of TypeScript, so the spec is deliberately boring: primitive types, typed object literals, arrays, `Promise<T>`, callbacks, unions of string literals in recent versions, and the helper types in `CodegenTypes` (`Int32`, `Float`, `Double`, `UnsafeObject`, `EventEmitter<T>`). The file name must start with `Native` so Codegen finds it.

How the TypeScript types arrive on each side:

| Spec type | iOS (Objective-C++ protocol) | Android (Kotlin override) | Notes |
| --- | --- | --- | --- |
| `string` | `NSString *` | `String` | |
| `boolean` | `BOOL` (arguments), `NSNumber *` (sync return) | `Boolean` | |
| `number` | `double` (arguments), `NSNumber *` (sync return) | `Double` | JavaScript numbers are doubles |
| `CodegenTypes.Int32` | `NSInteger` (arguments), `NSNumber *` (sync return) | `Double` | iOS and C++ get an integer; Android modules still receive a `Double` |
| `T \| null` / optional | nullable pointer or `std::optional` | nullable type | |
| Typed object `{a: string}` | generated C++ struct, `JS::NativeX::SpecFooParams` | `ReadableMap` | iOS gets typed accessors, Android does not |
| `Object` / `CodegenTypes.UnsafeObject` | `NSDictionary *` | `ReadableMap` | Untyped, avoid in new code |
| `Array<T>` | `NSArray *` (or typed C++ vector for some cases) | `ReadableArray` | |
| `Promise<T>` | extra `resolve:` and `reject:` block parameters | extra `promise: Promise` parameter | |
| `(value: T) => void` | `RCTResponseSenderBlock` | `Callback` | One shot: call it once |
| `CodegenTypes.EventEmitter<T>` | `emitOnX:` on the generated base class | `emitOnX(...)` on the generated spec | Since the typed event support landed, the preferred way to push data |

### Registration and lazy loading

The instance that JavaScript uses is not created at startup. The first time JavaScript evaluates `TurboModuleRegistry.getEnforcing<Spec>('NativeDeviceHealth')`, the TurboModule manager looks the name up, creates the native instance, wraps it in a C++ host object and caches it. `getEnforcing` throws if the module is missing (good for modules you always ship), while `get` returns `null` (good for modules that exist on only one platform or are optional).

There is one exception on iOS in 0.89. At the first module lookup, which happens during startup, the generated provider table calls `new` once on every class listed in `codegenConfig.ios.modules`, on the JS thread. JavaScript never uses that spare instance and `invalidate()` is never called on it, but its `init` runs. So keep `init` cheap and leave UIKit out of it.

How the name is resolved:

- **iOS:** `codegenConfig.ios.modules` maps the JavaScript name to the Objective-C class (`"NativeDeviceHealth": {"className": "RCTNativeDeviceHealth"}`; the older `modulesProvider` map still works). The class also returns the name from `+ (NSString *)moduleName`. The old `RCT_EXPORT_MODULE()` macro is no longer needed for New Architecture modules.
- **Android:** a `BaseReactPackage` returns the module from `getModule(name, reactContext)` and describes it in `getReactModuleInfoProvider()` with `isTurboModule = true`. Library packages are autolinked; an app-local package is added to `PackageList(this).packages` in `MainApplication`.

### Threading: the rule that decides your design

This is the part interviewers care most about, because it decides whether your module drops frames.

| Method shape in the spec | Where the native code runs | What blocks |
| --- | --- | --- |
| Returns a value (`string`, `number`, `boolean`, object) | **Synchronously on the JavaScript thread** | The JS thread, for the whole call |
| Returns `void` | Dispatched asynchronously to the module's method queue | Nothing in JS; the module queue |
| Returns `Promise<T>` | Dispatched asynchronously to the module's method queue | Nothing in JS; the module queue |

Which "module queue" is that?

- **iOS:** if your module implements `methodQueue` (for example returning `dispatch_get_main_queue()`), asynchronous methods run there. Otherwise, in the 0.89 source, the TurboModule manager hands every such module **one shared serial queue** (`com.meta.react.turbomodulemanager.queue`). Older releases created a queue per module, which is why old blog posts disagree.
- **Android:** asynchronous methods run on the **native modules thread** (a single background `MessageQueueThread` named `mqt_v_native`), shared by every module.

So "async" in a spec means "off the JS thread", not "on its own thread". If your promise method does 800 ms of hashing directly on the shared queue, every other module's async calls wait behind it. Senior answers say: keep the method body short, move heavy work to your own executor (a Swift `Task`, a `DispatchQueue` you own, a Kotlin coroutine on `Dispatchers.IO` or `Default`), and resolve the promise from there. Resolving from any thread is safe: React Native schedules the JavaScript continuation back onto the JS thread through its `CallInvoker`.

```mermaid
sequenceDiagram
  participant JS as JS thread
  participant Host as C++ host object
  participant Q as Module queue
  participant W as Your worker
  JS->>Host: sha256File path
  Host->>Host: convert args, create Promise
  Host-->>JS: return pending Promise
  Host->>Q: dispatch async method
  Q->>W: start work, return quickly
  W->>W: hash the file
  W->>Host: resolve hex string
  Host->>JS: schedule resolution via CallInvoker
  JS->>JS: await continues as a microtask
```

> [!NOTE]
> **Coming from Flutter or iOS:** a synchronous Turbo Native Module method is like calling a C function through `dart:ffi` from the UI isolate: fast, but the isolate is stuck until it returns. A promise method is like a `MethodChannel` call whose handler runs on the platform thread, except that in React Native the handler runs on a background queue, not on the main thread, unless you ask for the main queue.

### Main thread work

UIKit and most Android `View` APIs must run on the main thread. A synchronous method runs on the JS thread, and an asynchronous method runs on a background queue, so neither is the main thread by default. Options:

- Hop explicitly inside the method (`DispatchQueue.main.async`, `Handler(Looper.getMainLooper()).post`, `UiThreadUtil.runOnUiThread`).
- On iOS, return `dispatch_get_main_queue()` from `methodQueue` so all async methods of that module run on main. Do this only for modules that are mostly UI (presenting a share sheet), never for modules that do I/O.
- `+ (BOOL)requiresMainQueueSetup` returning `YES` makes React Native **initialise** the instance that JavaScript uses on the main thread. It costs a synchronous hop during first access, so return `NO` unless you need it. It does not make UIKit in `init` safe in 0.89, because the spare instance described above is still created on the JS thread.

### Events

Native code often needs to push data to JavaScript without being asked: a thermal state change, a download progress tick, a Bluetooth packet. Current React Native lets you declare a typed event in the spec:

```typescript
readonly onThermalStateChanged: CodegenTypes.EventEmitter<ThermalEvent>;
```

Codegen then generates an `emitOnThermalStateChanged` method. On iOS your module must inherit from the generated `NativeDeviceHealthSpecBase` (not `NSObject`) to get it; on Android it appears on the generated `NativeDeviceHealthSpec`. In JavaScript the property becomes a function that takes a listener and returns an `EventSubscription` with `remove()`.

The older pattern (an `RCTEventEmitter` subclass on iOS, `DeviceEventEmitter`/`RCTDeviceEventEmitter` on Android with `addListener`/`removeListeners` stubs) still works through interop, but it is untyped and string-keyed. In new code use the spec-level `EventEmitter`.

### Errors

Three kinds of failure, three rules:

1. **Expected failures in async work** (file not found, permission denied): reject the promise with a stable **code**, a human message and the underlying error. JavaScript gets an `Error` with a `code` property, so callers can branch on `e.code === 'E_NOT_FOUND'` instead of parsing messages.
2. **Expected failures in sync methods:** return a value that encodes the failure (`null`, a result object), or make the method async. Do not design an API where native exceptions are expected to cross JSI. In 0.89 an exception thrown in a synchronous method becomes a JavaScript error at the call site, but an Objective-C exception in a `void` or promise method on iOS still takes the app down.
3. **Programmer errors** (wrong argument types): TypeScript catches most of them at build time, which is the real benefit of a typed spec. At run time Android's C++ glue checks each argument and throws a JavaScript error, while iOS does not check: a `string` parameter can then hold an `NSNumber`, and a `number` parameter a random value. So validate values that come from untyped data.

Every promise must be settled exactly once. Not settling leaks the JavaScript closure that is waiting; settling twice is a bug: the first call wins, and the second logs an error on iOS and is silently ignored on Android.

### Lifecycle and cleanup

A module lives as long as the React instance. When the instance is torn down (a reload in development, `ReactHost` destroy in a brownfield app, a fatal error), React Native calls `invalidate()` on modules that implement it (`RCTInvalidating` on iOS, `override fun invalidate()` on Android). That is where you remove observers, cancel coroutine scopes and close files. Forgetting it causes duplicate observers after every full reload (Fast Refresh alone keeps the instance): native work runs twice. A typed `EventEmitter` still delivers only the current instance's event to JavaScript, but on Android the old `DeviceEventEmitter` style also delivers each event twice, a classic "events fire twice in debug" bug.

On Android, modules that care about the activity use `reactApplicationContext.currentActivity` (nullable, it changes as activities come and go) and `LifecycleEventListener` for `onHostResume`, `onHostPause` and `onHostDestroy`. Never keep a strong reference to an `Activity` in a module.

### Swift: why there is still Objective-C++ in the way

The generated iOS code is Objective-C++ because React Native's core is C++, and Swift's C++ interoperability is not yet good enough for React Native's headers. The official pattern is an **adapter**: a thin `.mm` class that conforms to the generated protocol, owns a Swift object and forwards every call. All business logic lives in Swift.

- The Swift class must inherit from `NSObject` and expose its members to Objective-C (`@objcMembers` or `@objc`, and `public` when it lives in another module).
- The `.mm` file imports the Xcode-generated header `<ProductModuleName>-Swift.h` to see the Swift class. In an app target that header lists every Swift class of the app, also the template's `SceneDelegate`, so import the header of its superclass first. Without it the build stops with "cannot find interface declaration for 'RCTDefaultReactNativeFactoryDelegate'".
- In an **app** target you also need a bridging header if the Swift code must see any Objective-C headers. In a **library**, the pod's or package's module map plays that role, so no bridging header.
- A Swift `async throws` method marked `@objc` is automatically exposed to Objective-C as a method with a `completionHandler:` block, which maps cleanly onto `resolve` and `reject`.

Nitro Modules and the Expo Modules API exist partly because of this friction: both let you write the native side in Swift without Objective-C++ glue. That trade-off is in the next topics.

### C++ Turbo Native Modules, briefly

For logic shared by both platforms (a parser, a pricing engine, a crypto routine), you can implement the spec once in C++ by subclassing the generated `NativeXCxxSpec` and registering it on each platform. You lose easy access to platform APIs but gain one implementation and the fastest possible calls. Details are in the TurboModules and Codegen topic.

## Code examples

The running example is `NativeDeviceHealth`, a module a ride-hailing or video app might ship:

- `isLowPowerModeEnabled()`: a **synchronous** read of a thread-safe system flag.
- `sha256File(path)`: a **promise** that hashes a large file off every shared thread and supports cancellation on teardown.
- `onThermalStateChanged`: a typed **event** when the device heats up, so the app can lower video quality or GPS frequency.

### 1. The spec

```typescript
// specs/NativeDeviceHealth.ts
// The file name must start with "Native" for Codegen to pick it up.
import type {TurboModule, CodegenTypes} from 'react-native';
import {TurboModuleRegistry} from 'react-native';

export type ThermalEvent = {
  // 'nominal' | 'fair' | 'serious' | 'critical'. Kept as string in the spec
  // and narrowed in the JS wrapper, so older Codegen versions accept it.
  state: string;
};

export interface Spec extends TurboModule {
  // Synchronous: runs on the JS thread. Must be cheap and thread-safe.
  isLowPowerModeEnabled(): boolean;

  // Asynchronous: returns immediately, resolves later from native.
  sha256File(path: string): Promise<string>;

  // Typed event pushed from native to JS.
  readonly onThermalStateChanged: CodegenTypes.EventEmitter<ThermalEvent>;
}

// getEnforcing throws a clear error if the native side is missing,
// instead of failing later with "undefined is not a function".
export default TurboModuleRegistry.getEnforcing<Spec>('NativeDeviceHealth');
```

```json
{
  "name": "rides-app",
  "codegenConfig": {
    "name": "DeviceHealthSpec",
    "type": "modules",
    "jsSrcsDir": "specs",
    "android": {
      "javaPackageName": "com.rides.devicehealth"
    },
    "ios": {
      "modules": {
        "NativeDeviceHealth": {
          "className": "RCTNativeDeviceHealth"
        }
      }
    }
  }
}
```

### 2. A typed JavaScript wrapper

Never let screens import the raw spec. A wrapper narrows types, adds the platform fallbacks and gives you one place to mock in tests.

```tsx
// src/native/deviceHealth.ts
import {useEffect, useState} from 'react';
import NativeDeviceHealth from '../../specs/NativeDeviceHealth';

export type ThermalState = 'nominal' | 'fair' | 'serious' | 'critical';

const KNOWN: ReadonlySet<string> = new Set(['nominal', 'fair', 'serious', 'critical']);

function toThermalState(raw: string): ThermalState {
  // Defend against a newer native side sending a value this JS build does not know.
  return KNOWN.has(raw) ? (raw as ThermalState) : 'nominal';
}

export const deviceHealth = {
  isLowPowerModeEnabled: (): boolean => NativeDeviceHealth.isLowPowerModeEnabled(),

  async sha256File(path: string): Promise<string> {
    try {
      return await NativeDeviceHealth.sha256File(path);
    } catch (e) {
      // Rejections carry the native code, so branch on it, not on the message.
      const code = (e as {code?: string}).code;
      if (code === 'E_NOT_FOUND') {
        throw new Error(`File missing: ${path}`);
      }
      throw e;
    }
  },
};

export function useThermalState(): ThermalState {
  // The event only reports changes: this stays 'nominal' until the first one arrives.
  const [state, setState] = useState<ThermalState>('nominal');

  useEffect(() => {
    // The generated emitter returns an EventSubscription.
    const subscription = NativeDeviceHealth.onThermalStateChanged(event => {
      setState(toThermalState(event.state));
    });
    return () => subscription.remove(); // no leaked listeners on unmount
  }, []);

  return state;
}
```

### 3. iOS: the Swift core

```swift
// ios/DeviceHealth/DeviceHealth.swift
import CryptoKit
import Foundation

/// All business logic lives here. The Objective-C++ adapter only forwards calls.
/// Mutable state is guarded by `lock`, hence the unchecked Sendable conformance.
@objcMembers
public final class DeviceHealth: NSObject, @unchecked Sendable {
  /// Called with "nominal", "fair", "serious" or "critical". Set once by the adapter.
  public var onThermalChange: ((String) -> Void)?

  private var observer: NSObjectProtocol?
  private var inFlight: [UUID: Task<Result<String, Error>, Never>] = [:]
  private let lock = NSLock()

  public override init() {
    super.init()
    observer = NotificationCenter.default.addObserver(
      forName: ProcessInfo.thermalStateDidChangeNotification,
      object: nil,
      queue: nil  // deliver on the posting thread; we only read a value and forward it
    ) { [weak self] _ in
      self?.onThermalChange?(Self.describe(ProcessInfo.processInfo.thermalState))
    }
  }

  /// Thread-safe, cheap: fine for a synchronous JSI call on the JS thread.
  public func isLowPowerModeEnabled() -> Bool {
    ProcessInfo.processInfo.isLowPowerModeEnabled
  }

  /// Hashes in chunks so memory stays flat for multi-gigabyte files.
  /// Exposed to Objective-C as `sha256FileWithPath:completionHandler:`.
  public func sha256File(path: String) async throws -> String {
    let id = UUID()
    // Off every shared queue: a detached task at utility priority on the cooperative pool.
    let task = Task.detached(priority: .utility) {
      Result { try Self.hash(path: path) }
    }
    locked { inFlight[id] = task }  // keep a handle so invalidate() can cancel it
    defer { locked { inFlight[id] = nil } }
    return try await withTaskCancellationHandler {
      try await task.value.get()
    } onCancel: {
      task.cancel()
    }
  }

  public func invalidate() {
    if let observer { NotificationCenter.default.removeObserver(observer) }
    observer = nil
    locked {
      inFlight.values.forEach { $0.cancel() }  // hash() checks cancellation per chunk
      inFlight.removeAll()
    }
  }

  private func locked(_ body: () -> Void) {
    lock.lock()
    defer { lock.unlock() }
    body()
  }

  private static func hash(path: String) throws -> String {
    guard let handle = FileHandle(forReadingAtPath: path) else {
      throw NSError(domain: "DeviceHealth", code: 404,
                    userInfo: [NSLocalizedDescriptionKey: "No file at \(path)"])
    }
    defer { try? handle.close() }
    var hasher = SHA256()
    while true {
      try Task.checkCancellation()  // cooperative cancellation between chunks
      let chunk = try handle.read(upToCount: 1 << 20) ?? Data()
      if chunk.isEmpty { break }
      hasher.update(data: chunk)
    }
    return hasher.finalize().map { String(format: "%02x", $0) }.joined()
  }

  private static func describe(_ state: ProcessInfo.ThermalState) -> String {
    switch state {
    case .nominal: return "nominal"
    case .fair: return "fair"
    case .serious: return "serious"
    case .critical: return "critical"
    @unknown default: return "nominal"
    }
  }
}
```

### 4. iOS: the Objective-C++ adapter

```objectivec
// ios/DeviceHealth/RCTNativeDeviceHealth.h
#import <Foundation/Foundation.h>
#import <DeviceHealthSpec/DeviceHealthSpec.h>

NS_ASSUME_NONNULL_BEGIN

// Inherit from the generated Base class to get emitOnThermalStateChanged:.
@interface RCTNativeDeviceHealth : NativeDeviceHealthSpecBase <NativeDeviceHealthSpec>
@end

NS_ASSUME_NONNULL_END
```

```objectivec
// ios/DeviceHealth/RCTNativeDeviceHealth.mm  (must be .mm: it includes C++ headers)
#import "RCTNativeDeviceHealth.h"
#import <React_RCTAppDelegate/RCTDefaultReactNativeFactoryDelegate.h>  // superclass of the app's SceneDelegate, which the next header lists
#import "RidesApp-Swift.h"  // Xcode-generated header; the prefix is your product module name

@implementation RCTNativeDeviceHealth {
  DeviceHealth *_impl;
}

+ (NSString *)moduleName
{
  return @"NativeDeviceHealth";
}

// Init does not touch UIKit, so let React Native create us off the main thread.
+ (BOOL)requiresMainQueueSetup
{
  return NO;
}

- (instancetype)init
{
  if (self = [super init]) {
    _impl = [DeviceHealth new];
    __weak RCTNativeDeviceHealth *weakSelf = self;
    _impl.onThermalChange = ^(NSString *state) {
      [weakSelf emitOnThermalStateChanged:@{@"state" : state}];
    };
  }
  return self;
}

- (std::shared_ptr<facebook::react::TurboModule>)getTurboModule:
    (const facebook::react::ObjCTurboModule::InitParams &)params
{
  return std::make_shared<facebook::react::NativeDeviceHealthSpecJSI>(params);
}

// Synchronous: runs on the JS thread. Sync boolean returns are boxed as NSNumber.
- (NSNumber *)isLowPowerModeEnabled
{
  return @([_impl isLowPowerModeEnabled]);
}

// Asynchronous: runs on the module queue, returns immediately,
// and settles the promise from Swift's completion handler.
- (void)sha256File:(NSString *)path
           resolve:(RCTPromiseResolveBlock)resolve
            reject:(RCTPromiseRejectBlock)reject
{
  [_impl sha256FileWithPath:path
          completionHandler:^(NSString *_Nullable hex, NSError *_Nullable error) {
            if (error != nil) {
              NSString *code = error.code == 404 ? @"E_NOT_FOUND" : @"E_HASH_FAILED";
              reject(code, error.localizedDescription, error);
              return;
            }
            resolve(hex);
          }];
}

// Called when the React instance is torn down (reload, brownfield destroy).
- (void)invalidate
{
  [_impl invalidate];
}

@end
```

> [!TIP]
> In an app target, `RidesApp-Swift.h` is generated only if the Swift file is part of the target and the class is visible to Objective-C. If the import fails, check **Build Settings > Objective-C Generated Interface Header Name** and that the Swift class is `public` or `@objcMembers` inside the same module.

### 5. Android: the Kotlin module

```kotlin
// android/app/src/main/java/com/rides/devicehealth/NativeDeviceHealthModule.kt
package com.rides.devicehealth

import android.content.Context
import android.os.Build
import android.os.PowerManager
import com.facebook.react.bridge.Arguments
import com.facebook.react.bridge.Promise
import com.facebook.react.bridge.ReactApplicationContext
import java.io.File
import java.security.MessageDigest
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.launch

class NativeDeviceHealthModule(reactContext: ReactApplicationContext) :
  NativeDeviceHealthSpec(reactContext) {

  // Our own scope: heavy work never sits on the shared native modules thread.
  private val scope = CoroutineScope(SupervisorJob() + Dispatchers.IO)

  private val powerManager =
    reactContext.getSystemService(Context.POWER_SERVICE) as PowerManager

  // Lazy so the API 29 listener type is only touched on API 29+ devices.
  private val thermalListener by lazy {
    PowerManager.OnThermalStatusChangedListener { status ->
      val payload = Arguments.createMap().apply { putString("state", describe(status)) }
      emitOnThermalStateChanged(payload)  // generated by Codegen from the spec
    }
  }

  init {
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
      powerManager.addThermalStatusListener(reactContext.mainExecutor, thermalListener)
    }
  }

  override fun getName() = NAME

  // Synchronous on the JS thread: a cheap, thread-safe read.
  override fun isLowPowerModeEnabled(): Boolean = powerManager.isPowerSaveMode

  // Called on the native modules thread; launch and return straight away.
  override fun sha256File(path: String, promise: Promise) {
    scope.launch {
      val file = File(path)
      if (!file.exists()) {
        promise.reject("E_NOT_FOUND", "No file at $path")
        return@launch
      }
      try {
        val digest = MessageDigest.getInstance("SHA-256")
        file.inputStream().buffered().use { input ->
          val buffer = ByteArray(1 shl 20)
          while (true) {
            ensureActive()  // stop promptly if invalidate() cancelled the scope
            val read = input.read(buffer)
            if (read == -1) break
            digest.update(buffer, 0, read)
          }
        }
        promise.resolve(digest.digest().joinToString("") { "%02x".format(it) })
      } catch (e: CancellationException) {
        throw e  // teardown: do not report cancellation as a hashing failure
      } catch (e: Exception) {
        promise.reject("E_HASH_FAILED", e.message, e)
      }
    }
  }

  override fun invalidate() {
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
      powerManager.removeThermalStatusListener(thermalListener)
    }
    scope.cancel()  // cancels in-flight hashing on reload or host destroy
    super.invalidate()
  }

  private fun describe(status: Int): String = when (status) {
    PowerManager.THERMAL_STATUS_NONE, PowerManager.THERMAL_STATUS_LIGHT -> "nominal"
    PowerManager.THERMAL_STATUS_MODERATE -> "fair"
    PowerManager.THERMAL_STATUS_SEVERE -> "serious"
    else -> "critical"
  }

  companion object {
    const val NAME = "NativeDeviceHealth"
  }
}
```

> [!WARNING]
> A cancelled coroutine never reaches `resolve` or `reject`, so a promise started just before teardown stays pending. That is acceptable during teardown (the JS runtime is going away), but if you cancel individual jobs at other times, reject the promise in a `finally` or `invokeOnCompletion` with an `E_CANCELLED` code so JavaScript callers are not left waiting.

### 6. Android: the package and registration

```kotlin
// android/app/src/main/java/com/rides/devicehealth/DeviceHealthPackage.kt
package com.rides.devicehealth

import com.facebook.react.BaseReactPackage
import com.facebook.react.bridge.NativeModule
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.module.model.ReactModuleInfo
import com.facebook.react.module.model.ReactModuleInfoProvider

class DeviceHealthPackage : BaseReactPackage() {
  // Called lazily, the first time JS asks for this name.
  override fun getModule(name: String, reactContext: ReactApplicationContext): NativeModule? =
    if (name == NativeDeviceHealthModule.NAME) NativeDeviceHealthModule(reactContext) else null

  override fun getReactModuleInfoProvider() = ReactModuleInfoProvider {
    mapOf(
      NativeDeviceHealthModule.NAME to ReactModuleInfo(
        name = NativeDeviceHealthModule.NAME,
        className = NativeDeviceHealthModule.NAME,
        canOverrideExistingModule = false,
        needsEagerInit = false,  // keep it lazy
        isCxxModule = false,
        isTurboModule = true,
      ),
    )
  }
}
```

```kotlin
// android/app/src/main/java/com/rides/MainApplication.kt  (React Native 0.89 template shape)
package com.rides

import android.app.Application
import com.facebook.react.PackageList
import com.facebook.react.ReactApplication
import com.facebook.react.ReactHost
import com.facebook.react.ReactNativeApplicationEntryPoint.loadReactNative
import com.facebook.react.defaults.DefaultReactHost.getDefaultReactHost
import com.rides.devicehealth.DeviceHealthPackage

class MainApplication : Application(), ReactApplication {

  override val reactHost: ReactHost by lazy {
    getDefaultReactHost(
      context = applicationContext,
      packageList = PackageList(this).packages.apply {
        // App-local packages are not autolinked, so add them by hand.
        add(DeviceHealthPackage())
      },
    )
  }

  override fun onCreate() {
    super.onCreate()
    loadReactNative(this)  // generated entry point: loads native libs and feature flags
  }
}
```

### 7. What the old module looked like (and why you migrate)

```diff
- // Legacy: untyped, string-keyed, every call async over the bridge
- @interface RCT_EXTERN_MODULE(DeviceHealth, NSObject)
- RCT_EXTERN_METHOD(sha256File:(NSString *)path
-                   resolver:(RCTPromiseResolveBlock)resolve
-                   rejecter:(RCTPromiseRejectBlock)reject)
- @end
- // JS: NativeModules.DeviceHealth.sha256File(path)  // typed as any
+ // New: typed spec checked at build time, lazy, sync methods possible
+ // JS: NativeDeviceHealth.sha256File(path)           // Promise<string>
```

### 8. Mocking the module in Jest

```typescript
// jest.setup.ts
jest.mock('./specs/NativeDeviceHealth', () => ({
  __esModule: true,
  default: {
    isLowPowerModeEnabled: jest.fn(() => false),
    sha256File: jest.fn(async () => 'deadbeef'),
    // Return a fake subscription so hooks can call remove() in cleanup.
    onThermalStateChanged: jest.fn(() => ({remove: jest.fn()})),
  },
}));
```

Testing strategy for native modules is covered in the test strategy topic; the point here is that a wrapper plus a mocked spec keeps every screen testable without native code.

## Pitfalls and interview traps

> [!TRAP]
> "Synchronous methods are faster, so make everything synchronous." A synchronous method runs on the JS thread and blocks rendering, gesture callbacks and every timer until it returns. It is only appropriate for reads that take microseconds and are thread-safe (a cached flag, an MMKV read). Anything that touches disk, network, the keychain or a lock that the main thread might hold belongs in a promise method.

> [!TRAP]
> Calling UIKit from a synchronous method. The method runs on the JS thread, not the main thread. `UIDevice.current.batteryLevel`, reading a view's frame or presenting a controller from there is a main-thread violation that can crash. The Main Thread Checker flags the view and the controller, but stays silent for `UIDevice` and `UIScreen`. Hop to main and make the method async.

> [!TRAP]
> Assuming each module has its own background thread. In 0.89, modules without a custom `methodQueue` share one serial queue on iOS, and all Android modules share the single native modules thread. A slow promise method in one module delays the async calls of every other module. Do the heavy part on your own executor.

> [!TRAP]
> Never settling a promise on one branch. A `guard` that returns early without calling `reject`, or a `catch` that only logs, leaves the JavaScript `await` hanging forever. Every exit path settles exactly once.

> [!TRAP]
> Kotlin `String?.toString()` on a missing value returns the string `"null"`, not `null`. Returning `prefs.getString(key, null).toString()` from a module that promises `string | null` makes JavaScript see a real string `"null"`. Return the nullable value itself.

> [!WARNING]
> Not implementing `invalidate()`. Observers registered in `init` survive a reload, so after a few full reloads in development (or a host restart in a brownfield app) every notification runs two or three native handlers and old modules keep doing work. With the old `DeviceEventEmitter` style on Android, JavaScript also gets every event two or three times.

> [!TRAP]
> "I added the module but JavaScript says it is null." The usual causes, in order: Codegen did not run (`pod install` or `npx react-native spm update` not rerun after adding or editing the spec, Gradle not synced), the name differs between the spec, `moduleName`/`NAME`, `codegenConfig.ios.modules` and `getModule`, the iOS file is `.m` instead of `.mm`, or an app-local Android package was not added to `PackageList`.

> [!TRAP]
> Treating `number` as an integer. JavaScript numbers are doubles; Codegen gives you `double`/`Double`. Large IDs (over 2^53) lose precision. Pass IDs as strings, and convert to `Int` explicitly on Android, where even a `CodegenTypes.Int32` argument arrives as a `Double`.

> [!WARNING]
> Sending big payloads as base64 strings or giant arrays. Every argument is converted from JavaScript values to native objects on the way in and back on the way out. For images, audio or files, pass a file path or URI and let native code read the data; for genuinely shared memory, look at `ArrayBuffer` support in Nitro or a C++ module.

> [!TRAP]
> Using `getEnforcing` for a module that only exists on one platform. It throws at import time on the other platform, which crashes on startup if the import is at module scope. Use `TurboModuleRegistry.get` and handle `null`, or split the import into `.ios.ts`/`.android.ts` files.

## Interview questions

### Q1. Walk me through creating a Turbo Native Module from scratch.

I start with the contract: a TypeScript file named `NativeSomething.ts` that declares an interface extending `TurboModule` and exports `TurboModuleRegistry.getEnforcing<Spec>('NativeSomething')`. Then I add `codegenConfig` to `package.json` with a library name, `type: "modules"`, the specs folder, the Android Java package and, for iOS, an `ios.modules` entry mapping the JavaScript name to my Objective-C class.

Codegen runs when iOS native dependencies are installed and during the Gradle build, and produces three things: a C++ JSI host object that converts arguments, an Objective-C protocol plus a base class for iOS, and an abstract Java class for Android. On iOS I write an Objective-C++ class that conforms to the protocol, returns the generated `SpecJSI` from `getTurboModule:`, and forwards calls to a Swift class where the logic lives. On Android I write a Kotlin class extending the generated spec and a `BaseReactPackage` that returns it lazily; app-local packages get added to `PackageList` in `MainApplication`, library packages are autolinked.

Finally I wrap the raw module in a small JavaScript facade so screens never import the spec, which gives me one place for platform fallbacks, error mapping and Jest mocks.

### Q2. Which thread does a Turbo Native Module method run on?

It depends on the method's return type in the spec. A method that returns a value is synchronous and runs on the JavaScript thread, blocking it for the duration. A method that returns `void` or a `Promise` is dispatched asynchronously: on iOS to the module's `methodQueue` if it defines one, otherwise to a serial queue the TurboModule manager shares between modules; on Android to the single native modules background thread.

None of these is the main thread, so UI work must hop explicitly. And because the async queue is shared, heavy work should move to an executor the module owns. Promises can be resolved from any thread; React Native schedules the continuation back on the JS thread.

### Q3. When would you make a method synchronous?

Only when three things are true: the call is genuinely fast (microseconds, not milliseconds), it is thread-safe to run on the JS thread, and the synchronous result materially simplifies callers. Reading a cached configuration value, an MMKV key, or `isLowPowerModeEnabled` qualifies. Reading a file, querying the keychain, decoding an image or anything that takes a lock the main thread might hold does not.

The benefit is real: no promise, no microtask hop, values available during render. The cost is that every millisecond is a millisecond the JS thread cannot run React, so one careless synchronous method can cost frames across the whole app. I also think about worst-case latency, not average: a keychain read is usually fast and occasionally takes 100 ms on a cold device.

### Q4. How do you write the iOS side in Swift?

The generated interfaces are Objective-C++ because React Native's core is C++, and Swift cannot consume those headers directly yet. So I use the adapter pattern from the official guide: an Objective-C++ class conforms to the generated protocol and owns a Swift object. The Swift class inherits from `NSObject`, is `@objcMembers` (and `public` if in another module), and contains all logic. The `.mm` file imports the generated `ProductName-Swift.h` header and forwards each call.

A nice detail is Swift concurrency: an `@objc` method declared `async throws -> String` is exposed to Objective-C with a `completionHandler:` block, so the adapter maps that block to `resolve` and `reject` and the Swift side stays idiomatic. If a team wants no Objective-C++ at all, that is a reason to look at the Expo Modules API or Nitro, which bind Swift directly.

### Q5. How does a native module send events to JavaScript today?

Declare a property in the spec typed `CodegenTypes.EventEmitter<Payload>`. Codegen generates an `emitOnX` method: on iOS it lives on a generated base class, so the module must inherit from `NativeXSpecBase` instead of `NSObject`; on Android it is on the generated spec class. JavaScript calls `NativeX.onX(listener)` and gets an `EventSubscription` to `remove()` in an effect cleanup.

Before typed emitters, modules subclassed `RCTEventEmitter` on iOS and emitted through `RCTDeviceEventEmitter` on Android, with string event names and untyped payloads, plus `addListener`/`removeListeners` methods for bookkeeping. Those still work through the interop layer, but the typed emitter is safer, documents the payload in the spec and removes the boilerplate.

### Q6. How should errors cross the native boundary?

For async methods, reject with a stable error code, a message and the original error: JavaScript receives an `Error` whose `code` property lets callers branch without string matching. I document the codes in the wrapper and map unknown ones to a generic failure.

For sync methods, I avoid exceptions as API: I return `null` or a small result object, or I make the method async. In a sync method a native exception becomes a JavaScript error at the call site, but in an async or `void` method on iOS an Objective-C exception still terminates the app. Argument type errors are mostly caught at build time by the typed spec; at run time Android also checks arguments and throws a JavaScript error, while iOS passes them on unchecked, so I still validate untrusted input.

### Q7. What does this code get wrong?

```kotlin
override fun loadProfile(id: String, promise: Promise) {
  val json = URL("https://api.example.com/profile/$id").readText()
  promise.resolve(json)
}
```

Several things. It performs blocking network I/O directly on the native modules thread, which every module shares, so for the duration of the request all other async module calls queue behind it. It has no error handling: `readText()` throws on a network error and the exception escapes. React Native catches it, because it is thrown inside the method call itself, and rejects the promise, but with no code of ours to branch on. The same exception thrown later, on a thread or coroutine we started, would crash the app or leave the promise pending. It also does networking in native code without the app's auth, retry and logging layers, which usually live in JavaScript.

Fix: launch on a coroutine scope with `Dispatchers.IO`, wrap in `try/catch` that rejects with a code, cancel the scope in `invalidate()`, and question whether this belongs in native code at all.

### Q8. What is wrong here, and what will the user notice?

```objectivec
- (NSNumber *)currentBrightness
{
  return @([UIScreen mainScreen].brightness);
}
```

This is a synchronous method, so it runs on the JavaScript thread, and `UIScreen` is a UIKit API that must be used on the main thread. It can return stale values or crash, and nothing warns you: the Main Thread Checker reports `UIView` or `UIApplication` calls, but not this one. The tempting fix, `dispatch_sync` to main, is worse: if the main thread is waiting on the JS thread at that moment (for example during a synchronous layout or a sync native call in the other direction), you deadlock.

The correct fix is to make it a promise method that hops to main with `dispatch_async` and resolves, or to cache the value on the main thread when it changes (observe `UIScreen.brightnessDidChangeNotification`) and return the cached value synchronously.

### Q9. How do you make a native module safe across reloads and host restarts?

Implement `invalidate()`. It is called when the React instance is torn down: a development reload, a brownfield host destroying and recreating React Native, or an error recovery. In it I remove notification observers and listeners, cancel coroutine scopes and Swift tasks, close file handles and release native resources. Without it, old module instances keep running and new ones register duplicates, so native work is done twice, and with the old `DeviceEventEmitter` style on Android events fire twice too.

I also avoid process-wide singletons that hold module state, or if I need a singleton (a Bluetooth manager), the module subscribes and unsubscribes to it rather than owning it, so the module's lifetime matches the React instance's.

### Q10. Explain `methodQueue` and `requiresMainQueueSetup` on iOS.

`methodQueue` is an optional method on the module that returns the dispatch queue its asynchronous methods should run on. Return `dispatch_get_main_queue()` for UI-centric modules, return your own serial queue to get isolation from other modules, or leave it out and get the shared queue. Synchronous methods ignore it; they always run on the JS thread.

`requiresMainQueueSetup` controls where the module is **initialised**. If it returns `YES`, React Native creates the instance that JavaScript uses on the main thread. That was meant for an `init` that touches UIKit, but in 0.89 the generated provider table also creates a spare instance on the JS thread, so UIKit in `init` is not safe either way. It also costs a synchronous hop the first time the module is accessed, so most modules should return `NO` and defer UIKit work to a method that hops to main.

### Q11. How do you test a native module?

In layers. The JavaScript wrapper and every screen that uses it are tested in Jest with the spec module mocked (`jest.mock` returning `jest.fn()`s and a fake subscription for emitters). The Swift core is a plain class, so it gets XCTest or Swift Testing tests with no React Native involved; the Kotlin module's logic is extracted into a plain class with JUnit tests and coroutine test dispatchers. Then a small number of end-to-end tests (Detox or Maestro) exercise the real module on devices in CI to catch registration and threading mistakes that unit tests cannot see.

The design consequence: keep the adapter layer thin. If the Objective-C++ file or the Kotlin module contains logic, it becomes the part that is hardest to test.

### Q12. How would you migrate a large app's legacy native modules to Turbo Native Modules?

First I inventory: which modules are ours, which come from libraries, which are still on the old `NativeModules` path. Since 0.82 the New Architecture is mandatory and legacy modules load through the interop layer, so nothing is on fire, but interop is slower, untyped and being reduced release by release.

Then I migrate our own modules one at a time, highest traffic first: write the spec from the existing JavaScript usage, keep the native logic, change the shell (conform to the generated protocol, extend the generated spec), and switch callers to a typed wrapper. I add a lint rule that bans new `NativeModules.` imports. For third-party libraries I upgrade, replace or fork, preferring maintained alternatives. Throughout, I keep end-to-end tests on the modules' critical flows, because the most common migration bugs are registration and threading changes, not logic.

### Q13. A product team asks for a native module that returns the user's contacts synchronously "so the screen renders instantly". How do you respond?

I explain the cost first: contacts access can take hundreds of milliseconds and may trigger a permission prompt, so a synchronous method would freeze the JS thread and, with a permission prompt, could deadlock. Then I offer what they actually want, which is instant rendering: a promise-based method plus a cache. On first launch we show a skeleton and fetch asynchronously; afterwards we keep a cached, compact list (names and IDs) in fast storage, render from the cache immediately and refresh in the background.

If they need sync access to something tiny and hot (for example "has permission been granted"), that can be a sync method reading a cached flag. The senior move is separating the latency requirement from the API shape.

### Q14. How do you pass a large binary payload, like a 20 MB image, between native and JavaScript?

I avoid passing it at all. Every argument and return value is converted between JavaScript values and native objects, so a 20 MB base64 string costs encoding, copying and garbage collection on the JS thread, plus 33 percent size inflation. The idiomatic answer is to pass a file URI: native writes the image to the cache directory and returns the path, and the `Image` component or another native module reads it directly.

When JavaScript genuinely needs the bytes (on-device ML preprocessing, a custom codec), I would use a C++ Turbo Native Module or a Nitro module that can expose an `ArrayBuffer` over native memory without copying, and I would profile both sides.

### Q15. How does a Turbo Native Module compare with a Flutter plugin built on Pigeon?

Both start from a typed contract and generate native interfaces, so the developer experience is similar: you write a definition file, run a generator and implement a Swift protocol and a Kotlin interface. The transport differs. Pigeon generates code that encodes messages with the standard message codec over a `BinaryMessenger`, and every call is asynchronous and hops between the platform thread and the Dart isolate. A Turbo Native Module call goes from JavaScript into C++ via JSI, can be synchronous, and converts values directly without a serialised message.

Threading defaults also differ: Flutter platform channel handlers run on the platform main thread unless you use a background task queue, while React Native async methods run on a background module queue by default. For heavy synchronous native calls, the Flutter equivalent of JSI is `dart:ffi` with `ffigen` or `jnigen`.

### Q16. What does this print, and why?

```tsx
import NativeDeviceHealth from './specs/NativeDeviceHealth';

console.log('A');
NativeDeviceHealth.sha256File('/tmp/big.bin').then(() => console.log('B'));
const low = NativeDeviceHealth.isLowPowerModeEnabled();
console.log('C', typeof low);
Promise.resolve().then(() => console.log('D'));
```

It prints `A`, then `C boolean`, then `D`, then `B` later. `sha256File` returns a pending promise immediately; the hashing happens off the JS thread. `isLowPowerModeEnabled` is synchronous, so its value is available on the next line. `D` is a microtask queued in the current macrotask, so it runs as soon as the current script finishes. `B` can only run after native code finishes hashing and React Native schedules the resolution back onto the JS thread, which is necessarily after the current task and its microtasks.

### Q17. Your team owns 40 native modules across three product squads. What standards would you set?

Ownership and contracts first: each module lives in its own package with a spec, a typed wrapper, a CODEOWNERS entry and a changelog, and specs are reviewed like public APIs because changing them is a breaking change across iOS, Android and JavaScript at once. Threading rules in the review checklist: no blocking work in sync methods, heavy work off the shared queues, no UIKit off main, `invalidate()` implemented. Error conventions: a shared list of error codes and a helper that rejects consistently.

Tooling: a module template (or `create-react-native-library`) so new modules start correct, a lint rule against `NativeModules`, Jest mocks generated alongside each spec, and an example app per module in CI. And a decision rule for when to reach for Turbo Native Modules versus Expo Modules or Nitro, so squads do not each pick differently.

### Q18. When would you write the module in C++ instead of Swift and Kotlin?

When the logic is platform-independent and either performance-critical or must be identical on both platforms: a binary protocol parser, a pricing or fare-estimation engine shared with a backend team, a crypto routine, an existing C++ library. A C++ Turbo Native Module implements the generated C++ spec once and is registered on each platform, so there is one implementation, one set of tests and no Objective-C++ or JNI glue in the call path.

I would not choose C++ for modules that mainly call platform APIs (permissions, Bluetooth, notifications), because C++ would have to call back into Swift and Kotlin anyway, and for most teams C++ raises the hiring and review bar. It is a deliberate choice for a small, stable core, not a default.

## Problem solving

### Problem 1: Design a module for an upload manager

The app uploads trip photos. Requirements: start an upload from JavaScript, survive the JS thread being busy, report progress, allow cancellation, and keep working when the user leaves the screen. Design the spec and describe the native responsibilities.

#### Solution

```typescript
// specs/NativeUploader.ts
import type {TurboModule, CodegenTypes} from 'react-native';
import {TurboModuleRegistry} from 'react-native';

export type UploadProgress = {
  uploadId: string;
  bytesSent: CodegenTypes.Double;
  totalBytes: CodegenTypes.Double;
};

export type UploadFinished = {
  uploadId: string;
  // 'success' | 'failed' | 'cancelled'
  status: string;
  errorCode?: string;
};

export interface Spec extends TurboModule {
  // Returns an ID at once; the upload continues natively.
  startUpload(fileUri: string, url: string, headers: CodegenTypes.UnsafeObject): Promise<string>;
  cancelUpload(uploadId: string): void;
  // Lets JS rebuild its UI after a reload or a cold start.
  listActiveUploads(): Promise<ReadonlyArray<string>>;

  readonly onUploadProgress: CodegenTypes.EventEmitter<UploadProgress>;
  readonly onUploadFinished: CodegenTypes.EventEmitter<UploadFinished>;
}

export default TurboModuleRegistry.getEnforcing<Spec>('NativeUploader');
```

Native responsibilities:

- **iOS:** a background `URLSession` configuration so uploads continue when the app is suspended, with `handleEventsForBackgroundURLSession` forwarded from the `AppDelegate`. Progress comes from the session delegate; throttle `onUploadProgress` to a few events per second so JavaScript is not flooded.
- **Android:** a `WorkManager` worker (expedited when allowed) so the upload survives process death, with progress published via `setProgress` and observed by the module.
- **Both:** the module is a thin facade over a native uploader singleton that owns the queue, because uploads must outlive the React instance. The module subscribes in `init` and unsubscribes in `invalidate()`. Pass files by URI, never as bytes.
- **JavaScript:** a store keyed by `uploadId`, rebuilt from `listActiveUploads()` on start, updated by the two events.

The senior points: progress events are throttled, the source of truth is native, and the JavaScript state can be reconstructed because JS may restart while uploads continue.

### Problem 2: Fix the module

This Swift-backed module freezes the app for a second on some devices and sometimes never resolves. Find the bugs.

```objectivec
- (void)decryptNote:(NSString *)noteId
            resolve:(RCTPromiseResolveBlock)resolve
             reject:(RCTPromiseRejectBlock)reject
{
  dispatch_sync(dispatch_get_main_queue(), ^{
    NSData *blob = [self->_store blobFor:noteId];   // reads from disk
    if (blob == nil) {
      return;                                      // note not found
    }
    resolve([self->_crypto decrypt:blob]);         // CPU heavy
  });
}
```

#### Solution

Bugs:

1. `dispatch_sync` to the main queue from the module queue blocks the module queue and, worse, runs disk I/O and CPU-heavy decryption **on the main thread**, which is the one second freeze. If the main thread is ever waiting on this queue, it deadlocks.
2. The `nil` branch returns without settling the promise, so JavaScript waits forever.
3. Decryption errors are not handled at all.

Fixed version, keeping work off main and settling on every path:

```objectivec
- (void)decryptNote:(NSString *)noteId
            resolve:(RCTPromiseResolveBlock)resolve
             reject:(RCTPromiseRejectBlock)reject
{
  // Work on a queue this module owns, not main and not the shared module queue.
  dispatch_async(_workQueue, ^{
    NSData *blob = [self->_store blobFor:noteId];
    if (blob == nil) {
      reject(@"E_NOT_FOUND", [NSString stringWithFormat:@"No note %@", noteId], nil);
      return;
    }
    NSError *error = nil;
    NSString *plain = [self->_crypto decrypt:blob error:&error];
    if (plain == nil) {
      reject(@"E_DECRYPT", error.localizedDescription ?: @"Decryption failed", error);
      return;
    }
    resolve(plain);
  });
}
```

`_workQueue` is created once in `init` with `dispatch_queue_create("com.rides.notes.work", DISPATCH_QUEUE_SERIAL)`. Better still, move the body into Swift as an `async throws` function and let the adapter map the completion handler, as in the main example.

### Problem 3: Choose sync or async for each method

A team proposes this spec for a feature-flag module. Decide for each method whether it should be sync or async, and why.

```typescript
export interface Spec extends TurboModule {
  getFlag(name: string): boolean;
  refreshFlags(): Promise<void>;
  getAllFlags(): Object;
  setOverride(name: string, value: boolean): void;
  getUserSegment(): string;
}
```

#### Solution

- `getFlag`: **sync is right**, provided native keeps flags in an in-memory map loaded at startup. Screens read flags during render, and a promise there would force loading states everywhere. Make sure the map is guarded for concurrent access, because the JS thread reads while a background refresh writes.
- `refreshFlags`: **async is right**; it does network I/O. It should run on the module's own executor and settle once.
- `getAllFlags`: should be **async** if the map is large, and should have a **typed** return instead of `Object` (a `ReadonlyArray<{name: string; value: boolean}>`), so callers are type-checked. A debug screen is its only consumer, so latency does not matter.
- `setOverride`: `void` is fine (dispatched async, fire and forget) for a debug override. If callers need to know it is persisted before reading, make it `Promise<void>`.
- `getUserSegment`: **sync** if it reads the cached value; it must not trigger a network call. Document that it can be stale until `refreshFlags` resolves.

The general rule stated in the answer: synchronous for cached, thread-safe reads used during render; asynchronous for anything with I/O, locks or unbounded latency; typed objects instead of `Object` everywhere.

## Recap

- A Turbo Native Module is a typed TypeScript spec plus a native implementation; Codegen generates the C++ JSI glue, an Objective-C protocol and base class, and a Java abstract class.
- Register on iOS with `codegenConfig.ios.modules` and `+moduleName`; on Android with a `BaseReactPackage` (autolinked for libraries, added to `PackageList` for app code). Modules load lazily on first access.
- Methods that return values are synchronous on the JS thread. `void` and `Promise` methods run on a module queue: a shared serial queue on iOS unless `methodQueue` is set, the single native modules thread on Android. None of these is the main thread.
- Move heavy work to an executor you own and resolve from there; every promise settles exactly once with a stable error code on rejection.
- Swift needs a thin Objective-C++ adapter; `@objc async throws` methods map neatly to `resolve`/`reject` via completion handlers.
- Push data with `CodegenTypes.EventEmitter<T>` in the spec; iOS modules inherit from the generated `SpecBase` class; JS listeners return subscriptions to remove.
- Implement `invalidate()` to remove observers and cancel work, or reloads and host restarts duplicate everything.
- Pass files by URI rather than bytes, IDs as strings, and use typed objects over `Object`.
- Flutter mapping: spec plus Codegen is Pigeon, but the transport is JSI, so sync calls are possible like `dart:ffi`.
