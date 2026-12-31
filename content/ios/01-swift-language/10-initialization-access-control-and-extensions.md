---
title: Initialisation, Access Control and Extensions
summary: Two-phase class initialisation, initialiser inheritance, lazy and observed properties, static versus class members, access levels including package, what extensions cannot do, and synthesised conformances.
level: core
tags: [swift, initializers, access-control, extensions, lazy, property-observers, codable, modules]
checked: 2026-12-23
---

## Overview

Initialisation is where Swift's safety guarantees are enforced: every stored property must have a value before the instance is used, and a subclass can never observe its own properties uninitialised. The rules (designated and convenience initialisers, two-phase initialisation, `required`, initialiser inheritance) look bureaucratic until you see the Objective-C bug they prevent.

Access control and extensions decide the shape of your modules: what is API, what is an implementation detail, what tests can reach, and what other modules can subclass or override. Synthesised `Equatable`, `Hashable` and `Codable` conformances sit at the intersection: they depend on where you declare things.

Interviewers use this topic for quick fundamentals ("why do I have to write `required init?(coder:)`?") and for senior design questions ("how do you structure access in a modular app?"). Expect at least one "what does this print" about property observers or initialisation order.

## How it works under the hood

### Struct initialisers

A struct gets a **memberwise initialiser** for free, with parameters for each stored property in declaration order. Properties with default values become parameters with default arguments (Swift 5.1). Its access level is `internal`, or lower if a property it takes as a parameter is `private` or `fileprivate`. Since Swift 6.4 (SE-0502), a `private` property that has an initial value is left out of the parameters, so it no longer makes the whole initialiser private. The memberwise initialiser is never `public`, so a public struct in a framework needs an explicit public initialiser.

Declaring any initialiser in the struct's **main body** removes the memberwise one. Declaring it in an **extension** keeps it. Struct initialisers may delegate with `self.init(...)`, and must initialise every stored property before `self` is used.

### Designated and convenience initialisers

Classes have two kinds:

- **Designated** initialisers fully initialise the properties introduced by their class and call a designated initialiser of the **immediate superclass**.
- **Convenience** initialisers (marked `convenience`) must call another initialiser of the **same class**, and the chain must end in a designated one.

```mermaid
flowchart BT
  C1["Subclass convenience init"] -- "self.init" --> D1["Subclass designated init"]
  D1 -- "super.init" --> D2["Superclass designated init"]
  C2["Superclass convenience init"] -- "self.init" --> D2
  D2 -- "super.init" --> D3["Root class designated init"]
```

Delegation goes **across** within a class (convenience to designated) and **up** across classes (designated to the superclass's designated).

### Two-phase initialisation

Swift initialises a class instance in two phases:

**Phase 1, bottom-up.** The designated initialiser of the most derived class sets all the stored properties it introduces, then calls `super.init`. The superclass does the same, up to the root. When the root finishes, every stored property in the whole hierarchy has a value.

**Phase 2, top-down.** Control returns down the chain. Each initialiser can now use `self`: call methods, read properties, pass `self` to other objects, and customise inherited properties.

The compiler enforces four safety checks:

1. A designated initialiser must initialise all its class's own stored properties **before** calling `super.init`.
2. It must call `super.init` **before** assigning to an inherited property (otherwise the superclass would overwrite it).
3. A convenience initialiser must delegate **before** assigning any property.
4. No instance method call, read of an inherited property or use of `self` as a value before phase 1 is complete. (Reading a stored property of your own class that you have already set is allowed.)

```mermaid
sequenceDiagram
  participant Sub as ProfileViewController init
  participant Base as UIViewController init
  participant Root as NSObject init
  Sub->>Sub: Phase 1: set viewModel, analytics
  Sub->>Base: super.init nibName bundle
  Base->>Base: Phase 1: set own state
  Base->>Root: super.init
  Root-->>Base: all storage initialised
  Base-->>Sub: Phase 2: Base customises
  Sub->>Sub: Phase 2: title = ..., observe, configure
```

Why it matters: in Objective-C, `alloc` zero-fills memory and `[super init]` can call a method that a subclass overrides. That override then runs while the subclass's own state is still zero or `nil`. Swift's order (subclass fields first, then `super.init`) and check 4 make that impossible: by the time any overridable method can run, every property in the hierarchy has its real value.

### Initialiser inheritance

Unlike Objective-C, Swift subclasses do **not** inherit superclass initialisers by default, because a superclass initialiser would leave the subclass's new properties uninitialised. Two automatic rules apply, assuming every new stored property has a default value:

1. If the subclass defines **no designated initialisers**, it inherits all of the superclass's designated initialisers.
2. If the subclass provides **all** of the superclass's designated initialisers (by rule 1 or by overriding them all), it also inherits all of the superclass's convenience initialisers.

### `required` and failable initialisers

`required init` forces every subclass to implement (or inherit) that initialiser. It exists so that code creating instances through a metatype, `type.init(...)`, is guaranteed to work for any subclass. `NSCoding`'s `init?(coder:)` is required in `UIView` and `UIViewController`, which is why a subclass that adds a designated initialiser must also write `required init?(coder:)`, often as `fatalError` if the class is never used from a storyboard. Protocol initialiser requirements on non-final classes must also be satisfied by `required` initialisers, which is why `init(from decoder:)` is `required` in a non-final `Decodable` class.

A **failable** initialiser, `init?`, can `return nil`; it produces an optional. Enums with raw values get `init?(rawValue:)`. A failable initialiser can delegate to a non-failable one, and a subclass may override a failable initialiser with a non-failable one, but not the reverse. `init!` produces an implicitly unwrapped optional and is mostly seen in imported Objective-C APIs.

### `lazy`, global and static storage

A `lazy var` is a stored property whose initial value expression runs on first access, as an `Optional` behind the scenes. Rules: only `var`, not on `let`; in a struct, the first access mutates, so you cannot read a lazy property on a `let` struct instance; and **`lazy` is not thread-safe**: two threads touching it first at the same time can both run the initialiser.

Global variables and `static` stored properties are also lazily initialised, but **thread-safely**: the runtime uses `swift_once` (built on `dispatch_once` on Apple platforms), so the initialiser runs exactly once even under contention. That is why `static let shared = Service()` is a safe singleton. In Swift 6 mode, a global or static `var` must be isolated (for example `@MainActor`) or `nonisolated(unsafe)`; a `static let` of a `Sendable` type is fine.

### Property observers

`willSet` (with `newValue`) and `didSet` (with `oldValue`) run around every assignment to a stored property, except:

- assignments inside the **declaring class's own initialiser** do not trigger them, because the object is not fully formed;
- in a **subclass** initialiser, after `super.init`, assigning an inherited property **does** trigger the superclass's observers.

Passing an observed property as `inout` uses copy-in copy-out: the observers fire once, when the function returns. Since Swift 5.3 (SE-0268), a `didSet` that does not reference `oldValue` no longer calls the getter to fetch it, and if there is no `willSet` either, the value is modified in place, which avoids copying large arrays.

### `static` versus `class`

On a class, `static func` and `static var` are type members that **cannot be overridden** (they are effectively `final`). `class func` and `class var` are type members that **can** be overridden by subclasses; `class var` must be computed, because class stored properties are not supported. Structs and enums only have `static`. Protocols declare type requirements with `static`, and a class can satisfy them with either.

### Access levels

| Level | Visible to | Subclass and override outside the module |
| --- | --- | --- |
| `open` | Any module that imports it | Yes, classes and class members only |
| `public` | Any module that imports it | No |
| `package` (Swift 5.9) | Modules in the same package | No |
| `internal` (default) | The whole module | No |
| `fileprivate` | The source file | No |
| `private` | The enclosing declaration, plus its extensions in the same file | No |

Rules that follow from "nothing can expose something less visible":

- a property, function or subscript cannot be more visible than the types in its signature;
- a tuple or function type's level is the lowest of its parts;
- protocol requirements take the protocol's access level, and conforming members must be at least that visible (unless the conformance itself is less visible);
- `private(set)` and `public internal(set)` make the setter less visible than the getter;
- the default memberwise initialiser is `internal` at most.

`package` (SE-0386) fills the gap between `internal` and `public` for modular codebases: a networking module can expose helpers to sibling modules in the same SwiftPM package without making them part of the public API. Xcode passes the package name for SwiftPM packages, and app targets can set one with the `-package-name` compiler flag.

`@testable import` (in builds with testability enabled, usually Debug) gives a test target access to `internal` declarations, and treats `public` classes as `open` for subclassing. It never exposes `private` or `fileprivate`.

Access control also helps the optimiser: `private`, `fileprivate` and `internal` (with whole-module optimisation) let the compiler see every possible override and devirtualise calls.

### What extensions can and cannot do

Extensions can add computed properties, methods, initialisers (convenience initialisers only, for classes), subscripts, nested types, protocol conformances (including conditional conformances with `where`), and default implementations for protocols.

They cannot:

- add **stored properties**: a type's memory layout is fixed when the type is compiled, and an extension in another module cannot change the size of instances that already exist. Workarounds: a wrapper type, a side table keyed by `ObjectIdentifier`, or Objective-C associated objects on `NSObject` subclasses.
- add **designated initialisers** or a **deinit** to classes;
- **override** existing Swift methods (only `@objc` members of `NSObject` subclasses, through message dispatch);
- add property observers to existing properties.

Conforming a type you do not own to a protocol you do not own (both from other modules) is a **retroactive conformance**. If the owning module later adds the same conformance, behaviour becomes ambiguous. Since Swift 6 (SE-0364) the compiler warns unless you write `extension Date: @retroactive Identifiable`, making the risk explicit.

### Synthesised `Equatable`, `Hashable` and `Codable`

The compiler synthesises conformances when you declare them in the type's declaration or in an extension **in the same file**:

| Conformance | Structs | Enums | Classes |
| --- | --- | --- | --- |
| `Equatable` | All stored properties `Equatable` | All associated values `Equatable`; enums without payloads get it automatically | Never synthesised |
| `Hashable` | All stored properties `Hashable` | All associated values `Hashable`; automatic without payloads | Never synthesised |
| `Comparable` | Not synthesised | Cases in declaration order, no raw type, payloads must be `Comparable` (Swift 5.3) | Never |
| `Codable` | All stored properties `Codable` | Raw-value enums; enums with associated values since Swift 5.5 | Synthesised for the class's own stored properties |

Synthesised `Hashable` feeds every stored property into the hasher in `hash(into:)`. If you write a custom `==` that ignores some properties, you must also write `hash(into:)` consistent with it: equal values must have equal hashes.

For classes, synthesised `Codable` only covers properties declared in that class. A subclass of a `Codable` class that adds properties does not get them encoded unless it implements `encode(to:)` and `init(from:)` itself, a common and silent bug.

## Code examples

### Two-phase initialisation in a view controller

```swift
import UIKit

final class ProfileViewController: UIViewController {
    private let viewModel: ProfileViewModel
    private let analytics: Analytics
    private lazy var header = ProfileHeaderView()     // created on first access, main thread only

    init(viewModel: ProfileViewModel, analytics: Analytics) {
        // Phase 1: own stored properties first.
        self.viewModel = viewModel
        self.analytics = analytics
        super.init(nibName: nil, bundle: nil)
        // Phase 2: self is fully initialised.
        title = viewModel.displayName                 // inherited property, after super.init
        analytics.track("profile_init")
    }

    @available(*, unavailable, message: "Use init(viewModel:analytics:)")
    required init?(coder: NSCoder) {
        fatalError("init(coder:) is not supported")
    }

    override func viewDidLoad() {
        super.viewDidLoad()
        view.addSubview(header)
    }
}

@MainActor final class ProfileViewModel { let displayName = "Ana" }
final class Analytics { func track(_ event: String) {} }
final class ProfileHeaderView: UIView {}
```

`required init?(coder:)` is needed because the class adds a designated initialiser, so it no longer inherits `UIViewController`'s, and `init(coder:)` is required. Marking it unavailable makes any direct call in Swift code a compile-time error. It cannot stop a storyboard, which calls the initialiser at run time and hits the `fatalError`.

### Keeping the memberwise initialiser while adding a validating one

```swift
import Foundation

struct Money: Equatable, Hashable, Codable {
    var amountInMinorUnits: Int
    var currency: String
}

extension Money {
    // In an extension, so Money(amountInMinorUnits:currency:) still exists.
    init?(decimal: Decimal, currency: String) {
        guard currency.count == 3 else { return nil }
        var value = decimal * 100
        var rounded = Decimal()
        NSDecimalRound(&rounded, &value, 0, .bankers)
        self.init(amountInMinorUnits: NSDecimalNumber(decimal: rounded).intValue,
                  currency: currency.uppercased())
    }
}

let a = Money(amountInMinorUnits: 1250, currency: "EUR")
let b = Money(decimal: 12.5, currency: "eur")
print(a == b)    // true
```

`Money` gets synthesised `Equatable`, `Hashable` and `Codable` because every stored property conforms.

### Initialiser inheritance in practice

```swift
class Request {
    let path: String
    var timeout: Double

    init(path: String, timeout: Double) {
        self.path = path
        self.timeout = timeout
    }

    convenience init(path: String) { self.init(path: path, timeout: 30) }
}

// Rule 1: no designated inits, all new properties have defaults:
// inherits init(path:timeout:) and therefore also init(path:).
final class AuthenticatedRequest: Request {
    var token: String? = nil
}

// Overrides every designated init, so it inherits the convenience init too (rule 2).
final class RetryingRequest: Request {
    var retries = 3
    override init(path: String, timeout: Double) {
        super.init(path: path, timeout: timeout * 2)
    }
}

let r1 = AuthenticatedRequest(path: "/me")      // inherited convenience init
let r2 = RetryingRequest(path: "/feed")         // convenience -> overridden designated
print(r2.timeout)                               // 60.0
```

### Access levels across modules in one package

```swift
// Package: AppCore. Module: Networking
import Foundation

public struct HTTPClient: Sendable {
    public init() {}                                       // needed: memberwise init is internal
    public func send(_ request: Endpoint) async throws -> Data {
        try await transport.perform(request.urlRequest(baseURL: baseURL))
    }
    package var baseURL = URL(string: "https://api.example.com")!   // other modules in AppCore
    var transport = URLSessionTransport()                             // Networking only
}

public struct Endpoint: Sendable {
    public let path: String
    public init(path: String) { self.path = path }
    package func urlRequest(baseURL: URL) -> URLRequest {
        URLRequest(url: baseURL.appending(path: path))
    }
}

struct URLSessionTransport: Sendable {
    func perform(_ request: URLRequest) async throws -> Data {
        try await URLSession.shared.data(for: request).0
    }
}
```

A feature module in the same package can read `client.baseURL` for debugging tools; an app or another package that imports `Networking` sees only `HTTPClient()`, `send(_:)` and `Endpoint`.

### The `Codable` subclass trap

```swift
import Foundation

class Animal: Codable {
    var name: String
    init(name: String) { self.name = name }
}

class Dog: Animal {
    var breed: String = "unknown"           // ❌ not encoded: synthesis covered Animal only
}

let data = try JSONEncoder().encode(Dog(name: "Rex"))
print(String(decoding: data, as: UTF8.self))   // {"name":"Rex"}
```

Fixes: prefer composition or `final` value types for models, or implement `encode(to:)` and `required init(from:)` in the subclass and call `super`.

## Pitfalls and interview traps

> [!TRAP]
> "A struct always has a memberwise initialiser." Only until you declare an initialiser in its main body. Put custom initialisers in an extension to keep it. And it is never `public`: a public struct in a framework is not constructible by clients until you write a public `init`.

> [!TRAP]
> "Property observers always fire." Not for assignments in the declaring class's own initialiser. They do fire for inherited properties assigned in a subclass initialiser after `super.init`.

> [!WARNING]
> `lazy var` is not thread-safe. Two threads reading it for the first time can both run the initialiser and one result is lost. Use a `static let`, a lock, or actor isolation for shared lazy state.

> [!TRAP]
> "`private` means only this type." Since Swift 4, `private` members are also visible to extensions of the same type **in the same file**. They are not visible to other types in that file; that is `fileprivate`.

> [!TRAP]
> "`public` lets other modules subclass my class." Only `open` does. `public` classes can be used but not subclassed outside the module, and `public` methods cannot be overridden there.

> [!WARNING]
> Writing a custom `==` without a matching `hash(into:)` breaks `Set` and `Dictionary`: two equal values can land in different buckets, so lookups fail or duplicates appear.

> [!TRAP]
> "Extensions can't add stored properties because Swift forgot to implement it." It is a layout constraint: instance sizes are fixed when the type is compiled, possibly in another module that has already shipped.

## Interview questions

### Q1. What initialisers does a struct get for free, and when do you lose them?

A struct gets a memberwise initialiser with a parameter per stored property, in declaration order. Since Swift 5.1, properties with default values become parameters with default arguments, so `struct Config { var retries = 3; var url: URL }` can be created with `Config(url: u)`. If every property has a default, it also gets `init()`.

You lose the memberwise initialiser as soon as you declare any initialiser in the struct's main body. Declaring custom initialisers in an extension keeps it. Its access level is `internal`, or `fileprivate`/`private` if a property it takes as a parameter is that restricted, and it is never `public`. Before Swift 6.4, one `private var retryCount = 0` was enough to make the whole initialiser private; since SE-0502, private properties with an initial value are simply left out. A public struct in a framework therefore needs an explicit `public init`, a frequent surprise when extracting code into a module: everything compiles in the app, then the new module's clients cannot construct the type.

### Q2. What is the difference between designated and convenience initialisers, and what are the delegation rules?

A **designated** initialiser is a primary one: it initialises every stored property introduced by its class and then calls a designated initialiser of the immediate superclass. A **convenience** initialiser is secondary: it must call another initialiser of the same class, and the chain must end in a designated one.

The three rules:

1. A designated initialiser must call a designated initialiser of its immediate superclass.
2. A convenience initialiser must call another initialiser from the same class.
3. A convenience initialiser must ultimately call a designated initialiser.

Short form: designated initialisers delegate **up**, convenience initialisers delegate **across**. Convenience initialisers are useful for defaults and alternative inputs (`init(hex:)` on a colour type), while all real setup stays in a small number of designated ones. Structs do not have this split; any struct initialiser can delegate with `self.init`.

### Q3. Explain two-phase initialisation and the problem it solves.

Phase 1 runs bottom-up: the most derived class's designated initialiser sets the stored properties its class introduces, then calls `super.init`; each superclass does the same up to the root. At the end of phase 1, every stored property in the hierarchy has a value. Phase 2 runs top-down as the calls return: each initialiser may now use `self`, call methods and adjust inherited properties.

The compiler enforces it: you cannot call `super.init` before setting your own properties, cannot assign inherited properties before `super.init`, and cannot use `self` (method calls, reads of inherited properties, capturing it in closures) until phase 1 is complete.

The problem it solves is the Objective-C pattern where `[super init]` calls a method that the subclass overrides, and the override runs while the subclass's ivars are still zero. In Swift, by the time any overridable method can run, all properties of all classes are initialised with real values. Without default zeroing, that is also what makes non-optional properties sound.

### Q4. Why must a `UIView` or `UIViewController` subclass implement `required init?(coder:)`?

`UIView` and `UIViewController` conform to `NSCoding`, whose `init?(coder:)` is a protocol requirement. A non-final class must satisfy an initialiser requirement with a `required` initialiser, so every subclass has to provide it too. Normally a subclass inherits it automatically (rule 1 of initialiser inheritance: if you declare no designated initialisers, you inherit all of them). As soon as you add your own designated initialiser, say `init(viewModel:)`, you stop inheriting the superclass's designated initialisers, so you must implement `init?(coder:)` yourself.

If the class is never loaded from a storyboard or nib, the usual implementation is `fatalError`. Better, mark it `@available(*, unavailable)` so the compiler stops anyone from calling it directly (a storyboard would still crash at run time). If the class is used in storyboards, implement it properly: set default values for your properties and call `super.init(coder:)`, then inject dependencies later, which is one reason many teams avoid storyboards for screens with dependencies.

### Q5. When does a subclass inherit its superclass's initialisers?

By default it does not, because a superclass initialiser cannot initialise the subclass's new properties. Two rules give automatic inheritance, provided all new stored properties have default values:

1. If the subclass defines no designated initialisers, it inherits all of the superclass's designated initialisers.
2. If the subclass implements all of the superclass's designated initialisers, either by inheriting them through rule 1 or by overriding every one of them, it also inherits all of the superclass's convenience initialisers.

So a subclass that only adds `var token: String? = nil` can be created with every superclass initialiser. A subclass that overrides just one of two designated initialisers loses both the other designated one and all convenience initialisers. This is a common reason for "missing argument" errors after adding an initialiser to a subclass.

### Q6. How do failable initialisers work, and what are the overriding rules?

`init?` returns an optional instance and may `return nil` at any point, for invalid input such as a malformed identifier or an unknown raw value. Enums with raw values get `init?(rawValue:)` automatically. In a class, a failable initialiser can fail before or after delegating; if it fails, the partially initialised instance is cleaned up.

Delegation: a failable initialiser can delegate to a non-failable one, and to another failable one (propagating `nil`). A non-failable initialiser can delegate to a failable one only by force-unwrapping, `self.init(...)!`.

Overriding: a subclass may override a failable superclass initialiser with a **non-failable** one (narrowing the result), but not a non-failable one with a failable one. `init!` produces an implicitly unwrapped optional, mostly seen in imported Objective-C.

In modern code I prefer `throws` initialisers when the caller needs to know **why** construction failed, and `init?` when there is one obvious reason, like parsing.

### Q7. What does this print?

```swift
class Base {
    var value = 0 {
        didSet { print("Base didSet \(oldValue) -> \(value)") }
    }
    init() { value = 1 }
}

class Sub: Base {
    override init() {
        super.init()
        value = 2
    }
}

let s = Sub()
s.value = 3
```

Output:

```bash
Base didSet 1 -> 2
Base didSet 2 -> 3
```

The assignment `value = 1` in `Base.init` does not trigger `didSet`, because observers do not run for assignments in the declaring class's own initialiser. In `Sub.init`, after `super.init()`, the instance is fully initialised and `value` is an inherited property, so assigning it triggers `Base`'s observer: `1 -> 2`. The later assignment from outside triggers it again: `2 -> 3`.

### Q8. How does `lazy` work, and what are its pitfalls?

A `lazy var` stores an optional internally. The first read runs the initial value expression, stores the result and returns it; later reads return the stored value. The expression can use `self`, which is why `lazy` is common for views and formatters that depend on other properties.

Pitfalls:

- **Not thread-safe**: concurrent first access can run the initialiser twice. Under Swift 6 strict concurrency, `lazy` properties on non-isolated shared classes are flagged anyway.
- **Mutating in structs**: the first read mutates storage, so you cannot read a lazy property on a `let` struct, and every read counts as a mutating access for exclusivity.
- **Only `var`**, and no `lazy let`.
- **No reset**: once computed, it stays until the instance dies. If inputs change, it becomes stale.
- **Captures**: a lazy closure property that captures `self` strongly, `lazy var handler = { self.doWork() }`, creates a retain cycle.

For shared, thread-safe lazy state use a `static let`, which the runtime initialises exactly once.

### Q9. Why is `static let shared = Service()` thread-safe while `lazy var` is not?

Global variables and static stored properties are initialised lazily on first access, and the compiler wraps the initialisation in `swift_once`, which uses `dispatch_once` on Apple platforms. That guarantees the initialiser runs exactly once, even when several threads access the property simultaneously; the others block until it finishes.

`lazy var` on an instance has no such guard: its storage is an optional checked and set without synchronisation, because adding a lock to every lazy instance property would be expensive and usually unnecessary.

In Swift 6 language mode there is an additional rule: a global or static **`var`** is shared mutable state and must be isolated to an actor (`@MainActor static var`) or explicitly marked `nonisolated(unsafe)`. A `static let` of a `Sendable` type is fine, because it is immutable after its one-time initialisation.

### Q10. What is the difference between `static` and `class` members?

Both declare type-level members. On a class, `static` members cannot be overridden by subclasses; they are effectively `class final`. `class` members can be overridden. `class var` must be a computed property, because Swift does not support class stored properties (only `static` stored properties, which are shared by the whole hierarchy rather than per subclass).

Structs, enums and actors only have `static`. In a protocol, type requirements are declared with `static`, and a class can satisfy them with either `static` (not overridable) or `class` (overridable).

```swift
class Theme {
    class var accent: String { "blue" }      // subclasses may override
    static let version = 2                   // shared, not overridable
}
final class DarkTheme: Theme {
    override class var accent: String { "purple" }
}
```

Dispatch follows: `static` calls are direct, `class` calls go through the metatype's vtable.

### Q11. Explain Swift's access levels, including `open` versus `public` and `package`.

From most to least visible: `open`, `public`, `package`, `internal` (the default), `fileprivate`, `private`.

- `open` and `public` both make a declaration visible to any importing module. Only `open` allows subclassing a class, or overriding a method, outside the defining module. That makes "this class is designed for inheritance" an explicit API decision.
- `package` (Swift 5.9) is visible to other modules in the same package. It lets you share helpers between modules of one codebase (networking, persistence, design system) without making them public API.
- `internal` is visible within the module.
- `fileprivate` is visible within the source file.
- `private` is visible within the enclosing declaration and its extensions in the same file.

Constraints: nothing can be more visible than the types it uses; the default memberwise initialiser is at most `internal`; setters can be narrowed with `private(set)`. Lower visibility also helps the optimiser devirtualise and remove unused code.

### Q12. What is the difference between `private` and `fileprivate`, and what does `@testable import` expose?

`private` restricts a member to the enclosing declaration and to extensions of that same type in the same file (since Swift 4). `fileprivate` makes it visible to everything in the file, including other types. Use `private` by default, and `fileprivate` when two types in one file genuinely collaborate, for example a view and its private helper type.

`@testable import MyModule` works when the module was compiled with testability enabled, which Xcode does for Debug by default. It makes `internal` declarations visible to the test target and treats `public` classes and members as `open`, so tests can subclass them. It never exposes `private` or `fileprivate`, so tests that need such members indicate either a design issue or a missing internal seam. Release builds usually do not enable testability, because it limits optimisation.

### Q13. What can't extensions do, and why can't they add stored properties?

Extensions cannot add stored properties, designated initialisers to classes, deinitialisers, or overrides of existing Swift methods, and cannot add observers to existing properties.

Stored properties are the fundamental restriction. An instance's size and field offsets are fixed when the type is compiled. An extension may live in a different module, compiled later, while instances are created by code that was compiled with the original layout. If an extension could add a field, existing code would allocate instances that are too small. The same reasoning applies to designated initialisers, which must initialise all storage.

Workarounds when you really need extra state: a wrapper or subclass you own, a side table such as a dictionary keyed by `ObjectIdentifier` (careful with lifetimes), or, for `NSObject` subclasses, Objective-C associated objects (`objc_setAssociatedObject`), which store values in a runtime-managed table outside the object's layout.

### Q14. What is a retroactive conformance and why does Swift 6 warn about it?

A retroactive conformance makes a type from another module conform to a protocol from another module, in a third module (yours): for example `extension Date: Identifiable` in an app, where both `Date` and `Identifiable` belong to other modules.

The risk is that the owner of either declaration can add the same conformance later. Then two conformances exist at run time, and which one is used becomes undefined: dynamic casts and generic code may pick either, and behaviour can differ between debug and release or between OS versions. It can also break silently when the framework adds its own conformance with different semantics, such as a different `id`.

Since Swift 6 (SE-0364), the compiler warns about such conformances unless you write `extension Date: @retroactive Identifiable`, which documents that you accept the risk. The safer alternatives are a wrapper type you own, or conforming your own type instead.

### Q15. When does Swift synthesise `Equatable`, `Hashable` and `Codable`, and what are the traps?

The compiler synthesises them when you declare the conformance in the type's declaration or in an extension in the same file, and all relevant members conform:

- structs: `Equatable` and `Hashable` if all stored properties conform; `Codable` likewise;
- enums: without associated values, `Equatable` and `Hashable` automatically; with associated values, when declared and all payloads conform; `Comparable` by case order when declared and there is no raw type (Swift 5.3); `Codable` for raw-value enums and, since Swift 5.5, enums with associated values;
- classes: never `Equatable` or `Hashable`; `Codable` only for the class's own stored properties.

Traps: a custom `==` that ignores a field needs a matching `hash(into:)`; adding one non-`Codable` property turns off synthesis for the whole type, and the error appears on the type rather than on that property; a `Codable` subclass does not encode its own new properties; and reordering enum cases changes synthesised `Comparable` order. For API models, I make `CodingKeys` explicit so renaming a Swift property does not change the JSON contract.

### Q16. How would you use access control to shape a modular app's architecture?

Access control is how module boundaries become real. My defaults:

- **Feature modules** expose a tiny public surface: an entry point (a view or a coordinator factory) and its dependency protocol. Everything else is `internal`. Other features cannot reach into its view models, so refactors stay local.
- **Interface and implementation split**: a `ProfileInterface` module with public protocols and models, and a `ProfileImplementation` module that depends on it. Features depend on interfaces only, which keeps build graphs shallow.
- **`package`** for code shared by sibling modules that should not be API for the app: test helpers, internal networking utilities, design system tokens.
- **`open` only by decision**: classes are `final` or `public`, never `open`, unless inheritance is part of the design.
- **Public initialisers explicitly**: since memberwise initialisers are internal, I review public value types for missing `public init`.
- **Tests** use `@testable import` sparingly; if most tests need internals, the module's public API is probably too thin or the seams are wrong.

> [!SENIOR]
> I also enforce it mechanically. A lint rule or CI check flags new `public` declarations in feature modules, and new modules start with everything internal. Visibility creep is how a modular codebase quietly becomes a monolith again, because every `public` symbol is a dependency someone will take.

## Problem solving

### Problem 1: Predict the output

```swift
class Counter {
    static var created = 0
    let id: Int
    lazy var label: String = {
        print("computing label for \(id)")
        return "Counter #\(id)"
    }()

    init() {
        Counter.created += 1
        id = Counter.created
        print("init \(id)")
    }
}

let a = Counter()
let b = Counter()
print(b.label)
print(b.label)
print(a.id, Counter.created)
```

#### Solution

```bash
init 1
init 2
computing label for 2
Counter #2
Counter #2
1 2
```

The static `created` is initialised once (to 0) on first access and incremented by each initialiser, so the instances get ids 1 and 2. Assigning `id` after reading `Counter.created` is fine because static members are not instance state, so phase 1 rules do not apply. The lazy `label` runs its closure on the first access only. `a.label` is never accessed, so its closure never runs. In Swift 6 mode, `static var created` must be isolated (for example `@MainActor`) or the compiler reports shared mutable state; in a single-threaded script it runs as shown.

### Problem 2: Fix a `Codable` class hierarchy that loses data

A team has `class Message: Codable { var id: String; var sentAt: Date }` and `class ImageMessage: Message { var imageURL: URL? }`. The server receives image messages without `imageURL`. Fix it two ways: minimal change, and the design you would prefer.

#### Solution

```swift
import Foundation

// Minimal fix: implement coding in the subclass and chain to super.
class Message: Codable {
    var id: String
    var sentAt: Date
    init(id: String, sentAt: Date) { self.id = id; self.sentAt = sentAt }
}

final class ImageMessage: Message {
    var imageURL: URL

    private enum CodingKeys: String, CodingKey { case imageURL }

    init(id: String, sentAt: Date, imageURL: URL) {
        self.imageURL = imageURL
        super.init(id: id, sentAt: sentAt)
    }

    required init(from decoder: any Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        imageURL = try container.decode(URL.self, forKey: .imageURL)
        try super.init(from: decoder)                  // phase 1 done before super
    }

    override func encode(to encoder: any Encoder) throws {
        try super.encode(to: encoder)
        var container = encoder.container(keyedBy: CodingKeys.self)
        try container.encode(imageURL, forKey: .imageURL)
    }
}

// Preferred design: value types and an enum payload, all synthesised.
struct ChatMessage: Codable, Hashable, Identifiable {
    enum Kind: Codable, Hashable {
        case text(String)
        case image(URL)
    }
    let id: String
    let sentAt: Date
    let kind: Kind
}
```

The subclass bug comes from synthesis covering only the properties declared in the class where the conformance is declared. The minimal fix follows two-phase initialisation: set `imageURL` first, then `super.init(from:)`. It also makes the URL non-optional: the optional is what let the original compile, because its `nil` default allowed the subclass to inherit `init(from:)`. `encode` calls `super` first so both share one keyed container. The preferred design avoids inheritance for data: a struct with an enum of kinds gets `Codable`, `Hashable` and exhaustive switching for free (enums with associated values are `Codable` since Swift 5.5), and adding a kind forces every `switch` to handle it.

### Problem 3: A public value type that clients can construct, with validation

You are moving `struct EmailAddress { let value: String }` into a framework. Clients must not be able to create invalid addresses, but your own module's tests need a cheap way to build fixtures.

#### Solution

```swift
import Foundation

public struct EmailAddress: Hashable, Sendable, CustomStringConvertible {
    public let value: String

    // Only public way in: validating, failable.
    public init?(_ raw: String) {
        let trimmed = raw.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        let parts = trimmed.split(separator: "@", omittingEmptySubsequences: false)
        guard parts.count == 2, !parts[0].isEmpty, parts[1].contains(".") else { return nil }
        value = trimmed
    }

    // Internal, unvalidated: for this module and @testable tests only.
    init(unchecked value: String) { self.value = value }

    public var description: String { value }
}

// Client module
// let email = EmailAddress("Ana@Example.com")        // Optional(ana@example.com)
// EmailAddress(value: "x")                            // ❌ memberwise init is internal and was replaced
```

Because the struct declares initialisers in its main body, it has no memberwise initialiser at all, and even if it did, that initialiser would be `internal`. The only public construction path validates. The `internal init(unchecked:)` gives the module and its `@testable` tests a fast path without widening the API. `Hashable` is synthesised from `value`, so two addresses that differ only by case or whitespace compare equal after normalisation.

## Recap

- Structs get a memberwise initialiser (internal at most) until you declare one in the main body; declare custom initialisers in an extension to keep it.
- Designated initialisers delegate up, convenience initialisers delegate across and end in a designated one.
- Two-phase initialisation sets all stored properties bottom-up before any `self` use top-down, preventing Objective-C's "override called on half-initialised object" bug.
- Subclasses inherit initialisers only by the two automatic rules; adding a designated initialiser to a `UIView` or `UIViewController` subclass forces `required init?(coder:)`.
- `lazy var` is per-instance and not thread-safe; global and static stored properties are initialised once with `swift_once`.
- Property observers do not fire for assignments in the declaring class's initialiser, but do for inherited properties set in a subclass after `super.init`.
- `static` type members cannot be overridden, `class` members can (computed only).
- Access levels: `open` (subclass outside), `public`, `package` (same package, Swift 5.9), `internal`, `fileprivate`, `private` (type plus same-file extensions).
- Extensions cannot add stored properties because type layout is fixed at compile time; mark retroactive conformances with `@retroactive`.
- `Equatable`, `Hashable` and `Codable` are synthesised for structs and enums (not `Equatable`/`Hashable` for classes); keep custom `==` and `hash(into:)` consistent and beware `Codable` subclasses.
