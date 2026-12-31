---
title: Choosing State Management
summary: GetX, MobX, signals and the official MVVM guide, a detailed comparison, a decision framework by team and app, and how to migrate or mix solutions in a large codebase.
level: senior
tags: [flutter, state-management, architecture, getx, mobx, signals, mvvm, migration]
checked: 2026-12-23
---

## Overview

A pull request adds Riverpod to an app that already uses Provider and GetX. The description says "Riverpod is better", and the new inbox screen works. After the merge, the tab bar shows 3 unread messages and the inbox shows none.

The tab bar still reads the old GetX controller. The new screen reads its own provider. Each loads the messages once and then changes its own copy. Two questions would have stopped this in review: "Which problem of ours does the new package solve?" and "Who owns the messages now?"

"Which state management do you use and why?" is the interview form of the same questions. A junior answer names a favourite package. A senior answer explains the criteria, matches the choice to the team and product, and knows how to migrate when it no longer fits.

This topic covers GetX, MobX, signals and the Flutter team's official MVVM architecture, then gives a comparison table, a decision framework, and a migration playbook.

## How it works under the hood

The options fall into a few families based on how they track dependencies:

| Family | Dependency tracking | Examples |
| --- | --- | --- |
| Explicit subscription | The widget names what it listens to | `setState`, Provider, BLoC, Riverpod |
| Automatic tracking (observables) | Reads inside a tracked scope are recorded at runtime | MobX, GetX `Obx`, signals |
| Stream-based | Widgets subscribe to streams of state | BLoC (internally), plain `StreamBuilder` |

**Automatic tracking** works like this: a reactive widget (`Observer`, `Obx`, `Watch`) starts a tracking context, runs its builder, and every observable whose getter is read during that run registers itself as a dependency. When any of them changes, the widget rebuilds and the dependency set is recomputed. It feels magical and yields fine-grained rebuilds with no selectors, but dependencies are implicit: a refactor that moves a read out of the tracked scope silently breaks reactivity.

**Explicit subscription** is more verbose, but you can see in the code exactly what a widget depends on, which helps code review and large teams.

### GetX

**GetX** bundles three things: reactive state (`.obs` values and `Obx` widgets, or `GetBuilder` with manual `update()`), routing (`Get.to`, `Get.toNamed`, navigation without context), and dependency injection (`Get.put`, `Get.find`, `Get.lazyPut`, bindings). A `GetxController` has lifecycle hooks (`onInit`, `onReady`, `onClose`).

```dart
class CounterController extends GetxController {
  final count = 0.obs; // RxInt

  void increment() => count.value++;
}

class CounterPage extends StatelessWidget {
  const CounterPage({super.key});

  @override
  Widget build(BuildContext context) {
    // Registers the controller in a global service locator.
    final controller = Get.put(CounterController());
    return Scaffold(
      // Obx tracks every .obs read inside the closure.
      body: Center(child: Obx(() => Text('${controller.count.value}'))),
      floatingActionButton: FloatingActionButton(
        onPressed: controller.increment,
        child: const Icon(Icons.add),
      ),
    );
  }
}
```

It is popular because it is quick to start with very little code. Many senior teams avoid it for these reasons:

- **Global state by default**: controllers live in a global registry keyed by type (and optional tag). Lifetimes are managed by routing heuristics, which surprises people when a controller is disposed or kept unexpectedly.
- **Implicit magic**: context-free navigation, snackbars and dialogs hide the widget tree and make behaviour hard to follow and to test.
- **Testing**: global registries need resetting between tests; logic coupled to `Get.*` calls is hard to isolate.
- **Scope creep**: one package owning state, routing, DI, HTTP, translations and storage creates deep lock-in. Replacing any single part touches the whole app.
- **Maintenance history**: long gaps between releases and lag behind Flutter breaking changes have historically left teams blocked on upgrades. Check the current release cadence before adopting it.

> [!SENIOR]
> If I join a GetX codebase, I do not propose a rewrite. I stop new usages of the hidden parts first (context-free navigation in favour of go_router, `Get.find` in favour of constructor injection), keep controllers as ViewModels, and wrap GetX behind small interfaces so features can migrate one at a time.

### MobX

**MobX** comes from the JavaScript world. It has **observables** (state), **actions** (the only place state changes), **computed** values (derived and cached), and **reactions** (side effects: `autorun`, `reaction`, `when`). `mobx_codegen` generates the boilerplate; `flutter_mobx` provides the `Observer` widget.

```dart
part 'trip_store.g.dart';

class TripStore = _TripStore with _$TripStore;

abstract class _TripStore with Store {
  @observable
  ObservableList<Stop> stops = ObservableList<Stop>();

  @computed
  double get totalKm => stops.fold(0, (sum, stop) => sum + stop.distanceKm);

  @action
  void addStop(Stop stop) => stops.add(stop);
}

// In a widget: Observer rebuilds when totalKm (and therefore stops) changes.
Observer(builder: (_) => Text('${store.totalKm.toStringAsFixed(1)} km'));
```

Strengths: fine-grained rebuilds with no selectors, computed values cached automatically, mature concepts. Weaknesses: codegen, implicit dependencies, and a smaller Flutter community today than Riverpod or BLoC.

### Signals

The `signals` package brings the signals model (popular in web frameworks such as Solid, Preact and Angular) to Dart: `signal(value)` for state, `computed(() => ...)` for derived values, `effect(() => ...)` for side effects, and widgets that watch signals and rebuild only the parts that read them. It is lightweight, has no codegen, and gives very fine-grained updates. It is newer and less proven in large Flutter codebases, so I treat it as a good fit for local reactive state or small apps and evaluate carefully before making it the backbone of a big app.

### The official Flutter architecture guide

The Flutter team publishes an app architecture guide (with the Compass sample app) that recommends **MVVM** with layered responsibilities:

- **Views**: widgets, no logic beyond simple UI conditions.
- **ViewModels**: `ChangeNotifier` classes that hold UI state and expose **Commands** for user actions.
- **Repositories**: the source of truth for app data, combining services, caching and retry.
- **Services**: thin wrappers around APIs, platform plugins and local storage.
- Optional **use cases** in a domain layer when logic is shared across ViewModels.

Errors travel as a `Result<T>` type (`Ok` or `Error`) instead of exceptions, and dependencies are injected (the sample uses Provider for DI). A **Command** wraps an async action and exposes `running`, `error` and `completed` so the view can show progress and prevent double execution without the ViewModel defining flags for every action.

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

final class Error<T> extends Result<T> {
  const Error(this.error);
  final Exception error;
}

/// The screen can be popped while an action is still running, and
/// notifyListeners after dispose fails an assert in debug builds.
mixin DisposeSafe on ChangeNotifier {
  bool _disposed = false;

  @override
  void notifyListeners() {
    if (!_disposed) super.notifyListeners();
  }

  @override
  void dispose() {
    _disposed = true;
    super.dispose();
  }
}

/// A simplified command modelled on the architecture guide's sample.
class Command0<T> extends ChangeNotifier with DisposeSafe {
  Command0(this._action);

  final Future<Result<T>> Function() _action;
  bool _running = false;
  Result<T>? _result;

  bool get running => _running;
  bool get error => _result is Error<T>;
  bool get completed => _result is Ok<T>;
  Result<T>? get result => _result;

  Future<void> execute() async {
    if (_running) return; // built-in double-tap protection
    _running = true;
    _result = null;
    notifyListeners();
    try {
      _result = await _action();
    } finally {
      _running = false;
      notifyListeners();
    }
  }
}

class BookingViewModel extends ChangeNotifier with DisposeSafe {
  BookingViewModel(this._bookings) {
    load = Command0(_load)..execute();
    confirm = Command0(_confirm);
  }

  final BookingRepository _bookings;
  late final Command0<void> load;
  late final Command0<void> confirm;

  Booking? _booking;
  Booking? get booking => _booking;

  Future<Result<void>> _load() async {
    final result = await _bookings.current();
    if (result case Ok(:final value)) _booking = value;
    notifyListeners();
    return result;
  }

  Future<Result<void>> _confirm() async {
    final booking = _booking;
    if (booking == null) return Result.error(Exception('Nothing to confirm'));
    return _bookings.confirm(booking.id);
  }

  @override
  void dispose() {
    load.dispose();
    confirm.dispose();
    super.dispose();
  }
}
```

In the view, a `ListenableBuilder(listenable: viewModel.confirm, ...)` shows a spinner while `running`, and the button calls `viewModel.confirm.execute`.

> [!NOTE]
> The guide is deliberately package-light. Its point is the layering, not ChangeNotifier. The same layers work with Riverpod notifiers or Cubits as the ViewModel.

## Code examples

### The same feature in four styles

A counter is too trivial, so here is "load a profile and allow refresh" expressed in each style, to show the shape of the code rather than the details.

```dart
// 1. ChangeNotifier ViewModel (official guide / Provider)
class ProfileViewModel extends ChangeNotifier with DisposeSafe {
  ProfileViewModel(this._repo);
  final ProfileRepository _repo;
  Profile? profile;
  bool loading = false;

  Future<void> refresh() async {
    loading = true;
    notifyListeners();
    try {
      profile = await _repo.fetch(); // a failure goes to the caller
    } finally {
      loading = false; // never leave the spinner running
      notifyListeners();
    }
  }
}

// 2. Riverpod AsyncNotifier: loading and error come from AsyncValue.
@riverpod
class ProfileController extends _$ProfileController {
  @override
  Future<Profile> build() => ref.watch(profileRepositoryProvider).fetch();

  Future<void> refresh() async {
    ref.invalidateSelf(); // rebuild; AsyncValue keeps the previous profile while loading
    await future;
  }
}

// 3. Cubit with sealed states.
class ProfileCubit extends Cubit<ProfileState> {
  ProfileCubit(this._repo) : super(const ProfileLoading());
  final ProfileRepository _repo;

  Future<void> refresh() async {
    try {
      final profile = await _repo.fetch();
      if (isClosed) return; // emit after close throws a StateError
      emit(ProfileLoaded(profile));
    } on Exception catch (e) {
      if (!isClosed) emit(ProfileFailed('$e'));
    }
  }
}

// 4. MobX store.
abstract class _ProfileStore with Store {
  _ProfileStore(this._repo);
  final ProfileRepository _repo;

  @observable
  ObservableFuture<Profile>? profile;

  @action
  void refresh() => profile = ObservableFuture(_repo.fetch());
}
```

### Comparison table

| Criterion | setState | Provider | Riverpod | BLoC | GetX | MobX |
| --- | --- | --- | --- | --- | --- | --- |
| Boilerplate | Minimal | Low | Low with codegen | High (events, states) | Very low | Medium with codegen |
| Testability | Widget tests only | Good if logic is in ViewModels | Excellent (container, overrides) | Excellent (bloc_test) | Weak (global registry) | Good |
| Scalability | Local only | Medium | High | High | Low to medium | Medium |
| Learning curve | Trivial | Low | Medium | Medium to high (streams) | Low at first | Medium |
| Async support | Manual | `FutureProvider`, `StreamProvider` | First-class (`AsyncValue`, retry) | Handlers with transformers | Manual, `StateMixin` | `ObservableFuture` |
| Built-in DI | None | Yes (tree-scoped) | Yes (graph, overrides) | `RepositoryProvider` only | Yes (global) | None |
| Rebuild control | Coarse | `select`, `Selector` | `select`, derived providers | `buildWhen`, `BlocSelector` | Automatic (`Obx`) | Automatic (`Observer`) |
| Concurrency control | None | None | Mutations (experimental), manual | Transformers | None | Manual |
| Tooling | DevTools | DevTools | `riverpod_lint`, observer | `BlocObserver`, extensions | Limited | Spy, devtools |
| Ecosystem health 2026 | Framework | Stable, few releases | Active | Active | Inconsistent history | Stable, smaller |

### A decision framework

```mermaid
flowchart TD
  A["New app or feature"] --> B{"Is the state local to one widget"}
  B -->|"Yes"| C["setState or ValueNotifier"]
  B -->|"No"| D{"Team size and turnover"}
  D -->|"Large team, strict review, audit needs"| E["BLoC with Cubits for simple screens"]
  D -->|"Small or senior team"| F{"Lots of cached server data and derived state"}
  F -->|"Yes"| G["Riverpod"]
  F -->|"No"| H["Official MVVM with ChangeNotifier or Riverpod"]
  E --> I["Add repositories, Result types, DI conventions"]
  G --> I
  H --> I
```

Practical rules of thumb:

- **Solo or small team, simple app, short timeline**: official MVVM with ChangeNotifier and Provider for DI, or Riverpod. Avoid ceremony.
- **Large team (10+ Flutter engineers), regulated domain, many contributors**: BLoC. The structure is the feature. Pair with a DI container and templates.
- **Data-heavy app with lots of server state, filters and derived views**: Riverpod. Caching, families and auto-dispose save a lot of code.
- **Add-to-App module embedded in native apps**: keep state framework-agnostic in repositories with plain streams, because the host may start and stop engines; Riverpod's container or bloc instances should be created per engine.
- **Existing codebase**: the best choice is usually the one already there, improved, unless it is actively blocking delivery.

> [!TRAP]
> "Riverpod (or BLoC) is the best state management." There is no best. Interviewers want criteria and context: team size, existing code, testing culture, app type, hiring. Saying "it depends" is only acceptable if you then say on what, and pick one.

> [!TRAP]
> Treating state management as architecture. The package is the presentation layer's state holder. Architecture also needs repositories, data sources, error handling and DI boundaries. A team can have perfect Riverpod and still have widgets calling `Dio` directly.

### Migrating incrementally in a large app

Rewriting state management across a big app in one go is high-risk and rarely approved. A strangler approach works:

1. **Freeze the old pattern** for new code with a lint rule or a review checklist. New features use the target solution.
2. **Extract repositories first**. Move data access out of controllers into repositories exposing `Future`s and `Stream`s. Both old and new state holders can depend on them, which is what makes coexistence safe.
3. **Bridge DI**. If moving from Provider or GetX to Riverpod, expose existing singletons through providers (`Provider((ref) => legacyLocator<AuthService>())`) so new code does not reach into the old container directly. If moving to BLoC, provide repositories with `RepositoryProvider` at the root.
4. **Migrate screen by screen**, starting with leaf screens with good test coverage. Each PR migrates one ViewModel and its tests.
5. **Share state across the boundary through streams** from repositories, not by making a new bloc read an old controller.
6. **Remove the old dependency** once usages reach zero, enforced by a CI check.

```dart
// Bridging: Riverpod providers that wrap legacy services from get_it.
@Riverpod(keepAlive: true)
AuthService authService(Ref ref) => GetIt.I<AuthService>();

// A new Riverpod feature observes the same stream the legacy controller uses.
@riverpod
Stream<User?> currentUser(Ref ref) => ref.watch(authServiceProvider).userChanges;
```

> [!WARNING]
> Two sources of truth during migration is the main risk. If the legacy controller caches the user and the new provider also caches it, they drift. Make the repository the single owner and have both layers observe it.

### Mixing solutions

Mixing is fine when roles are clear. Common healthy combinations:

- Riverpod for DI and server state, BLoC for one or two complex flows (checkout, booking) where events and transformers pay off.
- BLoC everywhere, plus `ValueNotifier` and `setState` for purely local UI state.
- Official MVVM ViewModels, with Riverpod used only as the DI container.

Unhealthy mixing: three solutions for the same kind of state with no rule, or a bloc that reads a GetX controller that reads a Provider model.

## Pitfalls and interview traps

> [!TRAP]
> "GetX is bad." A senior answer is specific: global registries, implicit navigation, test isolation and lock-in, plus a maintenance history to check. It also acknowledges why it is popular (speed, low boilerplate) and how you would work in an existing GetX app without a rewrite.

> [!TRAP]
> Automatic dependency tracking (MobX, `Obx`, signals) only tracks reads that happen synchronously inside the tracked builder. Reading an observable in a callback, after an `await`, or in a helper called lazily later does not register, and the widget silently stops updating.

- Choosing a solution based on a tutorial's counter example. Evaluate on a realistic feature with loading, errors, pagination and tests.
- Migrating without repositories first, so old and new state holders both talk to the network.
- Ignoring team skills: a team fluent in BLoC is faster in BLoC than in a "better" tool.

## Interview questions

### Q1. Which state management do you use and why?

Lead with criteria, then a choice. For example: "On my last large app we used BLoC for feature flows and Riverpod for DI and cached server state. We picked BLoC because a big team needed one consistent pattern, an auditable event log and strong testing with bloc_test. Riverpod handled caching and dependency wiring with less code. For local UI state we used setState and ValueNotifier. For a smaller app I would start with the official MVVM approach or Riverpod alone." Then mention what you would watch for: boilerplate, rebuild granularity and test coverage.

### Q2. Why do many senior teams avoid GetX?

Because it optimises for speed of writing over clarity at scale. Controllers live in a global registry with routing-driven lifetimes, navigation and dialogs happen without context, and one package spans state, routing, DI and more, which creates lock-in. That makes behaviour implicit, tests harder to isolate, and upgrades risky, especially given its historically uneven maintenance. It can work for small apps, but I would not choose it for a product with a large team or a long life.

### Q3. How does MobX track dependencies and what are the risks?

When an `Observer` builds, MobX opens a tracking context. Every `@observable` read during the build registers as a dependency. When an action changes one of them, MobX schedules the observer to rebuild and recomputes `@computed` values lazily. Risks: dependencies are implicit, so moving a read into a callback or after an await silently breaks reactivity; codegen adds build steps; and debugging "why did this rebuild" needs tooling.

### Q4. What does the Flutter team's architecture guide recommend?

MVVM with layers: views, ViewModels (ChangeNotifier) exposing commands, repositories as the source of truth, and services for APIs and platform code, with an optional domain layer of use cases. Errors are returned as `Result` values instead of thrown, dependencies are injected, and data flows one way. It is intentionally simple and package-light; the layering transfers to any state solution.

### Q5. What is the Command pattern in that guide and what problem does it solve?

A Command wraps one async action of a ViewModel and exposes `running`, `error`, `completed` and the result as a listenable. The view binds a button to `execute` and shows progress or errors from the command itself. It removes per-action boolean flags from ViewModels, prevents double execution because `execute` returns early while running, and gives a uniform way to show action state. It is the MVVM equivalent of a bloc's `droppable` transformer plus a status state.

### Q6. How would you pick state management for a new app with a team of 20?

I would choose based on consistency and onboarding. With 20 engineers, I want one pattern that new people learn quickly, strong code review heuristics, and excellent testing. BLoC fits well; Riverpod also fits if we invest in conventions and `riverpod_lint`. I would prototype one realistic feature (pagination, errors, offline cache, tests) in the top two candidates, measure code size and test effort, then write an architecture decision record with the reasoning so the decision survives turnover.

### Q7. How do you migrate a large app from Provider (or GetX) to Riverpod or BLoC without stopping feature work?

Strangler pattern: new code uses the new solution; extract repositories first so both old and new layers share one source of truth; bridge DI so new providers can reach legacy services; migrate leaf screens with good tests one PR at a time; share cross-cutting state through repository streams; enforce "no new legacy usages" with lints; delete the old dependency when usage reaches zero. Track progress with a simple count in CI so the migration stays visible and finishes.

### Q8. Is it bad to mix state management solutions?

Not if roles are explicit. Using `setState` for local UI state alongside any app-level solution is normal. Using Riverpod for DI and caching alongside BLoC for complex flows is a reasonable design. It becomes bad when two solutions manage the same kind of state with no rule, or when state holders from different libraries depend on each other directly. Document which tool is for what in the architecture guide.

### Q9. How do signals differ from Riverpod or BLoC?

Signals are fine-grained reactive primitives with automatic dependency tracking: a widget rebuilds only for the signals it read, and computed signals update lazily. The package does include async helpers (`futureSignal`, `AsyncState`), but it has no real DI graph and no enforced structure. Riverpod is a dependency graph with caching, DI and async state, and BLoC is a structured event-driven pattern. Signals are great for local or small-app reactivity and very efficient; for a large app I would still want the structure and testing story of Riverpod or BLoC around them.

### Q10. What questions do you ask before choosing a solution for an Add-to-App module?

How many Flutter engines and screens the host will create, whether engines are cached or recreated, which state must be shared with native code and in which direction, how the module is tested independently, and whether the host app controls login and tokens. Then I keep state in repositories that can be re-initialised per engine, create one Riverpod container or set of blocs per engine entry point, and expose native-shared state through a typed channel (Pigeon) as streams rather than letting the host poke at Flutter state holders.

> [!SENIOR]
> The highest-leverage decision is not the package but the boundaries: repositories as the single source of truth, immutable state, injected dependencies and a testing standard. With those in place, switching the presentation-layer state holder later is a contained, incremental job.

## Recap

- Families: explicit subscription (Provider, Riverpod, BLoC) vs automatic tracking (MobX, GetX, signals).
- GetX is fast to write but global, implicit and lock-in heavy; know why and how to work around it.
- MobX: observables, actions, computed, reactions, codegen, implicit dependencies.
- Official guide: MVVM, ChangeNotifier ViewModels, Commands, repositories, services, Result types.
- Compare on boilerplate, testability, scalability, learning curve, async, DI, rebuild control and ecosystem health.
- Choose by team size, app type and existing code; write the decision down.
- Migrate with the strangler pattern: repositories first, DI bridge, screen by screen, lint against regressions.
- Mixing is fine with clear roles; never two owners for the same state.
