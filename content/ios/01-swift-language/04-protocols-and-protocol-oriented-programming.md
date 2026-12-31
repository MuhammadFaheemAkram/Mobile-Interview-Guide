---
title: Protocols and Protocol-Oriented Programming
summary: Protocol requirements and extensions, the static-dispatch trap of extension-only methods, inheritance and composition, class-only and conditional conformances, POP versus OOP, and protocol-based seams for networking, repositories and tests.
level: core
tags: [swift, protocols, protocol-extensions, pop, conditional-conformance, dependency-injection, testing]
checked: 2026-12-23
---

## Overview

The analytics dashboard shows many visits to a screen called "unnamed", and none to the checkout. No screen in the app has that name. The checkout does set its own name, and printing `CheckoutScreen().analyticsName` in the debugger gives "checkout", as it should.

```swift
protocol Screen { var title: String { get } }
extension Screen {
    var analyticsName: String { "unnamed" }
}
struct CheckoutScreen: Screen {
    let title = "Checkout"
    let analyticsName = "checkout"
}
func track(_ screen: any Screen) {
    analytics.log(screen.analyticsName)   // "unnamed"
}
```

The protocol asks for `title` but never mentions `analyticsName`. A member that exists only in the extension cannot be replaced by a conforming type, so through `any Screen` the extension's version always runs, and the compiler does not warn. One more line in the protocol body, `var analyticsName: String { get }`, fixes it.

A protocol describes a set of requirements: properties, methods, initialisers, subscripts and associated types. Structs, enums, classes and actors can all conform, and a type can conform to any number of protocols. Protocol extensions add default implementations and helper methods that every conforming type gets for free. Together they let Swift share behaviour without inheritance, which Apple called **protocol-oriented programming** (POP) when Swift 2 introduced protocol extensions.

The standard library is built this way: `Sequence`, `Collection`, `Equatable`, `Hashable`, `Codable` and `Identifiable` are protocols, and most of the methods you call on arrays (`map`, `filter`, `contains`, `sorted`) come from protocol extensions. SwiftUI's `View` is a protocol. UIKit is a class hierarchy with delegate protocols, so iOS code is always a mix of both worlds.

Besides the trap above, interviewers ask about:

- **Fundamentals:** requirements, default implementations, `AnyObject` protocols for weak delegates, composition with `&`.
- **Design:** POP versus OOP, conditional conformance, constrained extensions, and how you use protocols as seams for dependency injection and testing without drowning the codebase in one-implementation protocols.

Generics, associated types, `some` and `any` have their own topic, and witness tables and dispatch are covered in depth in the Method Dispatch topic of this section.

## How it works under the hood

### Requirements and how they are satisfied

| Requirement | Declared as | Can be satisfied by |
| --- | --- | --- |
| Read-only property | `var name: String { get }` | A `let`, a stored `var`, or a computed property |
| Read-write property | `var name: String { get set }` | A stored `var` or a computed property with a setter, never a `let` |
| Instance method | `func load() async throws -> Data` | A method with a matching signature; a non-throwing or synchronous method also satisfies `throws` or `async` requirements |
| Mutating method | `mutating func reset()` | A `mutating` method on a value type, an ordinary method on a class |
| Static member | `static func make() -> Self` | `static` (or `class` in a class) members |
| Initialiser | `init(id: String)` | An initialiser; in a non-final class it must be marked `required` so subclasses inherit the requirement |
| Associated type | `associatedtype Item` | Inferred from the witnesses or declared with `typealias` |

A requirement can also refer to `Self`, the conforming type: `static func == (lhs: Self, rhs: Self) -> Bool` in `Equatable`. Requirements involving `Self` or associated types are what make a protocol unusable as a simple existential before Swift 5.7 and restrict what you can do through `any P` today.

### Witness tables, briefly

When a type conforms to a protocol, the compiler builds a **protocol witness table** for that pair. It has one entry per **requirement**, pointing at the implementation that satisfies it, called the witness. Generic code (`func f<T: P>(_ x: T)`) receives the table as a hidden parameter, and an existential (`any P`) carries it alongside the value. Calling a requirement through either of them loads the function from the table, which is dynamic dispatch. When the compiler knows the concrete type, it calls the implementation directly and can inline it.

Two consequences shape everything below:

1. Only **requirements** get a table entry. A method that exists only in a protocol extension is not in the table.
2. The witness is chosen **when the conformance is declared**, from what is visible at that point.

The Method Dispatch topic shows the full mechanics, including how class hierarchies interact with conformances.

### Protocol extensions: defaults and the static-dispatch trap

A protocol extension can do two different things that look identical in source:

- **Provide a default for a requirement.** The method is declared in the protocol and implemented in the extension. Conforming types may override it with their own implementation, and calls through the protocol use the witness table, so the type's implementation wins.
- **Add a new method that is not a requirement.** The method exists only in the extension. Calls are resolved **statically** from the type the compiler sees at the call site. If the static type is the protocol (`any P`, or a generic `T: P`), the extension version runs, even if the concrete type has a method with the same name.

```mermaid
flowchart TD
  A["Call x.describe()"] --> B{"Is describe declared in the protocol body?"}
  B -- "Yes, it is a requirement" --> C["Witness table of the dynamic type"]
  C --> D["Type's own implementation if it has one, else the extension default"]
  B -- "No, extension only" --> E{"Static type of x at the call site"}
  E -- "Concrete type" --> F["Concrete type's method"]
  E -- "any P or generic T: P" --> G["Extension method, the type's method is ignored"]
```

The fix is almost always to **declare the method in the protocol body** so it becomes a customisation point. Keep extension-only methods for helpers that no conforming type should ever replace, and name them so that nobody tries.

### Inheritance, composition and class-only protocols

- **Protocol inheritance:** `protocol Repository: Sendable` or `protocol Collection: Sequence`. A conforming type must satisfy the requirements of the whole chain.
- **Composition:** `any Codable & Identifiable`, `some View & Equatable`, or `typealias Codable = Decodable & Encodable`. Composition creates no new protocol; it is an unnamed intersection, and you can include one class type, such as `UIViewController & Routable`.
- **Class-only protocols:** `protocol CartDelegate: AnyObject` restricts conformance to classes (and actors). You need it to hold a delegate in a `weak var`, because `weak` only applies to reference types. It also lets the compiler use a smaller existential (a single reference instead of a three-word buffer) and lets protocol extensions mutate properties without `mutating`.

### Conditional conformance and constrained extensions

**Conditional conformance** (Swift 4.1, SE-0143) lets a generic type conform to a protocol only when its type arguments do:

```swift
extension Array: Equatable where Element: Equatable { ... }   // as the standard library does
```

That is why `[Int]` is `Equatable` and `[UIView]` is not, and why an `Optional` of a `Codable` type is `Codable`. One restriction: a type can conform to a protocol only once, so you cannot have two conditional conformances of the same type to the same protocol with different conditions.

A **constrained extension** adds members only when conditions hold, without adding a conformance:

```swift
extension Collection where Element: BinaryFloatingPoint {
    func average() -> Element { isEmpty ? 0 : reduce(0, +) / Element(count) }
}
extension Sequence where Element == String { ... }
extension View where Self: Equatable { ... }
```

The compiler picks the **most specific** applicable implementation. If both an unconstrained default and a constrained one apply, the constrained one wins when the constraint is known statically. In generic code that does not know the constraint, the less specific one is used, which is another form of the static-dispatch trap.

### Retroactive conformance

You can make a type you do not own conform to a protocol you own, which is one of POP's strengths: `extension URLSession: HTTPClient { ... }`. Conforming a type you do not own to a protocol you also do not own is riskier, because the owner may add the same conformance later and the two would clash. Since Swift 6 the compiler warns about such retroactive conformances, and you acknowledge the risk explicitly with `@retroactive`, as in `extension Date: @retroactive Identifiable`.

### Isolated conformances (Swift 6.2)

Before Swift 6.2, a `@MainActor` type struggled to conform to a non-isolated protocol like `Equatable` or a custom `Renderer`, because the witnesses would be main-actor isolated while the protocol promised nothing about isolation. Swift 6.2 (SE-0470) added **isolated conformances**:

```swift
@MainActor
final class EditorModel {
    var text = ""
}

extension EditorModel: @MainActor Equatable {
    static func == (lhs: EditorModel, rhs: EditorModel) -> Bool { lhs.text == rhs.text }
}
```

The conformance itself is isolated to the main actor: the compiler allows using it only from main-actor code and prevents it from leaking into generic code that might run elsewhere. With approachable concurrency settings in Swift 6.2, conformances of main-actor types are inferred as isolated, so in many app modules you do not write the attribute at all. The Concurrency section covers the rules in detail.

### POP versus OOP

| | Class inheritance (OOP) | Protocols (POP) |
| --- | --- | --- |
| Who can participate | Classes only | Structs, enums, classes, actors |
| How many | One superclass | Any number of protocols |
| Shared state | Inherited stored properties, often mutable and shared by reference | No stored properties; state stays in the conforming type |
| Adding behaviour to existing types | Only by subclassing, and only classes that allow it | Retroactive conformance and extensions on types you do not own |
| Type relationships | Lost through upcasting, recovered with downcasts | Kept with `Self`, associated types and generics |
| Fragile base class | Changes in a base class ripple into every subclass | Requirements are an explicit contract |
| Overriding | `override`, `super` calls, dynamic dispatch by default | Witness tables for requirements; static dispatch for extension-only methods |
| Where it fits in iOS | UIKit and AppKit hierarchies, `NSObject` interop, shared base view controllers | Model types, services, SwiftUI views, test seams, generic algorithms |

The honest answer in 2026 is **hybrid**. UIKit is a class hierarchy, so you subclass `UIViewController` and `UIView`. Objective-C APIs, KVO and many SDK delegates require classes. But your models are structs, your services sit behind protocols, your algorithms are generic over protocols, and you avoid deep inheritance in your own code. A good rule: **inherit from framework classes, compose your own types**.

## Code examples

### The static-dispatch trap and its fix

```swift
protocol Greeter {
    func hello() -> String       // requirement: dynamic dispatch through the witness table
}

extension Greeter {
    func hello() -> String { "Hello from default" }
    func bye() -> String { "Bye from extension" }   // NOT a requirement: static dispatch
}

struct FrenchGreeter: Greeter {
    func hello() -> String { "Bonjour" }
    func bye() -> String { "Au revoir" }
}

let concrete = FrenchGreeter()
let existential: any Greeter = FrenchGreeter()

print(concrete.hello(), concrete.bye())        // Bonjour Au revoir
print(existential.hello(), existential.bye())  // Bonjour Bye from extension  ❌ surprise

func greet<G: Greeter>(_ g: G) -> String { g.bye() }
print(greet(concrete))                         // Bye from extension: generic code sees only the protocol
```

To fix it, add `func bye() -> String` to the protocol body. The extension implementation then becomes a default, and `FrenchGreeter.bye()` becomes its witness.

### A class-only delegate protocol

```swift
@MainActor
protocol CartViewDelegate: AnyObject {
    func cartView(_ view: CartView, didRemoveItemAt index: Int)
}

final class CartView: UIView {
    weak var delegate: (any CartViewDelegate)?   // weak requires a class-only protocol

    func removeTapped(at index: Int) {
        delegate?.cartView(self, didRemoveItemAt: index)
    }
}
```

The delegate's methods pass the sender as the first argument, which follows the UIKit convention and lets one delegate serve several views.

### Protocol-based networking with a test double

```swift
import Foundation

protocol HTTPClient: Sendable {
    func send(_ request: URLRequest) async throws -> (Data, URLResponse)
}

// Conforming a system type to our own protocol: a one-line adapter.
extension URLSession: HTTPClient {
    func send(_ request: URLRequest) async throws -> (Data, URLResponse) {
        try await data(for: request)
    }
}

struct Product: Decodable, Equatable, Sendable {
    let id: Int
    let name: String
}

enum APIError: Error, Equatable {
    case badStatus(Int)
}

struct ProductAPI: Sendable {
    let client: any HTTPClient
    let baseURL: URL

    func product(id: Int) async throws -> Product {
        let request = URLRequest(url: baseURL.appending(path: "products/\(id)"))
        let (data, response) = try await client.send(request)
        guard let http = response as? HTTPURLResponse, (200..<300).contains(http.statusCode) else {
            throw APIError.badStatus((response as? HTTPURLResponse)?.statusCode ?? -1)
        }
        return try JSONDecoder().decode(Product.self, from: data)
    }
}
```

The test target supplies its own client:

```swift
import Foundation
import Testing

struct StubHTTPClient: HTTPClient {
    let status: Int
    let body: Data

    func send(_ request: URLRequest) async throws -> (Data, URLResponse) {
        let response = HTTPURLResponse(url: request.url!, statusCode: status,
                                       httpVersion: nil, headerFields: nil)!
        return (body, response)
    }
}

@Suite struct ProductAPITests {
    let baseURL = URL(string: "https://api.example.com")!

    @Test func decodesProduct() async throws {
        let json = Data(#"{"id": 7, "name": "Lamp"}"#.utf8)
        let api = ProductAPI(client: StubHTTPClient(status: 200, body: json), baseURL: baseURL)
        #expect(try await api.product(id: 7) == Product(id: 7, name: "Lamp"))
    }

    @Test func mapsServerErrors() async {
        let api = ProductAPI(client: StubHTTPClient(status: 503, body: Data()), baseURL: baseURL)
        await #expect(throws: APIError.badStatus(503)) {
            try await api.product(id: 7)
        }
    }
}
```

The seam is one small protocol with one method, and `URLSession` adopts it with a one-line adapter. Everything above it is tested without the network, and the production code has no test-only branches.

### A repository protocol with a primary associated type

```swift
protocol Repository<Entity>: Sendable {
    associatedtype Entity: Identifiable & Sendable
    func all() async throws -> [Entity]
    func save(_ entity: Entity) async throws
}

actor InMemoryRepository<Entity: Identifiable & Sendable>: Repository {
    private var storage: [Entity.ID: Entity] = [:]

    func all() async throws -> [Entity] { Array(storage.values) }
    func save(_ entity: Entity) async throws { storage[entity.id] = entity }
}

struct Note: Identifiable, Sendable { let id: UUID; var text: String }

@MainActor
final class NotesViewModel {
    private let repository: any Repository<Note>   // constrained existential, Swift 5.7+
    private(set) var notes: [Note] = []

    init(repository: any Repository<Note>) { self.repository = repository }

    func reload() async {
        notes = (try? await repository.all()) ?? []
    }
}
```

The primary associated type lets clients write `any Repository<Note>` or `some Repository<Note>` instead of introducing a generic parameter on every consumer. The Generics topic explains primary associated types and constrained existentials.

### Conditional conformance and constrained extensions

```swift
struct Pair<T> {
    var first: T
    var second: T
}

extension Pair: Equatable where T: Equatable {}           // synthesised ==, only when T is Equatable
extension Pair: Hashable where T: Hashable {}

extension Pair where T: Comparable {
    var ordered: Pair { first <= second ? self : Pair(first: second, second: first) }
}

extension Pair where T: Numeric {
    var sum: T { first + second }
}

let numbers = Pair(first: 5, second: 2)
print(numbers == Pair(first: 5, second: 2))   // true
print(numbers.ordered.first, numbers.sum)     // 2 7

let views = Pair(first: NSObject(), second: NSObject())
// views.sum                                  // error: NSObject is not Numeric
```

### Defaults for a requirement, specialised by a constrained extension

```swift
protocol Describable {
    var summary: String { get }
}

extension Describable {
    var summary: String { "An item" }
}

extension Describable where Self: CustomStringConvertible {
    var summary: String { "Item: \(description)" }
}

struct Plain: Describable {}
struct Named: Describable, CustomStringConvertible { var description: String { "lamp" } }

print(Plain().summary)    // An item
print(Named().summary)    // Item: lamp  (the more specific default was chosen for the witness)
```

Because `summary` is a requirement, the witness for `Named: Describable` is chosen when the conformance is declared, and the compiler picks the most specific default visible at that point.

## Pitfalls and interview traps

> [!TRAP]
> **"Protocol extension methods are always overridable."** Only methods declared in the protocol body are customisation points. A method that exists only in an extension is statically dispatched, so through `any P` or a generic `T: P` the extension version runs even if the type defines its own. Fix it by adding the method to the protocol.

> [!TRAP]
> **A subclass cannot override a default it did not declare.** If `class Base: P` relies on the extension default for a requirement, the witness for `Base: P` points at the default. A subclass that later adds its own method does not change that witness, so calls through the protocol still reach the default. Implement the method in `Base` (even if it just returns the default behaviour) so subclasses can override it.

> [!TRAP]
> **One protocol per class "for testability".** A protocol with exactly one production conformer and one mock that mirrors every method doubles the surface area and makes navigation painful. Introduce protocols at real seams: I/O, time, randomness, platform services, module boundaries. For small dependencies, a struct of closures or a plain value is often enough.

> [!TRAP]
> **Forgetting `AnyObject` on delegate protocols.** Without it, `weak var delegate: Delegate?` does not compile, and teams "fix" it with a strong reference, which creates a retain cycle between a view controller and its view.

> [!TRAP]
> **Assuming `any P` and `some P` cost the same.** An existential stores the value in a container, boxes larger values on the heap, and dispatches every call through the witness table. Generics and `some` let the compiler specialise and inline. Use existentials for heterogeneous storage and module boundaries, not in hot loops.

> [!WARNING]
> **Two protocols with the same default method.** If a type conforms to two protocols whose extensions both provide `func reset()`, calling `reset()` on the concrete type is ambiguous and fails to compile, and adding the second conformance in a later release breaks existing call sites. Name extension helpers specifically or require the type to implement the method itself.

> [!TRAP]
> **Retroactive conformances of external types to external protocols.** `extension URL: Identifiable` in an app works until a future SDK adds the same conformance, at which point behaviour depends on which one wins. Swift 6 warns and asks for `@retroactive`; prefer a wrapper type or a conformance on your own type.

## Interview questions

### Q1. What is a protocol, and what can it require?

A protocol is a named set of requirements that a type promises to satisfy. It can require instance and static properties (read-only `{ get }` or read-write `{ get set }`), instance and static methods, `mutating` methods, initialisers, subscripts and associated types. Methods can be `async`, `throws` or use typed throws. Structs, enums, classes and actors can all conform, and a type can conform to many protocols.

A read-only property requirement can be satisfied by a `let`, a `var` or a computed property; a read-write requirement needs something settable. A `mutating` requirement lets value types change themselves while classes implement it as an ordinary method. An initialiser requirement must be marked `required` in a non-final class so subclasses also satisfy it.

Protocols cannot declare stored properties or provide storage, but extensions can add default implementations and computed helpers. Under the hood, each conformance produces a witness table that maps each requirement to its implementation, which is how generic code and existentials call into the conforming type.

### Q2. What does this print?

```swift
protocol Shape {
    func area() -> Double
}

extension Shape {
    func area() -> Double { 0 }
    func name() -> String { "shape" }
}

struct Square: Shape {
    let side: Double
    func area() -> Double { side * side }
    func name() -> String { "square" }
}

let shapes: [any Shape] = [Square(side: 2)]
for shape in shapes { print(shape.area(), shape.name()) }
print(Square(side: 3).name())
```

It prints `4.0 shape` and then `square`.

`area()` is declared in the protocol, so it is a requirement with a witness table entry. Calling it through `any Shape` looks up `Square`'s implementation and returns 4.0.

`name()` exists only in the protocol extension. It is not a requirement, so there is no table entry, and the compiler dispatches it statically from the type it sees. Inside the loop the static type is `any Shape`, so the extension's `"shape"` runs, even though the dynamic type has its own `name()`. On the last line the static type is `Square`, so `Square.name()` runs.

The fix, if `name()` is meant to be customisable, is to declare it in the protocol body.

### Q3. What is the difference between a default implementation and an extension-only method?

Both are written in a protocol extension. The difference is whether the protocol body **declares** the method.

If the protocol declares it, the extension provides a **default implementation of a requirement**. Each conforming type either implements it or uses the default, and that choice is recorded in the type's witness table when the conformance is declared. Calls through the protocol, generics or existentials, dispatch dynamically to the right implementation.

If the protocol does not declare it, the method is an **extension-only helper**. It is not part of the contract and has no witness table entry. Calls are resolved statically: on a concrete type, the type's own method of the same name wins if it exists; through `any P` or `T: P`, the extension method runs.

Extension-only methods are useful for helpers built on top of the requirements, such as `Sequence` methods that only use `makeIterator()`. Their behaviour is fixed, which is sometimes exactly what you want. I make something a requirement when conforming types should be able to customise it, for example for performance, as `Collection` does with `count`.

### Q4. Why does a delegate protocol need `AnyObject`?

Because delegates are almost always held `weak`, and `weak` only works on reference types. A plain protocol can be adopted by structs and enums, so the compiler cannot allow `weak var delegate: SomeDelegate?`. Declaring `protocol SomeDelegate: AnyObject` restricts conformance to classes and actors, which makes the weak reference legal.

Why weak: in the delegate pattern the owner usually owns the delegating object (a view controller owns its table view), and the delegating object points back at the owner. If that back reference were strong, the two would keep each other alive and leak.

Two side benefits: a class-only existential is a single reference plus a witness table pointer, without the three-word inline buffer, and extensions of class-only protocols can set properties without `mutating`.

In new code I still use delegates for UIKit-style APIs with many callbacks, while single callbacks are often an `async` function, a closure, or an `AsyncStream`, which do not need the weak-reference dance.

### Q5. What is protocol composition, and when do you use it?

Protocol composition combines several protocols, and optionally one class, into an unnamed type requirement with `&`: `any Decodable & Sendable`, `some View & Equatable`, or `UIViewController & Coordinated`. A value of that type must satisfy every part. `Codable` itself is a typealias for `Decodable & Encodable`.

I use composition to keep protocols small and focused, in line with interface segregation, and combine them only where a function truly needs several capabilities:

```swift
protocol Authenticating { func signIn() async throws }
protocol ProfileLoading { func loadProfile() async throws -> Profile }

func bootstrap(using service: some Authenticating & ProfileLoading) async throws -> Profile {
    try await service.signIn()
    return try await service.loadProfile()
}
```

It avoids creating a new named "umbrella" protocol for every combination. Including a class lets you require both a UIKit base class and a capability, such as a view controller that can be presented by a coordinator.

The limit is readability: a composition of four or five protocols in a signature is usually a sign that the function does too much or that a named protocol with a clear meaning would read better.

### Q6. What is conditional conformance?

Conditional conformance (Swift 4.1) lets a generic type conform to a protocol only when its generic arguments meet some condition, declared with a `where` clause on the extension:

```swift
extension Array: Equatable where Element: Equatable { /* == compares elements */ }
extension Optional: Encodable where Wrapped: Encodable { }
```

That is why `[Int]` can be compared with `==` while `[UIView]` cannot, and why `[String: [Int]]` is `Codable`: each layer conforms because its contents do. Before 4.1, the standard library needed separate overloads of `==` for arrays and could not make nested collections conform at all.

For your own types, conditional conformance with synthesis is very concise: `extension Pair: Hashable where T: Hashable {}` gets a synthesised `hash(into:)`. Conditional `Sendable` conformances follow the same pattern: `extension Box: Sendable where Value: Sendable {}`.

Two restrictions: a type can only conform to a protocol once, so you cannot have two conditional conformances to the same protocol with different conditions, and dynamic casts to a conditionally conformed protocol must check the condition at runtime, which is slower than a plain conformance check.

### Q7. What is a constrained extension, and how is the implementation chosen when several apply?

A constrained extension adds members to a protocol or generic type only when a `where` clause holds, without adding a conformance. Examples: `extension Collection where Element: Numeric { func sum() -> Element }`, `extension Sequence where Element == String`, or `extension View where Self: Equatable`.

When more than one implementation could apply, the compiler chooses the **most specific** one that is visible from the **static** information at that point. For a requirement, that decision is made once, when the conformance is declared, and stored in the witness table. For a non-requirement, it is made at each call site based on the static type.

That gives a subtle trap. In a generic function `func f<C: Collection>(_ c: C)`, calling an extension-only method that has both a general version and a version constrained to `C: RandomAccessCollection` uses the general one, because the function does not know `C` is random access, even if the caller passes an array. The standard library avoids this by making performance-sensitive operations, like `distance(from:to:)` and `index(_:offsetBy:)`, protocol requirements, so the specialised witness is used. I follow the same rule: if a specialised implementation must be picked up in generic code, make it a requirement.

### Q8. What does this print?

```swift
protocol Animal {
    func sound() -> String
}

extension Animal {
    func sound() -> String { "..." }
}

class Dog: Animal {}

class Puppy: Dog {
    func sound() -> String { "Yip" }
}

let pet: any Animal = Puppy()
print(pet.sound())
print(Puppy().sound())
```

It prints `...` and then `Yip`.

`Dog` conforms to `Animal` and does not implement `sound()`, so when that conformance is declared, the witness table for `Dog: Animal` points at the protocol extension default. `Puppy` inherits `Dog`'s conformance and its witness table. `Puppy.sound()` is a new method declared in the subclass; it does not override anything in `Dog` (there is nothing to override, so no `override` keyword is required), and it is not the witness.

Through `any Animal`, the call goes to the witness table, which still points at the default, so it prints `...`. Called directly on a `Puppy`, the compiler resolves `sound()` on the concrete class and prints `Yip`.

The fix: implement `sound()` in `Dog` (returning `"..."` if that is the base behaviour). Then `Dog`'s method is the witness and is dispatched through the class vtable, so `Puppy` can `override` it.

### Q9. What is protocol-oriented programming, and how does it differ from object-oriented programming?

Protocol-oriented programming means modelling shared behaviour with protocols and protocol extensions rather than class inheritance, and preferring value types that conform to protocols over class hierarchies.

The differences that matter: protocols work for structs, enums, classes and actors, while inheritance is for classes only. A type can conform to many protocols but inherit from one class. Protocols carry no stored state, so you avoid implicit sharing of mutable state through a base class. Retroactive conformance lets you add capabilities to types you do not own. And `Self` and associated types keep type relationships precise where inheritance loses them and forces downcasts, the classic example being `Equatable` versus `NSObject`'s `isEqual(_ object: Any?)`.

OOP still has strengths: inherited stored state and behaviour are concise when a real "is-a" relationship exists, overriding with `super` is a well-understood customisation model, and UIKit is built on it.

My position is hybrid. I subclass framework classes where the framework requires it, keep my own inheritance hierarchies at most one level deep, model data with structs, put services behind small protocols at real seams, and use protocol extensions for shared helpers. "POP everywhere" leads to an explosion of tiny protocols that is just as hard to navigate as a deep class tree.

### Q10. How do you use protocols for dependency injection and testing without over-engineering?

I introduce a protocol only at a **seam**: a dependency that is slow, non-deterministic, platform-specific or owned by another module. Typical seams are the HTTP client, persistence, the clock, random values, analytics, feature flags, the keychain and system services like location or notifications.

The protocol should be small and shaped around what the consumer needs, not a mirror of the implementation's whole API. `protocol HTTPClient { func send(_ request: URLRequest) async throws -> (Data, URLResponse) }` is enough, and `URLSession` conforms with a one-line extension that calls `data(for:)`. Consumers receive the dependency through their initialiser, and the composition root (app start, a feature's factory, or a DI container) wires real implementations.

In tests I write tiny hand-rolled doubles: stubs returning canned data, spies recording calls. Swift Testing makes this cheap with parameterised tests.

To avoid over-engineering, I do not create a protocol for every class, I do not mock value types or pure functions, and for single-method dependencies I sometimes inject a closure or a struct of closures instead, which is easy to stub inline. The test I apply: if there is only ever one implementation and the code is fast and deterministic, test it directly.

### Q11. What is the difference between protocol inheritance and class inheritance?

Protocol inheritance only aggregates **requirements**. `protocol PaymentMethod: Identifiable, Sendable` means any conforming type must satisfy all three protocols. Nothing is inherited at runtime: there is no stored state, no `super`, and a type can satisfy several inherited protocols independently. Extensions on the child protocol can build on requirements of the parent.

Class inheritance passes on **implementation and state**: stored properties, method bodies and initialisers. A subclass instance contains its superclass's stored properties, and overridable methods are dispatched through a vtable. It comes with two-phase initialisation rules, `required` and `convenience` initialisers, and the fragile base class problem: changing a base class can break every subclass.

Protocol inheritance also supports refinement: a refined protocol can provide better defaults for the parent's requirements. `BidirectionalCollection` refines `Collection`, and types that conform get more efficient implementations of some algorithms. That is how the standard library layers capabilities without a class hierarchy.

In design discussions, I use protocol inheritance to express capability layers and class inheritance mostly when a framework base class demands it.

### Q12. What is retroactive conformance, and when is it risky?

Retroactive conformance means adding a protocol conformance to a type in a module other than the one that declared the type. It is a key strength of Swift's protocols: you can make `URLSession` conform to your `HTTPClient` without subclassing or wrapping. (Swift Evolution uses the term more narrowly, for the case where you own neither side.)

It becomes risky when **both** the type and the protocol belong to other modules, for example `extension Date: Identifiable` in your app. If the SDK later adds the same conformance, there are two conformances of `Date` to `Identifiable` in the process. Which one a given call uses depends on where it was compiled, and dynamic casts become unpredictable. The bug appears only after an OS update, with no change on your side.

Since Swift 6, the compiler warns when a module adds such a conformance, and you write `@retroactive` (`extension Date: @retroactive Identifiable`) to acknowledge it and silence the warning. My preferences, in order: conform your own type to the external protocol, add the conformance to a wrapper type, or for a protocol you own, conform the external type. I only accept an external-to-external conformance in an app target, never in a library others consume.

### Q13. What are isolated conformances in Swift 6.2, and what problem do they solve?

An isolated conformance is a protocol conformance that is itself bound to a global actor, written `extension Model: @MainActor SomeProtocol`. It was added in Swift 6.2 by SE-0470.

The problem: in Swift 6, a `@MainActor` class that wanted to conform to a non-isolated protocol such as `Equatable`, `Hashable` or a custom `Renderer` had awkward options. Its witnesses were main-actor isolated, but the protocol requirements were not, so you had to mark the witnesses `nonisolated` (and then they could not read main-actor state), or use a `@preconcurrency` conformance, which replaces the compile-time check with a runtime one.

With an isolated conformance, the witnesses stay main-actor isolated, and the compiler instead restricts **where the conformance can be used**: only from code already on the main actor, and never in generic code that could run elsewhere, for example code requiring `T: Sendable` or running in a detached task. Misuse is a compile-time error rather than a data race.

In app targets that use Swift 6.2 approachable concurrency, conformances of main-actor types are inferred as isolated, so most UI code just writes `extension ViewModel: Equatable` and it works. The full rules belong to the Concurrency section; for protocol design, the key point is that a conformance can now carry isolation.

### Q14. How would you design a protocol-based networking layer for a modular app?

I separate three concerns and give each a small protocol only where a seam is useful.

1. **Transport:** `protocol HTTPClient: Sendable { func send(_ request: URLRequest) async throws -> (Data, URLResponse) }`. `URLSession` conforms through a one-line extension. Decorators that also conform add cross-cutting behaviour: an authenticating client that injects and refreshes tokens (backed by an actor to serialise refreshes), a retrying client, a logging client. Composition of decorators replaces a base class with hooks.
2. **Endpoints:** a value type describing a request, `struct Endpoint<Response: Decodable> { var path: String; var method: HTTPMethod; var query: [URLQueryItem] }`, so each feature defines endpoints as data, and the response type travels with the endpoint.
3. **API client:** a struct with a generic `func send<R>(_ endpoint: Endpoint<R>) async throws -> R` that builds the request, calls the transport, validates the status and decodes. Feature modules depend on the protocol module only; the app target wires the concrete client.

Tests stub `HTTPClient` and assert on the request built for each endpoint, plus decoding with fixture JSON. Typed errors (Swift 6 typed throws or a domain error enum) keep error handling explicit.

> [!SENIOR]
> The trade-off I name: one generic `send` method keeps the protocol surface tiny, but it means features cannot mock per-endpoint easily. For features with complex flows, I add a feature-level repository protocol on top (`ProductsRepository`) that view models depend on, and keep the HTTP protocol as an implementation detail of the data layer.

### Q15. A large codebase has hundreds of protocols, most with a single conformer and a mock. How would you clean this up as a lead?

First I would measure and classify rather than delete. I would list protocols with one production conformer and check what they protect: is there a test that uses the mock meaningfully, a module boundary, or a platform dependency? Protocols at real seams stay.

For the rest, I would propose a guideline the team agrees on: introduce a protocol for I/O and platform services, for module boundaries where a feature must not depend on an implementation module, and for genuine polymorphism. Do not introduce one just to mock a pure, fast, deterministic type; test it directly. For small dependencies, a struct of closures is a lighter seam.

Then I would migrate incrementally, folding protocols into their single implementation as part of normal feature work, never as a big-bang refactor, and track build time and test runtime, since fewer existentials and witness tables can also improve compile times and runtime performance through specialisation.

> [!SENIOR]
> The people side matters as much as the code. Many of these protocols exist because a previous guideline said "everything must be mockable". I would explain the cost in navigation, review time and indirection with concrete examples from our own code, run the change past the engineers who wrote the original guideline, and pair the cleanup with better test doubles at the seams that remain, so testability is not perceived as going down.

## Problem solving

### Problem 1: Fix the hierarchy so subclasses can customise behaviour

The team reports that `AnalyticsEvent` subclasses never send their custom name. Find the cause and fix it.

```swift
protocol Trackable {
    var eventName: String { get }
}

extension Trackable {
    var eventName: String { String(describing: type(of: self)) }
}

class AnalyticsEvent: Trackable {}

final class PurchaseEvent: AnalyticsEvent {
    var eventName: String { "purchase_completed" }
}

func send(_ event: any Trackable) { print("send", event.eventName) }
send(PurchaseEvent())   // prints "send PurchaseEvent", expected "send purchase_completed"
```

#### Solution

```swift
protocol Trackable {
    var eventName: String { get }
}

extension Trackable {
    var eventName: String { String(describing: type(of: self)) }
}

class AnalyticsEvent: Trackable {
    // Implement the requirement in the base class so it becomes the witness,
    // dispatched through the class vtable and overridable by subclasses.
    var eventName: String { String(describing: type(of: self)) }
}

final class PurchaseEvent: AnalyticsEvent {
    override var eventName: String { "purchase_completed" }
}

func send(_ event: any Trackable) { print("send", event.eventName) }
send(PurchaseEvent())   // send purchase_completed
```

`AnalyticsEvent` relied on the protocol extension default, so the witness table for `AnalyticsEvent: Trackable` pointed at the default. `PurchaseEvent` inherited that conformance; its own `eventName` was a new property, not a witness and not an override, so calls through `any Trackable` never reached it. Implementing the property in the base class makes the class's own property the witness, and the witness calls it through the vtable, so the subclass `override` is honoured. The compiler now also requires `override`, which documents the intent.

### Problem 2: Make a generic cache conditionally Codable and Sendable

Write `struct Cache<Key: Hashable, Value>` that stores values with expiry dates. It should be `Codable` when both `Key` and `Value` are `Codable`, `Sendable` when both are `Sendable`, and have a `purgeExpired(now:)` method. Add a `totalSize` property only when `Value` is `Data`.

#### Solution

```swift
import Foundation

struct Cache<Key: Hashable, Value> {
    struct Entry {
        var value: Value
        var expiresAt: Date
    }

    private(set) var entries: [Key: Entry] = [:]

    mutating func insert(_ value: Value, for key: Key, ttl: TimeInterval, now: Date = .now) {
        entries[key] = Entry(value: value, expiresAt: now.addingTimeInterval(ttl))
    }

    func value(for key: Key, now: Date = .now) -> Value? {
        guard let entry = entries[key], entry.expiresAt > now else { return nil }
        return entry.value
    }

    mutating func purgeExpired(now: Date = .now) {
        entries = entries.filter { $0.value.expiresAt > now }
    }
}

// Conditional conformances: synthesis works because each stored property conforms under the condition.
extension Cache.Entry: Codable where Value: Codable {}
extension Cache: Codable where Key: Codable, Value: Codable {}

extension Cache.Entry: Sendable where Value: Sendable {}
extension Cache: Sendable where Key: Sendable, Value: Sendable {}

// Constrained extension: only available for Data values.
extension Cache where Value == Data {
    var totalSize: Int { entries.values.reduce(0) { $0 + $1.value.count } }
}

var cache = Cache<String, Data>()
cache.insert(Data(count: 10), for: "a", ttl: 60)
cache.insert(Data(count: 5), for: "b", ttl: -1)   // already expired
cache.purgeExpired()
print(cache.totalSize)                              // 10
let encoded = try JSONEncoder().encode(cache)       // compiles: String and Data are Codable
```

Conditional conformance keeps the type general while unlocking capabilities only when they make sense. The nested `Entry` needs its own conditional conformances because synthesis requires every stored property to conform. `Sendable` conformances are declared explicitly because the compiler does not infer them for a generic struct whose stored values depend on an unconstrained parameter. `totalSize` uses a same-type constraint (`Value == Data`), so it does not exist on `Cache<String, Int>` at all.

### Problem 3: Replace a deep class hierarchy with protocols and composition

A legacy codebase has `BaseViewController` with subclasses `BaseListViewController` and `BaseFormViewController`, each adding loading indicators, error alerts and analytics. New screens need list behaviour plus error alerts but not analytics. Sketch a protocol-based design that lets each screen opt into exactly the capabilities it needs.

#### Solution

```swift
import UIKit

@MainActor
protocol LoadingPresenting: UIViewController {
    var loadingView: UIActivityIndicatorView { get }
}

extension LoadingPresenting {
    func setLoading(_ isLoading: Bool) {
        if isLoading {
            if loadingView.superview == nil {
                view.addSubview(loadingView)
                loadingView.center = CGPoint(x: view.bounds.midX, y: view.bounds.midY)
            }
            loadingView.startAnimating()
        } else {
            loadingView.stopAnimating()
        }
    }
}

@MainActor
protocol ErrorPresenting: UIViewController {}

extension ErrorPresenting {
    func present(_ error: any Error, retry: (@MainActor () -> Void)? = nil) {
        let alert = UIAlertController(title: "Something went wrong",
                                      message: error.localizedDescription,
                                      preferredStyle: .alert)
        if let retry {
            alert.addAction(UIAlertAction(title: "Retry", style: .default) { _ in retry() })
        }
        alert.addAction(UIAlertAction(title: "OK", style: .cancel))
        present(alert, animated: true)
    }
}

@MainActor
protocol ScreenTracking {
    var screenName: String { get }
    var analytics: any AnalyticsTracking { get }
}

extension ScreenTracking {
    func trackAppearance() { analytics.track("screen_view", ["name": screenName]) }
}

protocol AnalyticsTracking {
    func track(_ event: String, _ properties: [String: String])
}

// A screen opts into exactly what it needs.
final class OrdersViewController: UIViewController, LoadingPresenting, ErrorPresenting {
    let loadingView = UIActivityIndicatorView(style: .large)

    func reload() {
        setLoading(true)
        Task {
            defer { setLoading(false) }
            do {
                // let orders = try await repository.orders()
            } catch {
                present(error) { [weak self] in self?.reload() }
            }
        }
    }
}
```

Each capability is a small protocol with a default implementation. A protocol with a superclass requirement (`protocol P: UIViewController`) can use `view` and `present` in its extensions, and marking it `@MainActor` keeps those extensions on the main actor under Swift 6 checking. Screens compose capabilities instead of inheriting all of them, so adding analytics to one screen does not affect others. The extension methods here are deliberately not requirements, because screens should not customise how an alert is built; if they need to, add the method to the protocol. In SwiftUI, the same idea is expressed with view modifiers rather than protocols.

## Recap

- A protocol is a contract of requirements; structs, enums, classes and actors can conform, any number of times.
- Each conformance has a witness table with one entry per requirement, chosen when the conformance is declared.
- Methods only in a protocol extension are statically dispatched: through `any P` or generics the extension version runs. Declare customisable methods in the protocol body.
- A base class that relies on a default cannot have subclasses override it through the protocol; implement it in the base class.
- Use `AnyObject` protocols for weak delegates; use `&` to compose small protocols at the point of use.
- Conditional conformance makes generic types conform only when their arguments do; constrained extensions add members under `where` clauses, most specific wins.
- Retroactive conformance of external types to external protocols needs `@retroactive` and is best avoided in libraries.
- Swift 6.2 isolated conformances (`@MainActor Equatable`) let actor-isolated types conform safely; approachable concurrency infers them.
- Prefer a hybrid: inherit from framework classes, compose your own types with protocols, introduce protocols only at real seams for DI and testing.
