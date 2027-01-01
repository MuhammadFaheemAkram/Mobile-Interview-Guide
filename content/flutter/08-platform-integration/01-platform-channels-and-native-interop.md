---
title: Platform Channels & Native Interop
summary: MethodChannel, EventChannel and codecs, Pigeon, dart:ffi, FFIgen/JNIgen and platform views, with the threading and cost of each.
level: advanced
tags: [flutter, platform-channels, pigeon, ffi, ffigen, jnigen, platform-views]
checked: 2026-12-23
---

## Overview

A tester opens the document scanner, changes their mind and presses back. The app shows "Scanning" and stays there. No crash, no exception, nothing in the crash reports. The Android side looks complete:

```kotlin
"scan" -> scanner.start(
    onDone = { text -> result.success(text) },
    onError = { e -> result.error("scan_failed", e.message, null) },
)
```

The scanner SDK has a third callback, `onCancel`, and nobody passed one. Nobody replied to Dart either, so the `await` never finishes, and the `finally` that hides the spinner never runs. A channel call has no timeout of its own. Every path through the native code must answer, and answer once.

Flutter draws its own pixels, but battery level, location, Bluetooth, payments SDKs and the camera all live in the host platform. **Platform integration** is the set of mechanisms Dart uses to reach that native world. Today there are four layers, from oldest to newest:

| Mechanism | Style | Typical use |
| --- | --- | --- |
| Platform channels | Async message passing, serialised bytes | Most plugins, simple request/response and event streams |
| Pigeon | Code generator on top of channels (or native interop) | Type-safe plugin APIs shared across Kotlin and Swift |
| `dart:ffi` | Direct synchronous calls into C ABI | C/C++ libraries: crypto, image codecs, SQLite, ML runtimes |
| FFIgen / JNIgen | Generated Dart bindings over FFI and JNI | Calling Apple (Objective-C, `@objc` Swift) and Android (Java/Kotlin) APIs directly from Dart |

Interviewers also ask about threading, missing plugins in secondary engines, large payloads and slow platform views. A senior answer explains the cost of each option and when to pick which.

## How it works under the hood

### The message path

Every platform channel is a thin wrapper over a **BinaryMessenger**: a named, bidirectional pipe that carries `ByteData` between the Dart isolate and the embedder.

```mermaid
sequenceDiagram
  participant D as "Dart: MethodChannel"
  participant C as "Codec"
  participant M as "BinaryMessenger"
  participant E as "Engine and Embedder"
  participant N as "Kotlin or Swift handler"
  D->>C: "encode method name and args"
  C->>M: "ByteData"
  M->>E: "send on channel name"
  E->>N: "dispatch on platform main thread or a TaskQueue"
  N->>E: "reply bytes"
  E->>M: "complete pending reply"
  M->>C: "decode result or error envelope"
  C->>D: "Future completes"
```

Key points:

1. A **channel** is just a string name plus a **codec**. Two channels with the same name on the same messenger collide: the last handler registered wins.
2. The **codec** turns Dart values into bytes and back. `MethodChannel` uses a `MethodCodec` (envelopes for method name, arguments, success, and error). `BasicMessageChannel` uses a plain `MessageCodec`.
3. Calls are always **asynchronous** from Dart's point of view, even if the native side answers instantly. That is why `invokeMethod` returns a `Future`.
4. Every call pays for encoding, a copy across the engine boundary, decoding, and a thread hop when the handler or the caller is not on the main thread. For small messages this is microseconds. For a 5 MB image buffer sent 30 times a second it becomes the bottleneck.

### Codecs

| Codec | Carries | Notes |
| --- | --- | --- |
| `StandardMessageCodec` / `StandardMethodCodec` | null, bool, int, double, String, `Uint8List`, `Int32List`, `Int64List`, `Float32List`, `Float64List`, List, Map | Default. Compact binary format. Extendable by subclassing for custom types, which is exactly what Pigeon generates |
| `JSONMessageCodec` / `JSONMethodCodec` | JSON-compatible values | UTF-8 JSON text. Slower and larger, useful when the native side already speaks JSON |
| `StringCodec` | A single `String` | Used by the lifecycle channel internally |
| `BinaryCodec` | Raw `ByteData` | Zero interpretation. Best for large binary payloads you parse yourself |

Type mapping for the standard codec is worth knowing: a Dart `int` arrives in Kotlin as `Int` or `Long` depending on its size, in Swift as `NSNumber` (bridged to `Int`), and typed lists map to `ByteArray`/`IntArray`/`LongArray`/`DoubleArray` on Android and `FlutterStandardTypedData` on iOS.

### Threading

Since Flutter 3.29 on iOS and Android, the Dart UI isolate runs on the platform's **main thread** ("merged threads"). The raster thread is still separate.

- By default, native channel handlers run on the **platform main thread**. The reply may be sent from any thread, but a message that native code starts (an event, `invokeMethod`) must go out on the main thread.
- Because Dart now shares that thread, a slow native handler no longer just blocks native UI; it also stalls Dart frame building. Heavy native work must move off the main thread.
- A **TaskQueue** (`makeBackgroundTaskQueue()` on the messenger, available on Android and iOS) lets a channel's handler run on a background queue, and it can reply from there.
- On the Dart side, a background isolate can also call channels after `BackgroundIsolateBinaryMessenger.ensureInitialized(rootIsolateToken)`. It cannot receive calls or event channel messages from native code; those reach only the root isolate.

### Where the others fit

- **Pigeon** reads a Dart definition file and generates the channel names, codec subclasses and typed interfaces for Dart, Kotlin and Swift (plus C++ and Objective-C). By default it still produces platform-channel code. It also offers a **native interop** mode that generates FFIgen and JNIgen bindings instead (enabled per target with `SwiftOptions(useFfi: true)` and `KotlinOptions(useJni: true)`), which removes the channel and its codec for simple values and allows synchronous calls and calls from background isolates. Pigeon's README still labels that mode a preview, so check it before adopting it for production.
- **`dart:ffi`** calls C functions directly through the C ABI. Calls are synchronous, there is no serialisation, and memory can be shared via pointers. It only speaks C, so C++ needs an `extern "C"` layer.
- **FFIgen** parses Objective-C headers (and `@objc`-exposed Swift) with libclang and generates Dart classes that call the Objective-C runtime through FFI. **JNIgen** generates Dart classes that call Java/Kotlin through JNI. Since Flutter 3.50, direct native interop with these tools is stable. Calls run synchronously on the calling thread, and because the UI isolate is on the main thread, main-thread-only APIs like most of UIKit are callable directly.
- **Platform views** embed a real native view (a `MapView`, `WKWebView`, an ad view) in the Flutter widget tree. This is a rendering problem, not a messaging one, and it has its own cost model covered below.

## Code examples

### MethodChannel: battery level

Dart side. Wrap the channel in a typed service so the rest of the app never sees strings or `dynamic`:

```dart
import 'package:flutter/services.dart';

/// Typed facade over the raw channel. Inject it; mock it in tests.
class BatteryService {
  BatteryService({MethodChannel? channel})
      : _channel = channel ?? const MethodChannel('com.example.app/battery');

  final MethodChannel _channel;

  Future<int?> batteryLevel() async {
    try {
      // invokeMethod is generic, but the codec still decides the runtime type.
      return await _channel.invokeMethod<int>('getBatteryLevel');
    } on PlatformException catch (e) {
      // Native side returned an error envelope (code, message, details).
      if (e.code == 'UNAVAILABLE') return null;
      rethrow;
    } on MissingPluginException {
      // No handler registered for this channel on this engine.
      return null;
    }
  }
}
```

Android, written as a plugin so it works in every engine (including add-to-app engines):

```kotlin
package com.example.app.battery

import android.content.Context
import android.os.BatteryManager
import io.flutter.embedding.engine.plugins.FlutterPlugin
import io.flutter.plugin.common.MethodCall
import io.flutter.plugin.common.MethodChannel

class BatteryPlugin : FlutterPlugin, MethodChannel.MethodCallHandler {
    private lateinit var channel: MethodChannel
    private lateinit var context: Context

    override fun onAttachedToEngine(binding: FlutterPlugin.FlutterPluginBinding) {
        context = binding.applicationContext
        channel = MethodChannel(binding.binaryMessenger, "com.example.app/battery")
        channel.setMethodCallHandler(this)
    }

    override fun onMethodCall(call: MethodCall, result: MethodChannel.Result) {
        when (call.method) {
            "getBatteryLevel" -> {
                val manager = context.getSystemService(Context.BATTERY_SERVICE) as BatteryManager
                val level = manager.getIntProperty(BatteryManager.BATTERY_PROPERTY_CAPACITY)
                if (level >= 0) {
                    result.success(level)
                } else {
                    result.error("UNAVAILABLE", "Battery level not available", null)
                }
            }
            else -> result.notImplemented() // Surfaces as MissingPluginException in Dart
        }
    }

    override fun onDetachedFromEngine(binding: FlutterPlugin.FlutterPluginBinding) {
        channel.setMethodCallHandler(null) // Avoid leaking the handler past the engine
    }
}
```

iOS:

```swift
import Flutter
import UIKit

public class BatteryPlugin: NSObject, FlutterPlugin {
  public static func register(with registrar: FlutterPluginRegistrar) {
    let channel = FlutterMethodChannel(
      name: "com.example.app/battery",
      binaryMessenger: registrar.messenger())
    registrar.addMethodCallDelegate(BatteryPlugin(), channel: channel)
  }

  public func handle(_ call: FlutterMethodCall, result: @escaping FlutterResult) {
    switch call.method {
    case "getBatteryLevel":
      UIDevice.current.isBatteryMonitoringEnabled = true
      let level = UIDevice.current.batteryLevel // -1.0 when unknown, e.g. Simulator
      if level < 0 {
        result(FlutterError(code: "UNAVAILABLE", message: "Battery level not available", details: nil))
      } else {
        result(Int(level * 100))
      }
    default:
      result(FlutterMethodNotImplemented)
    }
  }
}
```

### EventChannel: a location stream

Dart side. `receiveBroadcastStream` calls `onListen` natively on the first subscription and `onCancel` when the last one goes away:

```dart
import 'package:flutter/services.dart';

typedef LatLng = ({double lat, double lng});

class LocationStream {
  static const _channel = EventChannel('com.example.app/location');

  // Cache one broadcast stream; each call to receiveBroadcastStream
  // would otherwise re-register the native listener.
  late final Stream<LatLng> updates = _channel
      .receiveBroadcastStream({'intervalMs': 1000})
      .map((event) {
        final map = event as Map<Object?, Object?>;
        return (lat: map['lat']! as double, lng: map['lng']! as double);
      });
}
```

Android. Permission is assumed to be granted on the Dart side before listening:

```kotlin
import android.annotation.SuppressLint
import android.content.Context
import android.location.Location
import android.location.LocationListener
import android.location.LocationManager
import android.os.Bundle
import android.os.Looper
import io.flutter.plugin.common.EventChannel

class LocationStreamHandler(context: Context) : EventChannel.StreamHandler {
    private val manager = context.getSystemService(Context.LOCATION_SERVICE) as LocationManager
    private var listener: LocationListener? = null

    @SuppressLint("MissingPermission") // Checked in Dart before subscribing
    override fun onListen(arguments: Any?, events: EventChannel.EventSink) {
        val interval = ((arguments as? Map<*, *>)?.get("intervalMs") as? Number)?.toLong() ?: 1000L
        // Not a lambda: before API 30 the other callbacks have no default body, so the
        // system would crash the app with AbstractMethodError when GPS is switched off.
        val l = object : LocationListener {
            override fun onLocationChanged(location: Location) {
                // Delivered on the main looper, so calling the sink here is safe.
                events.success(mapOf("lat" to location.latitude, "lng" to location.longitude))
            }
            override fun onProviderEnabled(provider: String) = Unit
            override fun onProviderDisabled(provider: String) = Unit
            @Deprecated("Deprecated in Java")
            override fun onStatusChanged(provider: String?, status: Int, extras: Bundle?) = Unit
        }
        listener = l
        manager.requestLocationUpdates(LocationManager.GPS_PROVIDER, interval, 0f, l, Looper.getMainLooper())
    }

    override fun onCancel(arguments: Any?) {
        listener?.let(manager::removeUpdates) // Stop GPS when Dart stops listening
        listener = null
    }
}

// Registration inside onAttachedToEngine:
// EventChannel(binding.binaryMessenger, "com.example.app/location")
//     .setStreamHandler(LocationStreamHandler(binding.applicationContext))
```

iOS:

```swift
import CoreLocation
import Flutter

final class LocationStreamHandler: NSObject, FlutterStreamHandler, CLLocationManagerDelegate {
  private let manager = CLLocationManager()
  private var sink: FlutterEventSink?

  func onListen(withArguments arguments: Any?, eventSink events: @escaping FlutterEventSink) -> FlutterError? {
    sink = events
    manager.delegate = self
    manager.startUpdatingLocation()
    return nil
  }

  func onCancel(withArguments arguments: Any?) -> FlutterError? {
    manager.stopUpdatingLocation()
    sink = nil
    return nil
  }

  func locationManager(_ manager: CLLocationManager, didUpdateLocations locations: [CLLocation]) {
    guard let last = locations.last else { return }
    // Delegate callbacks arrive on the thread that created the manager (main here).
    sink?(["lat": last.coordinate.latitude, "lng": last.coordinate.longitude])
  }

  func locationManager(_ manager: CLLocationManager, didFailWithError error: Error) {
    sink?(FlutterError(code: "LOCATION_ERROR", message: error.localizedDescription, details: nil))
  }
}
```

### Running a handler off the main thread

Android:

```kotlin
override fun onAttachedToEngine(binding: FlutterPlugin.FlutterPluginBinding) {
    val taskQueue = binding.binaryMessenger.makeBackgroundTaskQueue()
    channel = MethodChannel(
        binding.binaryMessenger,
        "com.example.app/crypto",
        StandardMethodCodec.INSTANCE,
        taskQueue, // Handler now runs on a background thread
    )
    channel.setMethodCallHandler(this)
}
```

iOS:

```swift
public static func register(with registrar: FlutterPluginRegistrar) {
  let taskQueue = registrar.messenger().makeBackgroundTaskQueue?()
  let channel = FlutterMethodChannel(
    name: "com.example.app/crypto",
    binaryMessenger: registrar.messenger(),
    codec: FlutterStandardMethodCodec.sharedInstance(),
    taskQueue: taskQueue)
  registrar.addMethodCallDelegate(CryptoPlugin(), channel: channel)
}
```

### Pigeon definition

```dart
// pigeons/messages.dart — lives outside lib/, used only by the generator.
import 'package:pigeon/pigeon.dart';

@ConfigurePigeon(PigeonOptions(
  dartOut: 'lib/src/messages.g.dart',
  kotlinOut: 'android/src/main/kotlin/com/example/rides/Messages.g.kt',
  kotlinOptions: KotlinOptions(package: 'com.example.rides'),
  swiftOut: 'ios/Classes/Messages.g.swift',
))

class TripRequest {
  TripRequest({required this.pickupLat, required this.pickupLng, this.promoCode});
  double pickupLat;
  double pickupLng;
  String? promoCode;
}

class TripQuote {
  TripQuote({required this.priceMinor, required this.currency, required this.etaSeconds});
  int priceMinor;
  String currency;
  int etaSeconds;
}

@HostApi() // Dart calls native
abstract class RidesHostApi {
  @async // Kotlin: suspend fun, Swift: async throws
  TripQuote quote(TripRequest request);
}

@FlutterApi() // Native calls Dart
abstract class RidesFlutterApi {
  void onTripStatusChanged(String tripId, String status);
}
```

Run `dart run pigeon --input pigeons/messages.dart`, implement the generated `RidesHostApi` interface in Kotlin and Swift, and call `RidesHostApi.setUp(...)` on each engine's messenger.

### dart:ffi into a C library

```dart
import 'dart:ffi';
import 'dart:io';

// C signature: int32_t checksum(const uint8_t* data, int32_t length);
typedef _ChecksumC = Int32 Function(Pointer<Uint8>, Int32);
typedef _ChecksumDart = int Function(Pointer<Uint8>, int);

final DynamicLibrary _lib = Platform.isAndroid
    ? DynamicLibrary.open('libchecksum.so') // Packaged in jniLibs by the plugin
    : DynamicLibrary.process();             // Statically linked into the iOS binary

// isLeaf: true skips the safepoint transition; only for short calls that never call back into Dart.
final _checksum = _lib.lookupFunction<_ChecksumC, _ChecksumDart>('checksum', isLeaf: true);
```

In practice you generate these bindings with FFIgen from the C header instead of writing typedefs by hand, and you manage native memory with `package:ffi`'s `calloc`/`malloc` and `using` arenas.

## Pitfalls and interview traps

> [!TRAP]
> "Platform channels run on a separate thread, so slow native code is fine." No. Handlers run on the platform main thread by default, and since merged threads (3.29) the Dart UI isolate runs on that same thread. A 200 ms native call on the main thread now drops frames in Flutter too. Use a `TaskQueue` or dispatch the work yourself and reply when done.

> [!TRAP]
> `MissingPluginException` is not a Dart bug. It means no native handler is registered for that channel name on the engine that received the call. Common causes: hot restart after adding a plugin (needs a full rebuild), a second `FlutterEngine` in add-to-app that never ran `GeneratedPluginRegistrant`, or a typo in the channel name. (A background isolate that never called `BackgroundIsolateBinaryMessenger.ensureInitialized` fails differently, with a `StateError`.)

> [!WARNING]
> Calling `result.success` twice, or never calling it, are both bugs. On Android the second call throws "Reply already submitted", and from a callback that crashes the app. Never leaves the Dart `Future` pending forever, which looks like a hang with no error.

> [!TRAP]
> "FFI is always faster than channels." It removes serialisation, but crossing into native and back still has a cost, and a long synchronous FFI call on the UI isolate blocks frames exactly like slow Dart code. FFI wins for chatty, small, latency-sensitive calls and for sharing large buffers by pointer. For one call a minute, a channel is simpler and safer.

> [!WARNING]
> Platform views are not free. Every embedded native view forces extra composition work and, on iOS, splits Flutter's output into overlay layers above and below the native view. A list of 50 `WebView`s or map tiles will stutter. Prefer a static snapshot (map image, rendered thumbnail) in lists and open the live view on tap.

## Interview questions

### Q1. What are the three kinds of platform channel and when do you use each?

**`MethodChannel`** is request/response: Dart calls a named method with arguments and gets a single result or error. Use it for one-off operations like reading battery level or starting a payment. **`EventChannel`** is a stream from native to Dart: native pushes events through an `EventSink` and Dart consumes them as a `Stream`. Use it for sensors, location, connectivity, or Bluetooth scans. **`BasicMessageChannel`** is raw bidirectional messaging with a chosen `MessageCodec` and no method envelope. Use it for custom protocols, or with `BinaryCodec` to ship large byte buffers without the standard codec's overhead. All three sit on the same `BinaryMessenger`, so the difference is only the envelope and semantics.

### Q2. What is a codec, and which one would you pick for sending a camera frame?

A codec serialises Dart values into `ByteData` and back. `StandardMessageCodec` handles primitives, strings, typed data, lists and maps in a compact binary format. `JSONMessageCodec` uses JSON text. `BinaryCodec` does nothing and passes bytes through. For a camera frame I would avoid channels altogether if frames are continuous: a `Texture` widget backed by a native texture keeps the pixels on the GPU, or FFI lets Dart read a native buffer by pointer. If I must use a channel, `BinaryCodec` on a `BasicMessageChannel` avoids wrapping the bytes in the standard codec's type tags and lets me parse a header myself.

### Q3. How does an error travel from Kotlin or Swift to Dart?

Native code replies with an error envelope: `result.error(code, message, details)` in Kotlin or `FlutterError(code:message:details:)` in Swift. The method codec encodes it, and Dart throws a **`PlatformException`** with the same `code`, `message` and `details`. Unknown methods reply with `notImplemented()` / `FlutterMethodNotImplemented`, which becomes a **`MissingPluginException`**. An uncaught exception is different. On Android, a `RuntimeException` thrown synchronously inside `onMethodCall` is caught by the embedding and arrives as a `PlatformException` with the generic code `error`, but one thrown later, in a coroutine or on another thread, crashes the app. In Swift, a runtime trap always crashes. So plugin code should catch and convert. I define a small error-code contract per channel and map codes to domain errors in the Dart facade, so UI code never parses strings.

### Q4. On which thread do channel handlers run, and how do you move work off it?

By default, on the platform main thread. The reply may come from any thread; only messages that native code starts, such as events, must go out on the main thread. Since 3.29 the Dart UI isolate shares that thread, so blocking it stalls both native UI and Flutter frames. There are two fixes. First, create the channel with a **TaskQueue** from `binaryMessenger.makeBackgroundTaskQueue()` on Android or `messenger().makeBackgroundTaskQueue?()` on iOS; the handler then runs on a background queue and may reply from there. Second, keep the handler on main but hand the work to a coroutine dispatcher or a `DispatchQueue` and reply when it finishes, from whatever thread it is on. TaskQueue is cleaner because the threading contract is declared once at the channel.

### Q5. Can you use platform channels from a background isolate?

Yes, since Flutter 3.7. In the root isolate, take `RootIsolateToken.instance` and pass it to the spawned isolate. There, call `BackgroundIsolateBinaryMessenger.ensureInitialized(token)` before using any channel. Calls from the background isolate are routed to the same native handlers. Only Dart-to-native calls are supported this way; native code still cannot start a call into a background isolate on its own. Plugins that rely on UI objects like an `Activity` may not work from there.

### Q6. What is Pigeon and why use it over hand-written channels?

**Pigeon** is a code generator from the Flutter team. You describe data classes and APIs in a Dart file with `@HostApi` (Dart calls native) and `@FlutterApi` (native calls Dart). It generates the Dart client, Kotlin and Swift interfaces, channel names and a codec subclass for your types. Benefits: compile-time type safety on both sides, no string method names to typo, consistent error handling, and `@async` mapping to Kotlin `suspend` and Swift `async throws`. The cost is a build step and some limits: data classes can nest, but inheritance is limited to empty `sealed` parents (Dart, Kotlin and Swift only). For any plugin with more than two or three methods, or any team where Dart and native are owned by different people, the generated contract is worth it.

### Q7. How has Pigeon changed with FFIgen and JNIgen?

Pigeon now has two output modes. The standard mode still generates platform-channel code and supports Android, iOS, macOS, Windows and Linux with no extra toolchain. The newer **native interop** mode, enabled with `SwiftOptions(useFfi: true)` and `KotlinOptions(useJni: true)`, generates bindings that use FFIgen on Apple platforms and JNIgen on Android, so calls skip serialisation, can be synchronous, and can be made from background isolates. You keep the same definition file, so moving a plugin between modes is a regeneration, not a rewrite. The README still labels this mode a preview, so I would check that first, and keep the channel mode for Windows and Linux targets. One documented caveat: since Pigeon 30 calls go to the calling engine's own host instance, but that routing is exact only on Flutter 3.50 or later and on the root isolate, so add-to-app apps with several engines need care.

### Q8. When would you use dart:ffi directly?

When the code is in C or C++: SQLite, an image codec, a crypto library, a C++ ML runtime, or a shared C++ core used by iOS, Android and desktop. FFI calls are synchronous, have no serialisation, and can share memory by pointer, so they suit chatty or data-heavy work. Costs: you manage native memory manually (allocate with `calloc`, free in `finally` or an arena), you must keep the C ABI stable, and you must build the library for every ABI (arm64, armv7, x86_64) on Android and link it for iOS. Long calls should run in `Isolate.run` so they do not block frames. I would use FFIgen to generate bindings from the header rather than hand-writing typedefs.

### Q9. How do FFIgen and JNIgen differ from platform channels, and how do you choose?

Both generate Dart classes that call native APIs **directly**: FFIgen through the Objective-C runtime for Apple APIs (and Swift exposed with `@objc`), JNIgen through JNI for Java and Kotlin. There is no channel, no codec, no native handler to write, and calls are synchronous on the calling thread. Since 3.50 this is stable. My rule of thumb:

| Need | Choice |
| --- | --- |
| Reusable cross-platform plugin, team new to native, desktop targets | Pigeon (channel mode) |
| Call a large native SDK surface from Dart without writing wrappers | FFIgen / JNIgen |
| High-frequency or synchronous calls, background isolate access | FFIgen / JNIgen, or Pigeon native interop |
| C/C++ library | `dart:ffi` with FFIgen for C headers |
| One or two trivial calls | A plain `MethodChannel` |

Trade-offs of direct interop: you manage object lifetimes (JNI global references should be released early rather than left to the garbage collector; Objective-C reference cycles through Dart closures leak unless broken with `WeakReference`), runtime type checks need `isA`/`as` helpers, and pure Swift features like structs and generics are not reachable through FFIgen.

### Q10. What is a platform view and what does it cost?

A **platform view** embeds a real native view (`AndroidView`, `UiKitView`) inside the widget tree: maps, web views, ad SDKs, native video players. The cost comes from compositing two rendering systems. On iOS the native `UIView` is placed in the real view hierarchy and Flutter's content above it is split into extra overlay layers, so each platform view adds layers and memory. On Android there are modes. **Hybrid Composition** adds the native view to the Android view hierarchy and composites Flutter around it, which gives the most faithful native behaviour (accessibility, text input, `SurfaceView` content) but merges the raster thread into the platform thread and costs Flutter rendering performance. **Texture Layer Hybrid Composition** renders the native view into a texture that Flutter composes like any other layer, which keeps Flutter fast but can break views that draw with `SurfaceView` and has some input quirks. `AndroidView` uses the texture approach where it can and falls back to a virtual display; `PlatformViewLink` with `initExpensiveAndroidView` forces Hybrid Composition. **Hybrid Composition++** (opt-in through the manifest, experimental since 3.44, API 34+ with Vulkan) aims to give native fidelity without that thread merge.

### Q11. How do you test code that uses platform channels?

Two levels. In Dart unit and widget tests there is no native side, so I register a mock handler on the test binary messenger: `TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger.setMockMethodCallHandler(channel, (call) async => 42)`, and reset it to `null` in `tearDown`. Better still, I hide the channel behind a typed service interface and inject a fake, so most tests never touch channels. For the native side I write plain JUnit and XCTest tests of the handler classes, and for the real round trip I run an `integration_test` on a device. With Pigeon, the generated Dart API can be mocked like any class.

### Q12. A plugin works in the main app but throws MissingPluginException inside a second Flutter screen. Why?

Almost always because that screen runs on a different **FlutterEngine** that never had plugins registered. In a standard app, `GeneratedPluginRegistrant` registers plugins on the one engine. In add-to-app or with `FlutterEngineGroup`, each new engine must have plugins registered: on Android, engines created by the embedding usually register automatically, but custom setups or `automaticallyRegisterPlugins = false` skip it; on iOS you call `GeneratedPluginRegistrant.register(with: engine)` for each engine you create. Hand-written channels are the same story: they must be set up on each engine's messenger. I fix it by centralising engine creation in one native factory that always registers plugins and app channels.

### Q13. You need to stream 60 frames per second of sensor data from native to Dart. How do you design it?

First I question whether Dart needs every sample. Often the native side can filter, downsample or aggregate, and send 10 Hz of meaningful events. If Dart truly needs the full rate, I avoid the standard codec per sample. Options in order of preference: batch samples into one typed array per frame and send it through a `BasicMessageChannel` with `BinaryCodec`; or use FFI so native writes into a shared ring buffer and Dart reads it by pointer on each frame; or, with JNIgen/FFIgen, poll the native API synchronously from a ticker. Whatever I choose, I decode in a background isolate if parsing is heavy, and I measure with DevTools rather than guess.

> [!SENIOR]
> The senior framing is an "interop budget". Every crossing has a fixed cost plus a per-byte cost, and since merged threads both now land on the main thread. Design APIs to be coarse-grained (one call returns a whole quote, not five getters), batch high-frequency data, keep long work off main with TaskQueues or isolates, and pick the mechanism per use case instead of standardising on one. Also own the contract: version channel names or Pigeon APIs, and add a native-side test for every method so Dart and native cannot drift.

## Problem solving

### Problem 1: A typed, testable wrapper with error mapping

You inherit code that calls `MethodChannel('payments').invokeMethod('pay', {...})` from ten widgets, catching `PlatformException` differently in each. Design a replacement that is type-safe, maps native error codes to domain errors, and is easy to fake in widget tests.

#### Solution

Define a domain interface, a sealed result, and one channel-backed implementation. Widgets depend on the interface only.

```dart
import 'package:flutter/services.dart';

sealed class PaymentResult {
  const PaymentResult();
}

final class PaymentSuccess extends PaymentResult {
  const PaymentSuccess(this.transactionId);
  final String transactionId;
}

final class PaymentDeclined extends PaymentResult {
  const PaymentDeclined(this.reason);
  final String reason;
}

final class PaymentCancelled extends PaymentResult {
  const PaymentCancelled();
}

abstract interface class PaymentGateway {
  Future<PaymentResult> pay({required int amountMinor, required String currency});
}

final class ChannelPaymentGateway implements PaymentGateway {
  const ChannelPaymentGateway([this._channel = const MethodChannel('com.example.app/payments')]);
  final MethodChannel _channel;

  @override
  Future<PaymentResult> pay({required int amountMinor, required String currency}) async {
    try {
      final id = await _channel.invokeMethod<String>('pay', {
        'amountMinor': amountMinor,
        'currency': currency,
      });
      return PaymentSuccess(id!);
    } on PlatformException catch (e) {
      // One place maps the native error contract to domain results.
      return switch (e.code) {
        'CANCELLED' => const PaymentCancelled(),
        'DECLINED' => PaymentDeclined(e.message ?? 'Declined'),
        // Anything else has an unknown outcome: report it, and check the payment's
        // status before anyone pays again.
        _ => throw e,
      };
    }
  }
}
```

In tests, provide a `FakePaymentGateway implements PaymentGateway` through your DI container. If the API grows, move the definition to Pigeon and keep `PaymentGateway` as the stable boundary.

## Recap

- Platform channels are named pipes on a `BinaryMessenger` with a codec; every call is async, serialised and copied.
- `MethodChannel` for request/response, `EventChannel` for native-to-Dart streams, `BasicMessageChannel` for raw protocols and `BinaryCodec` payloads.
- Handlers run on the platform main thread, which the Dart UI isolate shares since 3.29; use `makeBackgroundTaskQueue()` for heavy handlers.
- `PlatformException` is a native error envelope; `MissingPluginException` means no handler on that engine.
- Pigeon generates type-safe channel code; its native interop mode generates FFIgen/JNIgen bindings instead.
- `dart:ffi` is for C/C++; FFIgen and JNIgen give direct, synchronous access to Apple and Android APIs, stable since 3.50.
- Direct interop means managing native object lifetimes and threading yourself.
- Platform views composite native views into Flutter; Hybrid Composition is faithful but slower, texture-based modes are faster but limited.
- Design coarse-grained APIs, batch high-frequency data, and hide channels behind injectable interfaces.
