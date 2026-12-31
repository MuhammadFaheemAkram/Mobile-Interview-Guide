---
title: Records, Patterns, Sealed Classes & Enums
summary: Records and structural equality, every pattern kind, switch expressions, exhaustiveness with sealed classes and enums, enhanced enums, dot shorthands, wildcards, and modelling UI state.
level: advanced
tags: [dart, records, patterns, sealed, enums, switch, dot-shorthands, ui-state]
checked: 2026-12-23
---

## Overview

Dart 3.0 added **records**, **patterns**, **switch expressions** and **sealed classes** together, and they are designed to be used together. Records give you lightweight anonymous tuples. Patterns destructure and test values in one step. Sealed classes and enums give the compiler a closed set of cases, so a `switch` can be checked for **exhaustiveness**: forget a case and the code does not compile.

Later releases made this style even more compact: **wildcard variables** (`_`) in Dart 3.7 and **dot shorthands** (`.loading`, `.center`) in Dart 3.10.

This is now the idiomatic way to model UI state, API results and events in Flutter, so interviews at every level ask about it. Seniors are expected to explain *why* exhaustiveness is a maintenance win in large teams, and to know the limits (sealed only works within one library, records are structural so they are not good public API types).

## How it works under the hood

### Records

A **record** is an immutable, anonymous, fixed-size aggregate of fields. It can have positional fields, named fields, or both:

```dart
(int, String) pair = (1, 'a');
({double lat, double lng}) point = (lat: 31.5, lng: 74.3);
(String, {int age}) person = ('Sara', age: 30);
```

- **Structural typing**: the type is defined by its shape (number and types of positional fields, names and types of named fields). Two records with the same shape and equal fields are `==`, and their `hashCode`s match.
- Positional fields are read with `$1`, `$2`; named fields by name.
- A one-field positional record needs a trailing comma: `(42,)`; `(42)` is just a parenthesized int.
- Records are immutable: you cannot reassign a field. Fields can still point at mutable objects.
- You cannot declare methods on a record. Use a `typedef` to name a record type for readability: `typedef LatLng = ({double lat, double lng});`.

Records are ideal for **multiple return values** and short-lived local grouping. For domain models exposed across layers, a class is better: it has a name in error messages, can have methods and validation, and evolves without breaking every call site.

### Patterns

A **pattern** describes the shape of a value. Depending on where it appears, it **matches** (tests and possibly fails) or **destructures** (binds variables, must succeed).

| Pattern | Example | Meaning |
| --- | --- | --- |
| Constant | `case 404:` / `case .idle:` | Equals a constant |
| Variable | `case final x:` / `var y` | Binds the value |
| Wildcard | `_` | Matches anything, binds nothing |
| Typed variable | `case int n:` | Type test plus binding |
| Record | `case (int x, int y):` | Destructures a record of that shape |
| Object | `case Point(x: 0, :final y):` | Type test plus getter matching; `:y` is shorthand for `y: y` |
| List | `case [first, ...rest]:` | Length and element match; `...` is a rest element |
| Map | `case {'type': 'trip', 'id': String id}:` | Keys must exist; extra keys are allowed |
| Relational | `case >= 500:` | Compares with `==`, `<`, `<=`, `>`, `>=`, `!=` |
| Logical or | `case 'a' \|\| 'b':` | Either sub-pattern |
| Logical and | `case > 0 && < 10:` | Both sub-patterns |
| Null-check | `case final x?:` | Matches non-null and promotes |
| Null-assert | `final (x!, y!) = pair;` | Throws if null |
| Cast | `final (n as int, s as String) = record;` | Casts, throws if wrong |
| Parenthesized | `case (> 0 \|\| < -10) && != 99:` | Grouping |

Where patterns appear:

- `switch` statements and `switch` expressions (`case` and `=>` arms).
- **if-case**: `if (json case {'name': String name}) ...`.
- Variable declarations: `final (a, b) = pair;`.
- Assignment: `(a, b) = (b, a);`.
- `for` loops: `for (final MapEntry(:key, :value) in map.entries)`.
- **Guards**: `case Trip(:final fare) when fare > 1000:` adds a boolean condition after the pattern.

### Switch expressions and statements

A **switch expression** produces a value: `final label = switch (status) { .online => 'Online', .offline => 'Offline' };`. Arms are `pattern => expression`, separated by commas, and there is no fall-through.

Dart 3 **switch statements** also changed: a non-empty case no longer needs `break`, cases can use any pattern, and empty cases share a body.

### Exhaustiveness

The compiler checks that a `switch` expression (and a `switch` statement on a sealed, enum or `bool` type) covers every possible value. It understands:

- `bool`, enums, `sealed` class hierarchies (direct and nested), nullable types (`null` must be handled), and records of those.
- Patterns that cover a type completely, such as `Loaded()` or `Loaded(:final data)`.

```mermaid
flowchart TD
  A["sealed class TripState"] --> B["TripLoading"]
  A --> C["TripLoaded"]
  A --> D["TripFailed"]
  E["switch on TripState"] --> F{"Every subtype covered?"}
  F -->|"Yes"| G["Compiles"]
  F -->|"No"| H["Compile error naming the missing case"]
```

A `sealed` class is implicitly abstract, and all its **direct** subtypes must be declared in the same library. That is what lets the compiler know the full list. Subtypes themselves may be open, final or sealed again.

### Enhanced enums

Since Dart 2.17, enums can have final fields, a `const` constructor, methods, getters, static members, and can `implements` interfaces and use mixins. They cannot extend other classes, cannot be instantiated outside their value list, and every value is a compile-time constant. Each enum gets `values`, `index`, `name`, plus `byName` and `asNameMap` on the `values` list.

### Dot shorthands (Dart 3.10)

When the **context type** is known, you can omit the type name before a static member, enum value or constructor:

- `mainAxisAlignment: .center` instead of `MainAxisAlignment.center`.
- `case .loading:` when switching on an enum.
- `User user = .fromJson(json);` for a named constructor and `.new(...)` for the unnamed one.
- `if (status == .active)` works because the right operand of `==` takes the left operand's type as context.

The lookup is purely static: the shorthand is resolved against the context type, so it only works where the compiler already knows the expected type. Without a context type, such as `final x = .center;`, it is an error.

### Wildcards (Dart 3.7)

A local variable or parameter named `_` is a **non-binding wildcard**: it declares nothing and can be repeated. `(_, _) => 0` is now legal, and `list.map((_) => 1)` no longer shadows an outer `_`. In patterns, `_` was already a wildcard.

## Code examples

### Records for multiple returns and destructuring

```dart
(double min, double max) range(List<double> values) {
  var lo = double.infinity;
  var hi = double.negativeInfinity;
  for (final v in values) {
    if (v < lo) lo = v;
    if (v > hi) hi = v;
  }
  return (lo, hi);
}

typedef Fare = ({int baseMinor, int surgeMinor, String currency});

Fare quote(int km) => (baseMinor: km * 120, surgeMinor: km > 10 ? 300 : 0, currency: 'PKR');

void main() {
  final (lo, hi) = range([3.5, 1.2, 9.8]); // positional destructuring
  print('$lo $hi');

  final (:baseMinor, :surgeMinor, :currency) = quote(12); // named destructuring
  print('${baseMinor + surgeMinor} $currency');

  print((1, 'a') == (1, 'a')); // true: structural equality

  var a = 1, b = 2;
  (a, b) = (b, a); // swap with a pattern assignment
  print('$a $b'); // 2 1
}
```

### Validating JSON with if-case and map patterns

```dart
class Trip {
  const Trip({required this.id, required this.fareMinor, this.driverName});
  final String id;
  final int fareMinor;
  final String? driverName;
}

Trip? parseTrip(Object? json) {
  if (json
      case {
        'id': String id,
        'fare': int fare,
        'driver': {'name': String? driverName}, // both keys must exist; the name may be null
      } when fare >= 0) {
    return Trip(id: id, fareMinor: fare, driverName: driverName);
  }
  return null; // wrong shape: no casts, no exceptions
}
```

### Every common pattern in one switch

```dart
String describe(Object? value) => switch (value) {
  null => 'null',
  0 => 'zero',
  int n when n.isEven => 'even int $n',
  int() => 'odd int',
  double d when d >= 0 && d < 1 => 'fraction', // typed pattern + guard
  'yes' || 'y' => 'affirmative', // logical or
  String(isEmpty: true) => 'empty string', // object pattern on a getter
  String s => 'string of ${s.length}',
  [] => 'empty list',
  [final only] => 'one element: $only',
  [final first, ..., final last] => 'from $first to $last', // rest element
  {'error': final message} => 'error: $message',
  (final x, final y) => 'pair $x,$y',
  _ => 'something else',
};

// Relational patterns need a matched type that defines the operator, so use them on num, not Object?.
String bucket(int ms) => switch (ms) {
  < 100 => 'fast',
  >= 100 && < 1000 => 'ok', // relational + logical and
  _ => 'slow',
};
```

### Sealed UI state and an exhaustive build

```dart
sealed class TripState {
  const TripState();
}

final class TripLoading extends TripState {
  const TripLoading();
}

final class TripLoaded extends TripState {
  const TripLoaded(this.trip, {this.isRefreshing = false});
  final Trip trip;
  final bool isRefreshing;
}

final class TripFailed extends TripState {
  const TripFailed(this.message);
  final String message;
}

class TripView extends StatelessWidget {
  const TripView({super.key, required this.state, required this.onRetry});

  final TripState state;
  final VoidCallback onRetry;

  @override
  Widget build(BuildContext context) {
    // Exhaustive: adding a new TripState subtype breaks the build until it is handled here.
    return switch (state) {
      TripLoading() => const Center(child: CircularProgressIndicator()),
      TripLoaded(:final trip, isRefreshing: true) => Column(
        children: [const LinearProgressIndicator(), Text(trip.id)],
      ),
      TripLoaded(:final trip) => Text('Trip ${trip.id}: ${trip.fareMinor}'),
      TripFailed(:final message) => Column(
        mainAxisAlignment: .center, // dot shorthand (Dart 3.10)
        children: [
          Text(message, style: TextStyle(color: Theme.of(context).colorScheme.error)),
          TextButton(onPressed: onRetry, child: const Text('Retry')),
        ],
      ),
    };
  }
}
```

### Enhanced enums with dot shorthands

```dart
enum RideType implements Comparable<RideType> {
  bike(seats: 1, baseFareMinor: 80),
  car(seats: 4, baseFareMinor: 200),
  van(seats: 7, baseFareMinor: 350);

  const RideType({required this.seats, required this.baseFareMinor});

  final int seats;
  final int baseFareMinor;

  bool fits(int passengers) => passengers <= seats;

  static RideType cheapestFor(int passengers) =>
      values.where((t) => t.fits(passengers)).reduce((a, b) => a.baseFareMinor <= b.baseFareMinor ? a : b);

  @override
  int compareTo(RideType other) => baseFareMinor.compareTo(other.baseFareMinor);
}

String iconFor(RideType type) => switch (type) {
  .bike => 'two_wheeler', // dot shorthand in a constant pattern
  .car => 'directions_car',
  .van => 'airport_shuttle',
}; // no default needed: exhaustive over the enum

void main() {
  RideType selected = .car; // context type is RideType
  if (selected == .car) print('car selected');
  print(RideType.cheapestFor(5)); // RideType.van
  print(RideType.values.byName('bike').seats); // 1
}
```

### Wildcards

```dart
void main() {
  final pairs = [(1, 'a'), (2, 'b')];
  for (final (_, label) in pairs) {
    print(label); // first field ignored
  }

  // Dart 3.7+: several parameters can all be `_`.
  final widgets = List.generate(3, (_) => 'item');
  int ignoreBoth(int _, int _) => 0;
  print('${widgets.length} ${ignoreBoth(1, 2)}');
}
```

## Pitfalls and interview traps

> [!TRAP]
> "Sealed classes work across packages." They do not. All **direct** subtypes of a `sealed` class must be in the same library. That is the whole point: the compiler must see the complete list. Split a large hierarchy with `part` files if needed, or nest sealed types.

> [!TRAP]
> Adding a `default` or `_` arm to a switch over a sealed type silences exhaustiveness forever. When someone adds `TripCancelled`, the compiler stays quiet and the UI shows the fallback. Prefer listing every subtype explicitly.

> [!TRAP]
> `(42)` is not a record; it is a parenthesized `int`. A single positional field needs a trailing comma: `(42,)`.

> [!WARNING]
> Records are structural, so `({String id, int age})` from one feature is the same type as from another. They make poor public API types: you cannot add a field without breaking every caller and error messages show shapes, not names. Use them locally and for private multi-returns; use classes for models.

> [!TRAP]
> Map patterns do not require the map to have **only** the listed keys. `{'id': String id}` matches a map with fifty other keys. List patterns, in contrast, must match the exact length unless you include a rest element `...`.

> [!SENIOR]
> Sealed hierarchies change how teams evolve features. When product adds a new ride state, the compiler produces the to-do list: every screen, analytics mapper and test that switches on the state. Combine that with a rule of "no `default` on sealed switches" in review and you get safe, mechanical rollouts across many squads. The cost is that the hierarchy must live in one library, so place shared states in the feature's domain package rather than spreading them across UI modules.

## Interview questions

### Q1. What is a record and when should you use one?

A record is an immutable, anonymous aggregate of positional and named fields with structural typing and value equality. Use it to return several values from a function, to group values temporarily (a key made of two IDs in a map), or to destructure quickly. Do not use records as long-lived domain models: they cannot have methods or validation, their types are just shapes, and changing a shape breaks every user.

### Q2. How is record equality defined?

Structurally. Two records are equal if they have the same shape (same number of positional fields, same set of named field names) and each corresponding field is `==`. `hashCode` is consistent with that. That makes records usable as composite `Map` keys, for example `Map<(String, int), Price>` keyed by city and hour.

### Q3. What kinds of patterns does Dart support?

Constant, variable, wildcard, typed variable, record, object, list (with rest), map, relational, logical-or, logical-and, null-check, null-assert, cast and parenthesized patterns. They appear in `switch` statements and expressions, `if-case`, variable declarations, assignments and `for` loops, and `when` guards add arbitrary conditions. The important distinction is refutable contexts (`case`, `if-case`) that may fail to match, versus irrefutable contexts (declarations, assignments) that must succeed, which is why null-check is used in matching and null-assert in destructuring.

### Q4. What is the difference between a switch statement and a switch expression?

A switch statement executes statements and does not produce a value. A switch expression evaluates to a value, has `pattern => expression` arms separated by commas, and must be exhaustive. Both support patterns and guards, and in Dart 3 statements no longer need `break` for non-empty cases. In Flutter, switch expressions fit naturally in `build` because they return a widget.

### Q5. How does exhaustiveness checking work with sealed classes?

`sealed` marks a class as abstract with a closed set of direct subtypes, all in the same library. When you switch on a value of that type, the compiler knows every possible subtype and reports any that no case covers. It works recursively: if a subtype is itself sealed, its subtypes are checked, and records of sealed types are checked by combination. It also covers enums and `bool`, and nullable types require a `null` case.

### Q6. Why is exhaustiveness valuable on a large team?

It turns "remember to update every place" into a compile error. When someone adds a `PaymentState.requiresAction` for 3-D Secure, every `switch` over that state that does not handle it fails to compile, in screens, analytics mappers and tests alike. On a codebase with many contributors, that is the difference between a crash report a week after release and a red build before review. The discipline that makes it work is avoiding `default` or `_` arms on sealed types.

### Q7. Abstract class plus `is` checks versus sealed class plus switch: what changes?

With an ordinary abstract class, any library can add subtypes, so a chain of `is` checks always needs a fallback and the compiler cannot help. With a sealed class, the set is closed, so the compiler checks coverage, the switch expression can destructure fields with object patterns, and there is no unreachable fallback. The trade-off is that third parties cannot extend a sealed hierarchy, which is exactly what you want for states and events but not for plugin points.

### Q8. What do enhanced enums add over classic enums?

Fields, a const constructor, methods, getters, static members, implementing interfaces and applying mixins. That lets an enum carry its own data and behaviour (`RideType.car.seats`, `ApiStatus.notFound.isClientError`) instead of scattering `switch` statements across the codebase. Enums are still closed and constant, so they remain exhaustive in switches. Use an enum when cases carry the same kind of constant data; use a sealed class when cases carry different runtime data.

### Q9. What are dot shorthands and what are their limits?

Introduced in Dart 3.10, they let you write `.center`, `.bike`, `.fromJson(json)` or `.new()` when the context type already tells the compiler which type is meant. They work in arguments, assignments with a declared type, return statements, constant patterns in `switch`, and on the right of `==`. They do not work without a context type (`final a = .center;` fails), and they resolve only static members, enum values and constructors of the context type itself. They are a readability win in widget trees and enum-heavy code; teams usually agree on when to use them so code stays consistent.

### Q10. What is the wildcard `_` and what changed in Dart 3.7?

In patterns, `_` always matched anything without binding. Before Dart 3.7, a parameter or local named `_` was a real variable, so two parameters could not both be `_` and people wrote `(_, __)`. Since 3.7 `_` as a local or parameter is non-binding: it declares nothing, can repeat, and does not shadow anything. That makes callbacks like `(_, _) => ...` and `for (final (_, value) in pairs)` cleaner.

### Q11. How would you model screen state for a trip details screen?

A sealed `TripState` with `TripLoading`, `TripLoaded(trip, isRefreshing)` and `TripFailed(message)`, all immutable with value equality. The view model or Bloc emits these, and `build` returns a switch expression over the state, destructuring with object patterns and using a guard or field pattern for the refreshing variant. Benefits: impossible states are unrepresentable (no "loading and error at the same time" booleans), the UI is exhaustive, and tests can assert on whole states. Riverpod's `AsyncValue` is the same idea in a reusable type.

### Q12. When would you choose a record over a class for a function's return type?

For private or local helpers that return two or three closely related values, like `(min, max)` or `(items, nextCursor)` from a paging helper inside a repository. Once the value crosses a public API, is stored, or needs behaviour, I promote it to a class (or a primary-constructor class since Dart 3.13, which is nearly as concise). Named record fields help readability in the meantime.

### Q13. How do patterns help with JSON parsing?

Map and list patterns combined with typed variable patterns validate structure and types in one step and bind fields with the right static types, without `as` casts that throw. `if (json case {'id': String id, 'fare': int fare})` either matches with typed locals or falls through to an error path. For large models, code generation is still preferable, but patterns are excellent for small payloads, push notification data, deep link parameters and platform channel messages.

## Problem solving

### Problem 1: Parse a deep link

Given a path like `/trips/123/receipt` or `/profile`, return a sealed `AppRoute` value using list patterns.

#### Solution

```dart
sealed class AppRoute {
  const AppRoute();
}

final class HomeRoute extends AppRoute {
  const HomeRoute();
}

final class ProfileRoute extends AppRoute {
  const ProfileRoute();
}

final class TripRoute extends AppRoute {
  const TripRoute(this.id, {this.showReceipt = false});
  final String id;
  final bool showReceipt;
}

final class UnknownRoute extends AppRoute {
  const UnknownRoute(this.path);
  final String path;
}

AppRoute parse(String path) {
  final segments = Uri.tryParse(path)?.pathSegments; // null if malformed
  return switch (segments) {
    [] => const HomeRoute(),
    ['profile'] => const ProfileRoute(),
    // `/trips/` has segments ['trips', ''], so reject an empty id.
    ['trips', final id] when id.isNotEmpty => TripRoute(id),
    ['trips', final id, 'receipt'] when id.isNotEmpty => TripRoute(id, showReceipt: true),
    _ => UnknownRoute(path), // a fallback is right here: input is open-ended
  };
}

void main() {
  print(parse('/trips/123/receipt') is TripRoute); // true
}
```

Note the deliberate `_` arm: the input (a string list) is not a closed set, unlike a sealed state. Exhaustiveness applies to the result type wherever it is consumed.

### Problem 2: Classify HTTP statuses

Write a switch expression that maps an `int` status to a sealed `ApiOutcome`, using relational patterns.

#### Solution

```dart
sealed class ApiOutcome {
  const ApiOutcome();
}

final class Success extends ApiOutcome {
  const Success();
}

final class ClientError extends ApiOutcome {
  const ClientError(this.code, {this.isAuth = false});
  final int code;
  final bool isAuth;
}

final class ServerError extends ApiOutcome {
  const ServerError(this.code);
  final int code;
}

final class Unexpected extends ApiOutcome {
  const Unexpected(this.code);
  final int code;
}

ApiOutcome classify(int status) => switch (status) {
  >= 200 && < 300 => const Success(),
  401 || 403 => ClientError(status, isAuth: true),
  >= 400 && < 500 => ClientError(status),
  >= 500 && < 600 => ServerError(status),
  _ => Unexpected(status),
};
```

Order matters: the auth case must come before the general 4xx range, because the first matching arm wins.

## Recap

- Records: immutable, structural, value-equal; `(42,)` for one field; great for multiple returns, poor as public models.
- Patterns destructure and match: constant, variable, `_`, record, object, list with rest, map, relational, `||`, `&&`, `?`, `!`, `as`.
- Patterns appear in `switch`, `if-case`, declarations, assignments and `for`; add conditions with `when`.
- Switch expressions return values and must be exhaustive; Dart 3 statements need no `break`.
- `sealed` gives a closed set of direct subtypes in one library; the compiler enforces coverage.
- Avoid `default` on sealed switches so new cases break the build.
- Enhanced enums have fields, const constructors, methods and interfaces.
- Dot shorthands (3.10) need a context type: `.center`, `.car`, `.fromJson(json)`.
- `_` is a non-binding wildcard for locals and parameters since 3.7.
- Model UI state as sealed classes and switch over them in `build`.
