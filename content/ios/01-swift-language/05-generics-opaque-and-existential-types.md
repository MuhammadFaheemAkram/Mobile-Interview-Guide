---
title: Generics, Opaque and Existential Types
summary: What generics, some and any compile to, how the existential container is laid out, when type erasure is still needed and what each choice costs.
level: advanced
tags: [swift, generics, opaque-types, existentials, some, any, type-erasure, performance]
checked: 2026-12-23
---

## Overview

Comparing two items of a mixed feed should take one line, but the compiler refuses it in three different ways. The feed is an array of `any FeedItem`, every item is `Equatable`, and the app wants to reload a cell only when its item has changed:

```swift
protocol FeedItem: Equatable { var id: String { get } }

func hasChanged(_ old: any FeedItem, _ new: any FeedItem) -> Bool {
    old != new   // ❌ '!=' cannot be applied to two 'any FeedItem' operands
}
```

Change `any` to `some`, and `!=` still fails, because the two parameters may now be two different types. Write `<Item: FeedItem>(_ old: Item, _ new: Item)`, and the function compiles, but calling it with two elements of the array does not. Each error tells you what the compiler knows about the type. The example that compares two `any Equatable` values shows a version that works.

These are the three ways to write code against "something that conforms to a protocol":

1. **Generics**: `func render<V: View>(_ v: V)`. The caller picks the concrete type, the compiler knows it at each call site.
2. **Opaque types**: `func makeView() -> some View`. The callee picks one concrete type and hides its name, but the compiler still knows exactly what it is.
3. **Existentials**: `let views: [any View]`. A box that can hold a value of any conforming type, decided at run time.

They look similar in source and are very different in the binary. Generics can be specialised into direct calls. Opaque types keep type identity and let SwiftUI diff your view tree structurally. Existentials give you heterogeneous storage at the cost of a container, dynamic dispatch and sometimes a heap allocation.

Expect questions on the existential layout, what implicit opening does, why `AnyView` hurts, and how to design a public API that does not leak implementation types.

## How it works under the hood

### Generics: metadata and witness tables as hidden parameters

An unspecialised generic function is compiled once. For every generic parameter the caller passes two hidden arguments:

- a pointer to the **type metadata** of `T`, which contains the **value witness table** (size, alignment, stride, how to copy, move and destroy a `T`);
- a pointer to the **protocol witness table** for each constraint (`T: Shape` means one table that maps `area()` to `Circle.area()`).

Inside the function, a call such as `shape.area()` loads the function pointer from the witness table and calls it. Values of type `T` are stored in stack buffers sized from the metadata at run time. Nothing is boxed and nothing is heap allocated just because the code is generic.

When the optimiser can see both the generic body and the concrete type, it **specialises**: it clones the function for `Circle`, replaces witness calls with direct calls, and can then inline them. This happens inside a module (and across files with whole-module optimisation) and, reliably, across modules only for `@inlinable` code. The topic on method dispatch goes deeper into this.

```mermaid
flowchart TD
  A["Generic function render T: Shape"] --> B{"Optimiser sees concrete type at call site?"}
  B -- "Yes" --> C["Specialised copy render for Circle"]
  C --> D["Direct calls, inlining, no metadata passing"]
  B -- "No, other module or dynamic" --> E["Unspecialised entry point"]
  E --> F["Hidden params: metadata for T plus witness table for Shape"]
  F --> G["Indirect calls through the witness table"]
```

### Associated types and primary associated types

A protocol cannot have generic parameters in the `Protocol<T>` sense. It has **associated types**, which are chosen by the conforming type:

```swift
protocol Repository {
    associatedtype Model: Identifiable
    func fetch(id: Model.ID) async throws -> Model?
}
```

Before Swift 5.7, a protocol with associated types or `Self` requirements could only be used as a generic constraint ("Protocol can only be used as a generic constraint because it has Self or associated type requirements"). Swift 5.7 lifted that (SE-0309) and added **primary associated types** (SE-0346): you list the associated types that clients usually care about in angle brackets.

```swift
protocol Repository<Model> {
    associatedtype Model: Identifiable
    func fetch(id: Model.ID) async throws -> Model?
}
```

Now you can write constrained forms: `some Repository<User>` and `any Repository<User>`. The standard library adopted this for `Sequence<Element>`, `Collection<Element>`, `Publisher<Output, Failure>` in Combine and many others. Using a constrained existential such as `any Collection<Int>` dynamically (casts, metadata) needs the Swift 5.7 runtime, which is iOS 16; the compiler tells you when you hit that.

### `some`: opaque types, or "reverse generics"

With a generic parameter, the **caller** chooses the type. With an opaque result type, the **callee** chooses it and the caller only sees "some type that conforms to `View`". That is why the proposal called them reverse generics.

Under the hood, the function's real return type is recorded in the binary as an **opaque type descriptor**. Inside the module (and for `@inlinable` code) the compiler sees through it and specialises. Outside, a client asks the runtime for the underlying type's metadata and witness table, so the library can change the concrete type later without breaking clients. Two rules follow:

- Every `return` must produce the **same** concrete type. `if` returning `Text` and `else` returning `Image` does not compile unless a result builder such as `@ViewBuilder` folds both into `_ConditionalContent<Text, Image>`.
- **Type identity is preserved**: two calls to the same function return the same type, so `makeToken() == makeToken()` compiles when the result is `some Equatable`.

Since Swift 5.7 (SE-0341), `some` in **parameter position** is sugar for an anonymous generic parameter: `func draw(_ s: some Shape)` is exactly `func draw<S: Shape>(_ s: S)`.

### `any`: the existential container

An existential is a fixed-size box. For a protocol that is not class-constrained, the layout on a 64-bit device is:

| Word | Contents |
| --- | --- |
| 0, 1, 2 | **Value buffer**: three words of inline storage. If the value fits (24 bytes or less, and suitably aligned), it lives here. Otherwise the buffer holds a pointer to a heap box. |
| 3 | Pointer to the **type metadata** of the stored value (gives the value witness table: how to copy and destroy it). |
| 4 | Pointer to the **protocol witness table** for the protocol. |

That is the "5-word" container, 40 bytes. Each additional protocol in a composition adds one witness table pointer: `any P & Q` is 48 bytes.

| Type | Size on 64-bit | Why |
| --- | --- | --- |
| `any P` | 40 bytes | 3-word buffer, metadata, 1 witness table |
| `any P & Q` | 48 bytes | one more witness table |
| `Any` | 32 bytes | buffer and metadata, no witness table |
| `any P` where `P: AnyObject` | 16 bytes | one reference, one witness table, no buffer needed |
| `AnyObject` | 8 bytes | just the reference |

```mermaid
flowchart LR
  subgraph EX["any Shape: 40 bytes"]
    B0["word 0"]
    B1["word 1"]
    B2["word 2"]
    M["metadata pointer"]
    W["witness table: Shape"]
  end
  B0 -. "large value" .-> H["Heap box, refcounted, holds the value"]
  M --> VWT["Value witness table: size, copy, destroy"]
  W --> IMP["Circle.area implementation"]
```

**Boxing cost.** A struct larger than three words (for example four `Double`s, or a struct with a `String` and two `Int`s) is copied into a heap box when you assign it to an `any`. Swift makes that box copy-on-write, so copying the existential retains the box rather than duplicating the value, but you still pay the allocation, reference counting and an extra indirection on every access. Small values (an `Int`, a `Double`, a class reference, a `String`, which is 16 bytes) fit inline and cost no allocation.

**Calls.** `shape.area()` on an `any Shape` projects the value out of the buffer, loads `area` from the witness table and calls it indirectly. The optimiser usually cannot specialise or inline through an existential, which is the real cost: not the indirect call itself, but losing every optimisation that would follow from knowing the type.

### Why `any P` does not conform to `P`

An existential type does not automatically conform to its own protocol. If `P` has a `static` requirement or an initialiser, `any P` has no concrete type to answer it. If `P` has a `Self` or associated type in an input position, such as `==(lhs: Self, rhs: Self)`, two `any Equatable` values may hold different types. So `[any Equatable]` cannot use `firstIndex(of:)`, and `func f<T: P>(_ x: T)` historically refused an `any P`. The exceptions are `Error` (so `any Error` works with `Result`), and `@objc` protocols without static requirements.

### Implicit opening of existentials (SE-0352)

Swift 5.7 lets you pass an `any P` where a generic `T: P` (or `some P`) parameter is expected. The compiler **opens** the existential: it takes the dynamic type out of the box, binds `T` to it for the duration of the call, and passes the value unboxed. Inside the call you have full generic power, including associated types and `Self`.

If the function returns something that mentions `T`, the result is **erased** back to its upper bound on the way out: a function returning `T` gives you `any P`, one returning `[T.Element]` where `Element` is unconstrained gives you `[Any]`. Opening applies to a parameter of type `T` itself (and its metatype or `inout`), not to `T` buried inside a structural type like `[T]`.

### Type erasure

Before constrained existentials, the only way to store "a publisher of `Int` that never fails" was a **type eraser**: a concrete generic wrapper that forwards to a hidden base. The standard library and frameworks are full of them: `AnySequence`, `AnyHashable`, `AnyPublisher`, `AnyView`, `AnyCancellable`.

Two implementation styles exist:

- **Closure box**: store the base's methods as closures. Simple, one allocation per closure context.
- **Abstract class box**: a private generic subclass of a private base class holds the value and overrides methods. One allocation, vtable dispatch, used by the standard library.

Since Swift 5.7, many erasers are no longer needed. `any Publisher<Int, Never>` and `any Collection<String>` work directly. You still need an eraser when:

- you need the erased value to **conform to the protocol** (an `any Hashable` is not `Hashable`, but `AnyHashable` is, so it can be a dictionary key);
- you want to hide a type in **public API** while keeping a concrete, stable name (`AnyPublisher` is a struct you can extend and document);
- you target an OS before iOS 16 and need constrained existentials in dynamic positions;
- the protocol's associated types are not primary and you want to pin them.

### `AnyView` and SwiftUI identity

SwiftUI diffs views by their **static type structure**. `some View` keeps the full type (for example `VStack<TupleView<(Text, Image?)>>`, where the `Image?` comes from an `if` without `else`), so SwiftUI knows which subtrees exist and preserves state and animations across updates. `AnyView` hides that: when the wrapped type changes, SwiftUI cannot match old and new and has to tear the subtree down and rebuild it, losing `@State` and transitions. It also adds a little allocation and indirection. Use `@ViewBuilder`, `Group` or an enum switch instead; keep `AnyView` for genuinely dynamic plugin-style content.

### Parameter packs (Swift 5.9)

Parameter packs (SE-0393) let a generic take a variable number of type parameters without overloads:

```swift
func all<each T: Equatable>(_ lhs: repeat each T, equal rhs: repeat each T) -> Bool {
    for (l, r) in repeat (each lhs, each rhs) {   // pack iteration, Swift 6.0
        if l != r { return false }
    }
    return true
}
```

They replaced the "up to 10 children" overloads in `ViewBuilder.buildBlock` from the iOS 17 SDK onwards, and power variadic types such as Foundation's `Predicate<each Input>`. Variadic generic **types** need the iOS 17 runtime. Most app engineers consume packs more than they write them.

## Code examples

### Generic repository with a primary associated type

```swift
import Foundation

struct User: Identifiable, Sendable {
    let id: UUID
    var name: String
}

protocol Repository<Model>: Sendable {
    associatedtype Model: Identifiable & Sendable
    func fetch(id: Model.ID) async throws -> Model?
    func save(_ model: Model) async throws
}

actor InMemoryRepository<Model: Identifiable & Sendable>: Repository
where Model.ID: Sendable {
    private var storage: [Model.ID: Model] = [:]
    func fetch(id: Model.ID) async throws -> Model? { storage[id] }
    func save(_ model: Model) async throws { storage[model.id] = model }
}

// Generic: specialised when the concrete repository is visible.
func rename<R: Repository<User>>(_ id: UUID, to name: String, in repo: R) async throws {
    guard var user = try await repo.fetch(id: id) else { return }
    user.name = name
    try await repo.save(user)
}

// Same thing, sugar form.
func renameSugar(_ id: UUID, to name: String, in repo: some Repository<User>) async throws {
    try await rename(id, to: name, in: repo)
}

// Existential: useful as a stored dependency that can be swapped at run time.
final class ProfileService: Sendable {
    private let users: any Repository<User>
    init(users: any Repository<User>) { self.users = users }

    func rename(_ id: UUID, to name: String) async throws {
        try await renameSugar(id, to: name, in: users)   // implicit opening
    }
}
```

The last call passes an `any Repository<User>` into a `some Repository<User>` parameter. The compiler opens the box, so the body runs with the concrete type bound.

### Measuring the container

```swift
protocol Shape { func area() -> Double }

struct Circle: Shape {
    var radius: Double
    func area() -> Double { .pi * radius * radius }
}

struct Quad: Shape {                      // 32 bytes: does not fit in 3 words
    var a, b, c, d: Double
    func area() -> Double { a * b }
}

protocol Named: AnyObject { var name: String { get } }

print(MemoryLayout<Circle>.size)          // 8
print(MemoryLayout<any Shape>.size)       // 40
print(MemoryLayout<Any>.size)             // 32
print(MemoryLayout<any Named>.size)       // 16

let shapes: [any Shape] = [Circle(radius: 1), Quad(a: 2, b: 3, c: 0, d: 0)]
// Circle sits in the inline buffer; Quad is copied into a heap box.
let total = shapes.reduce(0) { $0 + $1.area() }   // witness table call per element
```

### Comparing two `any Equatable` values by opening

```swift
func isEqual(_ lhs: any Equatable, _ rhs: any Equatable) -> Bool {
    func compare<T: Equatable>(_ left: T) -> Bool {
        guard let right = rhs as? T else { return false }   // different dynamic types
        return left == right
    }
    return compare(lhs)   // lhs is opened: T becomes its dynamic type
}

print(isEqual(1, 1))        // true
print(isEqual(1, "1"))      // false
print(isEqual("a", "a"))    // true
```

### A type eraser you may still want: a named public type

```swift
protocol Validator<Input> {
    associatedtype Input
    func validate(_ input: Input) -> [String]
}

// Closure-box eraser: concrete type, can carry extra conformances or API.
struct AnyValidator<Input>: Validator {
    private let _validate: (Input) -> [String]
    let name: String

    init<V: Validator>(_ base: V, name: String) where V.Input == Input {
        _validate = base.validate
        self.name = name
    }

    func validate(_ input: Input) -> [String] { _validate(input) }
}

struct NotEmpty: Validator {
    func validate(_ input: String) -> [String] { input.isEmpty ? ["Required"] : [] }
}

struct MaxLength: Validator {
    let limit: Int
    func validate(_ input: String) -> [String] {
        input.count > limit ? ["Max \(limit) characters"] : []
    }
}

// Swift 5.7+: no eraser needed for plain storage.
let rules: [any Validator<String>] = [NotEmpty(), MaxLength(limit: 20)]
let errors = rules.flatMap { $0.validate("") }   // ["Required"]

// Eraser still useful when you want a named, documented public type.
let named = [AnyValidator(NotEmpty(), name: "required")]
```

### Opaque results keep identity, `AnyView` throws it away

```swift
import SwiftUI

struct Badge: View {
    let count: Int

    // ✅ some View + @ViewBuilder: the type is an Optional of the styled Text,
    // so SwiftUI knows from the type that this child can appear and disappear
    @ViewBuilder var body: some View {
        if count > 0 {
            Text("\(count)").padding(4).background(.red, in: Capsule())
        }
    }
}

struct BadBadge: View {
    let count: Int

    // ❌ the branch structure is hidden: SwiftUI only sees AnyView and must compare
    // the wrapped types at run time, replacing the subtree when they differ
    var body: some View {
        count > 0 ? AnyView(Text("\(count)")) : AnyView(EmptyView())
    }
}
```

## Pitfalls and interview traps

> [!TRAP]
> "Existentials always allocate on the heap." They do not. The container has a three-word inline buffer. An `Int`, a `Double`, a `String` or a class reference fits inline with no allocation. Only values larger than 24 bytes (or over-aligned) are boxed, and the box is shared copy-on-write.

> [!TRAP]
> "`some` is a faster `any`." They are different features. `some` hides one fixed concrete type chosen by the callee; it cannot hold a mix of types. `any` holds any conforming type at run time. Performance follows from that difference: the compiler can specialise through `some`, not through `any`.

> [!TRAP]
> "Generics are boxed like existentials." Unspecialised generics pass type metadata and witness tables as hidden parameters and store values in stack buffers sized at run time. There is no existential container and no boxing.

> [!WARNING]
> `[any Equatable]` compiles but you cannot compare its elements with `==`, use `contains(_:)` or put it in a `Set`. Each element may be a different type. Use `AnyHashable`, a concrete enum, or open the existential.

> [!TRAP]
> A function returning `some View` must return the same type on every path. The error "function declares an opaque return type, but the return statements in its body do not have matching underlying types" is fixed with `@ViewBuilder`, not with `AnyView`.

> [!WARNING]
> Implicit opening erases the result. If you open an `any Collection` into a generic function that returns `[T.Element]`, you get `[Any]` back, not a typed array. Design opened helpers to return concrete or protocol-typed results.

> [!TRAP]
> In Swift 6 language mode the `any` keyword is still not mandatory for simple protocols (the compiler does flag a bare name when the protocol has `Self` or associated type requirements). Requiring it everywhere is the upcoming feature `ExistentialAny`, which you enable per target. Saying "Swift 6 makes `any` required" is a common wrong answer.

## Interview questions

### Q1. What is the difference between a generic constraint and a protocol used as a type?

With a generic constraint, `func area<S: Shape>(_ s: S)`, the function works with one specific type per call, chosen by the caller and known to the compiler at that call site. Values keep their real type, there is no box, and the optimiser can specialise and inline. With a protocol used as a type, `func area(_ s: any Shape)`, the parameter is an existential container that can hold any conforming value, and the concrete type is only known at run time.

The practical consequences:

- Generics preserve relationships between types: `func max<T: Comparable>(_ a: T, _ b: T) -> T` guarantees both arguments and the result are the same type. `any Comparable` cannot express that.
- Existentials allow heterogeneous storage: `[any Shape]` holds circles and squares together. `[S]` with a generic `S` holds only one kind.
- Performance: generics can be specialised; existentials cost a container, possible boxing and dynamic dispatch, and block most optimisations.

Default to generics (or `some`) for parameters, and use `any` where you need storage of mixed types or a dependency chosen at run time.

### Q2. Why do protocols use associated types instead of generic parameters?

A generic parameter is chosen by whoever uses the type: `Array<Int>`. An associated type is chosen by whoever conforms: `[Int]` decides its `Element` is `Int`. For protocols, the second model is what you want. A type conforms to `Sequence` once, and its element type is a fact about the type, not something each user picks. If protocols had generic parameters, a type could conform to `Sequence<Int>` and `Sequence<String>` at the same time, which makes inference and dispatch ambiguous.

Associated types also let protocols describe families of types: `Collection` has `Element`, `Index`, `Indices`, `SubSequence`, with constraints between them. Primary associated types (Swift 5.7) give you the convenience of angle-bracket syntax, `some Collection<Int>`, without changing the model: you are constraining an associated type, not passing a generic argument.

### Q3. What are primary associated types and what do they enable?

They are the associated types a protocol lists in angle brackets in its declaration, `protocol Repository<Model>`. They mark the types clients usually want to constrain. They enable:

- `some Repository<User>` in parameters and results, instead of `<R: Repository> where R.Model == User`;
- constrained existentials, `any Repository<User>`, which you can store in a property or array and still call methods whose signatures mention `Model`, because `Model` is known to be `User`;
- removal of many hand-written type erasers. `any Publisher<Int, Never>` replaces most uses of `AnyPublisher<Int, Never>` internally.

Choose primary associated types carefully in a public protocol: adding the list to an existing protocol is source-compatible, but once it exists, extending, removing or reordering it breaks clients. Pick the one or two types that every client constrains, like `Element` for collections.

### Q4. Explain `some` versus `any`.

`some P` is an **opaque type**: one specific concrete type that conforms to `P`, chosen by the callee for results (or the caller for parameters), hidden by name but fully known to the compiler. Every return path must return the same type, and type identity is preserved between calls. The compiler can specialise through it.

`any P` is an **existential type**: a container that can hold a value of any conforming type, decided at run time. Different values can have different types, so it supports heterogeneous arrays and swappable dependencies. It costs a fixed-size container (40 bytes for one protocol), possible heap boxing for large values, indirect calls through the witness table and the loss of specialisation.

A one-line rule: `some` means "a type I won't name", `any` means "a value of any type". Use `some` for parameters and results by default, `any` for storage that genuinely varies.

### Q5. What does "reverse generics" mean, and what is `some` in parameter position?

With normal generics the caller chooses the concrete type: `makeArray<T>() -> [T]`, the caller says `T` is `Int`. With an opaque result type the callee chooses: `func makeShape() -> some Shape` decides internally it returns `Circle`, and the caller just gets "some shape". Control over the type is reversed, hence the name.

`some` in parameter position (Swift 5.7, SE-0341) is not reverse at all: it is sugar for an anonymous generic parameter. `func draw(_ s: some Shape)` compiles to exactly `func draw<S: Shape>(_ s: S)`. Each `some` introduces a separate generic parameter, so `func pair(_ a: some Shape, _ b: some Shape)` allows two different types. If you need both to be the same type, write the named generic form.

### Q6. Describe the memory layout of an existential. What does this print?

```swift
protocol P {}
protocol Q {}
protocol R: AnyObject {}
print(MemoryLayout<any P>.size, MemoryLayout<any P & Q>.size,
      MemoryLayout<Any>.size, MemoryLayout<any R>.size)
```

Output on a 64-bit device: `40 48 32 16`.

An opaque (non-class) existential is a three-word value buffer, one word for the type metadata pointer and one word per protocol witness table. `any P` is 3 + 1 + 1 = 5 words. `any P & Q` adds a second witness table, 6 words. `Any` has no protocol, so no witness table: 4 words. A class-constrained existential does not need an inline buffer because the value is always a single reference, so `any R` is the reference plus one witness table, 2 words.

If the value does not fit in 24 bytes, the buffer stores a pointer to a heap-allocated, reference-counted box instead. That is the boxing cost interviewers want you to mention.

### Q7. Why can't you compare two `any Equatable` values with `==`?

`Equatable` requires `static func == (lhs: Self, rhs: Self) -> Bool`. Both sides must be the **same** type. Two `any Equatable` values might hold an `Int` and a `String`; there is no `==` that accepts that pair, so the compiler cannot call the requirement on the existential. This is the classic "protocol with `Self` requirements" problem.

Solutions, from best to most manual:

1. Do not use an existential: make the code generic over `T: Equatable`.
2. Use a concrete wrapper that implements the cross-type check: `AnyHashable` treats values of unrelated types as unequal and calls the right `==` when they match (standard numeric types with the same value do compare equal, so `AnyHashable(1) == AnyHashable(1.0)`).
3. Open the existential: pass one value into a generic helper `<T: Equatable>`, cast the other with `as? T`, and compare.

The same reasoning explains why `any Equatable` does not conform to `Equatable` and why a `[any Hashable]` cannot be turned into a `Set`.

### Q8. What is implicit existential opening (SE-0352) and what are its limits?

Since Swift 5.7, when you pass an `any P` to a parameter declared as a generic `T: P` or `some P`, the compiler unwraps the existential, binds `T` to the value's dynamic type for that call and passes the unboxed value. Inside the function you have full generic capabilities: associated types, `Self` requirements, static members.

Limits:

- It applies to a parameter of type `T` itself (or `T.Type`, or `inout T`), not to `T` nested inside another type such as `[T]` or `(T) -> Void`.
- If the return type mentions `T`, the result is erased back to the upper bound on the way out. Returning `T` gives `any P`; returning `T.Element` gives `Any` if `Element` is unconstrained.
- It does not happen when the existential could legitimately be passed as-is, for example to a parameter of type `any P`.

In practice it removes most of the boilerplate "opener" functions people used to write, and it is why calling `some`-taking APIs with stored `any` dependencies just works.

### Q9. How do you implement type erasure, and why is it needed less since Swift 5.7?

A type eraser is a concrete generic wrapper that conforms to the protocol and forwards to a hidden base. The simplest form stores closures:

```swift
struct AnyLoader<Output>: Loader {
    private let _load: () async throws -> Output
    init<L: Loader>(_ base: L) where L.Output == Output { _load = base.load }
    func load() async throws -> Output { try await _load() }
}
```

The standard library prefers a private abstract base class with a generic subclass holding the value, which gives one allocation and vtable dispatch.

Before Swift 5.7 you needed erasers to store any value of a protocol with associated types. Constrained existentials (`any Loader<Data>`) now do that directly. You still write erasers when the erased value must itself **conform** to the protocol (an `any Hashable` is not `Hashable`, `AnyHashable` is), when you want a stable, named type in a public API, when you need extra members on the wrapper, or when supporting OS versions before iOS 16 where constrained existentials are limited at run time.

### Q10. Why do you call `eraseToAnyPublisher()` in Combine, and is it still necessary?

Combine operators return deeply nested concrete types: `Publishers.Decode<Publishers.MapKeyPath<URLSession.DataTaskPublisher, Data>, User, JSONDecoder>`. Exposing that in a public API leaks implementation details, makes every refactor a breaking change and gives unreadable signatures. `eraseToAnyPublisher()` wraps the chain in `AnyPublisher<User, Error>`, a concrete struct that hides the chain.

Since the iOS 16 SDK, `Publisher` has primary associated types `Output` and `Failure`, so you can return `some Publisher<User, Error>` from a function and the chain stays fully typed and optimisable, or store `any Publisher<User, Error>` in a property. `AnyPublisher` remains the conventional choice for stored properties and public API in codebases that support older OS versions or want a concrete type, and it costs one allocation per erase. In new code, most teams use `async`/`await` and `AsyncSequence` instead of Combine, so the question increasingly becomes "what would you use instead": `some AsyncSequence<User, Error>` with primary associated types (Swift 6.0, iOS 18 and later).

### Q11. Why is `AnyView` discouraged in SwiftUI?

SwiftUI identifies views by **structural identity**: their position and static type in the view hierarchy. A `some View` body has a full static type, including `_ConditionalContent` for each `if`, so SwiftUI knows that the `Text` in the first branch is the same view as last frame and keeps its state and animates changes.

`AnyView` erases that type. When the type inside the `AnyView` changes between updates, SwiftUI cannot match old and new and treats it as a new view: it destroys the subtree, resets `@State`, cancels `.task` work and plays insertion transitions instead of smooth changes. (Switching branches of an `if` also gives the new branch a new identity; the difference is that there the possible branches are visible in the type.) Even when the type does not change, SwiftUI has to compare dynamic types at run time and cannot apply some optimisations.

Use `@ViewBuilder`, `Group`, `switch` over an enum, or generic container views instead. `AnyView` is acceptable at real dynamic boundaries: a plugin system, a server-driven UI renderer, or heterogeneous arrays of views from different modules, ideally behind a stable `.id`.

### Q12. When are generics slower than you expect, and what does specialisation depend on?

Generics are fast only when specialised. Specialisation needs the optimiser to see both the generic body and the concrete type at the same time. That happens:

- within one file when an optimised build compiles files separately (unoptimised Debug builds do not specialise);
- across files in the same module with whole-module optimisation (the default for Release);
- across modules, dependably, only if the generic function is `@inlinable` (its body is serialised into the module). Optimised builds may also do some conservative cross-module optimisation of small functions on their own.

When a generic function in a framework is called from your app and is not `@inlinable`, the app normally calls the unspecialised entry point: metadata and witness tables are passed, every operation on `T` goes through witness tables, and values of `T` are handled through the value witness table. That is noticeably slower in tight loops, for example a generic matrix or parser library.

The flip side is **code size**: each specialisation is a copy of the function. Heavy generic code specialised for many types can grow the binary and instruction cache footprint. Senior answers mention both: specialise hot paths (`@inlinable` in packages, keeping hot generic code in the same module), and accept unspecialised calls in cold paths.

### Q13. What does this print, and does every line compile?

```swift
func token() -> some Equatable { "abc" }
func other() -> some Equatable { "abc" }

let a = token()
let b = token()
print(a == b)
// print(a == other())
let x: any Equatable = 1
// print(x == x)
```

It prints `true`. `a` and `b` are both of the opaque type returned by `token()`, which is the same type every time, so `==` is available.

The first commented line does **not** compile. `other()` returns a different opaque type, even though both happen to be `String` underneath. Opaque types are identified by the declaration that produces them, so `token()`'s result and `other()`'s result are unrelated types to the type checker.

The second commented line does not compile either: `x` is `any Equatable`, and `==` needs two values of the same `Self`. The compiler cannot prove both sides have the same dynamic type, even when they are the same variable.

### Q14. What problem do parameter packs solve? Give a real example.

Before Swift 5.9, APIs that accepted a variable number of differently typed arguments were written as overloads: `ViewBuilder.buildBlock` overloads for 1 to 10 children, Combine's `zip` and `combineLatest` for up to four publishers. That hit arbitrary limits (the famous 10-view limit) and bloated the compiler's overload search.

Parameter packs (`each T`, `repeat each T`) let one declaration abstract over any number of type parameters while keeping each element's type:

```swift
func describe<each T>(_ value: repeat each T) -> [String] {
    var out: [String] = []
    for v in repeat each value { out.append(String(describing: v)) }   // Swift 6.0 iteration
    return out
}
describe(1, "two", 3.0)   // ["1", "two", "3.0"]
```

`ViewBuilder.buildBlock` uses packs from the iOS 17 SDK, so a `VStack` is no longer limited to 10 direct children. Variadic generic **types** (for example a `struct Tuple<each T>`) need the iOS 17 runtime. For most app engineers, packs are something you read in framework signatures rather than write daily.

### Q15. You are designing a public SDK. How do you choose between generics, `some`, `any` and concrete erasers in its API?

I start from what must stay stable. Anything in a public signature is a promise.

- **Parameters**: prefer `some P` or named generics. Callers get full performance and the SDK stays flexible. Mark small hot generic helpers `@inlinable` only if I accept that their bodies become part of the ABI and clients must recompile to get fixes.
- **Results**: prefer `some P` (with primary associated types where needed). It hides the concrete type, so I can change the implementation in a later version without breaking clients, and keeps identity for SwiftUI.
- **Stored configuration and injected dependencies**: `any P` is fine. The calls are not hot, and run-time swapping (mocks, feature flags) is the point.
- **Erasers**: a named type such as `AnyTokenProvider` when the erased value must conform to protocols like `Hashable` or `Sendable` explicitly, when I need extra members, or when clients support OS versions where constrained existentials are limited.

I also watch binary size: an SDK with many public generic types specialised by every client increases app size; for cold paths I accept existentials. And I document primary associated types as API, because changing them later is breaking.

> [!SENIOR]
> A strong answer ties type choices to evolution: with library evolution enabled (an `.xcframework` distributed in binary form), opaque results and non-`@frozen` types let you change internals without breaking clients, while `@inlinable` code is frozen into every client binary. Picking `some` over a concrete return type is often a versioning decision, not a performance one.

### Q16. Your team wants to enable the `ExistentialAny` upcoming feature across a large codebase. How would you approach it, and what do you expect to find?

`ExistentialAny` makes the compiler flag every bare protocol name used as a type, asking for `any P` (current toolchains report it as a warning that becomes an error in a future language mode). It is not on by default in Swift 6 mode, so it is a deliberate choice.

I would enable it module by module through `swiftSettings: [.enableUpcomingFeature("ExistentialAny")]` in packages or the matching build setting in Xcode, starting with leaf modules. The fix-its are mechanical, so the change itself is cheap. The value is in what it exposes:

- dependencies stored as existentials where a generic would be better, for example `func process(items: [Item])` where `Item` is a protocol and the array is always homogeneous;
- hot paths in rendering or parsing that go through `any` and could be `some`;
- existentials of large structs that box on every assignment.

I would not rewrite everything to generics. Generic parameters spread through call sites and make signatures harder to read. The goal is that every `any` is a conscious decision, visible in review, and that performance-sensitive code uses generics or concrete types. Measure with Instruments before and after for anything you change for speed.

## Problem solving

### Problem 1: A heterogeneous, deduplicated list of cache keys

You have several key types (`UserKey`, `ImageKey(url:size:)`) that are `Hashable` but unrelated. Build a cache that can store values under any of them, with keys of different types never colliding even if their fields match.

#### Solution

```swift
import Foundation

struct UserKey: Hashable { let id: Int }
struct ImageKey: Hashable { let url: URL; let width: Int }

final class MixedCache<Value> {
    private var storage: [AnyHashable: Value] = [:]

    subscript<K: Hashable>(key: K) -> Value? {
        get { storage[AnyHashable(key)] }
        set { storage[AnyHashable(key)] = newValue }
    }

    var count: Int { storage.count }
}

let cache = MixedCache<String>()
cache[UserKey(id: 1)] = "Ada"
cache[ImageKey(url: URL(string: "https://example.com/a.png")!, width: 1)] = "thumb"
print(cache[UserKey(id: 1)] ?? "nil")   // Ada
print(cache.count)                       // 2
```

`any Hashable` cannot be a dictionary key, because an existential does not conform to its own protocol. `AnyHashable` is a concrete eraser that is itself `Hashable`: it hashes the wrapped value and treats values of unrelated types as unequal, so `UserKey(id: 1)` and an unrelated type with the same field never collide. The generic subscript keeps call sites typed.

### Problem 2: Remove an existential from a hot path

This code renders thousands of particles per frame and profiles badly. Rewrite it so the inner loop can be specialised, without losing the ability to mix particle kinds in one emitter.

```swift
protocol Particle { mutating func step(dt: Double); var position: SIMD2<Double> { get } }
final class Emitter {
    var particles: [any Particle] = []
    func update(dt: Double) {
        for i in particles.indices { particles[i].step(dt: dt) }
    }
}
```

#### Solution

```swift
protocol Particle {
    mutating func step(dt: Double)
    var position: SIMD2<Double> { get }
}

struct Spark: Particle {
    var position: SIMD2<Double>
    var velocity: SIMD2<Double>
    mutating func step(dt: Double) { position += velocity * dt }
}

struct Smoke: Particle {
    var position: SIMD2<Double>
    var rise: Double
    var drift: Double
    var life: Double
    mutating func step(dt: Double) {
        position.y += rise * dt
        position.x += drift * dt
        life -= dt
    }
}

// One homogeneous, generic pool per kind: contiguous, specialisable, no boxes.
struct Pool<P: Particle> {
    var items: [P] = []
    mutating func update(dt: Double) {
        for i in items.indices { items[i].step(dt: dt) }   // direct, inlinable call
    }
}

final class Emitter {
    var sparks = Pool<Spark>()
    var smoke = Pool<Smoke>()

    func update(dt: Double) {
        sparks.update(dt: dt)
        smoke.update(dt: dt)
    }
}
```

`Smoke` is 40 bytes, so in an `[any Particle]` every element was a heap box: one pointer chase per particle, no inlining and poor cache locality. Splitting by kind gives arrays of plain structs that the optimiser specialises, inlines and can vectorise. If the set of kinds is closed, an `enum ParticleKind { case spark(Spark), smoke(Smoke) }` is another good option: one array, a `switch` instead of a witness call, and no boxing.

## Recap

- Generics pass type metadata and witness tables as hidden parameters; specialisation turns them into direct calls when the optimiser sees both sides (same module, WMO, or `@inlinable`).
- `some` is an opaque type chosen by the callee, fixed per declaration, with identity preserved; in parameter position it is sugar for a generic parameter.
- `any` is an existential container: 3-word inline buffer, metadata pointer, one witness table per protocol (40 bytes for one protocol). Large values are boxed copy-on-write on the heap.
- Existentials do not conform to their own protocol, which is why `any Equatable` cannot use `==` and `any Hashable` cannot key a dictionary.
- Implicit opening (Swift 5.7) passes `any P` into generic parameters; results mentioning `T` are erased back to `any`.
- Primary associated types enable `some Collection<Int>` and `any Publisher<Int, Never>`, removing most hand-written type erasers.
- Keep erasers for protocol conformance (`AnyHashable`), stable public names and older OS support; avoid `AnyView` because it hides the structure SwiftUI uses for identity.
- Parameter packs replace arity overloads (iOS 17 SDK `ViewBuilder`); `ExistentialAny` is still opt-in in Swift 6 mode.
