---
title: Concurrency Patterns
summary: Single-threaded race conditions, stale responses, debounce, throttle, mutex, single-flight, token refresh, retry with backoff, rate limiting, producer and consumer, and the bloc_concurrency transformers, all with complete Dart code.
level: senior
tags: [dart, concurrency, patterns, networking, bloc]
checked: 2026-12-23
---

## Overview

"Dart is single-threaded, so there are no race conditions" is one of the most expensive misconceptions in Flutter teams. There are no **data races** inside an isolate, but there are plenty of **logical races**: every `await` is a point where other code can run and change the world. Senior interviews ask you to name these races and write the patterns that tame them, usually from scratch, on a whiteboard or in a live coding session.

This topic is a toolbox. Each pattern has the problem it solves, complete code, and its trade-offs.

| Problem | Pattern |
| --- | --- |
| State changes between check and act across an `await` | Mutex / serialise, or re-check after the await |
| Old response overwrites a newer one | Request tokens, cancellation, `switchMap`, `restartable()` |
| Too many calls from fast input | Debounce, throttle |
| The same request fired several times at once | Single-flight deduplication |
| Many requests hit 401 at the same time | Queued single refresh, then replay |
| Flaky network | Retry with exponential backoff and jitter |
| Server limits or device limits | Semaphore, token bucket |
| Work produced faster than consumed | Producer/consumer queue with bounded concurrency |
| Double taps on "Pay" | Droppable / exhaust semantics |

## How it works under the hood

### Interleaving at await points

Inside an isolate, a synchronous block of code is atomic: nothing else runs until it returns. An `async` function is atomic only **between** awaits. At each `await` the function suspends, and any other event (a tap, a timer, another response) can run and mutate shared state before it resumes.

```mermaid
sequenceDiagram
  participant A as "Tap 1: withdraw 80"
  participant S as "Shared balance = 100"
  participant B as "Tap 2: withdraw 80"
  A->>S: "read balance 100, check ok"
  A->>A: "await api.withdraw"
  B->>S: "read balance 100, check ok"
  B->>B: "await api.withdraw"
  A->>S: "balance = 100 - 80 = 20"
  B->>S: "balance = 100 - 80 = 20, wrong"
```

The bug is a classic **check-then-act** race and a **lost update**. The cure is one of: take the server's result or do the read-modify-write synchronously after the await, serialise the whole operation, or drop the second request.

### Ordering of responses

Network responses arrive in whatever order the network delivers them. If request A starts before request B but finishes after it, naive code shows A's (stale) result. Futures carry no notion of "newer", so ordering must be imposed by the caller.

## Code examples

### 1. The single-threaded race and two fixes

```dart
final class Wallet {
  Wallet(this._api);
  final WalletApi _api;
  int balance = 100;

  // Buggy: check and write are separated by an await.
  Future<void> withdrawBuggy(int amount) async {
    final before = balance;
    if (before < amount) throw StateError('Insufficient funds');
    await _api.withdraw(amount);
    balance = before - amount; // `before` may be stale: another withdrawal's write is lost
  }

  // Fix A: trust the server and apply its authoritative result atomically.
  Future<void> withdraw(int amount) async {
    final newBalance = await _api.withdraw(amount); // server rejects overdrafts
    balance = newBalance; // single synchronous write, no stale local read
  }
}

abstract interface class WalletApi {
  Future<int> withdraw(int amount);
}
```

Fix A still trusts response order: if two withdrawals overlap and the first answer arrives last, the older balance wins. Fix B, serialising the operation with a mutex, comes next and closes that gap.

### 2. Mutex with a Completer chain

```dart
import 'dart:async';

/// Runs async critical sections one at a time, in call order.
final class Mutex {
  Future<void> _tail = Future.value();

  Future<T> protect<T>(Future<T> Function() criticalSection) {
    final previous = _tail;
    final released = Completer<void>();
    // The next caller waits on our release, which always completes normally,
    // so an error in one section does not poison the lock.
    _tail = released.future;
    return previous
        .then((_) => criticalSection())
        .whenComplete(released.complete);
  }
}

final class SafeWallet {
  SafeWallet(this._api);
  final WalletApi _api;
  final _lock = Mutex();
  int balance = 100;

  Future<void> withdraw(int amount) => _lock.protect(() async {
        if (balance < amount) throw StateError('Insufficient funds');
        balance = await _api.withdraw(amount);
      });
}
```

`package:synchronized` provides the same idea as `Lock().synchronized(() async { ... })`, plus reentrant locks. Note the lock is per isolate; it does nothing across isolates or app instances.

### 3. Stale responses: request tokens

```dart
import 'package:flutter/foundation.dart';

final class ProductSearchViewModel extends ChangeNotifier {
  ProductSearchViewModel(this._api);
  final SearchApi _api;

  int _generation = 0;
  List<String> results = const [];
  bool loading = false;
  Exception? error;

  Future<void> search(String query) async {
    final ticket = ++_generation; // newest call owns the screen
    loading = true;
    error = null;
    notifyListeners();
    try {
      final data = await _api.search(query);
      if (ticket != _generation) return; // a newer search started: drop this result
      results = data;
    } on Exception catch (e) {
      if (ticket == _generation) error = e; // a stale search's error is dropped too
    } finally {
      if (ticket == _generation) {
        loading = false;
        notifyListeners();
      }
    }
  }

  @override
  void dispose() {
    _generation++; // a late response must not notify a disposed notifier
    super.dispose();
  }
}

abstract interface class SearchApi {
  Future<List<String>> search(String query);
}
```

Tokens make stale results harmless but do not stop the old request. Pair them with cancellation (dio `CancelToken`, `CancelableOperation`) when bandwidth or server load matters. The stream equivalent is RxDart `switchMap`, and the BLoC equivalent is `restartable()`.

### 4. Debounce and throttle from scratch

```dart
import 'dart:async';

/// Debounce: run only after calls have stopped for [delay]. Trailing edge.
final class Debouncer {
  Debouncer(this.delay);
  final Duration delay;
  Timer? _timer;

  void call(void Function() action) {
    _timer?.cancel(); // each call restarts the countdown
    _timer = Timer(delay, action);
  }

  void dispose() => _timer?.cancel();
}

/// Throttle: run at most once per [interval]. Leading edge, with an optional trailing call.
final class Throttler {
  Throttler(this.interval, {this.trailing = true});
  final Duration interval;
  final bool trailing;
  Timer? _cooldown;
  void Function()? _pending;

  void call(void Function() action) {
    if (_cooldown == null) {
      action(); // leading edge: fire immediately
      _startCooldown();
    } else if (trailing) {
      _pending = action; // remember only the latest call during cooldown
    }
  }

  void _startCooldown() {
    _cooldown = Timer(interval, () {
      _cooldown = null;
      final pending = _pending;
      _pending = null;
      if (pending != null) call(pending); // trailing edge, starts a new window
    });
  }

  void dispose() {
    _cooldown?.cancel();
    _pending = null;
  }
}
```

Stream versions, useful in repositories and BLoC transformers:

```dart
import 'dart:async';

/// Named `debounced` to avoid clashing with RxDart's own `debounce` extension.
extension DebounceStream<T> on Stream<T> {
  Stream<T> debounced(Duration delay) {
    late StreamController<T> controller;
    StreamSubscription<T>? sub;
    Timer? timer;
    T? last;
    var hasLast = false;

    controller = StreamController<T>(
      onListen: () {
        sub = listen(
          (event) {
            last = event;
            hasLast = true;
            timer?.cancel();
            timer = Timer(delay, () {
              hasLast = false;
              controller.add(last as T);
            });
          },
          onError: controller.addError,
          onDone: () {
            timer?.cancel();
            if (hasLast) controller.add(last as T); // flush the final value
            controller.close();
          },
        );
      },
      onPause: () => sub?.pause(),
      onResume: () => sub?.resume(),
      onCancel: () {
        timer?.cancel();
        return sub?.cancel();
      },
    );
    return controller.stream;
  }
}
```

| | Debounce | Throttle |
| --- | --- | --- |
| Fires | After input stops for the delay | At most once per interval |
| Good for | Search-as-you-type, autosave, resize | Scroll position, location updates, button spam |
| Risk | Never fires under continuous input | Drops intermediate values |

### 5. Single-flight request deduplication

```dart
import 'dart:async';

/// Concurrent callers asking for the same key share one in-flight future.
final class SingleFlight<K, V> {
  final _inFlight = <K, Future<V>>{};

  Future<V> run(K key, Future<V> Function() fetch) {
    final existing = _inFlight[key];
    if (existing != null) return existing;

    final future = fetch();
    _inFlight[key] = future;
    // Remove on success or error so the next call after completion refetches.
    future.whenComplete(() {
      _inFlight.remove(key);
    }).ignore();
    return future;
  }
}

final class UserRepository {
  UserRepository(this._api);
  final UserApi _api;
  final _flights = SingleFlight<String, User>();

  // Five widgets asking for the same profile at startup produce one request.
  Future<User> user(String id) => _flights.run(id, () => _api.fetchUser(id));
}

abstract interface class UserApi {
  Future<User> fetchUser(String id);
}

final class User {}
```

The `.ignore()` on the `whenComplete` future is important: `whenComplete` returns a new future that carries the original error, and nobody listens to it, so without `ignore` every failure would also be reported as an unhandled error.

### 6. Token refresh with concurrent 401s

Ten requests fire, the access token has just expired, and all ten get 401. The naive interceptor refreshes ten times; with rotating refresh tokens, nine of those fail and log the user out. The fix: one refresh at a time, everyone else waits for it, then replays with the new token.

```dart
import 'dart:async';

/// Framework-agnostic version: single-flight refresh plus one replay.
final class AuthenticatedClient {
  AuthenticatedClient(this._http, this._tokens);

  final RawHttp _http;
  final TokenStore _tokens;
  Future<String>? _refreshing; // shared by all callers while a refresh runs

  Future<HttpResult> send(HttpRequestSpec request) async {
    final tokenUsed = await _tokens.accessToken();
    final response = await _http.send(request, token: tokenUsed);
    if (response.statusCode != 401) return response;

    final fresh = await _refreshOnce(tokenUsed);
    return _http.send(request, token: fresh); // replay once; a second 401 is final
  }

  Future<String> _refreshOnce(String? tokenUsed) {
    return _refreshing ??= _doRefresh(tokenUsed).whenComplete(() => _refreshing = null);
  }

  Future<String> _doRefresh(String? tokenUsed) async {
    // Another request may already have refreshed while ours was in flight.
    final current = await _tokens.accessToken();
    if (current != null && current != tokenUsed) return current;
    final refreshToken = await _tokens.refreshToken();
    if (refreshToken == null) throw const SessionExpired();
    final pair = await _http.refresh(refreshToken); // must not go through send()
    await _tokens.save(pair.access, pair.refresh);
    return pair.access;
  }
}

final class SessionExpired implements Exception {
  const SessionExpired();
}

abstract interface class RawHttp {
  Future<HttpResult> send(HttpRequestSpec request, {required String? token});

  /// Throws [SessionExpired] only when the server rejects the refresh token
  /// (400/401). A timeout or 5xx throws something else and keeps the session.
  Future<({String access, String refresh})> refresh(String refreshToken);
}

abstract interface class TokenStore {
  Future<String?> accessToken();
  Future<String?> refreshToken();
  Future<void> save(String access, String refresh);
}

final class HttpRequestSpec {
  const HttpRequestSpec(this.method, this.path);
  final String method;
  final String path;
}

final class HttpResult {
  const HttpResult(this.statusCode, this.body);
  final int statusCode;
  final String body;
}
```

With dio, `QueuedInterceptor` processes interceptor callbacks one at a time, which gives the queueing for free. The replay must use a client **without** this interceptor: through the same client, a replay that fails again would queue behind the very callback that is awaiting it, and both would hang.

```dart
import 'package:dio/dio.dart';

final class RefreshInterceptor extends QueuedInterceptor {
  RefreshInterceptor(
    this._tokens,
    this._plainDio, {
    required this.apiHost,
    required this.onSessionExpired,
  });

  final TokenStore _tokens;
  final Dio _plainDio; // same base URL, no auth interceptor: refresh and replay
  final String apiHost;
  final Future<void> Function() onSessionExpired; // clear tokens, route to login

  @override
  Future<void> onRequest(
    RequestOptions options,
    RequestInterceptorHandler handler,
  ) async {
    final token = await _tokens.accessToken();
    // Never send the token to another host.
    if (token != null && options.uri.host == apiHost) {
      options.headers['Authorization'] = 'Bearer $token';
    }
    handler.next(options);
  }

  @override
  Future<void> onError(DioException err, ErrorInterceptorHandler handler) async {
    final sentWith = err.requestOptions.headers['Authorization'];
    if (err.response?.statusCode != 401 || sentWith == null) {
      handler.next(err);
      return;
    }
    try {
      var token = await _tokens.accessToken();
      // Only refresh if nobody refreshed since this request was sent.
      if (token != null && 'Bearer $token' == sentWith) token = await _refresh();
      if (token == null) {
        handler.next(err); // logged out, or the refresh token was rejected
        return;
      }
      final retry = err.requestOptions..headers['Authorization'] = 'Bearer $token';
      // One replay. A second 401 lands in the catch and is final.
      handler.resolve(await _plainDio.fetch<Object?>(retry));
    } on DioException catch (e) {
      handler.next(e); // timeout, 5xx or failed replay: the session stays
    }
  }

  /// Returns null when the server rejected the refresh token.
  Future<String?> _refresh() async {
    try {
      final res = await _plainDio.post<Map<String, Object?>>(
        '/auth/refresh',
        data: {'refresh_token': await _tokens.refreshToken()},
      );
      final token = res.data!['access_token']! as String;
      await _tokens.save(token, res.data!['refresh_token']! as String);
      return token;
    } on DioException catch (e) {
      final status = e.response?.statusCode;
      if (status != 400 && status != 401) rethrow;
      await onSessionExpired();
      return null;
    }
  }
}
```

### 7. Retry with exponential backoff and jitter

```dart
import 'dart:async';
import 'dart:io';
import 'dart:math';

final _random = Random();

/// Full jitter: wait a random time in [0, min(cap, base * 2^attempt)].
Future<T> retryWithBackoff<T>(
  Future<T> Function() action, {
  int maxAttempts = 5,
  Duration base = const Duration(milliseconds: 300),
  Duration cap = const Duration(seconds: 10),
  bool Function(Object error) retryIf = _isTransient,
}) async {
  for (var attempt = 0; ; attempt++) {
    try {
      return await action();
    } catch (error, stack) {
      final last = attempt + 1 >= maxAttempts;
      if (last || !retryIf(error)) Error.throwWithStackTrace(error, stack);
      final exp = base.inMilliseconds * pow(2, min(attempt, 20)); // capped: no overflow
      final ceiling = min(cap.inMilliseconds, exp.toInt());
      await Future<void>.delayed(Duration(milliseconds: _random.nextInt(ceiling + 1)));
    }
  }
}

bool _isTransient(Object error) =>
    error is TimeoutException || error is SocketException || error is TransientHttpError;

final class TransientHttpError implements Exception {
  const TransientHttpError(this.statusCode); // e.g. 502, 503, 504, 429
  final int statusCode;
}
```

Jitter spreads retries from many clients so they do not hit a recovering server in synchronised waves (the thundering herd). Only retry idempotent operations, or send an idempotency key with mutations such as payments (the same key on every attempt). Honour `Retry-After` on 429 and 503 when the server sends it.

### 8. Rate limiting: semaphore and token bucket

```dart
import 'dart:async';
import 'dart:collection';

/// Limits how many operations run at the same time.
final class Semaphore {
  Semaphore(this.maxConcurrent) : assert(maxConcurrent > 0);
  final int maxConcurrent;
  int _running = 0;
  final _waiters = Queue<Completer<void>>();

  Future<T> run<T>(Future<T> Function() task) async {
    if (_running >= maxConcurrent) {
      final slot = Completer<void>();
      _waiters.add(slot);
      await slot.future; // the slot is handed over, so _running already counts us
    } else {
      _running++;
    }
    try {
      return await task();
    } finally {
      if (_waiters.isNotEmpty) {
        _waiters.removeFirst().complete(); // pass our slot to the next waiter
      } else {
        _running--;
      }
    }
  }
}

/// Limits the average start rate; bursts up to [capacity] are allowed.
final class TokenBucket {
  TokenBucket({required this.capacity, required this.refillEvery})
      : _tokens = capacity;

  final int capacity;
  final Duration refillEvery; // one token added per interval
  int _tokens;
  final _clock = Stopwatch()..start(); // monotonic: immune to device clock changes
  Duration _lastRefill = Duration.zero;

  Future<void> acquire() async {
    while (true) {
      _refill();
      if (_tokens > 0) {
        _tokens--;
        return;
      }
      await Future<void>.delayed(refillEvery);
    }
  }

  void _refill() {
    final elapsed = _clock.elapsed - _lastRefill;
    final newTokens = elapsed.inMicroseconds ~/ refillEvery.inMicroseconds;
    if (newTokens > 0) {
      _tokens = (_tokens + newTokens).clamp(0, capacity);
      _lastRefill += refillEvery * newTokens;
    }
  }
}

// Usage: at most 4 image uploads in parallel, and on average 10 starts per second
// (after an idle period, up to 10 can start at once).
final uploads = Semaphore(4);
final starts = TokenBucket(capacity: 10, refillEvery: const Duration(milliseconds: 100));

Future<void> upload(Future<void> Function() send) =>
    uploads.run(() async {
      await starts.acquire();
      await send();
    });
```

### 9. Cancellation tokens

```dart
final class CancellationToken {
  bool _cancelled = false;
  final _callbacks = <void Function()>[];

  bool get isCancelled => _cancelled;

  void cancel() {
    if (_cancelled) return;
    _cancelled = true;
    for (final cb in _callbacks) {
      cb(); // e.g. abort the HTTP request, close a file
    }
    _callbacks.clear();
  }

  void onCancel(void Function() callback) =>
      _cancelled ? callback() : _callbacks.add(callback);

  void throwIfCancelled() {
    if (_cancelled) throw const OperationCancelled();
  }
}

final class OperationCancelled implements Exception {
  const OperationCancelled();
}

Future<void> syncAll(List<String> ids, CancellationToken token, Future<void> Function(String) syncOne) async {
  for (final id in ids) {
    token.throwIfCancelled(); // cooperative: check between steps
    await syncOne(id);
  }
}
```

### 10. Producer and consumer with bounded concurrency

```dart
import 'dart:async';

/// Producers add jobs at any rate; at most [workers] jobs run at once.
final class JobQueue<T> {
  JobQueue({required this.workers, required this.handle}) {
    _controller.stream.listen(_onJob);
  }

  final int workers;
  final Future<void> Function(T job) handle;
  final _controller = StreamController<T>();
  final _backlog = <T>[];
  int _active = 0;

  void add(T job) => _controller.add(job);

  void _onJob(T job) {
    _backlog.add(job);
    _pump();
  }

  void _pump() {
    while (_active < workers && _backlog.isNotEmpty) {
      final job = _backlog.removeAt(0);
      _active++;
      Future.sync(() => handle(job)).catchError((Object e) {
        // Log and continue: one failed job must not stop the queue.
      }).whenComplete(() {
        _active--;
        _pump();
      });
    }
  }

  /// Stops accepting jobs; queued and running ones still finish.
  Future<void> close() => _controller.close();
}
```

For a strictly sequential consumer, the stream alone is enough: listening to `stream.asyncMap(handle)` processes one job at a time in order, and pauses the controller while each runs.

### 11. bloc_concurrency transformers

```dart
import 'package:bloc_concurrency/bloc_concurrency.dart';
import 'package:flutter_bloc/flutter_bloc.dart';

sealed class CheckoutEvent {}

final class QueryChanged extends CheckoutEvent {
  QueryChanged(this.query);
  final String query;
}

final class PayPressed extends CheckoutEvent {}

final class ItemAdded extends CheckoutEvent {
  ItemAdded(this.sku);
  final String sku;
}

final class CheckoutBloc extends Bloc<CheckoutEvent, String> {
  CheckoutBloc() : super('idle') {
    // Latest query wins; the previous handler is cancelled (switchMap).
    on<QueryChanged>(_onQuery, transformer: restartable());
    // Ignore taps while a payment is in progress (exhaustMap).
    on<PayPressed>(_onPay, transformer: droppable());
    // Process in order, one at a time (asyncExpand / concatMap).
    on<ItemAdded>(_onItem, transformer: sequential());
  }

  Future<void> _onQuery(QueryChanged e, Emitter<String> emit) async {
    await Future<void>.delayed(const Duration(milliseconds: 300)); // debounce-like
    if (emit.isDone) return; // cancelled by a newer query: skip the remaining work
    emit('results for ${e.query}');
  }

  Future<void> _onPay(PayPressed e, Emitter<String> emit) async {
    emit('paying');
    await Future<void>.delayed(const Duration(seconds: 2));
    emit('paid');
  }

  Future<void> _onItem(ItemAdded e, Emitter<String> emit) async {
    emit('added ${e.sku}');
  }
}
```

| Transformer | Behaviour | Rx equivalent | Use for |
| --- | --- | --- | --- |
| `concurrent()` (the default) | Every event runs immediately, handlers overlap | `flatMap` / `mergeMap` | Independent events, likes, analytics |
| `sequential()` | Queue; next starts when the previous finishes | `asyncExpand` / `concatMap` | Cart edits, ordered writes |
| `droppable()` | Ignore new events while one is running | `exhaustMap` | Pay, submit, refresh buttons |
| `restartable()` | Cancel the running handler, start the new one | `switchMap` | Search, filters, tab data |

You can write your own transformer for debouncing: `(events, mapper) => events.debounced(duration).switchMap(mapper)` using the stream extension above (or RxDart's `debounceTime`) plus RxDart's `switchMap`.

## Pitfalls and interview traps

> [!TRAP]
> "No threads, so no race conditions." Inside one isolate there are no data races, but every `await` is an interleaving point. Check-then-act, lost updates and stale responses are all possible and common.

> [!TRAP]
> A mutex that is released only on success (`then(...)` without `whenComplete`) deadlocks forever after the first error. Always release in `whenComplete` or `finally`.

> [!TRAP]
> Refreshing the token from inside the same client and interceptor chain that triggers refresh on 401 can recurse forever if the refresh endpoint itself returns 401. Use a separate client for the refresh call and mark replayed requests so they are retried only once.

> [!WARNING]
> Retrying non-idempotent requests (payments, order creation) without an idempotency key (created once and reused on every retry) can charge a customer twice when the first attempt actually succeeded but its response was lost.

> [!TRAP]
> Debounce on a "Submit" button is the wrong tool: the first tap is delayed, and a user who taps once and waits still pays the delay. Use `droppable` or disable the button while busy.

## Interview questions

### Q1. Can you have race conditions in single-threaded Dart?

Yes. Within one isolate code is atomic only between `await`s. Two async operations that read shared state, await, then write based on what they read can interleave and produce lost updates or broken invariants. Out-of-order responses are the other common race. The fix depends on intent: re-read or let the server decide after the await, serialise with a lock or a sequential queue, drop duplicates, or discard stale results with tokens.

### Q2. How do you prevent a slow, old search response from overwriting a newer one?

Give each request a ticket (an incrementing counter) and ignore results whose ticket is not the latest. Better, also cancel the old request with a `CancelToken` or `CancelableOperation` so it stops consuming bandwidth. Declaratively: model the query as a stream and use `switchMap`, or in BLoC use the `restartable()` transformer, which cancels the previous handler when a new event arrives.

### Q3. Implement debounce. How is it different from throttle?

Debounce restarts a timer on every call and runs the action only when calls stop for the delay. Throttle runs at most once per interval, typically on the leading edge, optionally with one trailing call for the last value. Debounce suits search-as-you-type and autosave; throttle suits continuous signals like scroll offsets or GPS, where you want regular samples. Both need a `dispose` that cancels the timer, or they fire after the widget is gone.

### Q4. How would you implement a mutex in Dart?

Keep a `Future` representing the tail of the queue. Each caller captures the current tail, replaces it with a new `Completer`'s future, waits for the captured tail, runs its critical section, and completes its completer in `whenComplete`. Callers therefore run in order, one at a time, and an error in one section still releases the lock. `package:synchronized` packages this with reentrancy and timeouts.

### Q5. What is single-flight and where have you used it?

Single-flight deduplicates concurrent identical requests: the first caller starts the work and stores its future in a map keyed by the request; later callers get the same future until it completes, and then the entry is removed. Typical uses: several widgets requesting the same profile on startup, config or feature flag fetches, and token refresh. It reduces load and keeps every caller consistent. It is not a cache: once the future completes, the next call starts fresh.

### Q6. Ten requests get 401 at the same time. Design the refresh flow.

Make refresh single-flight: the first 401 starts the refresh and stores its future; every other 401 awaits that same future. Before refreshing, compare the token the request was sent with against the current one; if it already changed, skip straight to replay. Replay each failed request once with the new token and mark it so a second 401 is final. Run the refresh call through a separate client so it cannot trigger itself. If the server rejects the refresh token (400/401), clear the session and route to login exactly once; on a timeout or 5xx keep the session and surface the error. With dio, `QueuedInterceptor` provides the queueing; with plain `http`, a shared `Future<String>?` field does.

> [!SENIOR]
> Mention the edge cases that bite in production: rotating refresh tokens (two refreshes in parallel invalidate each other), refresh racing with logout, background isolates or app extensions holding their own copies of the token, and clock skew making the client think a token is valid. Proactive refresh shortly before expiry reduces 401 storms but does not replace the reactive path.

### Q7. Explain exponential backoff with jitter.

After each failure, wait `base * 2^attempt`, capped at a maximum, before retrying. Exponential growth gives a struggling server room to recover. Jitter randomises the wait (full jitter picks uniformly between zero and that capped delay) so that thousands of clients that failed together do not retry together. Limit attempts, retry only transient errors (timeouts, 502/503/504, 429 with `Retry-After`), and only for idempotent operations or with an idempotency key.

### Q8. How do you limit concurrency, for example to four uploads at a time?

Use a semaphore: a counter of running tasks and a queue of waiting completers. A task that finds the counter at the limit waits on a completer; a finishing task hands its slot to the next waiter. For limits on the rate of starts rather than parallelism, use a token bucket. In streams, RxDart's `flatMap` has a `maxConcurrent` parameter, and a custom BLoC transformer can apply the same idea.

### Q9. How does cancellation work if Futures cannot be cancelled?

Cooperatively. Pass a token into the work; the work checks it between steps and registers callbacks to abort underlying resources (an HTTP request, a file handle). Library-level cancellation exists where the resource supports it: dio's `CancelToken`, `StreamSubscription.cancel`, `CancelableOperation`. At the UI layer, cancellation often reduces to "ignore stale results" with tokens, which is safe even when the work cannot actually stop.

### Q10. Map the four bloc_concurrency transformers to Rx operators and use cases.

`concurrent` is `flatMap`: all events processed at once, the default. `sequential` is `asyncExpand`/`concatMap`: queue, strictly in order, for ordered writes. `droppable` is `exhaustMap`: ignore new events while busy, for payment and submit buttons. `restartable` is `switchMap`: cancel the current handler and start the new one, for search and filters. Inside a restartable handler, check `emit.isDone` after awaits: bloc already ignores emits from a cancelled handler, but the check stops it doing further work.

### Q11. Where would you debounce: in the widget, the state layer, or the repository?

In the state layer, as a transformer or debouncer owned by the view model or bloc. The widget should report raw input; putting timers in widgets ties behaviour to the widget lifecycle and makes it hard to test. The repository should stay generic so other callers are not debounced unexpectedly. In tests, use `fake_async` to advance time instead of waiting.

### Q12. How do you test these patterns deterministically?

Use `fake_async` (or `testWidgets`, which runs in a fake async zone) to control timers: call `elapse` to advance time and `flushMicrotasks` to settle futures. Use `Completer`s in fakes so the test decides when each request completes and in which order, which lets you reproduce out-of-order responses and concurrent 401s exactly. For blocs, `bloc_test` with `wait` and controlled fakes verifies transformer behaviour.

## Problem solving

### Problem 1: Autosave without losing the last edit

A notes editor calls `save(text)` on every keystroke. Requirements: at most one save in flight, no more than one save per second, and the final text must always be saved even if the user closes the screen.

#### Solution

```dart
import 'dart:async';

final class AutoSaver {
  AutoSaver(this._persist, {this.interval = const Duration(seconds: 1)});

  final Future<void> Function(String text) _persist;
  final Duration interval;

  String? _pendingText; // latest unsaved text
  Future<void>? _inFlight;
  Timer? _timer;

  void onChanged(String text) {
    _pendingText = text;
    _timer ??= Timer(interval, _flush); // throttle: at most one save per interval
  }

  Future<void> _flush() async {
    _timer = null;
    if (_inFlight != null) {
      // A save is running: schedule another flush after it, keep only latest text.
      _timer = Timer(interval, _flush);
      return;
    }
    try {
      await _save();
    } on Exception {
      _timer ??= Timer(interval, _flush); // the text is still pending: try again
    }
  }

  Future<void> _save() async {
    final text = _pendingText;
    if (text == null) return;
    _pendingText = null;
    try {
      await (_inFlight = _persist(text));
    } on Object {
      _pendingText ??= text; // failed: keep it unless a newer edit arrived
      rethrow;
    } finally {
      _inFlight = null;
    }
  }

  /// Call from dispose or on app pause: waits for the running save, then saves the rest.
  /// Throws if that last save fails, so the caller can keep a local draft.
  Future<void> close() async {
    try {
      await _inFlight;
    } on Object {
      // Its text is pending again, so the save below retries it.
    }
    _timer?.cancel();
    _timer = null;
    await _save();
  }
}
```

Key points to say out loud: coalescing (only the latest text matters), one save in flight, and an explicit flush on close and on `AppLifecycleState.paused`, because timers do not run after the process is suspended. A failed save puts its text back, so it is retried instead of lost.

### Problem 2: Load a feed with partial failure and a total deadline

Load profile, feed and ads in parallel. Ads are optional; the screen must render within three seconds with whatever arrived.

#### Solution

```dart
import 'dart:async';

Future<HomeData> loadHome(HomeApi api) async {
  final profile = api.profile();
  final feed = api.feed();
  // Optional: never fail, never delay the screen beyond the deadline.
  final ads = api.ads()
      .timeout(const Duration(seconds: 3))
      .then<List<String>?>((value) => value)
      .onError<Object>((_, _) => null);

  final (p, f, a) = await (profile, feed, ads).wait.timeout(const Duration(seconds: 3));
  return HomeData(profile: p, feed: f, ads: a ?? const []);
}

abstract interface class HomeApi {
  Future<String> profile();
  Future<List<String>> feed();
  Future<List<String>> ads();
}

final class HomeData {
  const HomeData({required this.profile, required this.feed, required this.ads});
  final String profile;
  final List<String> feed;
  final List<String> ads;
}
```

Required parts fail the whole load (as a `ParallelWaitError` or `TimeoutException` the caller maps to an error state); the optional part is converted to `null` on error or timeout. In a real app, show cached profile and feed immediately and refresh in the background, so the deadline only applies to fresh data.

## Recap

- Every `await` is an interleaving point: check-then-act and lost updates happen on one thread.
- Stale responses: tickets to ignore, cancellation to stop, `switchMap`/`restartable()` to do both declaratively.
- Debounce waits for quiet; throttle samples at a fixed rate; both need disposal.
- Mutex via a Completer chain, released in `whenComplete`; per isolate only.
- Single-flight shares one in-flight future per key; it is not a cache.
- Token refresh: one refresh, others wait, compare tokens, replay once, separate refresh client.
- Retry transient, idempotent work with capped exponential backoff and full jitter.
- Semaphore limits parallelism; token bucket limits rate.
- bloc_concurrency: `concurrent` = flatMap, `sequential` = concatMap, `droppable` = exhaustMap, `restartable` = switchMap.
