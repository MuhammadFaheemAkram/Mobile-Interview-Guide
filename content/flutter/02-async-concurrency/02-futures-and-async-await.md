---
title: Futures & async/await
summary: Future states, what async and await compile to, error handling that actually catches, Completer, parallel waits, cancellation, Zones and crash reporting.
level: core
tags: [dart, async, future, error-handling, zones, cancellation]
checked: 2026-12-23
---

## Overview

The crash dashboard lists a `SocketException` from a call that sits inside a `try` block. Offline users see an empty profile page, although their saved profile is on the phone.

```dart
Future<Profile> loadProfile() async {
  try {
    return _api.fetchProfile();
  } on Exception {
    return _cache.readProfile();
  }
}
```

One word is missing: `return await`. Without it, the function hands over the unfinished future and leaves the `try` block. When the error arrives, this `catch` is gone and the cache is never read. The analyzer has warned about this line since Dart 3.13, but in this project it was one of 140 warnings.

A **`Future<T>`** is a handle to a value of type `T` (or an error) that will be available later. `async` and `await` let you write code against futures as if it were sequential. Interviews probe three areas:

- **Mechanics**: what `async` really returns, when its body runs, what `await` desugars to.
- **Errors**: which `try/catch` catches what, why `catchError` blows up with type errors, and where unhandled errors go.
- **Coordination**: running futures in parallel, timeouts, cancellation (which Dart does not have built in), and widget lifecycle after an `await`.

## How it works under the hood

### Future states

A future is in exactly one of three states:

| State | Meaning | What listeners see |
| --- | --- | --- |
| Uncompleted | Work is pending | Nothing yet; listeners are stored |
| Completed with a value | Success | `then` callbacks run with the value |
| Completed with an error | Failure | `catchError` / `onError` / `try` around `await` run with error and stack trace |

A future completes **once**. Internally, `_Future` keeps a list of listeners. On completion it propagates to them synchronously; listeners added after completion are notified in a new microtask.

### What `async` really does

Marking a function `async` changes three things:

1. The function **always returns a `Future`**. A `return 42;` completes that future with `42`. A `throw` completes it with an error, even when the throw happens before the first `await`.
2. The body runs **synchronously** on the caller's stack until the first `await`. Only then does control return to the caller.
3. Every `await` becomes a suspension point in a state machine built by the compiler.

```dart
// What you write
Future<int> loadTotal() async {
  final a = await fetchA();
  final b = await fetchB(a);
  return a + b;
}

// Roughly what it means (conceptual desugaring)
Future<int> loadTotalDesugared() {
  final completer = Completer<int>();
  try {
    fetchA().then((a) {
      // continuation 1: everything after the first await
      return fetchB(a).then((b) {
        // continuation 2: everything after the second await
        completer.complete(a + b);
      });
    }).catchError(completer.completeError);
  } catch (e, s) {
    completer.completeError(e, s); // synchronous throws still become future errors
  }
  return completer.future;
}
```

The real implementation uses a suspendable frame rather than nested closures, but the semantics match: local variables survive across awaits, and the continuation is registered as a listener on the awaited future.

### `FutureOr<T>`

`FutureOr<T>` is a union type: either `T` or `Future<T>`. You see it in callbacks (`then`, `Completer.complete`, `Future.sync`) so that a callback can return either a plain value or a future. Inside an `async` function `return` accepts `FutureOr<T>`: returning a future makes the function's own future complete with that future's result (but not inside your `try`, see the first trap below).

### Unhandled errors

If a future completes with an error and has **no** error handler at that moment, the error is reported to the current **Zone's** uncaught error handler. In Flutter, the root handler forwards it to `PlatformDispatcher.instance.onError`. If nothing handles it there, it is printed to the console and, in debug builds, can surface as an "Unhandled Exception" log. In a Flutter app it does not end the UI isolate the way an unhandled exception ends a Java thread, which is precisely why errors get silently lost. A plain Dart command-line program, or an isolate spawned with the default `errorsAreFatal: true`, does terminate.

### Zones

A **Zone** is an execution context that travels with asynchronous callbacks. Every `then`, timer and microtask remembers the zone it was registered in and runs inside it. That is what makes `runZonedGuarded` work: an error thrown three awaits later still reaches the guard. Zones can also carry values (`zoneValues`) and intercept `print`, timers and microtasks, which test frameworks use to control time.

## Code examples

### Error handling that behaves

```dart
import 'dart:async';

class OrderRepository {
  OrderRepository(this._api);
  final OrderApi _api;

  Future<Order> fetchOrder(String id) async {
    try {
      // `await` is required for the try/catch to see async errors.
      return await _api.getOrder(id);
    } on TimeoutException {
      throw const OrderFailure.network();
    } on FormatException catch (e, s) {
      // Keep the stack trace when rethrowing as a domain error.
      Error.throwWithStackTrace(OrderFailure.parsing(e.message), s);
    }
  }
}

sealed class OrderFailure implements Exception {
  const OrderFailure();
  const factory OrderFailure.network() = NetworkFailure;
  const factory OrderFailure.parsing(String message) = ParsingFailure;
}

final class NetworkFailure extends OrderFailure {
  const NetworkFailure();
}

final class ParsingFailure extends OrderFailure {
  const ParsingFailure(this.message);
  final String message;
}

abstract interface class OrderApi {
  Future<Order> getOrder(String id);
}

final class Order {
  const Order(this.id);
  final String id;
}
```

### `catchError` versus `onError`

```dart
Future<int> score() async => throw StateError('no score');

void demo() {
  // Wrong: the handler returns a String for a Future<int>.
  // The parameter is typed `Function`, so this compiles (the analyzer only warns).
  // When the error is handled, the returned future fails with an ArgumentError.
  // score().catchError((Object e) => 'fallback');

  // Right: return a value of the future's type.
  score().catchError((Object e) => 0);

  // Better: the typed extension only handles the error type you name,
  // and its handler type is checked at compile time.
  score().onError<StateError>((error, stackTrace) => 0);
}
```

### Wrapping a callback API with a `Completer`

```dart
import 'dart:async';

/// A legacy SDK that reports results through callbacks.
abstract interface class LegacyLocationSdk {
  void requestLocation({
    required void Function(double lat, double lng) onSuccess,
    required void Function(String reason) onFailure,
  });
}

Future<(double, double)> currentLocation(LegacyLocationSdk sdk) {
  final completer = Completer<(double, double)>();
  sdk.requestLocation(
    onSuccess: (lat, lng) {
      // Guard: some SDKs call back more than once (for example after a retry).
      if (!completer.isCompleted) completer.complete((lat, lng));
    },
    onFailure: (reason) {
      if (!completer.isCompleted) {
        completer.completeError(StateError(reason), StackTrace.current);
      }
    },
  );
  return completer.future;
}
```

Calling `complete` or `completeError` a second time throws a `StateError` ("Future already completed"). The `isCompleted` guard is the standard defence against callback APIs that fire twice.

### Parallel waiting

```dart
Future<void> loadDashboard(Api api) async {
  // Records: heterogeneous types, each keeps its static type.
  final (profile, orders, wallet) =
      await (api.profile(), api.orders(), api.wallet()).wait;
  print('${profile.name} has ${orders.length} orders, balance ${wallet.balance}');
}

Future<void> loadDashboardSafely(Api api) async {
  try {
    final (profile, orders, wallet) =
        await (api.profile(), api.orders(), api.wallet()).wait;
    print(profile.name);
  } on ParallelWaitError<(Profile?, List<Order>?, Wallet?),
      (AsyncError?, AsyncError?, AsyncError?)> catch (e) {
    // values holds whatever succeeded; errors holds the failures in the same positions.
    final (profile, orders, _) = e.values;
    final (_, _, walletError) = e.errors;
    print('partial: $profile, ${orders?.length}, wallet failed: ${walletError?.error}');
  }
}

Future<List<Image>> loadThumbnails(List<Uri> uris, ImageApi api) {
  // Homogeneous list: Future.wait.
  // eagerError: true fails fast on the first error instead of waiting for all.
  return Future.wait(
    [for (final uri in uris) api.download(uri)],
    eagerError: true,
  );
}

abstract interface class Api {
  Future<Profile> profile();
  Future<List<Order>> orders();
  Future<Wallet> wallet();
}

abstract interface class ImageApi {
  Future<Image> download(Uri uri);
}

final class Profile {
  const Profile(this.name);
  final String name;
}

final class Wallet {
  const Wallet(this.balance);
  final int balance;
}

final class Image {}
```

### Crash reporting setup

```dart
import 'dart:async';
import 'dart:ui';

import 'package:flutter/foundation.dart';
import 'package:flutter/widgets.dart';

Future<void> main() async {
  WidgetsFlutterBinding.ensureInitialized();

  // 1. Errors caught by the framework: build, layout, paint, gesture callbacks.
  FlutterError.onError = (details) {
    FlutterError.presentError(details); // keep the console dump (ErrorWidget.builder draws the red screen)
    CrashReporter.record(details.exception, details.stack, fatal: false);
  };

  // 2. Uncaught asynchronous errors that reach the root zone.
  PlatformDispatcher.instance.onError = (error, stack) {
    CrashReporter.record(error, stack, fatal: true);
    return true; // handled: do not forward to the default handler
  };

  runApp(const App());
}

class CrashReporter {
  static void record(Object error, StackTrace? stack, {required bool fatal}) {
    // Send to Crashlytics, Sentry or your own backend.
    debugPrint('[$fatal] $error\n$stack');
  }
}

class App extends StatelessWidget {
  const App({super.key});

  @override
  Widget build(BuildContext context) => const SizedBox.shrink();
}
```

Before `PlatformDispatcher.onError` existed, the common pattern wrapped `runApp` in `runZonedGuarded`. That still works, but you must call `ensureInitialized` **inside** the same zone as `runApp`, or Flutter logs a "Zone mismatch" warning and errors can escape the guard. `runZonedGuarded` remains the right tool for scoping error handling around a specific piece of work, such as a background sync job.

### `mounted` checks after awaits

```dart
import 'package:material_ui/material_ui.dart';

class CheckoutButton extends StatefulWidget {
  const CheckoutButton({super.key, required this.pay});

  final Future<void> Function() pay;

  @override
  State<CheckoutButton> createState() => _CheckoutButtonState();
}

class _CheckoutButtonState extends State<CheckoutButton> {
  bool _busy = false;

  Future<void> _onPressed() async {
    setState(() => _busy = true);
    try {
      await widget.pay();
      // The user may have left the screen while we were waiting.
      if (!mounted) return;
      ScaffoldMessenger.of(context).showSnackBar(
        const SnackBar(content: Text('Payment complete')),
      );
      Navigator.of(context).pop();
    } catch (_) {
      if (!mounted) return;
      // A timeout or lost connection does not prove the payment failed,
      // so do not say it did. Only a clear decline from the server is a failure.
      ScaffoldMessenger.of(context).showSnackBar(
        const SnackBar(content: Text('Payment not confirmed. Check its status before paying again.')),
      );
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    return FilledButton(
      onPressed: _busy ? null : _onPressed,
      child: _busy ? const CircularProgressIndicator() : const Text('Pay'),
    );
  }
}
```

In a `StatelessWidget` or a free function that receives a `BuildContext`, check `context.mounted` instead. The `use_build_context_synchronously` lint flags context use after an `await` without such a check.

## Pitfalls and interview traps

> [!TRAP]
> `return future;` inside `try` does **not** catch that future's error. The function returns the pending future and leaves the `try` block before the error exists. Write `return await future;` when the `try/catch` (or `finally`) must cover it. Since Dart 3.13 the analyzer warns about the missing `await` by default (`unawaited_return_in_try_block`).

> [!TRAP]
> `catchError` on a `Future<T>` must return `FutureOr<T>`. Returning `null` from a handler on a `Future<int>`, or a `String`, is not a compile error (the analyzer warns only when it can see the closure's type) and fails at runtime with an `ArgumentError`. Prefer `try/catch` with `await`, or the typed `onError<E>()` extension.

> [!TRAP]
> `future.timeout(...)` does **not** stop the underlying work. It completes the returned future with a `TimeoutException` (or the `onTimeout` value) while the original request keeps running and its result is discarded.

> [!TRAP]
> `void doWork() async { ... }` cannot be awaited and its errors go straight to the zone. Use `Future<void>` for anything except event handlers whose signature forces `void`, such as `onPressed`.

> [!WARNING]
> `Future.wait` without `eagerError` waits for **every** future to finish before reporting the first error. With a slow request in the list, a fast failure is reported late. Use `eagerError: true` when you want to fail fast, and `cleanUp` to release resources from the futures that did succeed.

> [!TRAP]
> "`await` blocks the thread." It suspends the **function**, not the thread. Other events, frames and futures keep running, which is also why state can change between two awaits.

## Interview questions

### Q1. What are the states of a Future and can a Future complete twice?

Uncompleted, completed with a value, completed with an error. It completes at most once. A `Completer` enforces this by throwing `StateError` on a second `complete` or `completeError`, so code bridging callback APIs should check `isCompleted`. Listeners attached before completion run synchronously as the future completes; listeners attached afterwards run in a new microtask. With a normal `Completer`, `complete()` completes the future in a microtask, so code after the call still runs first; only `Completer.sync()` completes on the spot.

### Q2. When does the body of an `async` function run, and what does it return?

It runs synchronously, on the caller's stack, up to the first `await`. At that point the function returns a pending `Future` to the caller and the rest of the body becomes a continuation. It always returns a `Future`, even if the body only does `return 1;`, and even a synchronous `throw` before the first `await` becomes a failed future rather than an exception at the call site. That last point differs from a non-`async` function that returns a `Future`: if it throws before creating the future, the caller gets a synchronous exception.

### Q3. How does `await` work?

The compiler turns the function into a state machine. At `await expr`, it evaluates `expr`, and if it is a future it registers a continuation as a listener on it; if it is not a future the continuation is scheduled as a microtask. The current frame is suspended and control returns to the event loop. When the future completes, the continuation resumes the function with the value, or throws the error at the `await` so a surrounding `try/catch` can handle it. No thread is blocked.

### Q4. Why does `return future;` inside `try` not catch the error, while `return await future;` does?

Without `await`, the `return` hands the pending future to the caller and the `try` block exits immediately, so when the error arrives there is no `catch` on the stack. With `await`, the function suspends inside the `try`, and when the error arrives it is rethrown at the `await`, inside the `try`. The same applies to `finally`: cleanup that must wait for the work needs `return await`.

### Q5. What is wrong with `catchError`, and what do you use instead?

`catchError` has a loosely typed handler (`Function`), so the compiler does not reject a handler with the wrong return type or parameters; at best the analyzer warns. Returning the wrong type fails at runtime. It also catches every error unless you pass `test:`, which hides bugs such as `TypeError`. Prefer `try/catch` with `on SpecificException` around `await`, or `future.onError<SpecificException>((e, s) => fallback)`, which is generic, type-checked and only handles the named type.

### Q6. What happens to an error in a future nobody listens to?

It is an **unhandled async error**. When the future completes with an error and has no handler, the error goes to the current zone's uncaught error handler. In Flutter that ends at `PlatformDispatcher.instance.onError`, which is where a crash reporter should hook in. The Flutter app keeps running, which is good for users but means the error is invisible unless you report it. If you intentionally ignore a future's error, say so with `future.ignore()`.

### Q7. How do you run several futures in parallel and collect their results?

Start them all first, then wait. For a list of the same type, `Future.wait(list)` returns `Future<List<T>>`. For different types, use the record extension: `final (a, b) = await (fa, fb).wait;`, which keeps each static type. On failure, `Future.wait` reports the first error (after all complete, or immediately with `eagerError: true`), while record `.wait` and `Iterable<Future>.wait` throw a `ParallelWaitError` whose `values` and `errors` let you use partial results. A common bug is writing `final a = await fa(); final b = await fb();` and calling it parallel: that is sequential.

### Q8. What does `Future.any` do and when is it useful?

It completes with the result of the **first** future to complete, value or error. The others keep running and their results are ignored. Use cases: racing a cache against a network call, racing mirrors of a CDN, or implementing a custom timeout with a fallback. Remember that losing futures are not cancelled, and an early error wins too, so race only futures that fail meaningfully.

### Q9. How do you cancel a Future in Dart?

You cannot cancel a `Future` itself. A future is a result handle, not a task handle. Cancellation must be designed in:

- **Cancellation tokens**: pass a token down; the work checks it between steps and stops.
- **`CancelableOperation`** from `package:async`: wraps a future, `cancel()` runs an `onCancel` callback and the operation's `value` never completes (or `valueOrCancellation()` completes with a fallback).
- **Library support**: dio's `CancelToken` aborts the HTTP request and throws a `DioException` of type `cancel`; in `package:http`, an `AbortableRequest` (1.5+) has an `abortTrigger`, and closing the `Client` aborts all its in-flight requests.
- **Streams**: a `StreamSubscription` is cancellable, so `switchMap`-style designs get cancellation for free.
- **Ignore the result**: a request ID or generation counter so stale results are dropped even if the work runs to completion.

```dart
import 'dart:async';

import 'package:async/async.dart';

class SearchController {
  CancelableOperation<List<String>>? _current;

  Future<List<String>?> search(String query, SearchApi api) async {
    // Cancel the previous operation; its value will never be delivered.
    // Do not await here: two quick calls could both pass the gap, and one
    // operation would never be cancelled.
    unawaited(_current?.cancel());
    final op = CancelableOperation.fromFuture(
      api.search(query),
      onCancel: () => api.abort(query), // free the underlying resource if the API allows
    );
    _current = op;
    return op.valueOrCancellation(null); // null means superseded: ignore it
  }
}

abstract interface class SearchApi {
  Future<List<String>> search(String query);
  void abort(String query);
}
```

> [!SENIOR]
> The senior framing: cancellation is a contract between caller and callee, not a feature of futures. Decide per layer who owns it. The HTTP client aborts sockets, the repository maps cancellation to a domain result, and the UI layer only cares that stale results never reach the screen. Without that design, "cancel" just means "ignore", and the wasted work still costs battery and data.

### Q10. What is `unawaited` and why do the lints care?

`unawaited(future)` from `dart:async` marks a future you deliberately do not await, such as an analytics call. The `unawaited_futures` lint warns when a future returned inside an `async` function is neither awaited nor marked, because that is usually a forgotten `await` that lets errors escape and ordering break. `discarded_futures` goes further and warns when a future is discarded in a non-`async` function. Both catch real production bugs: a missing `await` on a save before `Navigator.pop` is a classic. If you also want to drop its errors, use `future.ignore()`.

### Q11. What are Zones and how does Flutter use them for error handling?

A zone is a context that follows asynchronous callbacks: every callback runs in the zone it was registered in. `runZonedGuarded(body, onError)` catches every uncaught error from `body` and everything it schedules. Zones can also override `print`, timers and microtasks, which is how `fake_async` and widget tests control time. In Flutter, error reporting uses two hooks: `FlutterError.onError` for errors the framework catches during build, layout, paint and gesture handling, and `PlatformDispatcher.instance.onError` for uncaught async errors. A `runZonedGuarded` wrapper around `runApp` is the older pattern and requires `ensureInitialized` to run in the same zone.

### Q12. When must you check `mounted` and why is `context.mounted` different?

After any `await` in a `State` method before calling `setState`, reading `context`, or using `Navigator`/`ScaffoldMessenger`, because the widget may have been disposed while suspended. `mounted` is a `State` property. `context.mounted` is the `BuildContext` equivalent and is the right check when you only have a context, for example in a helper function or a `StatelessWidget`. Note that a `State`'s own `context` and `mounted` agree; a context captured from a different widget (a dialog's builder context, say) can be unmounted while your state is alive, so check the context you are about to use.

### Q13. How would you add a timeout to a request, and what are the caveats?

`await request().timeout(const Duration(seconds: 10))` throws `TimeoutException` after ten seconds, or returns the `onTimeout` callback's value if given. Caveats: the request keeps running, so for HTTP set the client's own timeouts (dio's `connectTimeout`/`receiveTimeout`) or cancel it so sockets are released; a timeout on a stream (`stream.timeout`) is per-event, not total; and in tests, timeouts should be driven with `fake_async` rather than real waits.

### Q14. Your app shows the wrong data after the user switches tabs quickly. How do futures cause this?

Two requests are in flight; the older, slower one completes last and overwrites the newer result. Nothing in the future model orders completions by start time. Fixes: track a request ID and drop results that are not the latest, cancel the previous request (`CancelToken`, `CancelableOperation`), or model the input as a stream and use `switchMap`/`restartable()` so only the latest request's result is emitted. The concurrency patterns topic in this section covers each with code.

## Problem solving

### Problem 1: Retry a future with a limit

Write `withRetry` that calls an async function up to `maxAttempts` times, waiting `delay` between attempts, and rethrows the last error with its original stack trace.

#### Solution

```dart
Future<T> withRetry<T>(
  Future<T> Function() action, {
  int maxAttempts = 3,
  Duration delay = const Duration(milliseconds: 500),
  bool Function(Object error)? retryIf,
}) async {
  assert(maxAttempts > 0);
  for (var attempt = 1; ; attempt++) {
    try {
      return await action(); // await is essential so the catch sees the error
    } catch (error, stack) {
      final canRetry = attempt < maxAttempts && (retryIf?.call(error) ?? true);
      if (!canRetry) Error.throwWithStackTrace(error, stack);
      await Future<void>.delayed(delay);
    }
  }
}
```

Interview follow-ups: add exponential backoff with jitter, retry only idempotent operations (or writes that reuse the same idempotency key), and do not retry 4xx responses other than 408 and 429. The concurrency patterns topic has the full version.

### Problem 2: Convert a callback API that can fire many times

A Bluetooth SDK calls `onValue` repeatedly and `onDone` at the end. A teammate wrapped it in a `Completer` and sees `Bad state: Future already completed`. What is wrong and what is the right abstraction?

#### Solution

A `Completer` models one value. Multiple callbacks need a `Stream`:

```dart
import 'dart:async';

abstract interface class BleSdk {
  void subscribe({
    required void Function(List<int> value) onValue,
    required void Function(Object error) onError,
    required void Function() onDone,
  });
  void unsubscribe();
}

Stream<List<int>> characteristicValues(BleSdk sdk) {
  late final StreamController<List<int>> controller;
  controller = StreamController<List<int>>(
    onListen: () => sdk.subscribe(
      onValue: controller.add,
      onError: controller.addError,
      onDone: controller.close,
    ),
    // Unsubscribing when the listener cancels avoids leaking native callbacks.
    onCancel: sdk.unsubscribe,
  );
  return controller.stream;
}
```

If only the first value matters, keep the `Completer` but guard with `isCompleted` and unsubscribe after completing.

## Recap

- A Future is uncompleted, completed with a value, or completed with an error, exactly once.
- `async` always returns a Future; its body runs synchronously until the first `await`; synchronous throws become future errors.
- `await` registers a continuation and suspends the function, never the thread.
- Use `return await` inside `try`/`finally`; prefer `try/catch` or `onError<E>` over untyped `catchError`.
- `Future.wait` for lists, `(a, b).wait` for records with `ParallelWaitError` partial results; `eagerError` to fail fast.
- Timeouts and `Future.any` do not cancel work; design cancellation with tokens, `CancelableOperation` or `CancelToken`.
- Mark intentional fire-and-forget with `unawaited`; enable `unawaited_futures` and `discarded_futures`.
- Crash reporting: `FlutterError.onError` plus `PlatformDispatcher.instance.onError`; `runZonedGuarded` for scoped guards.
- Check `mounted` or `context.mounted` after every `await` before touching UI.
