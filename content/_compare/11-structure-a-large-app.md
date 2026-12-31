---
title: Structure a large app
question: Several teams work in one app. How do you split it and wire the parts together?
summary: "Split by feature, let features meet only at small interfaces, and choose the implementations in one place. What the split buys differs a lot by platform."
from:
  ios:
    - architecture-patterns/dependency-injection-and-modularization: "Why modularise an iOS app, and what are the costs?"
    - architecture-patterns/dependency-injection-and-modularization: "How do interface and implementation modules reduce build times and coupling?"
  android:
    - build-and-modularization/modularization-strategies: "What is the api/impl split and when do you need it?"
    - build-and-modularization/modularization-strategies: "How does dependency injection work across modules?"
  flutter:
    - architecture-patterns/dependency-injection-and-modularization: "How would you structure a 50-engineer Flutter codebase?"
    - architecture-patterns/dependency-injection-and-modularization: "Does modularisation speed up Flutter builds?"
  react-native:
    - architecture-patterns/dependency-injection-and-modularisation: "What is a composition root, and where is it in a React Native app?"
    - architecture-patterns/dependency-injection-and-modularisation: "What does modularisation buy you in React Native compared with native apps?"
checked: 2026-12-24
---

I split by feature, and each feature has one owning team. A feature never imports another feature's implementation, only a small module of interfaces. One place, the composition root in the app itself, knows every concrete class and connects them. I do this when several teams get in each other's way, because each boundary costs work too.

## Side by side

| | iOS | Android | Flutter | React Native |
| --- | --- | --- | --- | --- |
| Unit of the split | A Swift package target | A Gradle module | A Dart package in a pub workspace | A TypeScript package in a monorepo |
| What other features see | A small interface target | An `api` module, never the `impl` module | A small contract package | The package's `exports`, or a contract package |
| Where it is wired | The app target, by hand in initializers | Hilt, with bindings collected in `:app` | `main`, or Riverpod overrides, or get_it registrations | Factory functions in the app package, shared through context |
| Build time gain | Only changed modules and their dependents recompile | Only changed modules and their dependents recompile | Faster analysis and tests, same release compile | Faster type checks and tests, still one bundle |
| When you get it wrong | One hub module changes, and everything rebuilds | A careless `api` dependency recompiles every consumer | An undeclared import between features still compiles | A deep import passes Metro with only a warning |

## iOS

Each feature is a package with two targets. The interface target holds protocols and small models. The implementation target holds screens and view models. Other features depend on the interface only, so when I change the implementation they don't recompile.

```swift
// OrdersInterface: the contract
public protocol OrdersRepository: Sendable {
    func recent() async throws -> [Order]
}
// Orders: the feature, knows only the contract
@MainActor @Observable
public final class OrdersModel {
    public private(set) var orders: [Order] = []
    private let repository: any OrdersRepository
    public init(repository: any OrdersRepository) { self.repository = repository }
    public func load() async throws { orders = try await repository.recent() }
}
// App target: the composition root
@MainActor func makeOrdersModel() -> OrdersModel {
    OrdersModel(repository: LiveOrdersRepository(client: httpClient))
}
```

I wire by hand, because a missing dependency is then a compile error. Tests pass a fake to the same initializer. The trap is a shared "Common" module. Every feature imports it and every team edits its public API, so most of the app rebuilds each time. I split shared code by purpose and keep it stable.

## Android

Features depend on `api` or domain modules. I use `implementation` for Gradle dependencies by default, and `api` only when a type appears in my public signatures. Hilt connects the parts: each module declares its own bindings, and Hilt collects them when it compiles `:app`.

```kotlin
// :core:domain, the contract
interface OrdersRepository {
    fun recent(): Flow<List<Order>>
}
// :feature:orders, knows only the contract
@HiltViewModel
class OrdersViewModel @Inject constructor(repository: OrdersRepository) : ViewModel() {
    val orders = repository.recent()
        .stateIn(viewModelScope, SharingStarted.WhileSubscribed(5_000), emptyList())
}
// :core:data, bound once and collected by :app
@Module @InstallIn(SingletonComponent::class)
internal interface OrdersBindings {
    @Binds fun repository(impl: DefaultOrdersRepository): OrdersRepository
}
```

So `:app` must have every one of these modules among its dependencies. The trap is to say that more modules always means faster builds. Each module adds configuration time, and a change to a public signature in a module that everyone uses still recompiles all of its consumers. I want a wide, shallow graph, with the code that changes often at the edges.

## Flutter

I use one repository with a pub workspace: an app package, one package per feature, and small contract packages. The workspace resolves once, so every package gets the same version of every dependency.

```dart
// packages/orders_contract
abstract interface class OrdersRepository {
  Future<List<Order>> recent();
}
// packages/orders: the feature, knows only the contract
class OrdersViewModel extends ChangeNotifier {
  OrdersViewModel(this._repository);
  final OrdersRepository _repository;
  List<Order> orders = const [];
  Future<void> load() async {
    orders = await _repository.recent();
    notifyListeners();
  }
}
// apps/shop: the composition root
final ordersViewModel = OrdersViewModel(HttpOrdersRepository(http.Client()));
```

When there are too many objects to create by hand, Riverpod or get_it does the last step. The feature still takes its dependencies in the constructor. The trap is calling `GetIt.instance` inside a widget or a view model. That is a service locator: the dependency is hidden, and it fails at runtime when nobody registered it. The other wrong answer is promising faster release builds. The app still compiles as one Dart program.

## React Native

I use a monorepo with one package per feature. Its `exports` field lists what others may import. The app package is the composition root: factory functions build the services once, and the app hands them to the screens.

```tsx
// packages/orders-contract
export interface OrdersRepository {
  recent(): Promise<Order[]>;
}
// packages/orders: the feature, knows only the contract
export function OrdersScreen({ repository }: { repository: OrdersRepository }) {
  const { data } = useQuery({
    queryKey: ['orders'],
    queryFn: () => repository.recent(),
  });
  return <OrdersList orders={data} />;
}
// apps/shop: the composition root
const orders = createHttpOrdersRepository(http);
export const OrdersRoute = () => <OrdersScreen repository={orders} />;
```

With many services I put them in a context, with a stable value, and only screens read it. Hooks get what they need as parameters. The trap is to split the code to make the app smaller or faster. Metro still builds one bundle by default. The gain is ownership, reuse between apps, and CI that checks only the packages a change affects.

## Changing platform

- **From Android to iOS:** Swift has no Hilt from Apple. Most of the wiring is plain initializers in the app target, and that is a normal choice, not a missing tool.
- **From iOS or Android to Flutter:** packages don't shorten the release build. Also, in a pub workspace an import of a package you didn't declare still resolves, so turn the `depend_on_referenced_packages` lint into a CI failure.
- **From native to React Native:** the compiler doesn't guard your boundaries by default. Type checks, ESLint rules and a dependency check in CI do that work, and only if they are required to merge.
- **From Flutter or React Native to native:** the module graph now decides how long you wait after each change, so its shape is a daily cost.

## What a lead adds

Draw the boundaries where the teams are, and add a module only when it has an owner, a boundary to protect or a build problem to solve. Then measure two things: the incremental build or CI time for a typical change, and how often one change needs a review from more than one team. If the second number stays high, a boundary is in the wrong place, and more modules won't fix it.
