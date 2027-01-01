---
title: Memory Management & Garbage Collection
summary: The Dart VM heap per isolate, the generational scavenger and mark-sweep/compact collectors, why widgets are cheap, real Flutter leak patterns, weak references and finalizers, tooling, and how it compares to ARC and ART.
level: senior
tags: [dart, memory, garbage-collection, isolates, leaks, devtools, performance]
checked: 2026-12-23
---

## Overview

The log showed "setState() called after dispose()", so somebody added a check. It has been quiet since then:

```dart
void initState() {
  super.initState();
  Session.instance.addListener(_onSession);
}

void _onSession() {
  if (!mounted) return; // fixes the log
  setState(() {});
}
```

Months later, a heap snapshot taken after opening and closing the chat ten times shows ten `_ChatScreenState` objects. `dispose` ran for all of them, but it never called `removeListener`. The session object lives as long as the app, and its listener list still points to every closed screen. The error was the only visible sign of the leak, and the check removed it.

So why did the garbage collector not help? Dart uses a **tracing, generational** collector. You never free memory yourself; the VM finds objects that are no longer reachable from roots (stacks, globals, handles held by the engine) and reclaims them. Flutter's design leans hard on this: every frame can create thousands of short-lived widget objects, and that is fine because the young-generation collector is built for exactly that pattern.

Senior interviews test three things: **why** Flutter's rebuild model is affordable, how you find **real leaks** (undisposed controllers, forgotten listeners, closures capturing `State`) with tooling, and how Dart's GC **compares** with ARC on iOS and ART on Android, because that shapes plugin and FFI code.

## How it works under the hood

### Heaps and isolates

Each **isolate** is logically an independent heap with its own event loop: no mutable object is ever shared between isolates, so your Dart code needs no locks. Since Dart 2.15, isolates started with `Isolate.spawn` belong to the same **isolate group** and share one VM-managed heap and compiled code, so a stop-the-world GC pause stops every isolate in the group. That makes spawning cheaper and lets `Isolate.exit` hand its result to the receiving isolate without copying, but the programming model is unchanged: mutable Dart objects are not shared, messages are copied (except immutable objects such as strings, which are passed by reference, and transfers like `Isolate.exit` and `TransferableTypedData`), and each isolate sees its own globals and singletons.

Large memory in Flutter apps often lives **outside** the Dart heap: decoded images, textures, platform views and native buffers are owned by the engine or the OS and referenced from small Dart handle objects. The Dart heap size alone does not tell you the app's memory footprint.

### Generational hypothesis

Most objects die young. Widgets, closures, iterators, temporary strings and `Future`s usually become garbage within one frame. Dart splits the heap into two generations tuned for different lifetimes.

```mermaid
flowchart LR
  A["Allocation - bump pointer"] --> B["New space - semi-space"]
  B --> C{"Survives scavenges?"}
  C -->|"No"| D["Reclaimed for free"]
  C -->|"Yes"| E["Promoted to old space"]
  E --> F["Concurrent marking"]
  F --> G["Sweep - free list"]
  F --> H["Compact - occasional, defragments"]
```

### Young generation: the scavenger

- New space is split into two halves (**semi-spaces**). Allocation is a **bump pointer**: check that there is room, advance a pointer, write the header. That is a handful of instructions, which is why creating objects in Dart is very cheap.
- When the active half fills up, the **scavenger** runs. It starts from the roots and **copies** every live object to the other half, then swaps roles. Dead objects are never visited: their space is reclaimed simply by resetting the pointer.
- The cost of a scavenge is proportional to the number of **live** objects, not the number allocated. A frame that allocates 10,000 widgets that are all dead by the next scavenge costs almost nothing to collect.
- Objects that survive scavenges are **promoted** to old space. The scavenge is a short stop-the-world pause, and the VM runs it in parallel on several helper threads.

### Old generation: mark-sweep and mark-compact

- Long-lived objects (the element tree, render objects, caches, services) live in old space.
- The collector **marks** everything reachable from roots, mostly **concurrently** with your Dart code on helper threads, with a short final pause to finish.
- It then **sweeps** unmarked memory into free lists for reuse.
- Because sweeping leaves holes, the VM occasionally runs **mark-compact**, which slides live objects together to fight fragmentation. Compaction pauses are longer, so the VM does it rarely.

### Write barriers

Two problems need help from the code that stores pointers:

1. When an old object starts pointing to a young object, the scavenger must treat that old object as a root, without scanning all of old space. A **write barrier** on pointer stores records such old objects in a remembered set (the store buffer).
2. During concurrent marking, your code keeps mutating the object graph. The barrier also makes sure newly stored references are not missed by the marker.

Barriers add a small cost to every pointer store into a heap object. The compiler removes them where it can prove they are unnecessary, for example when storing into an object that was just allocated in new space.

### Flutter and idle-time GC

After the engine finishes a frame and there is time left before the next vsync, it notifies the Dart VM that it is **idle**, with a deadline. The VM uses that window to run collection work that would otherwise pause later, which helps keep GC out of the frame budget. You can still cause jank by promoting huge numbers of objects to old space (for example by retaining large lists every frame) or by triggering big compactions.

### Why rebuilding widgets is cheap

- Widgets are small, immutable configuration objects. Creating one is a bump allocation.
- They become garbage after the next build, so they die in new space and are collected for close to nothing.
- The expensive, long-lived objects (elements, render objects, layers) are **reused** across frames, not recreated. The widget layer is deliberately designed to be disposable.
- `const` widgets avoid even the allocation, since the instance is canonicalized at compile time.

### Where leaks come from in Flutter

A leak in a GC language means an object you no longer need is still **reachable**. Typical roots that keep Flutter objects alive too long:

| Pattern | What stays alive | Fix |
| --- | --- | --- |
| `AnimationController`, `TextEditingController`, `ScrollController`, `FocusNode` not disposed | A running ticker, the focus tree or a listener on another object can hold it (one referenced only by its `State` is collected with it, but skipping `dispose` is still a bug) | `dispose()` in `State.dispose` |
| `StreamSubscription` not cancelled | The subscription keeps the closure, which keeps the `State` | Cancel in `dispose`, or use `StreamBuilder` / state management that owns the subscription |
| Listener added to a long-lived object (singleton, `ChangeNotifier` service, `WidgetsBinding`) and never removed | The listener closure and the `State` it captures | Remove in `dispose`; store the callback so the same object is removed |
| Closure capturing `BuildContext` or `State` stored in a global, a timer or a pending `Future` | The `State` or element and everything it references | Cancel timers, check `context.mounted` after `await`, avoid storing UI callbacks in services |
| Unbounded global caches (`Map` in a singleton) | Every entry forever | Size limits, LRU eviction, TTL, clearing on logout |
| Image cache with full-resolution decodes | Native decoded bitmaps, tens of MB each | `cacheWidth`/`cacheHeight` or `ResizeImage`, tune `imageCache.maximumSizeBytes` |
| Retained routes or `IndexedStack` pages | All their state and images | Keep only what needs to survive; use `AutomaticKeepAlive` selectively |

### Weak references, finalizers and Expando

- `WeakReference<T>` holds a target without keeping it alive; `target` returns `null` after the object is collected. Useful for caches that should not prevent collection.
- `Finalizer<T>` runs a callback some time after an attached object becomes unreachable. Use it as a **safety net** for releasing resources, never as the primary cleanup, because the timing is unpredictable and callbacks may not run at all, for example when the isolate shuts down.
- `NativeFinalizer` (in `dart:ffi`) calls a native function when a Dart object is collected and is the right tool for freeing native memory owned by an FFI wrapper.
- `Expando<T>` attaches extra data to an object without modifying its class and without keeping the object alive, like a weak-keyed map.

### Tooling

- **DevTools Memory view**: a memory chart over time, an allocation profile per class, heap snapshots with diffing between two points in time, and instance tracing to see which code allocated objects. The standard workflow is: snapshot, perform the action (open and close a screen a few times), force GC, snapshot again, diff, and look for classes whose instance count only grows.
- **Retaining paths**: inspect a leaked instance to see the chain of references from a root that keeps it alive. That chain is the bug.
- **leak_tracker**: the Flutter team's leak detection library. With its Flutter testing integration, widget tests can fail when a disposable object (such as a controller) is garbage-collected without being disposed, or stays reachable long after it was disposed.
- **Platform tools**: Xcode Instruments and the Android Studio memory profiler show the whole process, including native image and texture memory that the Dart heap does not.

### Comparison with iOS and Android

| Aspect | Dart VM | iOS (Swift and Objective-C, ARC) | Android (Kotlin on ART) |
| --- | --- | --- | --- |
| Strategy | Tracing, generational (copying young gen, mark-sweep and compact old gen) | Reference counting inserted by the compiler | Tracing, concurrent and compacting: generational mark-compact on current versions, concurrent copying on older ones |
| When memory is freed | When GC runs, non-deterministic | Immediately when the count hits zero, deterministic | When GC runs, non-deterministic |
| Reference cycles | Collected automatically | Leak unless broken with `weak` or `unowned` | Collected automatically |
| Typical leak | Reachable from a global, long-lived listener or pending closure | Retain cycles, especially closures capturing `self` | Static or long-lived references to an `Activity` or `Context` |
| Per-object overhead | Allocation is a bump pointer; collection cost tracks live objects | Atomic increments and decrements on every retain and release | Similar to Dart: cheap allocation, cost tracks live objects |
| Main tooling | DevTools memory, leak_tracker | Instruments (Leaks, Allocations), memory graph debugger | Android Studio profiler, LeakCanary |

## Code examples

### A screen that leaks, and the fixed version

```dart
// A long-lived service, e.g. registered once in DI.
class LocationService extends ChangeNotifier {
  LocationService._();
  static final instance = LocationService._();
  double lat = 0;
  double lng = 0;
}

class LeakyMapScreen extends StatefulWidget {
  const LeakyMapScreen({super.key});

  @override
  State<LeakyMapScreen> createState() => _LeakyMapScreenState();
}

class _LeakyMapScreenState extends State<LeakyMapScreen> {
  @override
  void initState() {
    super.initState();
    // LEAK: an anonymous closure is registered on a singleton and never removed.
    // The singleton keeps the closure, the closure keeps this State and all its fields, and after disposal setState throws.
    LocationService.instance.addListener(() => setState(() {}));
  }

  @override
  Widget build(BuildContext context) => Text('${LocationService.instance.lat}');
}

class FixedMapScreen extends StatefulWidget {
  const FixedMapScreen({super.key});

  @override
  State<FixedMapScreen> createState() => _FixedMapScreenState();
}

class _FixedMapScreenState extends State<FixedMapScreen> {
  late final StreamSubscription<int> _ticks;

  @override
  void initState() {
    super.initState();
    LocationService.instance.addListener(_onLocation); // method tear-off: compares equal on removal
    _ticks = Stream<int>.periodic(const Duration(seconds: 1), (i) => i).listen((_) {});
  }

  void _onLocation() {
    if (mounted) setState(() {});
  }

  @override
  void dispose() {
    LocationService.instance.removeListener(_onLocation); // break the reference from the singleton
    _ticks.cancel(); // stop the periodic timer and release the closure
    super.dispose();
  }

  @override
  Widget build(BuildContext context) => Text('${LocationService.instance.lat}');
}
```

The snippet assumes `import 'dart:async';` for `StreamSubscription`.

### Async gaps and BuildContext

```dart
class SaveButton extends StatelessWidget {
  const SaveButton({super.key, required this.save});

  final Future<void> Function() save;

  @override
  Widget build(BuildContext context) {
    return FilledButton(
      onPressed: () async {
        await save(); // the screen may be popped while this runs
        if (!context.mounted) return; // do not touch a dead context
        ScaffoldMessenger.of(context).showSnackBar(const SnackBar(content: Text('Saved')));
      },
      child: const Text('Save'),
    );
  }
}
```

Checking `context.mounted` prevents using a disposed element. To avoid *keeping* the subtree alive for the whole duration of a slow request, keep long operations in a view model or Bloc that outlives the widget, and let the widget only observe results.

### A weak cache with WeakReference and a Finalizer safety net

```dart
class Thumbnail {
  Thumbnail(this.key, this.bytes);
  final String key;
  final List<int> bytes;
}

class WeakThumbnailCache {
  final _entries = <String, WeakReference<Thumbnail>>{};

  // Removes map entries whose thumbnails were collected.
  late final Finalizer<String> _cleanup = Finalizer<String>((key) {
    final ref = _entries[key];
    if (ref != null && ref.target == null) _entries.remove(key);
  });

  Thumbnail? get(String key) => _entries[key]?.target; // null once collected

  void put(Thumbnail thumb) {
    _entries[thumb.key] = WeakReference(thumb);
    _cleanup.attach(thumb, thumb.key, detach: thumb); // callback gets the key, not the object
  }
}
```

The finalizer token is the key, not the `Thumbnail`: a finalizer callback that referenced the object would keep it alive forever.

### Expando: attach data without owning the object

```dart
final _renderCount = Expando<int>('renderCount');

void recordRender(Object element) {
  _renderCount[element] = (_renderCount[element] ?? 0) + 1; // does not keep element alive
}
```

### Controlling image memory

```dart
class Avatar extends StatelessWidget {
  const Avatar({super.key, required this.url});
  final String url;

  @override
  Widget build(BuildContext context) {
    final dpr = MediaQuery.devicePixelRatioOf(context);
    return Image.network(
      url,
      width: 48,
      height: 48,
      cacheWidth: (48 * dpr).round(), // decode at display size, not the 4000px original
      fit: BoxFit.cover,
    );
  }
}

void configureImageCache() {
  final cache = PaintingBinding.instance.imageCache;
  cache.maximumSizeBytes = 80 << 20; // about 80 MB of decoded images
  cache.maximumSize = 300; // number of entries
}
```

A 4000 by 3000 photo decodes to about 48 MB of RGBA pixels. Decoding a 48-pixel avatar at full size is one of the most common real memory problems in Flutter feeds.

## Pitfalls and interview traps

> [!TRAP]
> "Dart has a GC, so Flutter apps cannot leak." They leak whenever something long-lived still references something that should be gone: a singleton's listener list, a subscription that was never cancelled, a global map. GC only frees what is unreachable.

> [!TRAP]
> "Creating a new widget every build is expensive, so cache widgets in fields." Widgets are bump-allocated and die young, which the scavenger handles almost for free. Caching an instance does let Flutter skip an identical subtree, but it shows stale data if you forget to refresh it. Reach for `const` and good rebuild scoping first.

> [!TRAP]
> Relying on `Finalizer` to close files, sockets or database handles. Finalizers run late or never. Use explicit `close`/`dispose` APIs, and keep finalizers only as a safety net and for native memory through `NativeFinalizer`.

> [!WARNING]
> The DevTools Dart heap can look small while the app is killed for memory. Decoded images, GPU textures, video buffers and platform views live in native memory. Check the whole process with Instruments or the Android profiler, and resize images at decode time.

> [!TRAP]
> "Isolates share memory because they are in the same process." Since Dart 2.15 isolates in one group share heap infrastructure, but mutable Dart objects are never shared. Messages are copied, apart from immutable objects such as strings and explicit transfers such as `Isolate.exit` results and `TransferableTypedData`. Each isolate has its own globals.

> [!SENIOR]
> Memory is an operational metric, not only a debugging topic. Track memory and out-of-memory terminations per release in your crash and performance tooling, run a "open and close every main screen N times" leak test in CI with `leak_tracker` on widget tests, and budget image memory for feed-heavy screens. For Add-to-App, decide explicitly whether a pre-warmed `FlutterEngine` is worth its resident memory on low-end Android devices.

## Interview questions

### Q1. How does garbage collection work in Dart?

The Dart VM uses a generational tracing collector. New objects are bump-allocated in new space, which is collected by a parallel, copying **scavenger**: it copies live objects to the other semi-space and discards the rest without visiting them, so cost is proportional to survivors. Objects that survive are promoted to old space, which is collected with mostly **concurrent marking** followed by **sweeping** into free lists, and occasional **compaction** to reduce fragmentation. Write barriers track old-to-new pointers and keep concurrent marking correct.

### Q2. Why is it fine for Flutter to rebuild thousands of widgets per frame?

Widgets are small immutable objects that are bump-allocated and become garbage almost immediately. The scavenger's cost depends on live objects, so dead widgets are reclaimed nearly for free. The expensive objects, elements and render objects, are long-lived and reused across frames. Add `const` widgets, which are not allocated at runtime at all, and idle-time GC scheduled between frames, and the rebuild model stays cheap. What is not cheap is doing heavy work inside `build`, which is a different problem from allocation.

### Q3. What is the generational hypothesis and how does Dart exploit it?

The observation that most objects die young. Dart allocates everything in a small young generation collected often by a copying scavenger that only touches survivors, and moves long-lived objects to an old generation collected rarely with mark-sweep-compact. Each collector is tuned for its population: the young one for speed with many dead objects, the old one for large, mostly live heaps.

### Q4. Does each isolate have its own heap?

Logically yes: no mutable Dart object is shared between isolates, and each isolate has its own globals and event loop. Since Dart 2.15, isolates spawned with `Isolate.spawn` form an isolate group that physically shares one garbage-collected heap and the code. The collector works per group, so a heavy allocator in one isolate can cause short GC pauses in the others. The group also makes spawning cheaper and allows `Isolate.exit` to pass its result without copying. Normal `SendPort` messages are still deep-copied, except immutable objects such as strings, and `TransferableTypedData` lets you move large byte buffers without a copy.

### Q5. What are the most common memory leaks in Flutter apps?

Controllers, focus nodes and animation controllers that are never disposed; stream subscriptions that are never cancelled; listeners added to long-lived objects such as singletons, `WidgetsBinding` or app-wide `ChangeNotifier`s and never removed; timers and pending futures whose closures capture `State` or `BuildContext`; unbounded caches in services; and image memory from decoding large images at full resolution. The root cause is always a reference from a long-lived object to a short-lived one.

### Q6. How do you find a leak in practice?

Reproduce with a repeatable action, such as opening and closing a screen ten times. In DevTools Memory, take a snapshot before, perform the action, trigger GC, take another snapshot and diff. Look for classes whose instance count grows with each repetition (`_MyScreenState`, controllers, images). Inspect an instance's retaining path to see which root holds it, which points directly to the missing `dispose` or `removeListener`. Then add a regression guard: `leak_tracker` integration in widget tests catches undisposed disposables automatically. For native memory, confirm with Instruments or the Android Studio profiler.

### Q7. What are `WeakReference`, `Finalizer` and `Expando` for?

`WeakReference` lets you reference an object without keeping it alive, which suits caches of expensive but recreatable objects. `Finalizer` runs a callback after an attached object is collected, as a safety net for cleanup, with no timing guarantees. `NativeFinalizer` from `dart:ffi` frees native resources when an FFI wrapper is collected. `Expando` attaches data to objects you do not own without retaining them. None of them replace explicit `dispose`.

### Q8. Why should you check `context.mounted` after an `await`, and is that a memory issue?

After an `await`, the widget may have been removed, so its `BuildContext` refers to a defunct element; using it throws or does the wrong thing. `context.mounted` guards against that. Memory-wise, the pending closure also keeps the element and state alive until the future completes, which for slow or never-completing futures behaves like a leak. The architectural fix is to run long operations in a view model, Bloc or notifier that outlives the screen and to let the widget subscribe to results.

### Q9. How does the image cache affect memory?

`PaintingBinding.instance.imageCache` holds decoded images, limited by count (`maximumSize`) and bytes (`maximumSizeBytes`). Decoded bitmaps live in native memory and can be huge: width times height times 4 bytes. Decoding at display size with `cacheWidth`/`cacheHeight` or `ResizeImage` is the single biggest win. For image-heavy feeds you may tune the cache limits, evict on memory pressure (`didHaveMemoryPressure` in `WidgetsBindingObserver`), and avoid keeping off-screen pages alive.

### Q10. How does Dart's memory management compare with ARC on iOS?

ARC counts references at compile-inserted retain and release points and frees an object deterministically when its count reaches zero. It costs atomic operations on every retain and release and leaks reference cycles unless you break them with `weak` or `unowned`, which is why Swift closures use `[weak self]`. Dart traces reachability: freeing is non-deterministic, but cycles are collected automatically and allocation is very cheap. In Dart you do not worry about cycles; you worry about long-lived roots holding short-lived objects. When writing iOS plugins or FFI code, both models meet: Dart objects holding native handles need explicit release or a `NativeFinalizer`.

### Q11. How does it compare with Android?

Kotlin on ART also uses a tracing, generational, concurrent collector, so the mental model is similar to Dart: cheap allocation, cycles collected, leaks come from long-lived references. The classic Android leak, a static or singleton reference to an `Activity` or `Context`, has a direct Flutter equivalent: a singleton holding a `State` or `BuildContext` through a listener. In Add-to-App setups, remember that a cached `FlutterEngine` and its Dart heap live as long as you keep them, which is a deliberate memory-for-startup-time trade-off.

### Q12. What causes GC-related jank, and how do you avoid it?

Mostly old-space pressure: retaining large numbers of objects so they get promoted (for example building huge lists every frame and keeping them), parsing large JSON on the UI isolate, and big compactions. Avoid it by doing heavy parsing in `Isolate.run`, keeping long-lived data compact (typed lists instead of lists of boxed numbers, IDs instead of copies), paging lists instead of materializing everything, and reusing buffers in hot paths like custom painters. Profile mode with the DevTools performance and memory views shows GC events on the timeline, so you can confirm GC is actually the cause before optimizing.

## Problem solving

### Problem 1: Spot the leaks

```dart
class ChatScreenState extends State<ChatScreen> {
  final _controller = TextEditingController();
  late final StreamSubscription<Message> _sub;

  @override
  void initState() {
    super.initState();
    _sub = ChatService.instance.messages.listen((m) {
      setState(() => _messages.add(m));
    });
    Timer.periodic(const Duration(seconds: 30), (_) => _refreshPresence(context));
  }

  final _messages = <Message>[];

  void _refreshPresence(BuildContext context) {}

  @override
  Widget build(BuildContext context) => TextField(controller: _controller);
}
```

#### Solution

Three leaks and one crash risk:

1. `_controller` is never disposed.
2. `_sub` is never cancelled, so the singleton's stream keeps the closure and the whole `State` alive, and `setState` will be called after disposal.
3. The periodic `Timer` is never stored or cancelled and its closure captures the `State`, so it runs forever, keeps the `State` alive, and reading `context` after disposal throws.

```dart
class ChatScreenStateFixed extends State<ChatScreen> {
  final _controller = TextEditingController();
  final _messages = <Message>[];
  late final StreamSubscription<Message> _sub;
  late final Timer _presenceTimer;

  @override
  void initState() {
    super.initState();
    _sub = ChatService.instance.messages.listen((m) {
      if (!mounted) return;
      setState(() => _messages.add(m));
    });
    _presenceTimer = Timer.periodic(const Duration(seconds: 30), (_) => _refreshPresence());
  }

  void _refreshPresence() {} // no context needed

  @override
  void dispose() {
    _presenceTimer.cancel();
    _sub.cancel();
    _controller.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) => TextField(controller: _controller);
}
```

A senior follow-up: move the subscription and presence polling into a view model or Bloc scoped to the chat route, so the widget only renders state and lifecycle is owned in one place.

### Problem 2: Estimate the memory

A feed shows 50 posts, each with a 3000 by 2000 photo displayed at 360 by 240 logical pixels on a device with a pixel ratio of 3. Estimate decoded image memory with and without `cacheWidth`.

#### Solution

Full decode: 3000 x 2000 x 4 bytes = 24 MB per image; 50 images = 1.2 GB, far beyond the default 100 MB image cache, so the app thrashes the cache and risks being killed.

With `cacheWidth` at 360 x 3 = 1080 physical pixels, the height scales to 720: 1080 x 720 x 4 bytes is about 3.1 MB per image, roughly 155 MB for all 50, and only the visible and nearby ones need to be resident. Decoding at display size cuts memory by about 8 times and also makes decoding faster.

## Recap

- Dart uses tracing, generational GC: a parallel copying scavenger for new space, concurrent mark-sweep with occasional compaction for old space.
- Allocation is a bump pointer; scavenge cost tracks survivors, so short-lived widgets are nearly free.
- Write barriers maintain the remembered set and keep concurrent marking correct.
- Flutter tells the VM when frames are idle so GC work runs between frames.
- Isolates never share mutable Dart objects; isolate groups share infrastructure and enable zero-copy `Isolate.exit`.
- Leaks are reachability bugs: dispose controllers, cancel subscriptions and timers, remove listeners, bound caches.
- Check `context.mounted` after `await`; keep long work out of widgets.
- `WeakReference`, `Finalizer`, `NativeFinalizer`, `Expando` are tools, not substitutes for `dispose`.
- Use DevTools snapshots and diffs, retaining paths and `leak_tracker`; check native memory with platform profilers.
- ARC is deterministic but leaks cycles; Dart and ART trace and collect cycles but free non-deterministically.
