---
title: The Event Loop & Microtasks
summary: How Dart schedules work on one thread per isolate, where Flutter frames fit, and why the order of prints surprises people.
level: core
tags: [dart, async, event-loop, microtasks, scheduler]
checked: 2026-12-23
---

## Overview

After a tap on Export the screen freezes for a second, then the share sheet opens. Nobody has ever seen the spinner that the code asks for.

```dart
Future<void> _export() async {
  setState(() => _exporting = true);
  final pdf = buildPdf(orders); // 900 ms of Dart code
  setState(() => _exporting = false);
  _share(pdf);
}
```

"Make it async" is the usual first answer, but it already is. The word `async` moves nothing to the background, and without an `await` this function runs from top to bottom in one go. `setState` only asks for a new frame. That frame has to wait until the function returns, and by then `_exporting` is `false` again.

Every Dart isolate runs your code on **one thread**, driven by an **event loop**. There is no preemption: a function runs to completion, then the loop picks the next piece of work. Asynchrony splits work into pieces and lets the loop interleave them. Parallelism needs a second isolate.

Interviewers ask about this for three reasons:

- "What is the print order?" puzzles quickly show who understands `Future`, `await` and microtasks.
- Real bugs come from it: state that changes between two `await`s, or a microtask loop that never yields.
- Flutter frames run on the same loop, which explains jank, `addPostFrameCallback` and why `Future.delayed(Duration.zero)` "fixes" some layout bugs.

## How it works under the hood

### Two queues, one loop

Each isolate owns two queues:

- The **microtask queue**: short, internal follow-up work. Filled by `scheduleMicrotask`, `Future.microtask`, `then` callbacks on futures that are already complete, completion of `Future.value`, and the continuation after most `await`s.
- The **event queue**: everything that comes from outside the current chain of work. Timers (`Timer`, `Future()`, `Future.delayed`), I/O completions (sockets, files, HTTP responses), `ReceivePort` messages from other isolates, platform channel replies, pointer and keyboard events, and in Flutter the engine's frame callbacks.

The rule that answers almost every puzzle:

> After the current synchronous code finishes, the loop drains the **entire** microtask queue, including microtasks added while draining. Only when it is empty does it take **one** event from the event queue. Then it drains microtasks again.

See it once with a small program:

```play
dart-event-loop
```

The same loop as a chart:

```mermaid
flowchart TD
  A["Run main or current event handler to completion"] --> B{"Microtask queue empty?"}
  B -- "No" --> C["Run next microtask"]
  C --> B
  B -- "Yes" --> D{"Event queue empty?"}
  D -- "No" --> E["Take one event: timer, I/O, port message, frame, pointer"]
  E --> A
  D -- "Yes" --> F["Isolate idles until an event arrives"]
  F --> D
```

### What goes in which queue

| Source | Queue | Notes |
| --- | --- | --- |
| Synchronous code in `main` or a handler | none | Runs immediately, to completion |
| `scheduleMicrotask(f)` | microtask | Lowest-level API |
| `Future.microtask(f)` | microtask | Same, wrapped in a Future |
| `Future.value(x).then(f)` | microtask | The future completes in a microtask, `f` runs then |
| `.then(f)` on an already completed future | microtask | Listener is notified in a new microtask |
| `.then(f)` on a pending future | none of its own | `f` runs synchronously when that future completes, inside whatever task completes it |
| `await x` continuation | microtask (when `x` is complete or not a Future) | When `x` is pending, the continuation runs when `x` completes |
| Body of an `async` function | none | Runs synchronously until the first `await` |
| `Future.sync(f)` | none | `f` runs immediately; a later `then` is a microtask |
| `Future(f)` | event | Implemented with `Timer.run` |
| `Future.delayed(Duration.zero, f)` | event | A zero-duration timer, still an event |
| `Timer`, `Timer.periodic` | event | |
| I/O, HTTP, file, socket completion | event | Delivered by the embedder or VM |
| `ReceivePort` message | event | |
| Platform channel reply | event | |
| Pointer, key, lifecycle events in Flutter | event | Engine posts them to the UI task runner |
| Flutter frame (`onBeginFrame`, `onDrawFrame`) | event | Triggered by vsync |

### Why `then` on a pending future is synchronous

When a `_Future` completes with a value, it walks its listener list and calls each `then` callback right there. If a callback returns a plain value, the chained future completes too, and its listeners run in the same loop. That is why a chain like `Future(() => 1).then(...).then(...)` runs entirely inside the one timer event. Only listeners added **after** completion get a fresh microtask. Note that calling `complete()` on a normal `Completer` does not run listeners on the spot: it completes the future in a microtask. Only `Completer.sync()` runs them inside the `complete()` call.

### What `await` turns into

The compiler rewrites an `async` function into a state machine. Each `await` is a suspension point: the frame is saved, a continuation is registered as a listener on the awaited future, and control returns to the caller with the function's own (still pending) `Future`. When the awaited future completes, the continuation resumes the function.

- `await` on a non-Future (`await null`, `await 42`) still suspends. The continuation is scheduled as a microtask.
- `await` on an already completed future also resumes in a microtask.
- `await` never makes code run on another thread.

### Where Flutter frames fit

Flutter does not have a separate render loop for your Dart code. The engine receives a vsync signal and posts a frame task to the UI task runner, which the Dart isolate sees as an event. `SchedulerBinding` splits that frame into phases (`SchedulerPhase`):

1. **transientCallbacks**: `handleBeginFrame` runs callbacks registered with `scheduleFrameCallback`. `Ticker`s live here, so every `AnimationController` ticks in this phase.
2. **midFrameMicrotasks**: the microtask queue is drained after the transient callbacks, so futures completed by animations settle before the build.
3. **persistentCallbacks**: `handleDrawFrame` runs callbacks added with `addPersistentFrameCallback`. `RendererBinding` registers the one that drives `WidgetsBinding.drawFrame`: build dirty elements, then layout, compositing bits, paint, and finally `renderView.compositeFrame()` hands a layer tree to the raster thread.
4. **postFrameCallbacks**: one-shot callbacks from `addPostFrameCallback`. The frame is laid out, so you can read sizes, show a dialog or scroll to a position.
5. **idle**: back to normal event processing.

```mermaid
sequenceDiagram
  participant Engine as "Engine vsync"
  participant Sched as "SchedulerBinding"
  participant Widgets as "WidgetsBinding"
  participant Raster as "Raster thread"
  Engine->>Sched: "onBeginFrame"
  Sched->>Sched: "transient callbacks: tickers"
  Sched->>Sched: "drain microtasks"
  Engine->>Sched: "onDrawFrame"
  Sched->>Widgets: "persistent callbacks: build, layout, paint"
  Widgets->>Raster: "layer tree"
  Sched->>Sched: "post-frame callbacks"
```

Since Flutter 3.29 on iOS and Android, the UI isolate runs on the platform's main thread (merged threads). The event loop is now the platform's loop, which makes synchronous FFI calls into main-thread APIs possible. It does not change any of the ordering rules above, and rasterization still happens on the separate raster thread.

### Starvation

Because the microtask queue must be empty before any event runs, a microtask that keeps scheduling microtasks starves everything else: no timers, no I/O, no pointer events, **no frames**. The app looks frozen even though Dart is "busy". The same happens with a long synchronous loop. Both are fixed the same way: yield to the event queue (`await Future.delayed(Duration.zero)` between chunks) or move the work to another isolate.

## Code examples

### Yielding to keep frames flowing

```dart
import 'dart:async';

/// Processes a large list without blocking frames for too long.
/// Each chunk runs synchronously, then we yield to the event queue
/// so the engine can deliver vsync, input and I/O events in between.
Future<List<String>> normalizeInChunks(
  List<String> input, {
  int chunkSize = 500,
}) async {
  final output = <String>[];
  for (var i = 0; i < input.length; i += chunkSize) {
    final end = (i + chunkSize).clamp(0, input.length);
    for (var j = i; j < end; j++) {
      output.add(input[j].trim().toLowerCase());
    }
    // An event, not a microtask: lets a pending frame run first.
    await Future<void>.delayed(Duration.zero);
  }
  return output;
}
```

`await Future.microtask(() {})` would **not** help here. It only re-enters the microtask queue, which is drained before any frame.

### Running code after the current frame

```dart
import 'package:material_ui/material_ui.dart';

class ScrollToEnd extends StatefulWidget {
  const ScrollToEnd({super.key, required this.items});

  final List<String> items;

  @override
  State<ScrollToEnd> createState() => _ScrollToEndState();
}

class _ScrollToEndState extends State<ScrollToEnd> {
  final _controller = ScrollController();

  @override
  void didUpdateWidget(covariant ScrollToEnd oldWidget) {
    super.didUpdateWidget(oldWidget);
    if (widget.items.length > oldWidget.items.length) {
      // Layout for the new items has not happened yet.
      // Post-frame callbacks run after build, layout and paint of this frame.
      WidgetsBinding.instance.addPostFrameCallback((_) => _scrollToEnd());
    }
  }

  Future<void> _scrollToEnd() async {
    if (!_controller.hasClients) return;
    final end = _controller.position.maxScrollExtent;
    await _controller.animateTo(
      end,
      duration: const Duration(milliseconds: 250),
      curve: Curves.easeOut,
    );
    // Scrolled up, a lazy list finds its new end only on the way down. Go on if it moved.
    if (!_controller.hasClients || _controller.offset != end) return; // gone or interrupted
    if (_controller.position.maxScrollExtent > end) return _scrollToEnd();
  }

  @override
  void dispose() {
    _controller.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    return ListView.builder(
      controller: _controller,
      itemCount: widget.items.length,
      itemBuilder: (context, index) => ListTile(title: Text(widget.items[index])),
    );
  }
}
```

### Observing the scheduler phase

```dart
import 'package:flutter/foundation.dart';
import 'package:flutter/scheduler.dart';

void logPhase(String label) {
  // Useful when debugging "setState called during build" style errors.
  final phase = SchedulerBinding.instance.schedulerPhase;
  debugPrint('$label during $phase');
}
```

## Pitfalls and interview traps

> [!TRAP]
> "`Future.delayed(Duration.zero)` runs immediately" is wrong. It schedules a timer, which is an **event**. Every pending microtask runs first, and if a frame event is already queued it runs before your callback too.

> [!TRAP]
> "An `async` function runs in the background." It does not. Its body runs **synchronously** on the caller's stack until the first `await`. A heavy `async` function with no `await` freezes the UI exactly like a synchronous one.

> [!TRAP]
> "`Future(() => heavy())` moves work off the main thread." It only moves it **later** on the same thread. To get parallelism you need an isolate (`Isolate.run` or `compute`).

> [!WARNING]
> Recursive microtasks (`void loop() => scheduleMicrotask(loop);`) or a `then` chain that never yields will starve timers, I/O and frames. The symptom is a frozen app with no exception.

> [!TRAP]
> "Microtasks are faster, so use them for performance." Microtasks are for ordering, not speed. Putting work in a microtask delays the next frame by exactly that much work.

## Interview questions

### Q1. Dart is single-threaded. How can it do several things at once?

Each isolate has one thread and an event loop. Long-running operations such as network calls and file reads are performed by the VM or the embedder outside Dart code, and their completion is posted back as an event. Meanwhile the loop keeps running other events and microtasks. So Dart gets **concurrency** (interleaving) on one thread. For **parallelism** of CPU work you spawn more isolates, each with its own thread, heap and event loop.

### Q2. What is the difference between the event queue and the microtask queue?

The microtask queue holds short follow-up work that must run before the outside world gets a turn: `scheduleMicrotask`, `then` on completed futures, most `await` continuations. The event queue holds external work: timers, I/O, isolate messages, platform channel replies, input and frames. The loop drains all microtasks, then takes one event, then drains microtasks again. Microtasks therefore have strict priority, which is also why too many of them starve the UI.

### Q3. Print order puzzle: the basics

```dart
import 'dart:async';

void main() {
  print('1');
  Future(() => print('2'));
  scheduleMicrotask(() => print('3'));
  Future.microtask(() => print('4'));
  Future.value().then((_) => print('5'));
  Future.delayed(Duration.zero, () => print('6'));
  print('7');
}
```

Output: `1 7 3 4 5 2 6`.

1. Synchronous code first: `1`, then `7`.
2. Microtasks in the order they were scheduled: `3` (`scheduleMicrotask`), `4` (`Future.microtask`), `5` (`Future.value()` completes in a microtask scheduled when it was created, and the `then` listener runs as part of that completion).
3. Events in order: the `Future()` timer prints `2`, the zero-duration `Future.delayed` timer prints `6`.

### Q4. Print order puzzle: nested `then` and a microtask inside an event

```dart
import 'dart:async';

void main() {
  Future(() => print('A'))
      .then((_) => print('B'))
      .then((_) {
        scheduleMicrotask(() => print('C'));
        print('D');
      });
  Future(() => print('E'));
  scheduleMicrotask(() => print('F'));
  print('G');
}
```

Output: `G F A B D C E`.

1. Synchronous: `G`.
2. Microtasks: `F`.
3. First timer event: prints `A`. Its future completes with a value, and pending `then` listeners run **synchronously** in the same event: `B`, then the third callback schedules `C` and prints `D`.
4. Before the next event, the microtask queue drains: `C`.
5. Second timer event: `E`.

The trap is assuming `B` waits for a new turn of the loop. It does not, because the listener was registered before the future completed.

### Q5. Print order puzzle: `Future.sync`

```dart
void main() {
  print('1');
  Future.sync(() => print('2')).then((_) => print('3'));
  Future(() => print('4'));
  Future.microtask(() => print('5'));
  print('6');
}
```

Output: `1 2 6 3 5 4`.

- `Future.sync` runs its callback **immediately**, so `2` prints between `1` and `6`.
- The returned future is already complete, so `then` schedules a microtask at that moment, before `Future.microtask` adds its own. Hence `3` before `5`.
- `4` is a timer event and comes last.

`Future.sync` is useful when a function may throw synchronously and you want the error captured in the returned future instead of escaping to the caller.

### Q6. Print order puzzle: an `async` function that never awaits

```dart
Future<void> work() async {
  print('work start');
  print('work end');
}

void main() {
  print('main start');
  work().then((_) => print('work done'));
  Future(() => print('event'));
  print('main end');
}
```

Output: `main start, work start, work end, main end, work done, event`.

The body of `work` runs synchronously because there is no `await`. Its returned future is still completed asynchronously (in a microtask), so `work done` cannot print before `main end`. It does print before `event`, because microtasks beat timer events. The lesson: marking a function `async` does not move its body later, but it does make its result arrive later.

### Q7. Print order puzzle: `await` continuations versus other microtasks

```dart
import 'dart:async';

Future<void> a() async {
  print('a1');
  await null;
  print('a2');
}

Future<void> main() async {
  print('m1');
  a();
  print('m2');
  scheduleMicrotask(() => print('micro'));
  await Future<void>.delayed(Duration.zero);
  print('m3');
}
```

Output: `m1 a1 m2 a2 micro m3`.

- `a()` prints `a1` synchronously. `await null` suspends it and schedules the continuation as a microtask.
- Back in `main`: `m2`, then `micro` is scheduled after `a2`'s continuation.
- `main` suspends on a timer. Microtasks drain: `a2`, `micro`.
- The timer event resumes `main`: `m3`.

Note that `a()` is not awaited. Its continuation still runs, which is exactly how "fire and forget" bugs happen.

### Q8. Print order puzzle: `Future.delayed(Duration.zero)` and microtasks inside events

```dart
import 'dart:async';

void main() {
  Future.delayed(Duration.zero, () => print('delayed'));
  Future(() {
    print('event 1');
    scheduleMicrotask(() => print('micro inside event 1'));
  });
  Future(() => print('event 2'));
  scheduleMicrotask(() => print('micro'));
}
```

Output: `micro, delayed, event 1, micro inside event 1, event 2`.

All three timers are zero-duration and fire in creation order. The microtask scheduled inside `event 1` runs before `event 2`, because the loop drains microtasks after every event.

### Q9. Print order puzzle: `await for` over an `async*` stream

```dart
Stream<int> numbers() async* {
  for (var i = 1; i <= 2; i++) {
    print('yield $i');
    yield i;
  }
}

Future<void> consume() async {
  await for (final n in numbers()) {
    print('got $n');
  }
  print('done');
}

void main() {
  consume();
  print('main');
}
```

Output: `main, yield 1, got 1, yield 2, got 2, done`.

- `consume()` starts synchronously and `await for` subscribes to the stream. Subscribing does not run the generator body; the body is started in a microtask. So `main` prints first.
- In that microtask the generator prints `yield 1`, adds the event and **suspends at the `yield`**. Delivery of the event to the subscriber and resumption of the generator are both scheduled as microtasks, delivery first, so `got 1` prints before the generator continues.
- The pattern repeats for `2`. When the generator body ends, the stream closes and `await for` exits: `done`.

The senior point: an `async*` generator is lazy and paced by its listener. It does not start before someone listens, and it stops at a `yield` if the subscription is paused or cancelled.

### Q10. What is the difference between `Future()`, `Future.microtask()`, `Future.sync()` and `Future.value()`?

| Constructor | When the callback runs | Typical use |
| --- | --- | --- |
| `Future(f)` | Later, as a timer event | Defer work until after pending events and the current frame |
| `Future.microtask(f)` | Before the next event | Ordering that must happen before anything external |
| `Future.sync(f)` | Immediately | Wrap code that may throw synchronously so errors go into the Future |
| `Future.value(v)` | No callback; completes in a microtask | Return an already known value from an API that returns a Future |

### Q11. Where does a Flutter frame fit in the event loop, and what does `addPostFrameCallback` guarantee?

A frame is an event posted by the engine on vsync. Inside it, `SchedulerBinding` runs transient callbacks (tickers and animations), drains microtasks, runs persistent callbacks (the build, layout and paint pipeline), then post-frame callbacks. `addPostFrameCallback` guarantees your callback runs once, after this frame's layout and paint, so `RenderBox` sizes and scroll extents are valid. It does not schedule a new frame by itself; if nothing is dirty and no frame is pending, call `SchedulerBinding.instance.scheduleFrame()` or `ensureVisualUpdate()` too. Compared with `Future.delayed(Duration.zero)`, which is "some time later, maybe before the frame, maybe after", the post-frame callback is deterministic.

### Q12. What is microtask starvation and how would you detect it?

If code keeps scheduling microtasks, the loop never gets to the event queue, so no timers, I/O, input or frames are processed. In DevTools you see one enormous UI-thread slice with no frame boundaries and the app stops responding without crashing. Typical causes: recursive `scheduleMicrotask`, a stream listener that keeps adding to its own controller, or a polling loop written with `Future.microtask`. The fix is to yield with a timer (`Future.delayed(Duration.zero)`) or redesign so the work is event-driven.

> [!SENIOR]
> A strong answer connects the queue model to user-visible performance: a frame is just another event, so anything that holds the loop (a long synchronous parse, a microtask storm, a huge `build`) shows up as a dropped frame on the UI thread. That is the bridge from "event loop trivia" to "I know how to diagnose jank in production".

### Q13. Since the UI isolate now runs on the platform main thread, does anything change for Dart developers?

The ordering semantics are identical: one isolate, one event queue, one microtask queue. What changes is the threading relationship with the platform. Dart and native main-thread code now share one thread on iOS and Android, so synchronous FFI calls into main-thread-only APIs (UIKit, many Android view APIs) are possible without hopping threads, and plugins can avoid some channel round trips. The flip side is that long native work on the main thread and long Dart work now compete for the same thread, so blocking either one hurts both.

### Q14. Why does `setState` inside a `then` callback sometimes throw "setState called after dispose"?

The future completes in a later event or microtask. By then the user may have navigated away and the `State` is disposed. The loop does not know about widget lifecycles. Check `mounted` (or `context.mounted` for a `BuildContext`) after every `await` or inside the callback before touching state or context, and cancel subscriptions and timers in `dispose`.

## Problem solving

### Problem 1: Sum a stream and predict the output

Write `sumStream` that returns the sum of all integers in a stream. Then predict what this program prints:

```dart
Stream<int> countTo(int n) async* {
  for (var i = 1; i <= n; i++) {
    yield i;
  }
}

Future<void> main() async {
  final future = sumStream(countTo(4));
  print('waiting');
  print('sum = ${await future}');
}
```

#### Solution

```dart
Future<int> sumStream(Stream<int> stream) async {
  var sum = 0;
  // await for subscribes, pauses at each iteration and resumes on the next event.
  // If the stream emits an error, it is rethrown here and the subscription is cancelled.
  await for (final value in stream) {
    sum += value;
  }
  return sum;
}

// Equivalent, without async*/await for:
Future<int> sumStreamFold(Stream<int> stream) =>
    stream.fold<int>(0, (previous, element) => previous + element);
```

Output: `waiting` then `sum = 10`. `sumStream` starts synchronously and subscribes, but the generator body only starts in a microtask, so `waiting` prints first. Follow-up questions interviewers like: what if the stream never closes (the future never completes; add a `timeout` or use `take`), and what if an error arrives (the `await for` rethrows it; wrap the loop in `try/catch` to recover).

### Problem 2: Make this frame-friendly

A colleague's code freezes the app for two seconds when a screen opens:

```dart
Future<void> loadIndex(List<String> lines) async {
  for (final line in lines) {
    await Future.microtask(() => _index.add(_parse(line)));
  }
}
```

Explain why the `await` does not help and fix it.

#### Solution

Each `await` on a microtask resumes in the microtask queue, which is drained completely before any event, including the frame. The loop never yields to the engine. Two fixes, depending on the cost:

```dart
import 'dart:isolate';

// Stand-ins for the colleague's types.
final class Entry {
  const Entry(this.key, this.value);
  final String key;
  final String value;
}

final _index = <Entry>[];

Entry _parse(String line) {
  final parts = line.split('=');
  return Entry(parts.first, parts.length > 1 ? parts[1] : '');
}

// 1. Moderate cost: process in chunks and yield to the event queue.
Future<void> loadIndexChunked(List<String> lines) async {
  const chunk = 1000;
  for (var i = 0; i < lines.length; i += chunk) {
    final end = (i + chunk).clamp(0, lines.length);
    for (final line in lines.sublist(i, end)) {
      _index.add(_parse(line));
    }
    await Future<void>.delayed(Duration.zero); // a real event boundary
  }
}

// 2. Heavy cost: parse in another isolate and send back the result.
Future<List<Entry>> loadIndexInIsolate(List<String> lines) =>
    Isolate.run(() => [for (final line in lines) _parse(line)]);
```

The second option keeps the UI thread free entirely, at the cost of copying the `lines` list in (the strings themselves are shared) and the result out (the result transfer is cheap because `Isolate.run` uses `Isolate.exit`).

## Recap

- One thread per isolate; concurrency comes from interleaving, parallelism from more isolates.
- Two queues: all microtasks drain before **each** event.
- Microtasks: `scheduleMicrotask`, `Future.microtask`, `Future.value`, `then` on completed futures, `await` continuations.
- Events: `Future()`, `Future.delayed` (even zero), timers, I/O, port messages, input, frames.
- `then` on a pending future runs synchronously when that future completes.
- `async` bodies run synchronously until the first `await`; results always arrive asynchronously.
- A Flutter frame is an event: transient callbacks, microtasks, build/layout/paint, post-frame callbacks.
- Yield with `Future.delayed(Duration.zero)`, not a microtask; move CPU-heavy work to an isolate.
- Microtask storms and long synchronous code starve frames and input.
