---
title: Expo Modules API & Nitro Modules
summary: "The two main alternatives to raw Turbo Native Modules in 2026: Expo's Swift and Kotlin DSL (and its macro-based 2.0 beta) with config plugins for native setup, and Margelo's Nitro Hybrid Objects with statically generated JSI bindings, plus a framework for choosing between all three."
level: advanced
tags: [react-native, expo-modules, nitro, config-plugins, swift, kotlin, jsi, native-modules]
checked: 2026-12-23
---

## Overview

There are three mainstream ways to write native code for a React Native app today:

| Approach | Owner | You write | Binding layer |
| --- | --- | --- | --- |
| **Turbo Native Modules** and Fabric components | Meta, in React Native core | TypeScript spec, Objective-C++ glue (plus Swift), Kotlin | Codegen-generated C++ over JSI |
| **Expo Modules API** | Expo | Swift and Kotlin using a declarative DSL (or, in the 2.0 beta, annotations and macros) | `expo-modules-core` runtime over JSI |
| **Nitro Modules** | Margelo | TypeScript spec, then pure Swift, Kotlin or C++ | `nitrogen`-generated, statically typed C++ over JSI |

All three run on the New Architecture and JSI, all three can be used in a plain Community CLI app as well as in an Expo app, and none of them works in Expo Go (custom native code needs a development build). They differ in ergonomics, performance characteristics, maturity and who you depend on.

Interviewers ask about this because "which way do we write native code?" is a real architectural decision with long-term cost. A senior candidate should be able to write a small module in each, explain what happens at runtime, and recommend one for a given team. The Turbo Native Modules in practice and Fabric Native Components topics cover the core approach; this topic covers the other two, plus **config plugins**, which are how Expo apps make native project changes (Info.plist keys, manifest entries, Gradle settings) without editing generated native folders. The broader Expo workflow (prebuild, Continuous Native Generation) is in the Expo vs bare, CNG and config plugins topic.

> [!NOTE]
> **Coming from Flutter or iOS:** an Expo module package is close to a Flutter **plugin package**: a JavaScript (Dart) API plus iOS and Android implementations, discovered by autolinking (the `plugin:` section of `pubspec.yaml` maps to `expo-module.config.json`). Flutter has no direct equivalent of **config plugins**; plugin READMEs tell you to edit `Info.plist` or `AndroidManifest.xml` by hand. **Nitro** is closest to `dart:ffi` with `ffigen`/`jnigen`: generated, synchronous, typed bindings straight into native code, with explicit opt-in to asynchrony.

## How it works under the hood

### Expo Modules API: a DSL that describes the module

An Expo module is a Swift class that subclasses `Module` and a Kotlin class that extends `Module`, each with a `definition()` function returning a `ModuleDefinition`. Inside it you declare components of the module:

| DSL component | Meaning in JavaScript | Threading |
| --- | --- | --- |
| `Name("ImageTools")` | The name passed to `requireNativeModule` | |
| `Constant("maxBatchSize") { 50 }` | A read-only value, computed once on first access and cached | |
| `Function("canDecodeHeic") { ... }` | A synchronous function | Runs on the JS thread and blocks it |
| `AsyncFunction("readMetadata") { ... }` | A function returning a `Promise` | Off the JS thread by default, on one serial queue shared by all Expo modules, so slow work belongs in an `async` or `Coroutine` body that moves off it; `.runOnQueue(.main)` / `.runOnQueue(Queues.MAIN)` to move it |
| `Property("ready") { ... }` | A getter (and optional setter) on the module object | |
| `Events("onBatchProgress")` plus `sendEvent(...)` | Events the module can emit; JS subscribes with `addListener` or hooks | |
| `OnStartObserving` / `OnStopObserving` | Called when the first listener subscribes and the last unsubscribes | With several events, Android calls them once per event and iOS once per module; pass an event name to observe one event |
| `OnCreate` / `OnDestroy` | Module lifecycle | |
| `View(MyView.self) { Prop(...) ; Events(...) }` | A native view component | Props and view functions on the main thread |
| `Class(...)` | A **shared object**: a native object with a JavaScript handle whose lifetime follows garbage collection | |

At runtime `expo-modules-core` installs a JavaScript object per module through JSI. When JavaScript calls a function, the core converts each argument to the declared Swift or Kotlin type (primitives, arrays, dictionaries, `URL`, `Data`, colours, dates, plus your own **Records** and **Enumerable** enums), calls your closure, and converts the return value back. Conversion is driven by the types the closure declares, so a wrong argument type becomes a JavaScript exception with a clear message rather than a crash.

Autolinking finds packages that contain an `expo-module.config.json` and generates a provider listing their module classes on each platform, so there is nothing to register by hand. Expo views render through a generic Fabric component that Expo Modules Core registers, so you do not write Codegen specs for them.

**Errors.** Throw a Swift error or a Kotlin exception; the promise rejects (or the sync call throws) with a JavaScript `Error`. Subclass Expo's exception types (`Exception` or `GenericException<T>` in Swift with an overridden `reason`, `CodedException` in Kotlin) to give errors stable codes and messages.

**Coroutines and Swift concurrency.** In Swift an `AsyncFunction` closure can be `async throws`. In Kotlin, the infix form `AsyncFunction("x") Coroutine { ... }` runs a suspend block; suspend blocks cannot take a `Promise` argument, you just return.

### Expo Modules API 2.0 (beta in SDK 59)

The 2.0 API replaces the DSL with annotated declarations: in Swift, macros (`@ExpoModule`, `@JS`, `@Event`, `@Record`); in Kotlin, annotations with the same names. A Swift `async` function or a Kotlin `suspend` function becomes a promise in JavaScript, records no longer need `@Field` on every property, and the Swift macros check at **compile time** that argument and return types can be converted, so a type mistake is a build error instead of a runtime error. Threading changes too: a 2.0 async function starts on the JS thread, so long work must be moved off it explicitly (`.concurrent` in Swift, `withContext(Dispatchers.IO)` in Kotlin). Because the macro knows signatures at build time, the generated code converts arguments directly, and Expo reported synchronous calls several times faster than the 1.0 API in its early benchmarks.

Status matters in an interview: 2.0 is **beta** and available from SDK 59 (itself in beta in December 2026), the API may still change, and 1.0 and 2.0 declarations can coexist in one module, so migration can be incremental. For production work today, write 1.0 and know where 2.0 is heading.

### Config plugins: native configuration as code

In an Expo app using Continuous Native Generation, the `ios/` and `android/` folders are generated by `npx expo prebuild` from `app.json`/`app.config.ts` and installed packages. Hand edits to those folders are lost on the next clean prebuild. A **config plugin** is a function `(config, props) => config` that registers **mods**: typed modifications applied during prebuild.

| Mod helper | Modifies |
| --- | --- |
| `withInfoPlist` | iOS `Info.plist` (usage descriptions, URL schemes, background modes) |
| `withEntitlementsPlist` | iOS entitlements (associated domains, app groups, push) |
| `withAndroidManifest` | `AndroidManifest.xml` (permissions, meta-data, intent filters, services) |
| `withAppBuildGradle`, `withProjectBuildGradle`, `withGradleProperties` | Gradle files |
| `withPodfile`, `withXcodeProject` | CocoaPods and the Xcode project |
| `withDangerousMod` | Arbitrary file access, last resort |

Plugins must be **idempotent** (running prebuild twice must not add a permission twice) and should prefer the typed helpers over string replacement. A native library ships a plugin as `app.plugin.js` at its package root so users can add it to `plugins` in `app.json` with options.

### Nitro: Hybrid Objects with statically compiled bindings

Nitro's unit is a **Hybrid Object**: a native object (Swift, Kotlin or C++) that JavaScript can hold, call and pass around like any object. A Nitro Module is a library containing one or more Hybrid Objects. You declare each one in a `*.nitro.ts` file as an interface extending `HybridObject<{ ios: 'swift'; android: 'kotlin' }>`, and run **nitrogen**, which generates:

- a C++ base class with all JSI conversions, generated ahead of time with C++ templates, so there is no runtime type lookup or parsing;
- a Swift protocol (`HybridRouteMathSpec`) bridged to C++ through Swift's C++ interoperability, with **no Objective-C** in the call path;
- a Kotlin abstract class bridged through `fbjni`;
- autolinking glue registered from `nitro.json`.

You then implement the protocol or class. If a method is missing or a type is wrong (a TypeScript `number` must be a Swift `Double`), the app **does not compile**. Nitrogen's output is committed to the library's repository and shipped in its npm package, so app developers never run nitrogen; this is the opposite of the Codegen guidance for app-level modules.

```mermaid
flowchart LR
  A["RouteMath.nitro.ts"] --> B["nitrogen"]
  B --> C["C++ HybridRouteMathSpec"]
  B --> D["Swift protocol"]
  B --> E["Kotlin abstract class"]
  D --> F["HybridRouteMath.swift"]
  E --> G["HybridRouteMath.kt"]
  H["JS: createHybridObject"] --> C
  C --> F
  C --> G
```

Under the hood Hybrid Objects use `jsi::NativeState` rather than `jsi::HostObject`, which gives them real JavaScript prototypes (so methods are looked up once per class, not per call) and lets them report their native memory size to the garbage collector through a `memorySize` override, so large native objects are collected promptly.

**Threading in Nitro:** every method is **synchronous on the JS thread by default**. To make one asynchronous, declare it as returning `Promise<T>` and return `Promise.async { ... }` from native: the closure runs on a background thread, supports Swift `async/await` and Kotlin coroutines, and the JS thread is free meanwhile. Code before `Promise.async` still runs synchronously, which is useful for argument validation.

**Types:** primitives, strings, `bigint`, structs (declare them as `interface`, not `type`, so nitrogen can name them), enums and string unions, optionals, variants, tuples, arrays, records, `Date`, `ArrayBuffer` (zero-copy), other Hybrid Objects, `Promise<T>` and callbacks. Callbacks are reference counted and can be called many times, so Nitro has no special event type: an event is a callback you store and call.

**Views:** a Hybrid View declares props and methods in a spec, nitrogen generates a C++ shadow node and Swift/Kotlin interfaces, and you return a `UIView` or Android `View` from a `view` property. In JavaScript you get a renderable component with `getHostComponent`, and function props must be wrapped with Nitro's `callback()` helper.

**Versions:** the stable line is Nitro 0.x (0.37 in December 2026), which needs React Native 0.75 or later (0.78 or later for views). Nitro **V1** is in alpha: it changes the spec syntax to declared classes with decorators (`@Apple({...}) export declare class Math extends HybridObject`), requires React Native 0.88 or later, and moves iOS installation to Swift Package Manager. Learn the 0.x syntax; know that V1 exists.

### Performance: what the numbers mean

Nitro's documentation publishes a micro-benchmark of 100,000 calls to a trivial method:

| Method | Expo Modules | Turbo Modules | Nitro Modules |
| --- | --- | --- | --- |
| `addNumbers` | 434.85 ms | 115.86 ms | 7.27 ms |
| `addStrings` | 429.53 ms | 179.02 ms | 29.94 ms |

These measure **per-call overhead**, and the authors themselves describe them as extreme cases. Divide by 100,000: even the slowest is about 4 microseconds per call. That matters for APIs called thousands of times per second or per frame (a key-value store read in render, a crypto primitive in a loop, frame processors), and does not matter at all for a method called once per user tap that then does 50 ms of I/O. Expo's 2.0 API is aimed squarely at closing this gap for synchronous calls.

> [!SENIOR]
> "Nitro is 15 times faster, so use Nitro" is a junior answer. The senior answer asks where the time actually goes. For most modules the cost is the work inside the method (disk, network, decoding) or the JS thread being blocked by a synchronous call, and the choice of binding layer changes neither. Pick the binding layer for maintainability and team skills, and pick Nitro when call frequency is genuinely high or when zero-copy `ArrayBuffer` and long-lived native objects are central to the design.

## Code examples

### 1. An Expo module in Swift (API 1.0)

The module reads image metadata and resizes a batch of images with progress events.

```swift
// modules/image-tools/ios/ImageToolsModule.swift
import ExpoModulesCore
import ImageIO
import UniformTypeIdentifiers

// A Record maps a JS object to a typed Swift struct, with defaults for missing fields.
struct ResizeOptions: Record {
  @Field var maxPixelSize: Double = 1024
  @Field var quality: Double = 0.8
  @Field var format: ImageFormat = .jpeg
}

// Enumerable enums are validated: "gif" from JS is rejected with a clear error.
enum ImageFormat: String, Enumerable {
  case jpeg
  case png
}

// A typed exception gives JS a stable error code and message.
final class ImageUnreadableException: GenericException<String> {
  override var reason: String { "Cannot read image at '\(param)'" }
}

public final class ImageToolsModule: Module {
  public func definition() -> ModuleDefinition {
    Name("ImageTools")

    Constant("maxBatchSize") { 50 }

    Events("onBatchProgress")

    // Synchronous on the JS thread: a cheap, thread-safe capability check.
    Function("canDecodeHeic") { () -> Bool in
      let types = CGImageSourceCopyTypeIdentifiers() as? [String] ?? []
      return types.contains(UTType.heic.identifier)
    }

    // Asynchronous: Swift concurrency is supported directly.
    AsyncFunction("readMetadata") { (uri: URL) async throws -> [String: Any] in
      guard let source = CGImageSourceCreateWithURL(uri as CFURL, nil),
            let props = CGImageSourceCopyPropertiesAtIndex(source, 0, nil) as? [String: Any]
      else {
        throw ImageUnreadableException(uri.absoluteString)
      }
      return [
        "width": props[kCGImagePropertyPixelWidth as String] as? Int ?? 0,
        "height": props[kCGImagePropertyPixelHeight as String] as? Int ?? 0,
        "orientation": props[kCGImagePropertyOrientation as String] as? Int ?? 1,
      ]
    }

    AsyncFunction("resizeBatch") { (uris: [URL], options: ResizeOptions) async throws -> [String] in
      var outputs: [String] = []
      for (index, uri) in uris.enumerated() {
        try Task.checkCancellation()
        outputs.append(try Self.resize(uri, options: options).absoluteString)
        // Progress events are cheap here: one per image, not per pixel row.
        self.sendEvent("onBatchProgress", ["completed": index + 1, "total": uris.count])
      }
      return outputs
    }
  }

  private static func resize(_ uri: URL, options: ResizeOptions) throws -> URL {
    guard let source = CGImageSourceCreateWithURL(uri as CFURL, nil) else {
      throw ImageUnreadableException(uri.absoluteString)
    }
    let thumbnailOptions: [CFString: Any] = [
      kCGImageSourceCreateThumbnailFromImageAlways: true,
      kCGImageSourceCreateThumbnailWithTransform: true,  // respect EXIF orientation
      kCGImageSourceThumbnailMaxPixelSize: options.maxPixelSize,
    ]
    guard let image = CGImageSourceCreateThumbnailAtIndex(source, 0, thumbnailOptions as CFDictionary)
    else {
      throw ImageUnreadableException(uri.absoluteString)
    }
    let type = options.format == .png ? UTType.png : UTType.jpeg
    let output = FileManager.default.temporaryDirectory
      .appendingPathComponent(UUID().uuidString)
      .appendingPathExtension(type.preferredFilenameExtension ?? "img")
    guard let destination = CGImageDestinationCreateWithURL(
      output as CFURL, type.identifier as CFString, 1, nil)
    else {
      throw ImageUnreadableException(output.absoluteString)
    }
    CGImageDestinationAddImage(
      destination, image,
      [kCGImageDestinationLossyCompressionQuality: options.quality] as CFDictionary)
    guard CGImageDestinationFinalize(destination) else {
      throw ImageUnreadableException(output.absoluteString)
    }
    return output
  }
}
```

### 2. The same module in Kotlin

```kotlin
// modules/image-tools/android/src/main/java/expo/modules/imagetools/ImageToolsModule.kt
package expo.modules.imagetools

import android.graphics.BitmapFactory
import android.net.Uri
import android.os.Build
import androidx.exifinterface.media.ExifInterface
import expo.modules.kotlin.exception.CodedException
import expo.modules.kotlin.functions.Coroutine
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import expo.modules.kotlin.records.Field
import expo.modules.kotlin.records.Record
import expo.modules.kotlin.types.Enumerable
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext

class ResizeOptions : Record {
  @Field val maxPixelSize: Double = 1024.0
  @Field val quality: Double = 0.8
  @Field val format: ImageFormat = ImageFormat.JPEG
}

enum class ImageFormat(val value: String) : Enumerable {
  JPEG("jpeg"),
  PNG("png"),
}

class ImageUnreadableException(uri: String) : CodedException("Cannot read image at '$uri'")

class ImageToolsModule : Module() {
  private val context
    get() = requireNotNull(appContext.reactContext) { "React context is gone" }

  override fun definition() = ModuleDefinition {
    Name("ImageTools")

    Constant("maxBatchSize") { 50 }

    Events("onBatchProgress")

    // HEIF decoding is supported by the platform from Android 9.
    Function("canDecodeHeic") { Build.VERSION.SDK_INT >= Build.VERSION_CODES.P }

    // Suspend block: return the value, no Promise parameter.
    AsyncFunction("readMetadata") Coroutine { uri: Uri ->
      withContext(Dispatchers.IO) {
        // Read the size from the image header: PNGs and edited files often have no EXIF size.
        val bounds = BitmapFactory.Options().apply { inJustDecodeBounds = true }
        open(uri).use { BitmapFactory.decodeStream(it, null, bounds) }
        if (bounds.outWidth <= 0) throw ImageUnreadableException(uri.toString())
        val orientation = open(uri).use {
          ExifInterface(it).getAttributeInt(
            ExifInterface.TAG_ORIENTATION, ExifInterface.ORIENTATION_NORMAL,
          )
        }.coerceAtLeast(ExifInterface.ORIENTATION_NORMAL)  // a missing tag is reported as 0
        mapOf("width" to bounds.outWidth, "height" to bounds.outHeight, "orientation" to orientation)
      }
    }

    AsyncFunction("resizeBatch") Coroutine { uris: List<Uri>, options: ResizeOptions ->
      withContext(Dispatchers.Default) {
        uris.mapIndexed { index, uri ->
          val output = ImageResizer.resize(context, uri, options)  // plain, unit-tested class
          sendEvent("onBatchProgress", mapOf("completed" to index + 1, "total" to uris.size))
          output.toString()
        }
      }
    }
  }

  private fun open(uri: Uri) =
    context.contentResolver.openInputStream(uri) ?: throw ImageUnreadableException(uri.toString())
}
```

```json
{
  "platforms": ["apple", "android"],
  "apple": {
    "modules": ["ImageToolsModule"]
  },
  "android": {
    "modules": ["expo.modules.imagetools.ImageToolsModule"]
  }
}
```

That file is `expo-module.config.json` at the module's root. `npx create-expo-module@latest --local` scaffolds the whole structure inside an app's `modules/` folder, and the same structure works in a Community CLI app after `npx install-expo-modules@latest`.

### 3. The TypeScript side of the Expo module

```tsx
// modules/image-tools/src/ImageTools.ts
import {NativeModule, requireNativeModule} from 'expo';

export type ImageMetadata = {width: number; height: number; orientation: number};
export type ResizeOptions = {maxPixelSize?: number; quality?: number; format?: 'jpeg' | 'png'};

type ImageToolsEvents = {
  onBatchProgress: (event: {completed: number; total: number}) => void;
};

// Types are declared by hand in 1.0: keep them next to the native code and review them together.
declare class ImageToolsModule extends NativeModule<ImageToolsEvents> {
  readonly maxBatchSize: number;
  canDecodeHeic(): boolean;
  readMetadata(uri: string): Promise<ImageMetadata>;
  resizeBatch(uris: string[], options: ResizeOptions): Promise<string[]>;
}

export default requireNativeModule<ImageToolsModule>('ImageTools');
```

```tsx
// src/screens/AttachPhotos.tsx
import {useState} from 'react';
import {Button, Text, View} from 'react-native';
import {useEventListener} from 'expo';
import ImageTools from '../../modules/image-tools/src/ImageTools';

export function AttachPhotos({uris}: {uris: string[]}) {
  const [progress, setProgress] = useState<string>('');

  // Subscribes on mount and removes the listener on unmount.
  useEventListener(ImageTools, 'onBatchProgress', ({completed, total}) => {
    setProgress(`${completed} of ${total}`);
  });

  const upload = async () => {
    const batch = uris.slice(0, ImageTools.maxBatchSize);
    try {
      const resized = await ImageTools.resizeBatch(batch, {maxPixelSize: 1600, quality: 0.75});
      console.log('ready to upload', resized.length);
    } catch {
      setProgress('Could not prepare the photos'); // for example an unreadable file
    }
  };

  return (
    <View>
      <Button title="Prepare photos" onPress={upload} />
      <Text>{progress}</Text>
    </View>
  );
}
```

### 4. An Expo view

```swift
// modules/image-tools/ios/BlurHashView.swift
import ExpoModulesCore
import UIKit

// Inherit from ExpoView so React Native styling (borders, shadows) applies.
final class BlurHashView: ExpoView {
  let onDecoded = EventDispatcher()  // name must match Events("onDecoded")
  private let imageView = UIImageView()
  private var currentHash: String?

  required init(appContext: AppContext? = nil) {
    super.init(appContext: appContext)
    clipsToBounds = true
    imageView.contentMode = .scaleAspectFill
    imageView.autoresizingMask = [.flexibleWidth, .flexibleHeight]
    addSubview(imageView)
  }

  func setHash(_ hash: String) {
    currentHash = hash
    DispatchQueue.global(qos: .userInitiated).async { [weak self] in
      let image = BlurHashDecoder.decode(hash, size: CGSize(width: 32, height: 32))
      DispatchQueue.main.async {
        // A slower decode of an older hash must not replace the newer image.
        guard let self, self.currentHash == hash else { return }
        self.imageView.image = image
        self.onDecoded(["success": image != nil])
      }
    }
  }
}

// Inside ImageToolsModule.definition():
// View(BlurHashView.self) {
//   Events("onDecoded")
//   Prop("hash") { (view: BlurHashView, hash: String) in view.setHash(hash) }
// }
```

```tsx
// modules/image-tools/src/BlurHashView.tsx
import {requireNativeView} from 'expo';
import type {ViewProps} from 'react-native';

type Props = ViewProps & {
  hash: string;
  onDecoded?: (event: {nativeEvent: {success: boolean}}) => void;
};

export const BlurHashView = requireNativeView<Props>('ImageTools');
```

No Codegen, no Objective-C++, no shadow node: Expo's generic Fabric component converts props at runtime and calls the `Prop` closure on the main thread. Expo also supports SwiftUI views and Compose content through its `@expo/ui` integration for teams that want to render declarative native UI directly.

### 5. The same idea in Expo Modules 2.0 (beta)

```swift
// Expo Modules API 2.0, SDK 59 beta: declarations instead of a DSL.
import ExpoModulesCore

@ExpoModule
public final class GreetingModule: Module {
  @Event("onGreeted")
  var onGreeted: (GreetedPayload) -> Void

  @JS
  func greet(name: String) -> String {      // sync in JS
    "Hi, \(name)"
  }

  @JS
  func greetLater(name: String) async -> String {  // async in JS: returns a Promise
    try? await Task.sleep(for: .milliseconds(200))
    onGreeted(GreetedPayload(name: name))
    return "Hi again, \(name)"
  }

  @Record
  struct GreetedPayload {
    var name: String
  }
}
```

### 6. A config plugin for the module

```typescript
// modules/image-tools/plugin/src/withImageTools.ts
import {
  AndroidConfig,
  createRunOncePlugin,
  withAndroidManifest,
  withInfoPlist,
  type ConfigPlugin,
} from 'expo/config-plugins';

type Props = {photoLibraryUsage?: string} | void;

const withImageTools: ConfigPlugin<Props> = (config, props) => {
  const usage =
    props?.photoLibraryUsage ?? 'Allow $(PRODUCT_NAME) to read the photos you choose to attach.';

  // iOS: add the usage string only if the app has not set its own (idempotent).
  config = withInfoPlist(config, cfg => {
    cfg.modResults.NSPhotoLibraryUsageDescription ??= usage;
    return cfg;
  });

  // Android: a meta-data entry the native module reads at startup.
  config = withAndroidManifest(config, cfg => {
    const app = AndroidConfig.Manifest.getMainApplicationOrThrow(cfg.modResults);
    AndroidConfig.Manifest.addMetaDataItemToMainApplication(
      app,
      'com.rides.imagetools.MAX_BATCH',
      '50',
    );
    return cfg;
  });

  return config;
};

// Applies the plugin once per config, even if a library and the app both add it.
export default createRunOncePlugin(withImageTools, 'rides-image-tools', '1.0.0');
```

```json
{
  "expo": {
    "plugins": [
      ["./modules/image-tools/app.plugin.js", {"photoLibraryUsage": "Attach photos to your trip report."}]
    ]
  }
}
```

### 7. A Nitro module

A route utility for a ride-hailing app: a synchronous distance function called thousands of times while rendering a map, and an asynchronous polyline simplifier.

```typescript
// src/specs/RouteMath.nitro.ts
import type {HybridObject} from 'react-native-nitro-modules';

// Use interface, not type, so nitrogen can generate a named struct.
export interface LatLng {
  latitude: number;
  longitude: number;
}

export interface RouteMath extends HybridObject<{ios: 'swift'; android: 'kotlin'}> {
  readonly version: string;
  // Sync by default in Nitro: runs on the JS thread, microseconds per call.
  distanceMeters(from: LatLng, to: LatLng): number;
  // Async because it returns a Promise: runs on a background thread natively.
  simplify(points: LatLng[], toleranceMeters: number): Promise<LatLng[]>;
}
```

```json
{
  "$schema": "https://nitro.margelo.com/nitro.schema.json",
  "cxxNamespace": ["routemath"],
  "ios": {
    "iosModuleName": "NitroRouteMath"
  },
  "android": {
    "androidNamespace": ["routemath"],
    "androidCxxLibName": "NitroRouteMath"
  },
  "autolinking": {
    "RouteMath": {
      "ios": {"language": "swift", "implementationClassName": "HybridRouteMath"},
      "android": {"language": "kotlin", "implementationClassName": "HybridRouteMath"}
    }
  }
}
```

```swift
// ios/HybridRouteMath.swift
import Foundation
import NitroModules

// Conforms to the nitrogen-generated protocol: a missing method or wrong type will not compile.
class HybridRouteMath: HybridRouteMathSpec {
  var version: String { "1.2.0" }

  func distanceMeters(from: LatLng, to: LatLng) throws -> Double {
    RouteGeometry.haversine(from, to)
  }

  func simplify(points: [LatLng], toleranceMeters: Double) throws -> Promise<[LatLng]> {
    // Validate synchronously, while JS is still waiting on this call.
    guard toleranceMeters > 0 else {
      throw RuntimeError.error(withMessage: "toleranceMeters must be positive")
    }
    // The closure runs on a background thread; the JS thread is free.
    return Promise.async {
      RouteGeometry.douglasPeucker(points, tolerance: toleranceMeters)
    }
  }
}

enum RouteGeometry {
  static func haversine(_ a: LatLng, _ b: LatLng) -> Double {
    let r = 6_371_000.0
    let dLat = (b.latitude - a.latitude) * .pi / 180
    let dLon = (b.longitude - a.longitude) * .pi / 180
    let h = sin(dLat / 2) * sin(dLat / 2)
      + cos(a.latitude * .pi / 180) * cos(b.latitude * .pi / 180) * sin(dLon / 2) * sin(dLon / 2)
    return 2 * r * asin(min(1, sqrt(h)))
  }

  static func douglasPeucker(_ points: [LatLng], tolerance: Double) -> [LatLng] {
    guard points.count > 2 else { return points }
    // ... standard recursive simplification using perpendicular distance in metres
    return points
  }
}
```

```kotlin
// android/src/main/java/com/margelo/nitro/routemath/HybridRouteMath.kt
package com.margelo.nitro.routemath

import com.facebook.proguard.annotations.DoNotStrip
import com.margelo.nitro.core.Promise
import kotlin.math.asin
import kotlin.math.cos
import kotlin.math.min
import kotlin.math.sin
import kotlin.math.sqrt

@DoNotStrip  // Nitro constructs this from C++; keep it through R8 in release builds
class HybridRouteMath : HybridRouteMathSpec() {
  override val version: String
    get() = "1.2.0"

  override fun distanceMeters(from: LatLng, to: LatLng): Double {
    val r = 6_371_000.0
    val dLat = Math.toRadians(to.latitude - from.latitude)
    val dLon = Math.toRadians(to.longitude - from.longitude)
    val h = sin(dLat / 2) * sin(dLat / 2) +
      cos(Math.toRadians(from.latitude)) * cos(Math.toRadians(to.latitude)) *
      sin(dLon / 2) * sin(dLon / 2)
    return 2 * r * asin(min(1.0, sqrt(h)))
  }

  override fun simplify(points: Array<LatLng>, toleranceMeters: Double): Promise<Array<LatLng>> {
    require(toleranceMeters > 0) { "toleranceMeters must be positive" }
    // Runs on a background thread; suspend functions are allowed inside.
    // RouteGeometry is a plain Kotlin object with the same algorithm as the Swift version.
    return Promise.async { RouteGeometry.douglasPeucker(points, toleranceMeters) }
  }
}
```

```tsx
// src/native/routeMath.ts
import {NitroModules} from 'react-native-nitro-modules';
import type {LatLng, RouteMath} from '../specs/RouteMath.nitro';

// A singleton Hybrid Object: create once, reuse everywhere.
export const routeMath = NitroModules.createHybridObject<RouteMath>('RouteMath');

export function totalDistance(route: LatLng[]): number {
  let sum = 0;
  for (let i = 1; i < route.length; i++) {
    sum += routeMath.distanceMeters(route[i - 1], route[i]); // cheap sync call per segment
  }
  return sum;
}
```

> [!TIP]
> For a per-element loop like `totalDistance`, the bigger win is usually moving the **whole loop** native (`totalDistance(points)` as one call) rather than making each call cheaper. One crossing with an array beats ten thousand crossings with two structs, whichever binding layer you use.

## Pitfalls and interview traps

> [!TRAP]
> "Expo modules only work in Expo apps." The Expo Modules API works in any React Native app after installing `expo` (`npx install-expo-modules@latest`), and many popular libraries are written with it. What does not work is **Expo Go**: any custom native code requires a development build.

> [!TRAP]
> "Nitro methods are async like Turbo Module void methods." The opposite: every Nitro method is synchronous on the JS thread unless it returns a `Promise`. A heavy Nitro method without `Promise.async` blocks the JS thread as badly as any synchronous call.

> [!TRAP]
> Treating the Nitro micro-benchmark as an app-level speed-up. It measures per-call overhead on trivial methods, about microseconds. A module called a few times per screen gains nothing measurable from switching binding layers.

> [!WARNING]
> Editing generated `ios/` or `android/` folders in an app that uses Continuous Native Generation. The next `npx expo prebuild` (or an EAS build that prebuilds) wipes the change. Express it as a config plugin, or as an Expo module's own configuration, so it is reproducible.

> [!TRAP]
> Writing a config plugin that is not idempotent. Appending a permission or a Gradle line with string concatenation duplicates it on every `prebuild --no-clean`. Use the typed helpers (`AndroidConfig.Permissions`, `AndroidConfig.Manifest`, `??=` for plist keys) and `createRunOncePlugin`.

> [!TRAP]
> Declaring a Nitro struct with `type` instead of `interface`. TypeScript can flatten type aliases, nitrogen then cannot find a name, and the generated code is wrong or fails. Nitro's docs explicitly recommend `interface` for structs.

> [!WARNING]
> Forgetting `@DoNotStrip` (or an equivalent keep rule) on Kotlin Hybrid Objects. Nitro constructs them from C++ by name, R8 cannot see that usage, and release builds crash at first access while debug builds work.

> [!TRAP]
> Building on beta APIs without saying so. Expo Modules 2.0 is beta in SDK 59 and Nitro V1 is alpha. Fine for spikes; for production libraries, a senior engineer pins to the stable API, isolates the module behind a JavaScript wrapper, and plans the migration.

> [!WARNING]
> Hand-written TypeScript declarations drifting from native in Expo Modules 1.0. The native DSL and the `declare class` in TypeScript are maintained separately, so a renamed parameter compiles on both sides and fails at runtime. Review them together and cover each function with at least one test on a device.

## Interview questions

### Q1. What are the three main ways to write native modules in React Native today, and how do they differ?

Turbo Native Modules are the core mechanism: a TypeScript spec, Codegen-generated C++ JSI bindings, Objective-C++ on iOS (with Swift behind an adapter) and Kotlin on Android. The Expo Modules API lets you write Swift and Kotlin directly with a declarative DSL (or, in the 2.0 beta, annotations and macros); `expo-modules-core` handles JSI and type conversion at runtime, and TypeScript types are declared by hand. Nitro generates statically typed C++ bindings from a TypeScript spec with nitrogen, then binds Swift through Swift's C++ interop and Kotlin through fbjni, with no Objective-C at all.

Differences that matter: language ergonomics (Expo and Nitro are pure Swift and Kotlin), per-call overhead (Nitro lowest, then Turbo Modules, then Expo 1.0, with Expo 2.0 narrowing the gap), default threading (Nitro sync by default, Expo and Turbo async when you ask for it), views (all three support them), and ownership: Meta, Expo or Margelo.

### Q2. Write the skeleton of an Expo module with one sync and one async function.

```swift
import ExpoModulesCore

public final class ClockModule: Module {
  public func definition() -> ModuleDefinition {
    Name("Clock")

    Function("now") { () -> Double in            // sync, JS thread
      Date().timeIntervalSince1970 * 1000
    }

    AsyncFunction("ntpOffset") { (server: String) async throws -> Double in  // Promise
      try await NTPClient.offset(from: server)
    }
  }
}
```

Plus `expo-module.config.json` listing `ClockModule` for Apple, a Kotlin module with the same functions, and in TypeScript `requireNativeModule<ClockModule>('Clock')` with a `declare class` describing the API. I would mention that `Function` blocks the JS thread, so it must stay trivial, and that the async variant runs off the JS thread by default.

### Q3. What is a config plugin and why does it exist?

It is a function that takes the app config and returns a modified one, registering mods that change native project files during `expo prebuild`. It exists because Expo apps using Continuous Native Generation treat `ios/` and `android/` as build artefacts regenerated from config, so native changes must be expressed as code to survive regeneration. A plugin adds an `Info.plist` usage string, an entitlement, an Android permission or meta-data, a Gradle setting or a Podfile tweak.

Good plugins are idempotent, use typed mod helpers rather than string edits, take options from `app.json`, and are versioned with the native library they configure. The win at team scale is that native configuration becomes reviewable, reproducible and upgradable: a React Native upgrade regenerates native folders with your changes applied, instead of a manual merge.

### Q4. What is a Nitro Hybrid Object?

A native object implemented in Swift, Kotlin or C++ that JavaScript holds and uses like a normal object: methods, readonly and read-write properties, the ability to pass it to other native calls and to create other Hybrid Objects. It is backed by `jsi::NativeState`, so it has a real prototype and can report its native memory size to the garbage collector. Its lifetime follows JavaScript garbage collection, with an explicit `dispose()` for performance-critical cases such as releasing camera frames immediately.

Compared with a Turbo Native Module, which is a singleton per runtime, Hybrid Objects can be many instances with identity: an image, a database connection, a player. Expo's shared objects fill the same role in the Expo Modules API.

### Q5. How does Nitro achieve lower call overhead?

Three things. Type conversion is generated ahead of time with C++ templates, so there is no runtime reflection over argument types or dynamic parsing. Hybrid Objects use `jsi::NativeState` with prototypes, so method lookup is shared per class instead of going through a host object's `get` on every access. And the Swift path goes through Swift's C++ interoperability directly instead of Objective-C message sends, while Kotlin uses fbjni without intermediate Java wrappers.

The honest caveat is that this saves microseconds per call. It matters for high-frequency synchronous APIs, frame processors and storage reads in render, and does not matter for calls dominated by I/O.

### Q6. In Nitro, how do you make a method asynchronous and how do you emit events?

Declare it as returning `Promise<T>` in the spec, and on the native side return `Promise.async { ... }`. The closure runs on a background thread and can use Swift `async/await` or Kotlin suspend functions; code before `Promise.async` runs synchronously, which is the right place for validation. The compiler makes the method return a promise on every path, and on iOS a promise that native code drops without settling is rejected instead of staying pending forever.

There is no event type. A callback parameter (`(state: string) => void`) is reference counted and can be stored and called many times, so an event is a `listen(onChange)` method that stores the callback plus a way to remove it. That is simpler than an emitter, but it moves subscription management into your API design, so I return an unsubscribe function or a listener object.

### Q7. When would you choose the Expo Modules API?

When the team writes Swift and Kotlin and wants the least ceremony: no Objective-C++, no Codegen spec, a DSL that maps naturally onto Swift concurrency and Kotlin coroutines, records and enums with runtime validation, views without C++, and config plugins for native setup. It is the natural choice in an Expo app using Continuous Native Generation, and it works in bare apps too. Expo maintains it alongside the SDK, so upgrades are coordinated with React Native releases.

I would hesitate when a module's API is called at very high frequency from synchronous JavaScript (1.0 has the highest per-call overhead of the three), or when the module must ship as a library to teams that refuse an `expo` dependency.

### Q8. When would you choose Nitro?

When per-call overhead or data movement is central: synchronous storage reads in render (MMKV is the canonical example), cryptography or maths called in loops, frame processors, audio buffers, anything that benefits from zero-copy `ArrayBuffer`, or APIs that are naturally many native objects with identity rather than one singleton. Also when the team wants a single TypeScript spec as the source of truth with compile-time enforcement on both platforms, and pure Swift and Kotlin implementations.

The trade-offs: a dependency on a smaller organisation's framework, generated code committed to the repo, C++ build complexity in the dependency tree, and a major version (V1) in alpha with a different spec syntax, so I would plan for a migration.

### Q9. When would you stay with plain Turbo Native Modules?

When the code is going into React Native core or a library that must have no dependencies beyond React Native itself, when the team already has Objective-C++ or C++ skills, when you need C++ Turbo Modules for shared cross-platform logic, or when you are migrating an existing legacy module and want the smallest change. It is also the most conservative choice for long-term support: Meta maintains it and documents it on reactnative.dev.

The cost is boilerplate and the Objective-C++ adapter for Swift. For a team that writes one or two small modules a year, that cost is small; for a platform team writing dozens, Expo or Nitro may pay back.

### Q10. What is wrong with this Expo module?

```swift
Function("loadConfig") { () -> [String: Any] in
  let data = try! Data(contentsOf: Self.configURL)
  return try! JSONSerialization.jsonObject(with: data) as! [String: Any]
}
```

It does file I/O and JSON parsing in a synchronous `Function`, which runs on the JS thread and blocks it for as long as the disk takes. It uses `try!` and `as!`, so a missing or malformed file crashes the app instead of throwing a JavaScript error. Fix: make it `AsyncFunction` with an `async throws` closure, throw a typed exception with a code, and ideally return a `Record` instead of an untyped dictionary so the shape is validated. If the config is needed synchronously at startup, load it once asynchronously and cache it in JavaScript.

### Q11. How would you structure a monorepo where several apps share native modules?

Each native module is its own workspace package with TypeScript source, iOS and Android code, a config plugin if it needs native configuration, an example app and tests. The apps depend on them by workspace version. Autolinking (Expo's or the Community CLI's) finds them in `node_modules` through the workspace symlinks, which needs Metro configured for the monorepo.

Policies I would add: one binding approach per category (for example Expo Modules for most feature modules, Nitro for performance-critical primitives, Turbo Modules only where we contribute upstream), generated code handled per that approach's rules, a CI matrix that builds the example app for each supported React Native minor, and CODEOWNERS that pair a native and a JavaScript reviewer per module.

### Q12. What does this print and why?

```tsx
import {routeMath} from './native/routeMath';
import type {LatLng} from './specs/RouteMath.nitro';

declare const route: LatLng[]; // at least two points

async function run(points: LatLng[]) {
  console.log('A');
  routeMath.simplify(points, 5).then(() => console.log('B'));
  console.log('C', routeMath.distanceMeters(points[0], points[1]) > 0);
  setTimeout(() => console.log('D'), 0);
  await Promise.resolve();
  console.log('E');
}

run(route);
```

`A`, then `C true`, then `E`, then `B` and `D` in an order that depends on how long simplification takes, with `B` usually first. `simplify` returns a promise immediately; its native body runs on a background thread. `distanceMeters` is a Nitro sync call, so its result is available on the same line. `await Promise.resolve()` yields only to the microtask queue, so `E` runs before any timer and before a resolution that still has to reach the JS thread. `D` is a zero-delay timer, but React Native collects expired timers once per display frame, so it fires about a frame later; `B` needs the background work to finish and the resolution to be scheduled on the JS thread, which takes a few milliseconds for a route of a thousand points. If the native work takes longer than a frame, `D` comes first, so a candidate should say "usually", not "always".

### Q13. A library author asks whether to commit generated code. What do you tell them for Codegen and for Nitro?

For Codegen in an app or a library, React Native's guidance is not to commit generated code: it is tied to the React Native version and regenerated by the build, and libraries express compatibility through `peerDependencies`. For Nitro, the guidance is the reverse: commit nitrogen's output and ship it in the npm package, so consumers never run nitrogen and get exactly the bindings the author tested.

The reason is who controls the generator: Codegen is part of React Native, versioned with the app; nitrogen is a library author's tool, versioned with the library. Either way, CI should regenerate and fail if the committed output differs from what the spec produces.

### Q14. Your company has 25 native modules: 10 legacy bridge modules, 10 Turbo Native Modules and 5 Expo modules. Leadership wants one approach. What do you recommend?

I would not force a big-bang rewrite. First, the legacy bridge modules must move, because since 0.82 they only run through the shrinking interop layer; that work is mandatory. For those I would choose by team skills and needs: if most native engineers are Swift and Kotlin developers who dislike Objective-C++, I would migrate legacy modules to the Expo Modules API, which is the cheapest path from old Swift code, and keep existing Turbo Native Modules as they are.

Then I would set a default for new modules (for example Expo Modules), an exception path for performance-critical ones (Nitro, justified by a profile), and Turbo Native Modules only for C++ cores or upstream contributions. The goal is not uniformity for its own sake but fewer patterns per category, consistent wrappers and error codes in JavaScript, and a migration budget that tracks React Native's deprecation schedule.

### Q15. How do Expo Modules and Nitro handle native views compared with Fabric components?

Fabric components need a Codegen spec, an Objective-C++ `RCTViewComponentView` subclass and a Kotlin view manager, with typed C++ props. Expo views are declared in the module's DSL with `View(MyView.self) { Prop(...) }`; the native view subclasses `ExpoView`, props are converted at runtime and applied through closures on the main thread, and JavaScript gets the component from `requireNativeView`. Nitro Hybrid Views declare props in a `.nitro.ts` spec; nitrogen generates a C++ shadow node and Swift and Kotlin interfaces, the implementation returns a `UIView` or Android `View` from a `view` property, and JavaScript uses `getHostComponent`, wrapping function props in `callback()`.

All three render as real native views in the Fabric tree. The practical differences are how much C++ and Objective-C++ you see, whether props are typed at compile time, and how much control you have over layout and measurement (custom C++ shadow nodes are easiest in plain Fabric).

### Q16. How would you compare these with Flutter's options for native code?

Flutter has platform channels (`MethodChannel`, `EventChannel`), Pigeon for typed channel code generation, and FFI (`dart:ffi` with `ffigen` and `jnigen`) for synchronous calls into C, Objective-C, Swift (through Objective-C) and Java. Turbo Native Modules sit between Pigeon and FFI: typed generated contracts like Pigeon, but over a synchronous-capable JSI transport like FFI. Nitro is the closest to FFI with code generation: synchronous by default, typed, very low overhead. The Expo Modules API is closest to writing a classic Flutter plugin with a nicer native API.

Flutter has no config plugin concept: plugins document manual native project edits, and because Flutter projects keep `ios/` and `android/` in source control, that works. Expo's CNG model makes native configuration declarative, which is a genuine advantage for upgrades in large apps.

### Q17. What is a shared object in Expo Modules, and when do you need one?

A shared object is a native class instance with a JavaScript counterpart: JavaScript can construct it (for example `new ImageTools.Image(uri)`), call methods and read properties, and when the JavaScript object is garbage collected the native object is released. It is declared with `Class(...)` in the 1.0 DSL or as an annotated class in 2.0. It is the Expo equivalent of a Nitro Hybrid Object.

You need it when the API naturally has identity and state: an open file, a decoded image kept in native memory between operations, a media player, a database handle. Without it you end up passing string IDs back and forth and keeping a registry in native code, which leaks when JavaScript forgets to call `close`. With it, lifetime follows the JavaScript object, though for scarce resources I still expose an explicit `release()`.

## Problem solving

### Problem 1: Pick the binding layer

For each requirement, choose Turbo Native Module, Expo Module or Nitro, and give the deciding reason.

1. A key-value store read synchronously during render, about 200 reads per screen.
2. A module that opens the system share sheet.
3. A pricing engine in C++ shared with the backend team, used on both platforms.
4. A wrapper around a vendor's KYC (identity verification) SDK that presents its own screens, in an Expo app.
5. A real-time audio visualiser receiving 60 PCM buffers per second from native.

#### Solution

1. **Nitro.** Synchronous, high-frequency calls in render are exactly where per-call overhead shows up, and this is the pattern behind react-native-mmkv. An Expo 2.0 sync function would also be reasonable once stable.
2. **Expo Module** (or a Turbo Native Module if the app avoids `expo`). It is called once per tap; overhead is irrelevant, ergonomics win. It must run on the main thread: `.runOnQueue(.main)` on an `AsyncFunction`.
3. **C++ Turbo Native Module.** One C++ implementation registered on both platforms, no Swift or Kotlin needed, shared tests with the backend. Nitro with `ios: 'c++'` is a valid alternative if the team already uses Nitro.
4. **Expo Module plus a config plugin.** The SDK needs Info.plist usage strings, Android permissions and maybe a Maven repository; a config plugin keeps that reproducible under CNG. Presenting screens is one async call with a result, so overhead is irrelevant.
5. **Nitro** with `ArrayBuffer` callbacks, or better, avoid crossing into JavaScript per buffer: compute the visualisation natively (or in a worklet with Skia on the UI thread) and send JavaScript only coarse state. Sixty JS round trips a second with data is a design smell whatever the binding.

### Problem 2: Write an idempotent config plugin

A push notification SDK requires, on iOS, the `remote-notification` background mode and an `aps-environment` entitlement; on Android, the `POST_NOTIFICATIONS` permission and a meta-data entry with a channel ID passed as an option. Write the plugin.

#### Solution

```typescript
// plugin/src/withPushSdk.ts
import {
  AndroidConfig,
  createRunOncePlugin,
  withAndroidManifest,
  withEntitlementsPlist,
  withInfoPlist,
  type ConfigPlugin,
} from 'expo/config-plugins';

type Options = {channelId: string; production?: boolean};

const withPushSdk: ConfigPlugin<Options> = (config, {channelId, production = false}) => {
  config = withInfoPlist(config, cfg => {
    const modes = new Set<string>(cfg.modResults.UIBackgroundModes ?? []);
    modes.add('remote-notification');                 // a Set makes it idempotent
    cfg.modResults.UIBackgroundModes = [...modes];
    return cfg;
  });

  config = withEntitlementsPlist(config, cfg => {
    cfg.modResults['aps-environment'] = production ? 'production' : 'development';
    return cfg;
  });

  config = AndroidConfig.Permissions.withPermissions(config, [
    'android.permission.POST_NOTIFICATIONS',          // helper skips duplicates
  ]);

  config = withAndroidManifest(config, cfg => {
    const app = AndroidConfig.Manifest.getMainApplicationOrThrow(cfg.modResults);
    // Replaces an existing item with the same name instead of adding a second one.
    AndroidConfig.Manifest.addMetaDataItemToMainApplication(
      app,
      'com.vendor.push.DEFAULT_CHANNEL_ID',
      channelId,
    );
    return cfg;
  });

  return config;
};

export default createRunOncePlugin(withPushSdk, 'vendor-push-sdk', '1.0.0');
```

What makes it correct: sets for array values, helper functions that check for existing entries, options passed from `app.json` rather than hard-coded, and `createRunOncePlugin` so a library and the app adding it twice do not apply it twice. I would add a unit test that runs the plugin twice on a fixture config and asserts the output is identical.

### Problem 3: Turn an ID-based API into a shared object

An Expo module exposes `openDatabase(path): Promise<string>` returning an ID, `query(id, sql): Promise<Row[]>` and `close(id): void`. Production shows native memory growing because screens forget to call `close`. Redesign the API.

#### Solution

Model the database as a **shared object** so its lifetime follows the JavaScript object:

```swift
// Expo Modules API 1.0
final class Database: SharedObject {
  private var handle: OpaquePointer?

  init(path: String) throws {
    handle = try SQLite.open(path)
    super.init()
  }

  func query(_ sql: String) throws -> [[String: Any]] {
    guard let handle else { throw DatabaseClosedException() }  // an Exception subclass
    return try SQLite.query(handle, sql)
  }

  func close() {  // idempotent: closing a freed handle twice would crash
    guard let handle else { return }
    self.handle = nil
    SQLite.close(handle)
  }

  deinit { close() }  // runs when JS drops the last reference and GC collects it
}

// In definition():
// Class(Database.self) {
//   Constructor { (path: String) throws in try Database(path: path) }
//   AsyncFunction("query") { (db: Database, sql: String) in try db.query(sql) }
//   // Async like query: both run on the same serial queue, so close never cuts off a running query.
//   AsyncFunction("close") { (db: Database) in db.close() }
// }
```

```typescript
declare class Database extends SharedObject {
  constructor(path: string);
  query(sql: string): Promise<Array<Record<string, unknown>>>;
  close(): Promise<void>;
}
```

Garbage collection is the safety net, not the plan: GC timing is unpredictable and a database file handle is a scarce resource, so I keep `close()` for deterministic release, make `close` idempotent in native code (it runs again in `deinit`), and in React wrap usage in a hook that closes in the effect cleanup. In Nitro the same design is a Hybrid Object with a `memorySize` override and `dispose()`.

## Recap

- Three binding layers: Turbo Native Modules (core, Codegen, Objective-C++ glue), Expo Modules API (Swift and Kotlin DSL, runtime conversion, config plugins), Nitro (TypeScript spec, nitrogen, pure Swift/Kotlin/C++, static bindings).
- Expo DSL: `Function` is sync on the JS thread; `AsyncFunction` is off it by default and supports Swift `async` and Kotlin `Coroutine`; `Events` plus `sendEvent`; `Record`, `Enumerable`, typed exceptions; `View` with `ExpoView`; `Class` for shared objects; `expo-module.config.json` for autolinking.
- Expo Modules 2.0 is beta in SDK 59: macros and annotations, compile-time type checks, faster sync calls, coexists with 1.0.
- Config plugins modify native projects during prebuild; make them idempotent with typed helpers and `createRunOncePlugin`.
- Nitro Hybrid Objects use `jsi::NativeState`, generated C++ conversions, Swift via C++ interop and Kotlin via fbjni. Methods are sync by default; return `Promise.async` for background work; events are stored callbacks; commit nitrogen output; `@DoNotStrip` on Kotlin classes.
- Nitro 0.x is stable (0.37); V1 is alpha with a decorator-based spec syntax and needs React Native 0.88 or later.
- Benchmarks measure per-call overhead in microseconds; choose by call frequency, data movement, team skills and ownership, not headline multipliers.
- None of these work in Expo Go; all need a development build.
