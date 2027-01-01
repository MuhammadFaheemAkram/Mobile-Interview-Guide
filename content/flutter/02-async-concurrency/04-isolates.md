---
title: Isolates
summary: "Real parallelism in Dart: isolate memory model, message copying and zero-copy transfer, Isolate.run, compute, long-lived workers, pools, platform channels from background isolates, and when not to bother."
level: advanced
tags: [dart, isolates, concurrency, performance, ffi]
checked: 2026-12-23
---

## Overview

An accountant opens the monthly export and finds zero tax on every order. The same orders show the right tax in the app. A week earlier, the export had moved to a background isolate because it froze the screen, and the freeze did go away.

```dart
class Tax {
  static double rate = 0; // set from the server at start-up
}

final csv = await Isolate.run(() => buildCsv(orders)); // reads Tax.rate
```

A static variable belongs to one isolate. The worker started with its own `Tax.rate`, still at its first value of `0`. Nothing crashed and nothing was logged. The fix is to pass the rate in with the orders.

An **isolate** is Dart's unit of parallelism: an independent worker with its **own heap, its own event loop and its own thread** while it runs. Isolates share no mutable memory and communicate only by sending messages through ports. This removes data races and locks from ordinary Dart code, at the price of copying data.

Every Flutter app starts with one, the **root** or UI isolate, which runs `main`, builds widgets and handles input. CPU-heavy work there competes with frame production. Interviews test when an isolate actually helps, what moving data costs, how to build a long-lived worker, and the platform limitations.

## How it works under the hood

### Memory model

- Each isolate has its own **logical heap**: a mutable object belongs to exactly one isolate. (Inside the VM, isolates of one group allocate from a common heap that is garbage collected together; your code never sees that.)
- Static and top-level variables are **per isolate**. A singleton initialised in the UI isolate is a fresh, uninitialised object in a worker.
- No shared mutable state means no locks, no `synchronized`, no torn reads. Inside one isolate, code is single-threaded and the event-loop rules apply.
- The only ways to share raw memory are FFI (native memory behind a `Pointer`) and the zero-copy transfer mechanisms below.

### Isolate groups

Since Dart 2.15, isolates created with `Isolate.spawn` (and therefore `Isolate.run` and `compute`) join the **isolate group** of the spawner. Members of a group run the same program, so they share compiled code, class tables and the underlying heap infrastructure, while each isolate still sees only its own objects. Consequences:

- Spawning is much faster and uses much less memory than it did before groups, because code is not loaded again.
- Messages inside a group can carry almost any object, including closures, as long as everything reachable is sendable.
- Deeply immutable objects (strings, numbers, const objects) can be passed by reference instead of copied.
- `Isolate.exit` can hand its final message to the receiver without copying.

`Isolate.spawnUri` starts a different program in a new group, so none of these benefits apply.

### Message passing and copying

`SendPort.send(message)` **deep-copies** the object graph into the receiving isolate (except shareable immutable objects). Copy cost is proportional to the size of the graph, and it happens on the sending isolate's thread. Sending a 20 MB decoded JSON map to the UI isolate can itself cause jank.

What cannot be sent: objects holding native resources such as `Socket`, `ReceivePort` and `RawReceivePort`, `DynamicLibrary`, `Finalizer` and `NativeFinalizer`, `Finalizable` objects, `UserTag`, and classes annotated `@pragma('vm:isolate-unsendable')`. A closure that captures any of these (often accidentally, through `this`) cannot be sent either.

Ways to avoid copying:

| Mechanism | What it does | Limits |
| --- | --- | --- |
| `Isolate.exit(port, result)` | Ends the isolate and transfers `result` to the receiver without a copy | Same group only; the sender dies; used internally by `Isolate.run` |
| `TransferableTypedData` | Copies the bytes once into a transferable buffer; sending it and calling `materialize()` in the receiver copy nothing more | Bytes only; materialize once; creating it still costs one copy |
| FFI native memory | Both isolates hold a `Pointer` to the same native buffer | Manual memory management and your own synchronisation |

### The three APIs

| API | Lifetime | Communication | Use for |
| --- | --- | --- | --- |
| `Isolate.run(fn)` | One computation, then exits | Argument captured by the closure; result via `Isolate.exit` | Parsing, compressing, hashing, one-off image work |
| `compute(fn, message)` | Same; Flutter wrapper over `Isolate.run` | Explicit message argument | Same, in Flutter code; runs on the main thread on web |
| `Isolate.spawn(entry, message)` | Lives until killed or it exits | `SendPort`/`ReceivePort` both ways | Long-lived workers, repeated jobs, stateful engines |

### Isolates versus other concurrency models

| | Dart isolate | JVM thread / Kotlin coroutine | GCD queue (iOS) | Swift actor / Task | JS Web Worker |
| --- | --- | --- | --- | --- | --- |
| Shared memory | No (copy or transfer) | Yes | Yes | Yes, actor-protected | No (structured clone or transfer) |
| Data races possible | No in Dart code | Yes, needs locks or confinement | Yes, needs serial queues or locks | Checked by the compiler (Sendable) | No |
| Creation cost | Moderate; amortise with long-lived workers | Thread high, coroutine very low | Queue low, threads pooled | Task very low | High |
| Communication | Ports, messages | Shared objects, channels, Flow | Closures over shared state | `await` across actor boundary | `postMessage` |
| Scheduling | One event loop per isolate | Preemptive threads; coroutines on dispatchers | System thread pool | Cooperative thread pool | One event loop per worker |

The closest analogy is Web Workers or the actor model without shared memory. A Kotlin coroutine or a Swift `Task` is not equivalent to an isolate; it is closer to a Dart `Future` running on one isolate.

## Code examples

### Parsing a large JSON payload off the UI isolate

```dart
import 'dart:convert';
import 'dart:isolate';

final class Product {
  const Product({required this.id, required this.title, required this.priceMinor});

  factory Product.fromJson(Map<String, Object?> json) => Product(
        id: json['id']! as String,
        title: json['title']! as String,
        priceMinor: json['price_minor']! as int, // money in minor units, never a double
      );

  final String id;
  final String title;
  final int priceMinor;
}

/// Decode AND map in the worker, so only typed objects cross back,
/// and the transfer is free thanks to Isolate.exit inside Isolate.run.
Future<List<Product>> parseProducts(String body) {
  return Isolate.run(() {
    final decoded = jsonDecode(body) as List<Object?>;
    return [
      for (final item in decoded) Product.fromJson(item! as Map<String, Object?>),
    ];
  }, debugName: 'parseProducts');
}
```

The closure only captures `body`, a string, which is cheap to share. If it captured `this` from a repository holding an open `Socket` or a `ReceivePort`, the call would fail with "Illegal argument in isolate message: object is unsendable". If everything in the repository happens to be sendable, it silently copies the whole object graph instead.

### `compute` in Flutter

```dart
import 'package:flutter/foundation.dart';

List<int> _histogram(List<int> pixels) {
  final buckets = List<int>.filled(256, 0);
  for (final p in pixels) {
    buckets[p & 0xFF]++;
  }
  return buckets;
}

Future<List<int>> histogram(List<int> pixels) => compute(_histogram, pixels);
```

`compute` predates `Isolate.run` and now delegates to it. Prefer `Isolate.run` in pure Dart packages; `compute` is still fine in Flutter code and is the one that also works on web (synchronously on the main thread).

### Image processing with transferable input

```dart
import 'dart:isolate';
import 'dart:typed_data';

import 'package:image/image.dart' as img;

/// Resizes an image and re-encodes it as JPEG in a worker isolate.
Future<Uint8List> resizeForUpload(Uint8List original, {int maxWidth = 1280}) {
  // One copy here; sending and materializing in the worker add none.
  final transferable = TransferableTypedData.fromList([original]);
  return Isolate.run(() {
    final bytes = transferable.materialize().asUint8List();
    final decoded = img.decodeImage(bytes);
    if (decoded == null) throw const FormatException('Unsupported image');
    final resized = decoded.width > maxWidth
        ? img.copyResize(decoded, width: maxWidth)
        : decoded;
    return img.encodeJpg(resized, quality: 80);
  });
}
```

For a single hop this is no cheaper than capturing the `Uint8List` directly, which is also copied once. `TransferableTypedData` pays off when the bytes are forwarded through several isolates or built from many chunks.

### A long-lived worker with a handshake and request IDs

```dart
import 'dart:async';
import 'dart:isolate';

/// A worker that keeps state (here, a parsed search index) between requests.
final class SearchWorker {
  SearchWorker._(this._responses, this._commands) {
    _responses.listen(_handleResponse);
  }

  final ReceivePort _responses;
  final SendPort _commands;
  final _pending = <int, Completer<List<String>>>{};
  int _nextId = 0;
  bool _closed = false;

  /// Two-way handshake: the worker sends back its own SendPort first.
  static Future<SearchWorker> spawn(List<String> corpus) async {
    final initPort = RawReceivePort();
    final connection = Completer<(ReceivePort, SendPort)>.sync();
    initPort.handler = (Object? message) {
      final commandPort = message! as SendPort;
      connection.complete((ReceivePort.fromRawReceivePort(initPort), commandPort));
    };
    try {
      await Isolate.spawn(_workerMain, (initPort.sendPort, corpus), debugName: 'search');
    } on Object {
      initPort.close();
      rethrow;
    }
    final (receivePort, sendPort) = await connection.future;
    return SearchWorker._(receivePort, sendPort);
  }

  Future<List<String>> search(String query) {
    if (_closed) throw StateError('Worker is closed');
    final id = _nextId++;
    final completer = Completer<List<String>>.sync();
    _pending[id] = completer;
    _commands.send((id, query)); // request IDs let responses arrive in any order
    return completer.future;
  }

  void _handleResponse(Object? message) {
    final (int id, Object result) = message! as (int, Object);
    final completer = _pending.remove(id)!;
    if (result is RemoteError) {
      completer.completeError(result);
    } else {
      completer.complete(result as List<String>);
    }
    if (_closed && _pending.isEmpty) _responses.close();
  }

  void close() {
    if (_closed) return;
    _closed = true;
    _commands.send('shutdown');
    if (_pending.isEmpty) _responses.close();
  }

  // Runs in the worker isolate.
  static void _workerMain((SendPort, List<String>) args) {
    final (replyPort, corpus) = args;
    // Expensive one-time setup lives here and is reused for every request.
    final index = {for (final doc in corpus) doc: doc.toLowerCase()};

    final commands = ReceivePort();
    replyPort.send(commands.sendPort); // complete the handshake

    commands.listen((Object? message) {
      if (message == 'shutdown') {
        commands.close(); // no open ports left: the isolate exits
        return;
      }
      final (int id, String query) = message! as (int, String);
      try {
        final q = query.toLowerCase();
        final hits = [
          for (final MapEntry(:key, :value) in index.entries)
            if (value.contains(q)) key,
        ];
        replyPort.send((id, hits));
      } catch (e, s) {
        replyPort.send((id, RemoteError(e.toString(), s.toString())));
      }
    });
  }
}
```

The pattern comes straight from the official isolate guide: a `RawReceivePort` for the handshake, request IDs mapped to completers, errors sent back as `RemoteError`, and an explicit shutdown message so ports are closed and the isolate can exit.

### A minimal pool

```dart
/// Distributes jobs across N long-lived workers.
final class SearchPool {
  SearchPool._(this._workers);

  final List<SearchWorker> _workers;
  int _next = 0;

  static Future<SearchPool> spawn(List<String> corpus, {int size = 2}) async {
    final workers = await Future.wait([
      for (var i = 0; i < size; i++) SearchWorker.spawn(corpus),
    ]);
    return SearchPool._(workers);
  }

  Future<List<String>> search(String query) {
    final worker = _workers[_next];
    _next = (_next + 1) % _workers.length; // round robin; a real pool tracks load
    return worker.search(query);
  }

  void close() {
    for (final w in _workers) {
      w.close();
    }
  }
}
```

Size a pool from the device: mobile CPUs have a few big cores, the UI and raster threads need some of them, and each worker keeps its own copy of its state. Two workers is a common ceiling on phones.

### Platform channels from a background isolate

```dart
import 'dart:isolate';

import 'package:flutter/services.dart';
import 'package:shared_preferences/shared_preferences.dart';

Future<void> exportInBackground() async {
  // The token must be obtained on the root isolate.
  final token = RootIsolateToken.instance!;
  await Isolate.run(() async {
    // Wire this isolate to the engine so method channels work here.
    BackgroundIsolateBinaryMessenger.ensureInitialized(token);
    final prefs = await SharedPreferences.getInstance();
    final lastSync = prefs.getString('last_sync');
    // ... heavy export work that also needs plugin access ...
    return lastSync;
  });
}
```

Without `ensureInitialized`, any platform channel call from the worker throws because there is no binary messenger. Plugins that push events to Dart (event channels, for example Firestore snapshots), because messages started by the host always go to the root isolate, plugins that need an `Activity`, a view, or the UI thread, and plugins that keep Dart-side state in static fields initialised in `main`, still will not work. Plugins built on FFIgen or JNIgen (stable since Flutter 3.50) call native code directly through FFI, which removes the channel round trip; check each plugin's own guidance on isolate use.

## Pitfalls and interview traps

> [!TRAP]
> "Use an isolate for network calls so they don't block the UI." HTTP, async file I/O and channel-based databases such as sqflite are already asynchronous; the waiting happens outside Dart. (Synchronous FFI databases such as `sqlite3` are the exception: their queries run on the calling isolate, which is why drift offers `NativeDatabase.createInBackground`.) An isolate only helps with **CPU** work around the I/O, such as decoding a very large response. Moving the call itself adds spawn and copy cost for nothing.

> [!TRAP]
> "`compute` requires a top-level or static function." That was true before isolate groups. Today closures work as long as everything they capture is sendable. The real trap is capturing `this` or a `BuildContext` by accident, which drags in unsendable objects or a huge graph.

> [!TRAP]
> Returning a huge decoded `Map` from an isolate and then mapping it to models on the UI isolate keeps most of the cost on the UI isolate. Do the model mapping inside the worker, so the result is ready to use, and let `Isolate.exit` transfer it.

> [!WARNING]
> Singletons, service locators and plugin registrations from `main` do not exist in a spawned isolate. Code that calls `GetIt.I<ApiClient>()` inside `Isolate.run` will fail. Pass the data in, not the services.

> [!TRAP]
> "Isolates work on Flutter web." `dart:isolate` is not available on the web. `compute` falls back to running on the main thread, so heavy work still janks there; use Web Workers through JS interop if web performance matters.

## Interview questions

### Q1. What is an isolate and how is it different from a thread?

An isolate is an independent Dart execution context with its own heap, event loop and thread of execution. Unlike threads, isolates share no mutable memory, so there are no data races and no need for locks in Dart code. They communicate only through ports by message passing. A thread is just a flow of execution over shared memory; an isolate is closer to a lightweight process or a Web Worker.

### Q2. What happens to the data you send between isolates?

`SendPort.send` deep-copies the object graph into the receiver's heap, except deeply immutable objects that can be shared by reference within an isolate group. Copying costs time proportional to graph size on the sender. To avoid it, return results with `Isolate.exit` (used by `Isolate.run`), which transfers ownership without copying, or wrap bytes in `TransferableTypedData`, which copies once and then moves freely. Objects tied to native resources, such as sockets and receive ports, cannot be sent at all.

### Q3. `Isolate.run`, `compute` or `Isolate.spawn`: which do you choose?

`Isolate.run` for a single computation in Dart code: simplest API, closures allowed, result transferred for free, errors rethrown in the caller. `compute` is the Flutter wrapper with the same behaviour and a web fallback. `Isolate.spawn` when the worker should live across many requests, keep expensive state (a loaded model, an index, a database connection via FFI), or stream results back. The trade-off is boilerplate: ports, handshake, request IDs, shutdown.

### Q4. How do you set up two-way communication with a spawned isolate?

Create a receive port in the main isolate and pass its `SendPort` as the spawn argument. The worker creates its own `ReceivePort` and sends that port's `SendPort` back as its first message. Now each side has a `SendPort` to the other. For concurrent requests, tag each message with an ID and keep a map from ID to `Completer`, so replies can arrive in any order. Send errors back as `RemoteError` or a result type, and define a shutdown message that closes the worker's ports so it exits.

### Q5. What are isolate groups and why do they matter?

An isolate group is a set of isolates running the same program. Isolates spawned with `Isolate.spawn` join their parent's group. They share code and VM structures, so spawning is far cheaper than starting a separate program, immutable objects can be shared without copying, closures can be sent, and `Isolate.exit` can pass a result without copying. Each isolate still has its own logical heap and cannot see the others' objects, so the safety model is unchanged.

### Q6. When should you NOT use an isolate?

When the work is I/O-bound (network, async disk and database calls) because it is already asynchronous. When the input or output is small, because spawn and copy overhead exceed the work: decoding a 5 KB JSON response on the UI isolate takes well under a millisecond. When the work needs `BuildContext`, `dart:ui` rendering, or a plugin that sends events back to Dart. When you would need to send huge mutable state back and forth on every step. The rule is to profile first: if a single operation takes more than a few milliseconds on a mid-range device, or shows up as a UI-thread spike in DevTools, it is a candidate.

> [!SENIOR]
> Frame it as a budget: at 120 Hz the UI thread has about 8 ms per frame for everything, so a 6 ms parse is not "small". Combine that with the cost model (spawn, copy in, copy out) and you can justify the decision with numbers. That is what interviewers want, rather than "isolates for heavy work".

### Q7. How do background isolates call platform plugins?

Get `RootIsolateToken.instance` on the root isolate, pass it to the worker, and call `BackgroundIsolateBinaryMessenger.ensureInitialized(token)` there. After that, method channel calls from the worker reach the platform. Limits remain: event channels and other host-to-Dart messages only reach the root isolate, plugins that need an activity, a view, the main isolate's state or UI-thread-only APIs still fail, and every plugin must be checked individually. FFI-based plugins (FFIgen, JNIgen) can be called from any isolate as long as the native API itself is thread-safe.

### Q8. How expensive is spawning an isolate and how do you amortise it?

Much cheaper than before isolate groups, but not free: the VM creates a new isolate with its own event loop, runs the entry point, and copies the arguments. For a handful of operations that is negligible; for hundreds of small jobs per second it dominates. Amortise with a long-lived worker or a small pool, and batch small jobs into one message.

### Q9. How would you build an isolate pool?

Spawn a fixed number of long-lived workers at startup or lazily on first use, each with the handshake and request ID protocol. Dispatch jobs round-robin or to the worker with the fewest in-flight requests. Add backpressure with a bounded queue, cancellation by dropping completers for jobs that are no longer needed, error handling that restarts a worker that crashed (`onError` and `onExit` ports), and a `close` that shuts everything down. Keep the pool small on mobile: the UI and raster threads need CPU time too, and each worker holds its own state in memory.

### Q10. Can isolates share memory at all?

Not Dart objects. They can share native memory through FFI: allocate with `malloc` or `calloc` from `package:ffi`, pass the address, and both isolates read and write through a `Pointer`. You then own synchronisation and lifetime, exactly as in C. `TransferableTypedData` and `Isolate.exit` are transfers of ownership, not sharing. For almost every app, copying or transferring is the right answer and shared native memory is reserved for things like a native audio or ML engine.

### Q11. How do errors in an isolate reach the caller?

With `Isolate.run` and `compute`, an exception thrown in the worker is rethrown from the returned future, with a remote stack trace. With `Isolate.spawn`, uncaught errors kill the isolate by default (`errorsAreFatal: true`) and are delivered only if you passed an `onError` port; pass `onExit` too, so pending requests can fail instead of hanging forever. In a request-response worker, catch per request and send a `RemoteError` back.

### Q12. Since the UI isolate now runs on the platform thread, do isolates matter less?

No. Merged threads change where the UI isolate runs, not how much work it can do per frame. Heavy Dart work on the UI isolate now also blocks the platform's main thread, which makes long computations even more visible (native UI and system gestures stall too). Isolates remain the way to get CPU work off that thread.

## Problem solving

### Problem 1: Responsive search over 200,000 records

A screen filters 200,000 records on every keystroke. Filtering takes 40 ms on a mid-range Android phone and the text field stutters. Design the fix.

#### Solution

1. Debounce input (about 250 ms) so filtering does not run on every keystroke.
2. Move filtering to a **long-lived worker** that holds the records, so they are copied once at startup instead of once per query.
3. Tag requests with IDs and ignore any response that is not for the latest query, or use the `SearchWorker` pattern above with a "latest request wins" check in the caller.
4. Return only what the UI needs: IDs or the first page of results, not 200,000 objects.
5. Measure in profile mode: the UI thread should show no long slices while typing.

```dart
final class SearchController {
  SearchController(this._worker);

  final SearchWorker _worker;
  int _latest = 0;

  Future<List<String>?> onQuery(String query) async {
    final ticket = ++_latest;
    try {
      final results = await _worker.search(query);
      // A newer query was issued while we waited: drop this result.
      return ticket == _latest ? results.take(50).toList() : null;
    } on Object {
      if (ticket != _latest) return null; // an old query's error is stale too
      rethrow;
    }
  }
}
```

### Problem 2: Spot the bug

```dart
class ReportService {
  ReportService(this._db);
  final AppDatabase _db;

  Future<String> buildCsv() => Isolate.run(() {
        final rows = _db.allRowsSync();
        return rows.map((r) => r.join(',')).join('\n');
      });
}
```

#### Solution

The closure uses `_db`, which captures `this`, so the whole `ReportService` and its `AppDatabase` (likely holding a native handle) must be sent to the worker. Either it fails as unsendable, or a copy of the database object is made in the worker that is not connected to anything. Read the rows on the main isolate (asynchronously), then send only the data:

```dart
Future<String> buildCsv() async {
  final rows = await _db.allRows(); // I/O stays async on the main isolate
  return Isolate.run(() => rows.map((r) => r.join(',')).join('\n'));
}
```

If the database supports opening a second connection by path (for example via FFI), pass the path, not the object, and open it inside the worker.

## Recap

- Isolate = own heap, own event loop, no shared mutable state; communication only by messages.
- Messages are deep-copied, except immutable shared objects; `Isolate.exit` avoids the copy; `TransferableTypedData` pays for one and then moves freely.
- Sockets, receive ports, finalizers and similar native-backed objects cannot be sent.
- `Isolate.run` for one-offs, `compute` in Flutter (main thread on web), `Isolate.spawn` for long-lived workers.
- Worker protocol: handshake with `SendPort`, request IDs to completers, `RemoteError`, shutdown message.
- `BackgroundIsolateBinaryMessenger.ensureInitialized(RootIsolateToken)` enables platform channels in workers.
- Isolate groups make spawning cheaper and allow sending closures; statics and singletons are still per isolate.
- Do not isolate I/O or tiny jobs; profile and use the frame budget to justify the move.
- No `dart:isolate` on web.
