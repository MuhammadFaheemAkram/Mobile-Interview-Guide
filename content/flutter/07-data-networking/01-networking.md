---
title: Networking and API Clients
summary: http vs dio, building an API client layer with interceptors, token refresh under concurrency, error mapping to Result types, serialization, GraphQL, gRPC, WebSockets, SSE, pagination and caching.
level: advanced
tags: [flutter, networking, dio, http, json, websockets, graphql, interceptors]
checked: 2026-12-23
---

## Overview

On a train, somebody opens the orders tab just before a tunnel. Four minutes later the phone has full signal again, and the spinner is still turning.

```dart
final dio = Dio(BaseOptions(baseUrl: 'https://api.example.com'));
final response = await dio.get<List<dynamic>>('/orders');
```

The request had left the phone. In the tunnel the connection died, and no message about that reached the app. To a client that only waits, a dead connection looks the same as a slow server, and `dio` sets no time limit unless you do. No error means no error message and no Retry button.

Timeouts are the first decision in a networking layer. Senior interviews go on from there: where auth headers come from, what happens when ten requests hit a 401 at once, which requests are safe to retry, how errors reach the UI, and how you parse a 5 MB JSON payload without jank.

Two packages dominate:

- **`http`** (from the Dart team): a small, composable `Client` interface with `get`, `post`, `send`. Platform-specific clients exist (`cupertino_http` on iOS and macOS using `NSURLSession`, `cronet_http` on Android using Cronet) and can be swapped in behind the same interface.
- **`dio`** (community, version 5 line): a full-featured client with base options, interceptors, `CancelToken`, form data and uploads, progress callbacks, transformers and adapters.

## How it works under the hood

### The request path in dio

```mermaid
flowchart LR
  A["Repository calls dio.get"] --> B["Request interceptors in order"]
  B --> C["Transformer encodes body"]
  C --> D["HttpClientAdapter sends over the network"]
  D --> E["Transformer decodes response"]
  E --> F["Response interceptors"]
  F --> G["Repository maps to domain model"]
  D -->|"error"| H["Error interceptors"]
  H -->|"resolve or retry"| G
  H -->|"reject"| I["DioException to caller"]
```

- **Interceptors** run in registration order for requests and responses. Each handler must call exactly one of `next`, `resolve` or `reject`.
- A plain `Interceptor` processes calls concurrently. A **`QueuedInterceptor`** processes calls one at a time per hook, so concurrent requests are queued. That is the tool for token refresh.
- The default **`FusedTransformer`** (it replaced `BackgroundTransformer`) decodes JSON in a separate isolate when a response is larger than 50 KB. Mapping the decoded `Map` to your model classes still happens on the calling isolate unless you move it.
- The **adapter** does the actual I/O: `IOHttpClientAdapter` on native (wrapping `dart:io` `HttpClient`), a browser adapter on web, and community adapters can route through native stacks.

### Where things run

Network I/O does not block the UI isolate: sockets are handled by the engine and the Dart VM's event handler, and completion arrives as an event on the event loop. What can block the UI is CPU work on the result: decoding large JSON, mapping thousands of objects, decompressing. That is why parsing large payloads belongs in `Isolate.run`.

### Layering

A clean API layer usually has four pieces:

| Layer | Responsibility |
| --- | --- |
| Client setup | Base URL, timeouts, interceptors, adapter, one instance per backend |
| API service | Endpoint methods returning DTOs, no business logic |
| Repository | Calls services, maps DTOs to domain models, caches, returns `Result` |
| Error mapping | Converts transport errors into a small sealed set of domain failures |

## Code examples

### Client setup

```dart
Dio createApiDio({
  required String baseUrl,
  required TokenStore tokens,
  required Future<void> Function() onSessionExpired,
}) {
  final dio = Dio(
    BaseOptions(
      baseUrl: baseUrl,
      connectTimeout: const Duration(seconds: 10),
      receiveTimeout: const Duration(seconds: 20),
      sendTimeout: const Duration(seconds: 20),
      headers: {'Accept': 'application/json'},
    ),
  );

  // A bare Dio with the same options for the refresh call and the replay:
  // through the auth interceptor they could deadlock or loop.
  final plainDio = Dio(dio.options.copyWith());

  dio.interceptors.addAll([
    AuthInterceptor(
      plainDio: plainDio,
      apiHost: Uri.parse(baseUrl).host,
      tokens: tokens,
      onSessionExpired: onSessionExpired,
    ),
    RetryInterceptor(dio: dio),
    if (kDebugMode) LogInterceptor(requestBody: false, responseBody: false),
  ]);
  return dio;
}
```

### Token refresh with concurrent requests

The scenario: the access token expires, and five requests fail with 401 at nearly the same time. A naive interceptor calls refresh five times, and some refresh tokens get rotated and invalidated. A `QueuedInterceptor` processes the five `onError` calls one at a time; the first refreshes, the rest see that the token has already changed and simply retry.

```dart
class AuthInterceptor extends QueuedInterceptor {
  AuthInterceptor({
    required this.plainDio,
    required this.apiHost,
    required this.tokens,
    required this.onSessionExpired,
  });

  final Dio plainDio; // no interceptors
  final String apiHost;
  final TokenStore tokens;
  final Future<void> Function() onSessionExpired;

  @override
  Future<void> onRequest(RequestOptions options, RequestInterceptorHandler handler) async {
    final access = await tokens.accessToken();
    // Never send the token to another host.
    if (access != null && options.uri.host == apiHost) {
      options.headers['Authorization'] = 'Bearer $access';
    }
    handler.next(options);
  }

  @override
  Future<void> onError(DioException err, ErrorInterceptorHandler handler) async {
    final request = err.requestOptions;
    final sentHeader = request.headers['Authorization'];
    if (err.response?.statusCode != 401 || sentHeader == null) return handler.next(err);

    try {
      var access = await tokens.accessToken();
      if (access == null) return handler.next(err); // already logged out

      // Another queued request may already have refreshed the token.
      if (sentHeader == 'Bearer $access') access = await _refresh();

      request.headers['Authorization'] = 'Bearer $access';
      // One replay, outside this queue: through the same dio, a replay that
      // failed would wait for this very callback and hang. A FormData body
      // can be sent only once, so clone it before replaying.
      handler.resolve(await plainDio.fetch<dynamic>(request));
    } on DioException catch (e) {
      handler.next(e); // timeout, 5xx or failed replay: the session stays
    } on SessionExpiredException {
      await onSessionExpired(); // clear tokens, route to login
      handler.next(err);
    }
  }

  Future<String> _refresh() async {
    final refresh = await tokens.refreshToken();
    if (refresh == null) throw const SessionExpiredException();
    try {
      final response = await plainDio.post<Map<String, dynamic>>(
        '/auth/refresh',
        data: {'refreshToken': refresh},
      );
      final body = response.data!;
      await tokens.save(
        access: body['accessToken'] as String,
        refresh: body['refreshToken'] as String,
      );
      return body['accessToken'] as String;
    } on DioException catch (e) {
      // Only a rejected refresh token ends the session, not a timeout or 5xx.
      if (const {400, 401}.contains(e.response?.statusCode)) {
        throw const SessionExpiredException();
      }
      rethrow;
    }
  }
}
```

> [!NOTE]
> Proactive refresh is a good complement: decode the JWT's expiry (or store `expiresAt`) and refresh a minute before it expires in `onRequest`. The 401 path then becomes the fallback rather than the main flow.

### Retry with backoff for idempotent requests

```dart
class RetryInterceptor extends Interceptor {
  RetryInterceptor({required this.dio, this.maxRetries = 2});

  final Dio dio;
  final int maxRetries;

  static const _retryableMethods = {'GET', 'HEAD', 'PUT', 'DELETE', 'OPTIONS'};

  bool _shouldRetry(DioException e) {
    final idempotent = _retryableMethods.contains(e.requestOptions.method) ||
        e.requestOptions.headers.containsKey('Idempotency-Key'); // safe POST
    if (!idempotent) return false;
    return switch (e.type) {
      DioExceptionType.connectionTimeout ||
      DioExceptionType.receiveTimeout ||
      DioExceptionType.connectionError => true,
      DioExceptionType.badResponse => const {502, 503, 504}.contains(e.response?.statusCode),
      _ => false,
    };
  }

  @override
  Future<void> onError(DioException err, ErrorInterceptorHandler handler) async {
    final attempt = (err.requestOptions.extra['retryAttempt'] as int?) ?? 0;
    if (attempt >= maxRetries || !_shouldRetry(err)) return handler.next(err);

    // Exponential backoff with jitter: 400ms, 800ms, ... plus up to 250ms random.
    final delay = Duration(milliseconds: 400 * (1 << attempt) + Random().nextInt(250));
    await Future<void>.delayed(delay);

    err.requestOptions.extra['retryAttempt'] = attempt + 1;
    try {
      handler.resolve(await dio.fetch<dynamic>(err.requestOptions));
    } on DioException catch (e) {
      handler.next(e);
    }
  }
}
```

### Error mapping to domain failures and Result

The UI should never see `DioException`. Map transport errors once, in one place, to a small sealed set the app understands.

```dart
sealed class Failure {
  const Failure(this.message);
  final String message;
}

final class NetworkFailure extends Failure {
  const NetworkFailure() : super('No connection');
}

final class TimeoutFailure extends Failure {
  const TimeoutFailure() : super('The server took too long to respond');
}

final class UnauthorizedFailure extends Failure {
  const UnauthorizedFailure() : super('Please sign in again');
}

final class ServerFailure extends Failure {
  const ServerFailure(this.statusCode, super.message, {this.code});
  final int statusCode;
  final String? code; // backend error code, e.g. "RIDE_ALREADY_ACCEPTED"
}

final class CancelledFailure extends Failure {
  const CancelledFailure() : super('Cancelled');
}

final class UnexpectedFailure extends Failure {
  const UnexpectedFailure(super.message);
}

sealed class Result<T> {
  const Result();
}

final class Success<T> extends Result<T> {
  const Success(this.value);
  final T value;
}

final class Err<T> extends Result<T> {
  const Err(this.failure);
  final Failure failure;
}

Failure mapDioException(DioException e) => switch (e.type) {
      DioExceptionType.cancel => const CancelledFailure(),
      DioExceptionType.connectionTimeout ||
      DioExceptionType.sendTimeout ||
      DioExceptionType.receiveTimeout => const TimeoutFailure(),
      DioExceptionType.connectionError => const NetworkFailure(),
      DioExceptionType.badResponse when e.response?.statusCode == 401 =>
        const UnauthorizedFailure(),
      DioExceptionType.badResponse => _serverFailure(e.response!),
      _ => UnexpectedFailure(e.message ?? 'Unknown error'),
    };

Failure _serverFailure(Response<dynamic> response) {
  final data = response.data;
  final body = data is Map<String, dynamic> ? data : const <String, dynamic>{};
  return ServerFailure(
    response.statusCode ?? 0,
    body['message'] as String? ?? 'Server error',
    code: body['code'] as String?,
  );
}

/// Every repository call goes through this, so mapping lives in one place.
Future<Result<T>> guardRequest<T>(Future<T> Function() request) async {
  try {
    return Success(await request());
  } on DioException catch (e) {
    return Err(mapDioException(e));
  } on FormatException catch (e) {
    return Err(UnexpectedFailure('Bad response format: ${e.message}'));
  } on TypeError {
    // A missing field or a wrong JSON type fails a cast or a null check.
    return const Err(UnexpectedFailure('Bad response format'));
  }
}
```

### Repository with cancellation

```dart
class RidesRepository {
  RidesRepository(this._dio);
  final Dio _dio;

  Future<Result<List<Ride>>> history({required String cursor, CancelToken? cancelToken}) {
    return guardRequest(() async {
      final response = await _dio.get<Map<String, dynamic>>(
        '/rides',
        queryParameters: {'cursor': cursor, 'limit': 20},
        cancelToken: cancelToken, // cancelled when the screen is disposed
      );
      final items = response.data!['items'] as List<dynamic>;
      return items.map((e) => RideDto.fromJson(e as Map<String, dynamic>).toDomain()).toList();
    });
  }
}
```

In Riverpod, create the `CancelToken` in the provider and `ref.onDispose(token.cancel)`. In BLoC, cancel it in `close()`, and at the start of a new search cancel the previous token yourself: `restartable` only ignores the old handler's emits, it does not stop the HTTP request.

### JSON serialization options

| Approach | Pros | Cons |
| --- | --- | --- |
| Manual `fromJson` | No codegen, full control, easy to debug | Tedious, error-prone for large models |
| `json_serializable` | Generated, configurable (`fieldRename`, converters), fast | build_runner step, models are plain classes |
| `freezed` + `json_serializable` | Immutability, `copyWith`, `==`, unions, JSON in one place | Heavier codegen, generated files to review |

```dart
@freezed
abstract class RideDto with _$RideDto {
  const factory RideDto({
    required String id,
    @JsonKey(name: 'pickup_address') required String pickupAddress,
    @JsonKey(name: 'fare_cents') required int fareCents,
    @Default(RideStatusDto.unknown)
    @JsonKey(unknownEnumValue: RideStatusDto.unknown)
    RideStatusDto status,
  }) = _RideDto;

  factory RideDto.fromJson(Map<String, dynamic> json) => _$RideDtoFromJson(json);
}

enum RideStatusDto { requested, accepted, completed, cancelled, unknown }
```

`unknownEnumValue` matters: a backend adding a new status must not crash old app versions in the field.

### Parsing large JSON off the UI isolate

```dart
Future<List<Place>> fetchAllPlaces(Dio dio) async {
  // Ask for a plain string so decoding and mapping both happen in the worker.
  final response = await dio.get<String>(
    '/places/export',
    options: Options(responseType: ResponseType.plain),
  );
  final body = response.data!;
  return Isolate.run(() {
    final list = jsonDecode(body) as List<dynamic>;
    return list.map((e) => Place.fromJson(e as Map<String, dynamic>)).toList();
  });
}
```

Neither direction makes an expensive copy: a string is immutable, so it is shared by reference, and the result of `Isolate.run` is handed over with `Isolate.exit`. Byte buffers such as `Uint8List` are copied on the way in. On web there are no isolates and `Isolate.run` throws `UnsupportedError`; `compute` works there but runs on the main thread.

### Retrofit-style code generation

The `retrofit` package generates a dio-based client from an annotated abstract class, which removes hand-written endpoint boilerplate:

```dart
@RestApi()
abstract class RidesApi {
  factory RidesApi(Dio dio, {String? baseUrl}) = _RidesApi;

  @GET('/rides/{id}')
  Future<RideDto> getRide(@Path('id') String id, {@CancelRequest() CancelToken? cancelToken});

  @POST('/rides')
  Future<RideDto> requestRide(@Body() RideRequestDto body);
}
```

Interceptors, error mapping and repositories stay the same; only the service layer is generated.

### REST vs GraphQL vs gRPC

| | REST | GraphQL | gRPC |
| --- | --- | --- | --- |
| Shape | Resource endpoints | One endpoint, client picks fields | Typed RPC methods from `.proto` |
| Flutter packages | `http`, `dio`, `retrofit` | `graphql` / `graphql_flutter`, `ferry` | `grpc`, `protobuf` |
| Over-fetching | Common | Avoided by design | Avoided (typed messages) |
| Caching | HTTP caching, CDN friendly | Normalized client cache (ferry, graphql) | Custom |
| Streaming | SSE, WebSockets separately | Subscriptions over WebSockets | Native client, server and bidirectional streams |
| Web support | Full | Full | Needs gRPC-Web proxy |
| Best for | Public APIs, simple CRUD | Many screens with different data needs | Internal services, high-throughput, real-time |

`ferry` generates typed requests from `.graphql` files and has a normalized cache that can update every screen showing an entity after one mutation, which is the main reason to choose GraphQL on mobile.

### WebSockets with reconnection and heartbeats

```dart
class RealtimeClient {
  RealtimeClient(this._uri);

  final Uri _uri;
  WebSocketChannel? _channel;
  StreamSubscription<dynamic>? _subscription;
  Timer? _heartbeat;
  Timer? _reconnectTimer;
  int _attempt = 0;
  bool _disposed = false;
  bool _heardFromServer = false; // anything received since the last ping

  final _messages = StreamController<Map<String, dynamic>>.broadcast();
  Stream<Map<String, dynamic>> get messages => _messages.stream;

  Future<void> connect() async {
    if (_disposed || _channel != null) return; // connected or connecting
    try {
      final channel = _channel = WebSocketChannel.connect(_uri);
      await channel.ready; // throws if the handshake fails
      if (_disposed) return; // dispose() closed the channel meanwhile
      _attempt = 0; // reset backoff after a successful connection
      _heardFromServer = true;
      _subscription = channel.stream.listen(
        (data) {
          _heardFromServer = true;
          try {
            _messages.add(jsonDecode(data as String) as Map<String, dynamic>);
          } catch (e) {
            debugPrint('Skipped a bad message: $e'); // the rest still arrive
          }
        },
        onDone: _scheduleReconnect, // server closed or network dropped
        onError: (Object _) => _scheduleReconnect(),
      );
      // Application-level ping. The server answers each one, so silence for a
      // whole interval means the connection is dead.
      _heartbeat = Timer.periodic(const Duration(seconds: 20), (_) {
        if (!_heardFromServer) return _scheduleReconnect();
        _heardFromServer = false;
        channel.sink.add(jsonEncode({'type': 'ping'}));
      });
      // Re-subscribe to topics here, since the server forgot them.
    } catch (_) {
      _scheduleReconnect();
    }
  }

  void _scheduleReconnect() {
    _heartbeat?.cancel();
    _subscription?.cancel();
    _channel?.sink.close().ignore();
    _channel = null;
    if (_disposed || (_reconnectTimer?.isActive ?? false)) return;
    // Exponential backoff capped at 30 s, with jitter to avoid thundering herds.
    final seconds = min(30, 1 << min(_attempt, 5)); // a huge shift overflows
    _attempt++;
    final delay = Duration(milliseconds: seconds * 1000 + Random().nextInt(1000));
    _reconnectTimer = Timer(delay, connect);
  }

  /// Dropped while disconnected: keep unsent messages in an outbox.
  void send(Map<String, dynamic> message) => _channel?.sink.add(jsonEncode(message));

  Future<void> dispose() async {
    _disposed = true;
    _heartbeat?.cancel();
    _reconnectTimer?.cancel();
    await _subscription?.cancel();
    _channel?.sink.close().ignore();
    await _messages.close();
  }
}
```

Production additions: reconnect on app resume (`AppLifecycleListener`) and when connectivity returns, a server-acknowledged message ID so you can request missed events after reconnecting, and closing the socket in the background where the OS would kill it anyway.

### Server-Sent Events

SSE is a one-way stream over plain HTTP (`text/event-stream`), simpler than WebSockets for server-to-client updates such as live ride status, order tracking or streamed text responses. With `http`, read the streamed body line by line:

```dart
Stream<String> sseEvents(http.Client client, Uri uri) async* {
  final request = http.Request('GET', uri)..headers['Accept'] = 'text/event-stream';
  final response = await client.send(request);
  if (response.statusCode != 200) {
    throw http.ClientException('SSE failed: ${response.statusCode}', uri);
  }
  final lines = response.stream.transform(utf8.decoder).transform(const LineSplitter());
  final data = <String>[];
  await for (final line in lines) {
    if (line.startsWith('data:')) {
      final value = line.substring(5);
      data.add(value.startsWith(' ') ? value.substring(1) : value); // one space only
    } else if (line.isEmpty && data.isNotEmpty) {
      yield data.join('\n'); // a blank line ends one event
      data.clear();
    }
  }
}
```

A production client also reads `id:` and reconnects with the `Last-Event-ID` header. Close the `client` to stop at once: cancelling the subscription is noticed only at the next `yield`.

### Connectivity detection

`connectivity_plus` reports the **type of network interface** (wifi, mobile, ethernet, none) through `Connectivity().onConnectivityChanged`, which emits a `List<ConnectivityResult>`. It does **not** tell you whether the internet is reachable: a captive portal, a dead router or a VPN issue all show "wifi". Treat it as a hint (for example, to trigger a retry when it changes from none to something) and confirm reachability by actually making a request, or with a lightweight check against your own health endpoint.

### Pagination

| | Offset (`?page=3&limit=20`) | Cursor (`?after=abc&limit=20`) |
| --- | --- | --- |
| Random access | Yes (jump to page 10) | No |
| Stable under inserts and deletes | No: duplicates or skipped items | Yes |
| Performance on large tables | Degrades with large offsets | Constant (index seek) |
| Best for | Admin tables, small static lists | Feeds, chat, ride history |

On the client, keep `items`, `nextCursor`, `isLoadingMore` and `hasMore`; trigger the next page when the user scrolls near the end; ignore a load-more while one is in flight; deduplicate by ID when merging.

### HTTP caching

HTTP has a built-in caching model: `Cache-Control: max-age=60` lets the client reuse a response for 60 seconds, and `ETag` plus `If-None-Match` lets the client revalidate cheaply (the server answers `304 Not Modified` with no body). Dart's `HttpClient` does not implement a response cache, so on mobile you add one: `dio_cache_interceptor` implements these semantics with pluggable stores, or the native stacks behind `cupertino_http` and `cronet_http` bring the platform's HTTP cache. For app data, a repository-level cache in a local database is usually more useful than HTTP caching because it also works offline.

### Mocking the client in tests

Test repositories against a fake transport, not the real network.

```dart
class MockDio extends Mock implements Dio {}

void main() {
  test('maps a 503 to ServerFailure', () async {
    final dio = MockDio();
    final request = RequestOptions(path: '/rides');
    when(
      () => dio.get<Map<String, dynamic>>(
        any(),
        queryParameters: any(named: 'queryParameters'),
        cancelToken: any(named: 'cancelToken'),
      ),
    ).thenThrow(
      DioException(
        requestOptions: request,
        type: DioExceptionType.badResponse,
        response: Response(requestOptions: request, statusCode: 503, data: {'message': 'Down'}),
      ),
    );

    final result = await RidesRepository(dio).history(cursor: '');

    expect(result, isA<Err<List<Ride>>>());
    expect((result as Err).failure, isA<ServerFailure>());
  });
}
```

With `http`, `MockClient` from `package:http/testing.dart` takes a handler function that returns canned responses, which is often simpler than mocking. Interceptors are best tested with a real `Dio` and a fake `HttpClientAdapter` that returns scripted responses, so the interceptor chain actually runs.

Certificate pinning is configured on the adapter (`IOHttpClientAdapter` with a custom `HttpClient` and certificate validation); it is covered with security topics.

## Pitfalls and interview traps

> [!TRAP]
> "Network calls block the UI thread in Flutter." They do not: I/O is asynchronous and completes as an event. What causes jank is CPU work on the response, mainly decoding and mapping large JSON. dio's default transformer decodes JSON over 50 KB in a background isolate, but mapping to models still runs on the UI isolate unless you move it.

> [!TRAP]
> Refreshing the token inside a plain `Interceptor`. Concurrent 401s trigger several refreshes; with rotating refresh tokens, all but one fail and the user is logged out. Use a `QueuedInterceptor`, compare the token that was sent with the current one before refreshing, and send both the refresh and the replay through a separate `Dio` instance.

> [!TRAP]
> "connectivity_plus says wifi, so we are online." It reports the interface, not reachability. Captive portals and dead networks look connected. Only a real request proves connectivity.

> [!WARNING]
> Retrying non-idempotent requests (a `POST` that creates a payment or a ride) after a timeout can duplicate them, because the server may have processed the first one. Only retry idempotent methods automatically, or send an idempotency key the server deduplicates on: created and saved before the first send, and the same on every retry.

- A single global `Dio` for all backends mixes base URLs and interceptors. Create one per backend.
- Logging interceptors in release builds leak tokens and personal data to device logs.
- Forgetting `unknownEnumValue` or tolerant parsing means a new backend field value crashes older app versions.
- Not cancelling requests on dispose wastes data and can call back into disposed state holders.

## Interview questions

### Q1. http or dio: which do you choose and why?

For a product app I usually choose dio: interceptors for auth, retry and logging, `CancelToken`, upload and download progress, and background JSON decoding are all built in. `http` is smaller, from the Dart team, and composes well; its `Client` interface lets me plug in `cupertino_http` or `cronet_http` to use the platform's native networking stack (HTTP/3, system proxy and VPN settings, platform caching). For a package or a small app, `http` is enough. Either way, the rest of the app only sees repositories, so the choice is replaceable.

### Q2. How do you structure the networking layer?

One configured client per backend with timeouts and interceptors; API services that only know endpoints and DTOs; repositories that call services, map DTOs to domain models, handle caching and return `Result` values; and a single place that maps transport errors to domain failures. DI provides the client to services and services to repositories. Widgets and state holders never see `Dio` or `DioException`.

### Q3. How do you handle token refresh when several requests fail with 401 at once?

Use a `QueuedInterceptor`, so `onError` calls are processed one at a time. The first 401 refreshes the token through a separate `Dio` instance that does not carry the auth interceptor. The following queued errors compare the token they were sent with to the current one; if it changed, they retry immediately without refreshing again. Replays also go through that separate instance: a second 401 is then final, and a failed replay cannot block the queue it is waiting in. Only when the server rejects the refresh token (400 or 401) do I clear the session and route to login; a timeout or 5xx during refresh keeps the user logged in. Adding proactive refresh before expiry reduces how often this path runs.

### Q4. How do errors travel from the network to the UI?

Exceptions stop at the repository. A helper wraps each call, catches `DioException` and parsing errors, and maps them to a sealed `Failure` hierarchy: network, timeout, unauthorized, server with status and backend code, cancelled, unexpected. The repository returns `Result<T>`. State holders switch on the result and expose user-facing states. That keeps transport details out of the UI, makes error handling exhaustive, and makes tests simple because failures are values.

### Q5. How do you implement retries safely?

Retry only transient failures (connection errors, timeouts, 502, 503, 504) on idempotent requests, with exponential backoff and jitter, and a small cap. For non-idempotent operations, send an idempotency key, the same one on every retry, so the server can deduplicate. Respect `Retry-After` when the server sends it. Do not retry 4xx errors other than specific ones like 408 or 429. In Riverpod 3, provider-level automatic retry also exists, so make sure the interceptor and the provider are not both retrying the same failure and multiplying attempts.

### Q6. How do you cancel requests, and why does it matter?

Pass a `CancelToken` to the request and call `cancel()` when the result is no longer needed: the screen is disposed, the search query changed, or the user navigated away. dio raises a `DioException` of type `cancel`, which you map to a cancelled failure and ignore in the UI. It saves bandwidth and battery, prevents stale responses from overwriting newer ones, and avoids setting state on disposed objects. Tie the token to the owner's lifecycle: `ref.onDispose` in Riverpod; in BLoC, `close` and the start of the next handler, because `restartable` ignores the old result but does not cancel the request.

### Q7. Manual JSON parsing, json_serializable or freezed?

Manual for a handful of small models or when the JSON is irregular. `json_serializable` once there are many models, for consistency and speed. `freezed` when I also want immutable models with `copyWith`, value equality and unions, which is most app code. I keep DTOs separate from domain models in larger apps so backend changes do not ripple through the UI, and I configure tolerant parsing (`unknownEnumValue`, defaults) so older app versions survive new backend values.

### Q8. How would you parse a 10 MB JSON response without jank?

Request it as a plain string or bytes, then decode and map inside `Isolate.run`, returning the domain objects. If it is larger or arrives progressively, stream-decode it so you do not hold the whole document in memory, or ask the backend for pagination or a binary format. Measure with DevTools: if the frame chart shows long UI-thread frames during parsing, it is on the wrong isolate. On web there are no isolates (`Isolate.run` throws), so consider web workers or a smaller payload.

### Q9. REST, GraphQL or gRPC for a mobile app?

REST for most public or CRUD APIs: simple, cacheable, great tooling. GraphQL when many screens need different shapes of the same data and you want a normalized client cache, at the cost of more complex caching and server effort. gRPC for internal, high-throughput or streaming APIs with strict contracts, with the caveat that web needs a proxy. In practice the backend team often decides; the mobile engineer's job is to isolate the protocol behind repositories so it can change.

### Q10. How do you build a reliable WebSocket connection on mobile?

Connect and await the handshake, reset backoff on success, reconnect on `onDone` and `onError` with exponential backoff and jitter, and send application-level heartbeats, treating a missing reply as a dead connection, so half-open connections are detected. On reconnect, re-authenticate and re-subscribe, then fetch missed events using the last acknowledged sequence ID. Close the socket when the app goes to the background and reconnect on resume, because the OS will suspend it anyway. Expose messages as a stream from a repository so the UI does not manage the connection.

### Q11. What does connectivity_plus actually tell you?

The type of network interfaces available, such as wifi, mobile, ethernet or none, as a list since a device can have several. It cannot tell whether the internet is reachable. I use it as a trigger (when it changes from none to connected, kick the sync queue) and as a hint for UX (show "offline" immediately when it reports none), but treat the result of real requests as the truth.

### Q12. Offset or cursor pagination?

Cursor pagination for feeds and histories: it is stable when items are inserted or deleted while the user scrolls, and it performs well on large tables. Offset pagination is fine when users need to jump to a page and the data is fairly static. On the client, guard against duplicate load-more calls, deduplicate by ID, and keep `hasMore` from the server rather than inferring it from page size.

### Q13. How do you test the networking layer?

Three levels. Repositories: mock the API service or `Dio` with mocktail and assert on the `Result` for success, each failure type and malformed JSON. Interceptors: use a real `Dio` with a fake `HttpClientAdapter` that scripts responses (for example, 401 then 200) so the chain actually runs; this is the only reliable way to test refresh logic with concurrent requests. Contract: run a small suite against a staging server or recorded fixtures in CI to catch backend changes.

> [!SENIOR]
> The most valuable networking work at senior level is usually not code, it is contracts and observability: agree on an error envelope with backend teams (status, machine-readable code, user-safe message), version the API, add request IDs to every call and log them with crashes, and track client-side latency and failure rates per endpoint. When a ride request fails for 2% of users in one region, those are what let you find out why in an hour instead of a week.

## Recap

- `http` is small and composable with native clients; `dio` adds interceptors, cancellation and transformers.
- Layer it: client setup, API service, repository, single error mapper, `Result` to the UI.
- Token refresh: `QueuedInterceptor`, compare sent vs current token, separate `Dio` for refresh and replay, retry once, log out only when the refresh token is rejected.
- Retry only transient errors on idempotent requests, with backoff, jitter and idempotency keys.
- Cancel with `CancelToken` tied to the owner's lifecycle.
- Parse large JSON in `Isolate.run`; dio's default transformer only moves `jsonDecode` for big responses.
- WebSockets need backoff, heartbeats, resubscribe and missed-event recovery.
- `connectivity_plus` reports interfaces, not internet reachability.
- Prefer cursor pagination for feeds; use ETag and Cache-Control or a repository cache.
- Test with mocked services, fake adapters for interceptors, and contract checks.
