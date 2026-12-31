---
title: Streams
summary: Single-subscription and broadcast streams, controllers, subscriptions, async generators, transformations, backpressure, RxDart and streams inside BLoC.
level: core
tags: [dart, streams, async, rxdart, bloc]
checked: 2026-12-23
---

## Overview

The header of a chat screen says "Connecting" for ten minutes, while new messages keep arriving below it. The log shows that the connection was never in doubt:

```text
10:02:11.040  socket connected, status event sent
10:02:11.380  chat screen opened, listening to status
```

The status came from a `StreamController.broadcast()`. When the event was sent, nobody was listening, so it was dropped. The screen subscribed 340 ms later and waited for a second event that a healthy connection never sends. On a slower network the order can change, and the bug disappears. The code never said what a late listener should get.

A **`Stream<T>`** is an asynchronous sequence of events: zero or more data events, possibly error events, and at most one done event. Where a `Future` answers "what is the result?", a stream answers "what keeps happening?": location updates, socket messages, text field changes, download progress, database queries that re-emit on change.

| | One value | Many values |
| --- | --- | --- |
| **Synchronous** | `T` | `Iterable<T>` (pull: the consumer calls `moveNext`) |
| **Asynchronous** | `Future<T>` | `Stream<T>` (push: the producer emits when ready) |

Interviewers use streams to check subscription lifecycles (the source of many leaks), backpressure, single-subscription versus broadcast, and whether you add RxDart for a reason.

## How it works under the hood

### Streams are lazy

Creating a stream does nothing. Work starts when someone calls **`listen`**, which returns a **`StreamSubscription`**. The subscription is the live connection: it receives events, can be paused, resumed and cancelled. `await for`, `StreamBuilder`, `first`, `toList` and every transformation call `listen` internally.

### Single-subscription versus broadcast

| | Single-subscription | Broadcast |
| --- | --- | --- |
| Listeners | Exactly one, ever | Any number, at any time |
| Events before the first listener | Buffered by the controller | Dropped |
| Pause | Pauses the source (controller buffers, `onPause` fires) | Only the pausing listener buffers; others keep receiving |
| Typical sources | File reads, HTTP response bodies, `async*` functions | UI events, app-wide notifications, `StreamController.broadcast` |
| Second `listen` | `StateError: Stream has already been listened to` | Fine |
| Convert | `asBroadcastStream()` | Already broadcast |

Single-subscription streams model one ordered sequence that must not lose events. Broadcast streams model "whoever is listening now hears it".

### StreamController

A **`StreamController`** is the producer side. You `add`, `addError` and `close`; consumers listen to `controller.stream`.

- **Async controller** (default): `add` queues the event and delivery happens in a later microtask. Safe to call from anywhere, including from inside another listener.
- **Sync controller** (`sync: true`): `add` calls the listener immediately on the current stack. Faster and useful when you are already inside an asynchronous callback, but you must not add events from within the same stream's listener, and the listener runs before `add` returns, which surprises callers.
- Callbacks: `onListen` (start the expensive source here), `onPause` / `onResume` (single-subscription only), `onCancel` (stop the source, free resources). Broadcast controllers have `onListen` when the first listener arrives and `onCancel` when the last one leaves.

### How events travel

For an async controller, `add(value)` wraps the value in a pending-event object and appends it to the subscription's queue. If the queue was not already scheduled, it schedules a **microtask** that drains the queue and calls `onData` for each event. If the subscription is paused, the queue simply is not drained and the events stay buffered. Transformations like `map` and `where` create a new stream whose `listen` subscribes to the source and forwards transformed events; there is one subscription per layer of the chain.

```mermaid
flowchart LR
  P["Producer calls controller.add"] --> Q["Pending event queue"]
  Q --> M["Microtask drains queue"]
  M --> T["map / where subscription"]
  T --> L["Your onData callback"]
  L -. "pause" .-> Q
```

### async generators

An **`async*`** function returns a stream. Its body does not run until the stream is listened to. `yield value` emits one event, `yield* otherStream` forwards every event of another stream, `await` works as usual, and returning ends the stream. The body is paced by the listener: at a `yield`, if the subscription is paused, the generator suspends until it resumes; if it is cancelled, the generator stops at the next `yield` and runs its `finally` blocks.

### `await for` and backpressure

`await for (final x in stream)` subscribes, runs the loop body for each event and **pauses the subscription while the body is awaiting**. That is built-in backpressure: a slow body slows a well-behaved producer instead of piling up events. `break` or `return` inside the loop cancels the subscription. An error event is rethrown at the loop and also cancels it.

`asyncMap` and `asyncExpand` have the same property: while the inner future or stream for one event is running, the source is paused, so order is preserved and only one conversion runs at a time.

## Code examples

### A repository that exposes a stream and cleans up

```dart
import 'dart:async';

/// Wraps a socket-like source and exposes typed events.
final class PriceFeed {
  PriceFeed(this._socket);

  final PriceSocket _socket;
  StreamController<Price>? _controller;

  Stream<Price> get prices {
    // Broadcast so several widgets can listen; the socket opens only while someone listens.
    _controller ??= StreamController<Price>.broadcast(
      onListen: () => _socket.connect(onMessage: _onMessage, onError: _onError),
      onCancel: _socket.disconnect, // last listener gone: free the connection
    );
    return _controller!.stream;
  }

  void _onMessage(Map<String, Object?> json) {
    _controller?.add(Price.fromJson(json));
  }

  void _onError(Object error, StackTrace stack) {
    _controller?.addError(error, stack);
  }

  Future<void> dispose() async {
    final controller = _controller;
    _controller = null; // late socket messages are ignored, not added to a closed controller
    await controller?.close();
  }
}

abstract interface class PriceSocket {
  void connect({
    required void Function(Map<String, Object?> json) onMessage,
    required void Function(Object error, StackTrace stack) onError,
  });
  void disconnect();
}

final class Price {
  const Price(this.symbol, this.value);

  factory Price.fromJson(Map<String, Object?> json) =>
      Price(json['symbol']! as String, (json['value']! as num).toDouble());

  final String symbol;
  final double value;
}
```

### async* with yield and yield*

```dart
/// Emits cached data first, then fresh data, then live updates.
Stream<List<Message>> conversation(String id, MessageStore store) async* {
  final cached = await store.cached(id);
  if (cached.isNotEmpty) yield cached;

  try {
    yield await store.fetchRemote(id);
  } on Exception {
    // Network failure: keep showing cache; live updates may still work.
  }

  // Forward every event from the live query until the listener cancels.
  yield* store.watch(id);
}

abstract interface class MessageStore {
  Future<List<Message>> cached(String id);
  Future<List<Message>> fetchRemote(String id);
  Stream<List<Message>> watch(String id);
}

final class Message {
  const Message(this.text);
  final String text;
}
```

### Transformations

```dart
Stream<String> searchQueries(Stream<String> rawInput) {
  return rawInput
      .map((q) => q.trim())
      .where((q) => q.length >= 2)
      .distinct(); // drop consecutive duplicates such as "ab" -> "ab "
}

Stream<UserProfile> profilesFor(Stream<String> userIds, ProfileApi api) {
  // One request at a time, results in input order; source is paused meanwhile.
  return userIds.asyncMap(api.fetch);
}

Stream<Chunk> chunksOf(Stream<Uri> files, Downloader downloader) {
  // Each file becomes a stream of chunks; files are processed one after another.
  return files.asyncExpand(downloader.download);
}

abstract interface class ProfileApi {
  Future<UserProfile> fetch(String id);
}

abstract interface class Downloader {
  Stream<Chunk> download(Uri file);
}

final class UserProfile {}

final class Chunk {}
```

### A custom StreamTransformer

```dart
import 'dart:async';

/// Splits a stream of text chunks into complete lines.
StreamTransformer<String, String> lineSplitter() {
  var buffer = '';
  return StreamTransformer<String, String>.fromHandlers(
    handleData: (chunk, sink) {
      buffer += chunk;
      final parts = buffer.split('\n');
      buffer = parts.removeLast(); // last part may be incomplete
      parts.forEach(sink.add);
    },
    handleDone: (sink) {
      if (buffer.isNotEmpty) sink.add(buffer);
      sink.close();
    },
  );
}
```

`dart:convert` already provides `LineSplitter` (`stream.transform(const LineSplitter())`); the example shows the mechanism. Note that the `buffer` lives in the closure, so one transformer instance must not be bound to two streams. For reusable transformers, prefer `StreamTransformer.fromBind` and create state inside `bind`.

### Subscription lifecycle in a widget

```dart
import 'dart:async';

import 'package:material_ui/material_ui.dart';

class ConnectivityBanner extends StatefulWidget {
  const ConnectivityBanner({super.key, required this.status});

  final Stream<bool> status;

  @override
  State<ConnectivityBanner> createState() => _ConnectivityBannerState();
}

class _ConnectivityBannerState extends State<ConnectivityBanner> {
  StreamSubscription<bool>? _sub;
  bool _online = true;

  @override
  void initState() {
    super.initState();
    _subscribe();
  }

  @override
  void didUpdateWidget(covariant ConnectivityBanner oldWidget) {
    super.didUpdateWidget(oldWidget);
    if (oldWidget.status != widget.status) {
      _sub?.cancel(); // drop the old stream before listening to the new one
      _subscribe();
    }
  }

  void _subscribe() {
    _sub = widget.status.listen(
      (online) => setState(() => _online = online),
      onError: (Object _) => setState(() => _online = false),
    );
  }

  @override
  void dispose() {
    _sub?.cancel(); // forgetting this is the classic stream leak
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    if (_online) return const SizedBox.shrink();
    return MaterialBanner(
      content: const Text('You are offline'),
      actions: const [SizedBox.shrink()],
    );
  }
}
```

### StreamBuilder done right

```dart
import 'package:material_ui/material_ui.dart';

class OrdersScreen extends StatefulWidget {
  const OrdersScreen({super.key, required this.repository});

  final OrdersRepository repository;

  @override
  State<OrdersScreen> createState() => _OrdersScreenState();
}

class _OrdersScreenState extends State<OrdersScreen> {
  // Created once. A new stream on every build would resubscribe each time, put
  // connectionState back to waiting and, over a single-subscription source, throw.
  late final Stream<List<String>> _orders = widget.repository.watchOrders();

  @override
  Widget build(BuildContext context) {
    return StreamBuilder<List<String>>(
      stream: _orders,
      builder: (context, snapshot) {
        if (snapshot.hasError) return Text('Error: ${snapshot.error}');
        if (!snapshot.hasData) return const Center(child: CircularProgressIndicator());
        final orders = snapshot.data!;
        return ListView.builder(
          itemCount: orders.length,
          itemBuilder: (context, i) => ListTile(title: Text(orders[i])),
        );
      },
    );
  }
}

abstract interface class OrdersRepository {
  Stream<List<String>> watchOrders();
}
```

### RxDart essentials

```dart
import 'package:rxdart/rxdart.dart';

final class CartStore {
  // BehaviorSubject: remembers the latest value and replays it to new listeners.
  final _items = BehaviorSubject<List<String>>.seeded(const []);
  // PublishSubject: plain broadcast, no replay. Good for one-off effects.
  final _toasts = PublishSubject<String>();

  Stream<List<String>> get items => _items.stream;
  Stream<String> get toasts => _toasts.stream;
  List<String> get current => _items.value;

  void add(String item) {
    _items.add([..._items.value, item]);
    _toasts.add('Added $item');
  }

  Future<void> dispose() async {
    await _items.close();
    await _toasts.close();
  }
}

Stream<List<String>> liveSearch(Stream<String> input, Future<List<String>> Function(String) api) {
  return input
      .debounceTime(const Duration(milliseconds: 300)) // wait for typing to pause
      .distinct()
      .switchMap((q) => Stream.fromFuture(api(q))); // newer query drops the older result
}

Stream<bool> canSubmit(Stream<String> email, Stream<String> password) {
  return Rx.combineLatest2(
    email,
    password,
    (String e, String p) => e.contains('@') && p.length >= 8,
  );
}
```

`ReplaySubject(maxSize: n)` replays the last `n` events to every new listener, which suits chat history or logs but is a memory leak if unbounded.

## Pitfalls and interview traps

> [!TRAP]
> Creating a stream in `build` (`StreamBuilder(stream: repo.watch(), ...)`) subscribes again on every rebuild. `connectionState` goes back to waiting (a spinner flashes if you check it), the source restarts its work each time, and if every new stream wraps the same single-subscription source you get "Stream has already been listened to". Create it once in `initState`, a `late final` field, or the state management layer.

> [!TRAP]
> "Broadcast streams buffer events for late listeners." They do not. Events added with no listeners are dropped. If late listeners need the latest value, use a `BehaviorSubject`, a `ValueNotifier`, or emit the current state on listen.

> [!TRAP]
> `await controller.close()` on a single-subscription controller nobody ever listened to never completes, because the done event is buffered waiting for a listener. Do not await `close` in cleanup paths unless you know the stream was consumed.

> [!WARNING]
> Every `listen` must have a matching `cancel`. A subscription held by a disposed widget or a closed BLoC keeps the source alive (sockets, GPS, Firestore listeners) and keeps the closure, and everything it captures, in memory.

> [!TRAP]
> `cancelOnError` defaults to `false` for `listen`, so a subscription survives error events. `await for` behaves differently: the first error is rethrown and the subscription is cancelled. Pick deliberately.

## Interview questions

### Q1. Compare Future, Stream and Iterable.

`Iterable` is synchronous and pull-based: the consumer asks for the next element and gets it immediately. `Future` is one asynchronous result. `Stream` is a push-based asynchronous sequence of many results, errors and a done signal. A useful way to say it: a Future is a one-shot callback, a Stream is a subscription. `Stream.fromFuture` and `stream.first` convert between them; `Stream.fromIterable` turns a collection into events.

### Q2. When would you use a single-subscription stream versus a broadcast stream?

Single-subscription when the events form one sequence that must be consumed in full and in order, and buffering before the listener is attached is desirable: file and HTTP bodies, `async*` pipelines, a repository query for one screen. Broadcast when many independent listeners care about "what happens from now on" and missing past events is fine: UI event buses, app lifecycle, connectivity. If you need both "many listeners" and "current value on listen", neither is enough on its own; use a `BehaviorSubject` or a state holder that emits its current value.

### Q3. What is the difference between a sync and an async StreamController?

An async controller delivers each event in a later microtask, so `add` returns before listeners run and it is safe to call from anywhere. A sync controller calls listeners during `add`, on the same stack. Sync is cheaper and is used when you are already in an asynchronous callback and an extra microtask hop matters, but it can cause reentrancy bugs: a listener that triggers another `add` on the same controller, or a caller that assumes state is unchanged after `add`. Default to async; use sync only with a documented reason.

### Q4. Explain the StreamSubscription lifecycle and how leaks happen.

`listen` creates the subscription and, for controllers, fires `onListen`. While active it can be paused (`pause`, optionally with a resume future), resumed and cancelled. `cancel` returns a future that completes when the source has cleaned up (for an `async*` generator, after its `finally` blocks). The stream ends either with a done event or cancellation. Leaks happen when a subscription outlives its owner: a `State` that never cancels in `dispose`, a BLoC that listens to a repository stream without cancelling in `close`, or an app-wide broadcast stream whose short-lived listeners never unsubscribe. The closure captured by `onData` keeps the owner and its widget tree reachable. Fixes: cancel in `dispose`/`close`, prefer `StreamBuilder` or `emit.forEach` which manage the subscription, and run `leak_tracker` in tests.

### Q5. How do `async*`, `yield` and `yield*` work?

An `async*` function returns a stream immediately; its body starts only when the stream is listened to. `yield` emits one value and may suspend the body if the listener is paused. `yield*` subscribes to another stream and forwards all of its events before continuing. If the listener cancels, the body stops at its next `yield` and executes `finally` blocks, which is the place to release resources. It is the most readable way to build a stream from sequential async steps, such as "emit cache, then network, then live updates".

### Q6. What does `await for` do with backpressure and errors?

It pauses the subscription while the loop body is running asynchronously, so a slow consumer slows the producer instead of buffering unbounded events (as long as the producer respects pause). `break`, `return` or a thrown exception in the body cancels the subscription. An error event is rethrown at the `await for`, which also cancels the subscription. It never finishes for an infinite stream, so do not `await for` a broadcast UI stream inside a function you expect to return.

### Q7. What is the difference between `map`, `asyncMap`, `asyncExpand` and `switchMap`?

`map` converts each event synchronously. `asyncMap` converts each event with a future and preserves order by pausing the source until each future completes, so it processes one at a time. `asyncExpand` turns each event into a stream and forwards that stream completely before the next event, again sequentially. RxDart's `switchMap` also maps to a stream, but when a new source event arrives it cancels its subscription to the previous inner stream and switches to the new one (a request already sent is ignored, not aborted), which is what you want for search-as-you-type. For concurrent processing (all at once, results out of order), RxDart offers `flatMap`.

### Q8. How do errors flow through a stream, and what does `cancelOnError` change?

Errors are events. They travel through transformations unchanged unless a transformation handles them (`handleError`, `onErrorReturn` in RxDart). A listener receives them in `onError`; with no `onError`, the error is reported as unhandled to the zone. With `cancelOnError: false` (the default for `listen`), the subscription stays active after an error, which suits long-lived streams like sockets where one bad message should not end everything. With `true`, the first error ends the subscription. `StreamBuilder` keeps listening and exposes the error through `snapshot.hasError`.

### Q9. How do you implement backpressure if the producer does not support pause?

First, check the source: controllers fire `onPause`, so a producer you own can stop reading or polling there. If the source cannot pause (a websocket pushing at its own rate), choose a policy explicitly: buffer with a bounded queue and drop oldest, sample or throttle (keep the latest per interval), debounce, or batch with a time window and process in bulk. `await for` and `asyncMap` only help when the producer honours pause; otherwise events accumulate in the subscription buffer and memory grows.

> [!SENIOR]
> In a ride-hailing app, driver location updates are a good example: the UI only needs the latest position per frame, analytics needs a sampled trail, and the server needs batched uploads. One source, three backpressure policies. Naming the policy per consumer, instead of letting an unbounded buffer decide, is what distinguishes a senior answer.

### Q10. What are the common StreamBuilder mistakes?

Creating the stream in `build`, so every rebuild resubscribes. Passing a single-subscription stream to two builders. Ignoring `snapshot.connectionState` and `hasError`, so errors render as an endless spinner. Expecting `initialData` to update when the stream changes; it is only used until the first event. Using `StreamBuilder` for one-off side effects like navigation, which should be a listener (`BlocListener`, `ref.listen`) instead of a builder, because builders can run many times per event.

### Q11. What do BehaviorSubject, PublishSubject and ReplaySubject do, and when do you not need RxDart?

All three are broadcast controllers with extra behaviour. `BehaviorSubject` stores the latest value, replays it to each new listener and exposes it synchronously with `value`. `PublishSubject` is a plain broadcast stream. `ReplaySubject` replays all (or the last `maxSize`) events to new listeners. Operators like `debounceTime`, `throttleTime`, `switchMap`, `combineLatest` and `withLatestFrom` are the main reason to add the package. You do not need it when you only need a current value (`ValueNotifier`, a Cubit, a Riverpod provider), when `bloc_concurrency` transformers already give you `restartable` and `droppable`, or when you would add the dependency for a single operator. Also note that `BehaviorSubject` makes it easy to read and write state from anywhere, which can erode a unidirectional architecture.

### Q12. How are streams used inside BLoC?

A `Bloc` receives events and exposes `stream` of states (and `state` for the current one). Event handlers registered with `on<Event>` can take a `transformer` that controls how events are processed (sequential, concurrent, droppable, restartable), and that transformer is a stream transformation over the event stream. To react to an external stream inside a handler, use `await emit.forEach(stream, onData: ...)` or `emit.onEach`: the subscription is tied to the handler and cancelled automatically when the bloc closes or a restartable transformer starts a new handler. Listening manually in the constructor works but requires cancelling in `close()`. On the UI side, `BlocBuilder` and `BlocListener` subscribe to the state stream for you.

```dart
import 'package:bloc_concurrency/bloc_concurrency.dart';
import 'package:flutter_bloc/flutter_bloc.dart';

sealed class TripEvent {}

final class TripTrackingStarted extends TripEvent {
  TripTrackingStarted(this.tripId);
  final String tripId;
}

final class TripState {
  const TripState({this.lat, this.lng});
  final double? lat;
  final double? lng;
}

final class TripBloc extends Bloc<TripEvent, TripState> {
  TripBloc(this._locations) : super(const TripState()) {
    on<TripTrackingStarted>((event, emit) async {
      // The subscription lives as long as this handler; no manual cancel needed.
      await emit.forEach<(double, double)>(
        _locations.track(event.tripId),
        onData: (pos) => TripState(lat: pos.$1, lng: pos.$2),
        onError: (_, _) => state, // keep the last position on error
      );
    }, transformer: restartable()); // tracking a new trip stops the previous one
  }

  final LocationService _locations;
}

abstract interface class LocationService {
  Stream<(double, double)> track(String tripId);
}
```

### Q13. How do streams work internally when you chain `map` and `where`?

Each operator returns a new stream object that holds a reference to its source. When you listen to the last one, it listens to its source, which listens to its source, building a chain of subscriptions. Events flow down the chain: the controller schedules a microtask to deliver to the first subscription, and each forwarding subscription calls the next listener directly. Pause, resume and cancel flow back up the chain to the controller, which fires `onPause` or `onCancel`. This is why cancelling the outer subscription is enough to stop the source.

## Problem solving

### Problem 1: Build a polling stream that stops when nobody listens

Expose `Stream<Status> pollStatus(Duration interval)` that calls `api.status()` every `interval`, emits each result, survives individual failures, and makes no calls when there are no listeners or the listener is paused.

#### Solution

```dart
import 'dart:async';

Stream<Status> pollStatus(StatusApi api, Duration interval) {
  late final StreamController<Status> controller;
  final sinceLastPoll = Stopwatch();
  Timer? timer;
  var busy = false; // a call is in flight
  late final Future<void> Function() poll;

  void schedule() {
    timer?.cancel();
    if (busy || !controller.hasListener || controller.isPaused) return;
    // A zero or negative delay (long pause) fires at once.
    timer = Timer(interval - sinceLastPoll.elapsed, poll);
  }

  poll = () async {
    busy = true;
    try {
      controller.add(await api.status()); // ignored if cancelled meanwhile
    } on Exception catch (e, s) {
      controller.addError(e, s); // emit the failure but keep polling
    } finally {
      busy = false;
      sinceLastPoll
        ..reset()
        ..start();
      schedule();
    }
  };

  controller = StreamController<Status>(
    onListen: poll,
    onPause: () => timer?.cancel(),
    onResume: schedule,
    onCancel: () => timer?.cancel(),
  );
  return controller.stream;
}

abstract interface class StatusApi {
  Future<Status> status();
}

final class Status {}
```

Discussion points: nothing runs before `listen`, and pause or cancel stops the timer, so no new call starts. The shorter `async*` version (`while (true) { yield await api.status(); await Future.delayed(interval); }`) looks right but breaks the requirement: a pause or cancel is only noticed at the next `yield`, so one more call goes out after the delay, and the future returned by `cancel` waits for it. If several widgets need the stream, share it through a state holder or a broadcast controller with `onListen`/`onCancel`. Plain `asBroadcastStream()` keeps its source subscription, and so keeps polling, after the last listener leaves.

### Problem 2: Merge two sorted streams

Given two streams of increasing integers, emit a single increasing stream. Both streams are finite.

#### Solution

```dart
import 'dart:async';

Stream<int> mergeSorted(Stream<int> a, Stream<int> b) async* {
  final itA = StreamIterator(a);
  final itB = StreamIterator(b);
  try {
    var hasA = await itA.moveNext();
    var hasB = await itB.moveNext();
    while (hasA && hasB) {
      if (itA.current <= itB.current) {
        yield itA.current;
        hasA = await itA.moveNext();
      } else {
        yield itB.current;
        hasB = await itB.moveNext();
      }
    }
    while (hasA) {
      yield itA.current;
      hasA = await itA.moveNext();
    }
    while (hasB) {
      yield itB.current;
      hasB = await itB.moveNext();
    }
  } finally {
    // Cancel both if the consumer stops early.
    await itA.cancel();
    await itB.cancel();
  }
}
```

`StreamIterator` turns a push stream into a pull API and pauses the underlying subscription between `moveNext` calls, so neither input is consumed faster than the output.

## Recap

- Stream = asynchronous, push-based sequence of data, errors and one done event; lazy until `listen`.
- Single-subscription buffers and allows one listener; broadcast drops events with no listeners and allows many.
- `StreamController`: async by default; `onListen`/`onCancel` start and stop the source; close what you create.
- Every `listen` needs a `cancel`; leaks keep sockets, sensors and widget trees alive.
- `async*` is lazy and listener-paced; `yield*` forwards a stream; cancel runs `finally`.
- `await for`, `asyncMap`, `asyncExpand` pause the source: sequential, ordered, backpressure-friendly.
- Never create streams in `build`; handle errors and connection state in `StreamBuilder`.
- RxDart: `BehaviorSubject` (latest value), `PublishSubject`, `ReplaySubject`, `debounceTime`, `switchMap`, `combineLatest`. Add it for operators, not by default.
- In BLoC, use `emit.forEach` for external streams and event transformers for concurrency.
