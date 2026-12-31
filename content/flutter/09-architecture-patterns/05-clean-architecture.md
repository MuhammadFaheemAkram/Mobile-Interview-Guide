---
title: Clean Architecture in Flutter
summary: Layers, the dependency rule, entities, use cases, repositories, DTOs and mappers, Result types, a full "request a ride" walkthrough, folder structures and when it is overkill.
level: senior
tags: [architecture, clean-architecture, layers, repository, use-case, dart]
checked: 2026-12-23
---

## Overview

"It is only a rename, ten minutes," says the developer when the backend team changes `fare_amount` to `fare_minor`. A search of the app then finds the old name in thirteen widgets, two blocs and an export.

```dart
Text('PKR ${ride['fare_amount'] / 100}')
```

The compiler can't help, because the name is only a string in a map. All thirteen widgets get fixed. A fourteenth, the receipt, lives in another package that nobody searched. There `ride['fare_amount']` is now `null`, and dividing it by 100 throws while the screen is building. The bug is one line, but the cause is a design in which every widget knows what the server calls things.

**Clean Architecture** organises code so that business rules do not depend on frameworks, databases, UI or vendors. Robert Martin popularised it, building on older ideas (hexagonal and onion architecture). The core idea fits in one sentence: **source-code dependencies point inward, toward the business rules**.

In Flutter it usually means three layers: **presentation** (widgets plus view models or blocs), **domain** (entities, use cases, repository interfaces) and **data** (repository implementations, API clients, local storage, DTOs). The Flutter team's own guide describes a similar shape: a UI layer, a data layer and an optional domain layer.

Senior interviews ask you to justify each layer, to explain the dependency rule with real imports, and above all to say **when clean architecture is ceremony** that slows a team down.

## How it works under the hood

### The layers and the dependency rule

```mermaid
flowchart LR
  P["Presentation: widgets, view models"] --> D["Domain: entities, use cases, repository interfaces"]
  DA["Data: repository impls, DTOs, APIs, DB"] --> D
  DA --> EXT["SDKs, HTTP, SQLite, platform"]
```

The **dependency rule**: code in an inner layer must not know anything about outer layers. The domain imports nothing from Flutter, `dio`, Firebase or the data layer. The data layer implements interfaces the domain defines. Presentation calls the domain. This is Dependency Inversion applied at the architectural level: the abstraction (`RideRepository`) lives with the policy (domain), and the detail (`RemoteRideRepository`) points toward it.

| Layer | Contains | May import | Must not import |
| --- | --- | --- | --- |
| Domain | Entities, value objects, use cases, repository interfaces, domain errors | Dart core, small pure packages (`meta`, `collection`) | Flutter, data layer, HTTP, DB, SDKs |
| Data | Repository implementations, remote and local data sources, DTOs, mappers | Domain, HTTP clients, DB, SDKs | Presentation |
| Presentation | Widgets, view models or blocs, UI models, formatters | Domain, Flutter, state management | Data layer types such as DTOs |
| Composition root | DI wiring, flavors, routing setup | Everything | Nothing restricted; it exists to wire |

### Entities vs DTOs vs UI models

| | Entity (domain) | DTO (data) | UI model (presentation) |
| --- | --- | --- | --- |
| Shape driven by | Business concepts | The API or DB schema | What the screen shows |
| Example field | `Money fare` | `int fare_amount_minor`, `String currency` | `String fareLabel = 'PKR 650'` |
| Has JSON code | No | Yes (`fromJson`, `toJson`) | No |
| Changes when | Business rules change | Backend contract changes | Design changes |
| Validation | Enforces invariants | None or minimal | None |

**Mappers** convert between them at layer boundaries. The point is that a backend rename (`fare_amount` to `fare_minor`) is absorbed in one mapper instead of rippling into widgets.

### Use cases

A **use case** (or interactor) is one application-specific action: `RequestRide`, `CancelRide`, `ApplyPromo`. It orchestrates entities and repositories and contains rules that do not belong to a single entity, for example "a passenger with an unpaid balance cannot request a ride".

Use cases earn their place when they:

- combine several repositories,
- hold business rules shared by several screens or by app and widget extensions,
- need to be tested without any UI or data concerns.

They are **ceremony** when they are one-line pass-throughs: `GetRideUseCase.call(id) => repository.getRide(id)`. Many teams end up with hundreds of these, which add files, indirection and review time without adding behaviour.

### Error handling with Result

Exceptions are invisible in Dart signatures. A **Result** type makes failure part of the return type, and a sealed class makes callers handle both cases.

```dart
sealed class Result<T> {
  const Result();
  const factory Result.ok(T value) = Ok<T>;
  const factory Result.error(Exception error) = Error<T>;
}

final class Ok<T> extends Result<T> {
  const Ok(this.value);
  final T value;
}

// Note: this shadows dart:core's Error inside files that import it.
// The official Flutter architecture sample uses the same naming; some teams prefer Failure.
final class Error<T> extends Result<T> {
  const Error(this.error);
  final Exception error;
}
```

`Either<L, R>` from functional libraries (`fpdart`, the older `dartz`) is the same idea with a left and right side and more combinators. Since Dart 3, a hand-written sealed `Result` with pattern matching covers most needs without a dependency.

## Code examples

### Full walkthrough: "request a ride"

The feature: the passenger confirms pickup, drop-off and product. The app must check the passenger has no unpaid balance, request the ride from the backend with an idempotency key, store the request before sending it and the ride once it exists, so both survive an app kill, and show either the searching screen or a specific error.

#### Folder structure (feature-first, layers inside)

```text
lib/
  app/
    di.dart                      # composition root
    router.dart
  core/
    result.dart
    money.dart
    network/api_client.dart
  features/
    ride_request/
      domain/
        entities/ride.dart
        entities/ride_request.dart
        errors/ride_errors.dart
        repositories/ride_repository.dart        # interface
        repositories/balance_repository.dart     # interface
        usecases/request_ride.dart
      data/
        dtos/ride_dto.dart
        dtos/ride_request_dto.dart
        mappers/ride_mapper.dart
        sources/rides_api.dart
        sources/active_ride_store.dart
        repositories/ride_repository_impl.dart
      presentation/
        view_models/confirm_ride_view_model.dart
        views/confirm_ride_screen.dart
        widgets/product_picker.dart
```

#### Domain: entities and value objects

```dart
// features/ride_request/domain/entities/ride_request.dart
// Pure Dart: no Flutter, no JSON.
final class GeoPoint {
  const GeoPoint(this.lat, this.lng)
      : assert(lat >= -90 && lat <= 90),
        assert(lng >= -180 && lng <= 180);
  final double lat;
  final double lng;
}

enum RideProduct { economy, comfort, xl }

final class RideRequest {
  const RideRequest({
    required this.pickup,
    required this.dropoff,
    required this.product,
    required this.idempotencyKey,
    this.offeredFare,
  });

  final GeoPoint pickup;
  final GeoPoint dropoff;
  final RideProduct product;
  final String idempotencyKey; // same key on retry, so the backend never creates two rides
  final Money? offeredFare;
}

// features/ride_request/domain/entities/ride.dart
final class Ride {
  const Ride({required this.id, required this.status, required this.request, this.driver});
  final String id;
  final RideStatus status;
  final RideRequest request;
  final Driver? driver;
}
```

#### Domain: errors and repository interfaces

```dart
// features/ride_request/domain/errors/ride_errors.dart
sealed class RideRequestException implements Exception {
  const RideRequestException();
}

final class UnpaidBalance extends RideRequestException {
  const UnpaidBalance(this.amount);
  final Money amount;
}

final class NoDriversNearby extends RideRequestException {
  const NoDriversNearby();
}

final class OutsideServiceArea extends RideRequestException {
  const OutsideServiceArea();
}

/// [retryable]: no definite answer came (timeout, offline, 5xx), so the ride may
/// already exist. Ask again with the same key, never with a new one.
final class RideNetworkFailure extends RideRequestException {
  const RideNetworkFailure({required this.retryable});
  final bool retryable;
}

// features/ride_request/domain/repositories/ride_repository.dart
abstract interface class RideRepository {
  Future<Result<Ride>> request(RideRequest request);
  Future<Ride?> activeRide();
}

// features/ride_request/domain/repositories/balance_repository.dart
abstract interface class BalanceRepository {
  Future<Result<Money>> outstanding();
}
```

#### Domain: the use case

This use case is justified: it combines two repositories and holds a business rule.

```dart
// features/ride_request/domain/usecases/request_ride.dart
final class RequestRide {
  const RequestRide({required RideRepository rides, required BalanceRepository balance})
      : _rides = rides,
        _balance = balance;

  final RideRepository _rides;
  final BalanceRepository _balance;

  Future<Result<Ride>> call(RideRequest request) async {
    // Rule 1: one active ride per passenger. Return it rather than create another.
    final existing = await _rides.activeRide();
    if (existing != null) return Result.ok(existing);

    // Rule 2: unpaid balance blocks new rides.
    switch (await _balance.outstanding()) {
      case Ok(:final value) when value.isPositive:
        return Result.error(UnpaidBalance(value));
      case Error(:final error):
        return Result.error(error);
      case Ok():
        break;
    }

    return _rides.request(request);
  }
}
```

Defining `call` lets the view model invoke it like a function: `await _requestRide(request)`.

#### Data: DTOs and mappers

```dart
// features/ride_request/data/dtos/ride_dto.dart
// Mirrors the backend contract exactly, including its naming.
final class RideDto {
  const RideDto({required this.id, required this.state, this.driver});

  factory RideDto.fromJson(Map<String, dynamic> json) => RideDto(
        id: json['ride_id'] as String,
        state: json['state'] as String,
        driver: switch (json['driver']) {
          final Map<String, dynamic> d => DriverDto.fromJson(d),
          _ => null,
        },
      );

  final String id;
  final String state;
  final DriverDto? driver;
}

// features/ride_request/data/mappers/ride_mapper.dart
extension RideDtoMapper on RideDto {
  Ride toDomain(RideRequest request) => Ride(
        id: id,
        status: switch (state) {
          'SEARCHING' => RideStatus.searching,
          'ASSIGNED' => RideStatus.driverAssigned,
          'ARRIVED' => RideStatus.driverArrived,
          'IN_PROGRESS' => RideStatus.onTrip,
          'COMPLETED' => RideStatus.completed,
          _ => RideStatus.unknown, // new backend states must not crash old clients
        },
        request: request,
        driver: driver?.toDomain(),
      );
}

extension RideRequestMapper on RideRequest {
  Map<String, dynamic> toJson() => {
        'pickup': {'lat': pickup.lat, 'lng': pickup.lng},
        'dropoff': {'lat': dropoff.lat, 'lng': dropoff.lng},
        'product': product.name,
        if (offeredFare case final fare?) 'offered_fare_minor': fare.minor,
      };
}
```

#### Data: sources and the repository implementation

```dart
// features/ride_request/data/sources/rides_api.dart
final class RidesApi {
  RidesApi(this._dio);
  final Dio _dio;

  Future<RideDto> create(Map<String, dynamic> body, {required String idempotencyKey}) async {
    final res = await _dio.post<Map<String, dynamic>>(
      '/v1/rides',
      data: body,
      options: Options(headers: {'idempotency-key': idempotencyKey}),
    );
    return RideDto.fromJson(res.data!);
  }
}

// features/ride_request/data/repositories/ride_repository_impl.dart
final class RideRepositoryImpl implements RideRepository {
  RideRepositoryImpl({required RidesApi api, required ActiveRideStore store})
      : _api = api,
        _store = store;

  final RidesApi _api;
  final ActiveRideStore _store;

  @override
  Future<Ride?> activeRide() => _store.read();

  @override
  Future<Result<Ride>> request(RideRequest request) async {
    await _store.savePending(request); // body and key, before the first send
    try {
      final dto = await _api.create(request.toJson(), idempotencyKey: request.idempotencyKey);
      final ride = dto.toDomain(request);
      await _store.write(ride); // replaces the pending request
      return Result.ok(ride);
    } on DioException catch (e) {
      // Translate transport errors into domain errors here, and only here.
      final status = e.response?.statusCode;
      final failure = switch (e.response?.data) {
        {'code': 'NO_DRIVERS'} => const NoDriversNearby(),
        {'code': 'OUT_OF_AREA'} => const OutsideServiceArea(),
        _ => RideNetworkFailure(
            retryable: status == null || status == 408 || status == 429 || status >= 500,
          ),
      };
      if (failure is! RideNetworkFailure || !failure.retryable) {
        await _store.clearPending(); // definitely rejected, so no ride exists
      }
      return Result.error(failure);
    } on TypeError {
      // A 2xx body we cannot read: the ride exists, so ask again with the same key.
      return const Result.error(RideNetworkFailure(retryable: true));
    }
  }
}
```

On the next start the app resends a pending request, with its stored body and key, before it lets the passenger confirm a new one.

The `switch (e.response?.data)` uses a **map pattern**: `{'code': 'NO_DRIVERS'}` matches any map whose `code` key equals that string, ignoring other keys.

#### Presentation: view model and view

```dart
// features/ride_request/presentation/view_models/confirm_ride_view_model.dart
class ConfirmRideViewModel extends ChangeNotifier {
  ConfirmRideViewModel({required RequestRide requestRide, required Uuid uuid})
      : _requestRide = requestRide,
        _uuid = uuid {
    confirm = Command0<Ride>(_confirm);
  }

  final RequestRide _requestRide;
  final Uuid _uuid;
  late final Command0<Ride> confirm;

  GeoPoint? _pickup;
  GeoPoint? _dropoff;
  RideProduct product = RideProduct.economy;
  RideRequest? _unanswered; // sent, but no definite answer yet

  bool get canConfirm => _pickup != null && _dropoff != null;

  void setRoute(GeoPoint pickup, GeoPoint dropoff) {
    if (_unanswered != null) return; // that request may already be a ride
    _pickup = pickup;
    _dropoff = dropoff;
    notifyListeners();
  }

  void selectProduct(RideProduct p) {
    if (_unanswered != null) return;
    product = p;
    notifyListeners();
  }

  Future<Result<Ride>> _confirm() async {
    // A retry sends the unanswered request again as it was: same body, same key.
    final request = _unanswered ??= RideRequest(
      pickup: _pickup!,
      dropoff: _dropoff!,
      product: product,
      idempotencyKey: _uuid.v4(),
    );
    final result = await _requestRide(request);
    final unknown = switch (result) {
      Error(error: RideNetworkFailure(retryable: true)) => true,
      _ => false,
    };
    if (!unknown) _unanswered = null; // a definite answer: the next confirm gets a new key
    return result;
  }

  @override
  void dispose() {
    confirm.dispose();
    super.dispose();
  }
}

// Maps domain errors to user-facing copy. Presentation concern, so it lives here.
String messageFor(Exception e) => switch (e) {
      UnpaidBalance(:final amount) => 'Please settle ${amount.format()} to book a new ride.',
      NoDriversNearby() => 'No drivers nearby right now. Try again in a minute.',
      OutsideServiceArea() => 'We do not serve this pickup point yet.',
      RideNetworkFailure(retryable: true) => 'We could not confirm your ride. Tap to check again.',
      _ => 'Something went wrong. Please try again.',
    };
```

```dart
// features/ride_request/presentation/views/confirm_ride_screen.dart
class ConfirmRideScreen extends StatelessWidget {
  const ConfirmRideScreen({super.key, required this.viewModel});
  final ConfirmRideViewModel viewModel;

  @override
  Widget build(BuildContext context) {
    return ListenableBuilder(
      listenable: Listenable.merge([viewModel, viewModel.confirm]),
      builder: (context, _) {
        final cmd = viewModel.confirm;
        return Column(
          children: [
            ProductPicker(selected: viewModel.product, onChanged: viewModel.selectProduct),
            if (cmd.result case Error(:final error))
              Text(messageFor(error), style: TextStyle(color: Theme.of(context).colorScheme.error)),
            FilledButton(
              onPressed: viewModel.canConfirm && !cmd.running ? cmd.execute : null,
              child: Text(cmd.running ? 'Requesting...' : 'Confirm ride'),
            ),
          ],
        );
      },
    );
  }
}
```

`Command0` is the class from the Behavioral Patterns topic. A request can outlive the screen, so it must skip `notifyListeners` once disposed. Navigation to the searching screen when `confirm.completed` becomes true belongs in a listener (for example `addListener` in a `StatefulWidget`, or `BlocListener` in a BLoC setup), not inside `build`.

#### Composition root

```dart
// app/di.dart
void registerRideRequest(GetIt di) {
  di
    ..registerLazySingleton(() => RidesApi(di<Dio>()))
    ..registerLazySingleton(() => ActiveRideStore(di<SharedPreferencesAsync>()))
    ..registerLazySingleton<RideRepository>(
        () => RideRepositoryImpl(api: di(), store: di()))
    ..registerFactory(() => RequestRide(rides: di(), balance: di()))
    ..registerFactory(() => ConfirmRideViewModel(requestRide: di(), uuid: const Uuid()));
}
```

### Testing each layer

Each layer is tested in isolation, which is the practical payoff of the structure.

```dart
class FakeRides implements RideRepository {
  Ride? active;
  Result<Ride> next = const Result.error(NoDriversNearby());
  int requests = 0;

  @override
  Future<Ride?> activeRide() async => active;

  @override
  Future<Result<Ride>> request(RideRequest r) async {
    requests++;
    return next;
  }
}

class FakeBalance implements BalanceRepository {
  FakeBalance(this.amount);
  final Money amount;
  @override
  Future<Result<Money>> outstanding() async => Result.ok(amount);
}

void main() {
  test('unpaid balance blocks the request and never hits the backend', () async {
    final rides = FakeRides();
    final useCase = RequestRide(rides: rides, balance: FakeBalance(Money(12000)));

    final result = await useCase(sampleRequest);

    expect(result, isA<Error<Ride>>());
    expect((result as Error<Ride>).error, isA<UnpaidBalance>());
    expect(rides.requests, 0);
  });
}
```

### Feature-first vs layer-first folders

| | Layer-first | Feature-first |
| --- | --- | --- |
| Top level | `data/`, `domain/`, `presentation/` | `features/rides/`, `features/payments/` |
| Finding all code for a feature | Spread across three trees | One folder |
| Deleting a feature | Hunt across the codebase | Delete a folder |
| Ownership by team | Hard | Natural, maps to CODEOWNERS |
| Extracting to a package | Hard | Move the folder |
| Fits | Small apps, tutorials | Anything with more than a few features or teams |

Layer-first optimises for "what kind of thing is this"; feature-first optimises for "what does this change affect". Real change requests are feature-shaped, so feature-first with layers inside each feature is the default I recommend.

### Mapping to the official Flutter architecture guide

The Flutter team's app architecture guide recommends:

| Official guide | Clean architecture term | Notes |
| --- | --- | --- |
| UI layer: Views | Presentation: widgets | Views hold minimal logic: simple conditions, animation, layout |
| UI layer: ViewModels | Presentation: view models | Expose state and Commands; convert repository data to UI state |
| Domain layer (optional): use cases | Domain: use cases | Recommended only when logic is complex or reused across view models |
| Data layer: Repositories | Data: repository implementations | Source of truth for app data; caching, retries, polling, error handling; output domain models |
| Data layer: Services | Data: data sources | Stateless wrappers around APIs, platform plugins, local files |
| `Result` and Command patterns | Error handling and UI actions | Defined in the sample app, not SDK classes |

Two notable differences. First, the official guide makes the **domain layer optional** and lets view models call repositories directly, which removes the pass-through use case problem. Second, the guide keeps repository abstractions **in the data layer**: its sample app defines abstract repository classes next to their local and remote implementations, and view models depend on them. Classic clean architecture would move those abstractions into the domain. For most apps the practical difference is small; it matters when you want the domain as a separate pure Dart package.

## Pitfalls and interview traps

> [!TRAP]
> "The domain layer has no dependencies" does not mean it cannot import **any** package. A pure Dart package such as `meta`, `collection` or `equatable` is fine. The rule is about volatile details: Flutter, I/O, SDKs, and the outer layers. Banning everything leads teams to reinvent value equality badly.

> [!TRAP]
> Returning DTOs from repositories "to save a mapper" leaks the backend schema into every widget. The first API rename then becomes a cross-feature refactor. If mappers feel like too much boilerplate, the honest alternative is to admit you have a thin app and drop the layer, not to leak DTOs while pretending to have one.

> [!WARNING]
> Over-engineering is the most common failure mode of clean architecture in Flutter. Symptoms: one-line use cases for every getter, an interface for every class with exactly one implementation, three model classes for data that is displayed as-is, and new engineers needing nine files to add a field. Every layer must justify itself with a rule it holds or a change it absorbs.

> [!TRAP]
> Putting `BuildContext` or `Widget` in a use case or repository signature breaks the dependency rule and makes the code untestable without a widget tree. Navigation, dialogs and snackbars are presentation concerns; the domain returns a result and the presentation decides what to show.

## Interview questions

### Q1. What is the dependency rule?

Source-code dependencies point only inward, toward higher-level policy. The domain knows nothing about the data or presentation layers, Flutter, HTTP or databases. The data layer depends on the domain by implementing its interfaces; presentation depends on the domain by calling it. Concretely, if I grep the `domain/` folder for `package:flutter`, `package:dio` or `/data/`, I should find nothing. That is what lets the business rules be tested in plain Dart and survive changes of framework or backend.

### Q2. Why do repository interfaces live in the domain and implementations in the data layer?

Because the domain owns the abstraction it needs. If the interface lived in the data layer, the domain would have to import the data layer, inverting the rule. With the interface in the domain, the data layer points inward by implementing it, and the domain can be compiled and tested without the data layer existing at all. It also lets the data layer change from REST to GraphQL or add an offline cache without the domain noticing.

### Q3. What is the difference between an entity, a DTO and a UI model?

An entity represents a business concept and enforces its invariants; it has no serialisation code. A DTO mirrors an external contract, such as a JSON payload or a database row, including its naming and types. A UI model is shaped for one screen, often with preformatted strings. Mappers translate between them at boundaries. The value is containment: a backend field rename touches the DTO and mapper only, a design change touches the UI model only, and the domain stays stable.

### Q4. When are use cases worth it and when are they ceremony?

Worth it when the logic combines several repositories, holds a business rule, is shared across several screens or platforms, or needs focused tests. `RequestRide` checking for an active ride and an unpaid balance before calling the backend is a good use case. Ceremony when the class simply forwards to one repository method. I follow the official Flutter guide here: use cases are optional, view models may call repositories directly, and a use case is introduced when real logic appears. I would rather add one later than maintain two hundred pass-throughs.

### Q5. Why use a Result type instead of exceptions?

Dart does not have checked exceptions, so a function signature does not tell you it can fail. `Future<Result<Ride>>` makes failure explicit, and with a sealed `Result` the compiler pushes callers to handle both `Ok` and `Error`. It also makes expected failures (no drivers, unpaid balance) ordinary values rather than control flow, which is easier to test and to map to UI states. I still use exceptions for programmer errors and truly unexpected failures, and I catch transport exceptions at the repository boundary and convert them into domain errors.

### Q6. Walk me through a feature in clean architecture, end to end.

For "request a ride": the domain defines `RideRequest` and `Ride` entities, typed errors such as `UnpaidBalance`, and `RideRepository` and `BalanceRepository` interfaces. A `RequestRide` use case returns an existing active ride if there is one, blocks on unpaid balance and otherwise asks the repository to create the ride. The data layer has a `RidesApi` that posts JSON with an idempotency key, a `RideDto` and mapper, a local store for the active ride, and `RideRepositoryImpl` that translates `DioException` into domain errors. The presentation layer has a view model with a `confirm` command and a stable idempotency key across retries, and a view that renders running and error states. The composition root wires it all. Each layer has its own tests with fakes of the layer below.

### Q7. Feature-first or layer-first folders?

Feature-first with layers inside each feature, for anything beyond a small app. Change requests are feature-shaped, so feature-first keeps a change in one folder, makes ownership and CODEOWNERS natural, allows deleting a feature by deleting a folder, and makes later extraction into a package straightforward. Shared code lives in `core/` or a shared package. Layer-first is fine for a small app or a single developer, but it scatters every feature across three trees.

### Q8. How does clean architecture map to the Flutter team's official architecture guide?

Closely. The guide's UI layer (views and view models) is the presentation layer; its data layer (repositories and services) is the data layer, with services as stateless data sources; and its domain layer of use cases is explicitly optional. The guide recommends MVVM with `ChangeNotifier` view models, Commands for actions, and `Result` types for errors. The main philosophical difference is pragmatism: use cases are optional, and repository abstractions sit in the data layer rather than in a domain package. I present them as compatible, with the guide being the lighter-weight default.

### Q9. When is clean architecture overkill?

For prototypes, hackathon apps, internal tools with a short life, and small apps that are mostly forms over one backend with little business logic. Also for a team of one or two where everyone holds the whole app in their head. The costs are more files, slower onboarding, mapper boilerplate and review overhead. My rule: always keep the cheap, high-value parts (UI separate from logic, I/O behind a boundary that tests can fake, typed errors) and add domain layers, use cases and separate models only when the business rules or team size justify them.

> [!SENIOR]
> Frame architecture as an investment with a payback period. On a ride-hailing app with dozens of engineers, multiple markets and pricing rules that change weekly, isolating the domain pays back within months: rules are tested in milliseconds, markets differ by strategy not by fork, and backend migrations stay inside the data layer. On a three-month MVP the same structure is pure cost. A senior engineer says which parts to adopt now, which to defer, and what signal (team size, rule complexity, number of data sources) will trigger the next step.

### Q10. How do you handle errors across layers?

The data layer catches transport and storage exceptions and translates them into domain error types, such as `NoDriversNearby` or `RideNetworkFailure(retryable: true)`, returned in a `Result`. The domain adds its own business errors and never sees `DioException`. The presentation layer maps domain errors to user-facing messages and actions (retry, top up balance). Unexpected exceptions still propagate to a global handler (`FlutterError.onError` and `PlatformDispatcher.instance.onError`) and the crash reporter. That way each layer speaks its own vocabulary and error messages are localised in one place.

### Q11. How do you prevent clean architecture from turning into boilerplate hell on a big team?

Templates and rules. A Mason brick generates the folder skeleton for a feature so nobody hand-writes structure. Code generation (`freezed`, `json_serializable`) removes most DTO and `copyWith` boilerplate. The team agrees that use cases are optional and that a separate UI model is only added when it differs from the entity. Lints and package boundaries enforce the dependency rule automatically, so reviews focus on behaviour, not on imports. And we periodically delete pass-through layers that never grew logic.

### Q12. Your domain needs the current time and a UUID. How do you keep it pure?

Inject them. Pass a `DateTime Function() now` or a small `Clock` interface and an `IdGenerator` into the use case or the view model. In production they wrap `DateTime.now` and a UUID package; in tests they return fixed values, so a test about late cancellation fees can control time exactly. The same applies to randomness, locale and feature flags: anything nondeterministic enters through a parameter, never through a global call inside the domain.

### Q13. How do you enforce the dependency rule so it does not erode?

The strongest mechanism is **package boundaries**: put the domain in a pure Dart package with no Flutter or data dependencies in its `pubspec.yaml`, and fail CI on the `depend_on_referenced_packages` lint. The lint matters: a transitive dependency, or any package of the same pub workspace, still resolves when it is not declared. Within one package, use import rules: a custom lint (via `custom_lint` or the newer analyzer plugin system), a banned-imports rule from a lint tool, or a CI script that greps for forbidden paths. The built-in `implementation_imports` lint stops reaching into another package's `src/`. Combine with CODEOWNERS on `domain/` so architecture-sensitive changes get the right reviewers.

## Recap

- Dependencies point inward: presentation and data depend on the domain, the domain depends on nothing volatile.
- Repository interfaces live with the policy that needs them; implementations live in data.
- Entities hold business meaning, DTOs mirror contracts, UI models fit screens; mappers sit at the boundaries.
- Use cases are justified by combined repositories, business rules or reuse; pass-through use cases are ceremony.
- A sealed `Result` makes failure explicit; translate transport errors into domain errors at the repository.
- Feature-first folders with layers inside scale with teams and make extraction to packages easy.
- The official Flutter guide is a lighter variant: UI layer, data layer, optional domain layer, MVVM, Commands, Result.
- Inject time, IDs and randomness to keep the domain pure and testable.
- Enforce the dependency rule with packages, lints and CODEOWNERS, not with wiki pages.
- Adopt layers when rules, data sources or team size justify them; always keep UI and I/O separated.
