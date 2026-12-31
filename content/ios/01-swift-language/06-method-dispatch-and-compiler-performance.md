---
title: Method Dispatch and Compiler Performance
summary: Static, vtable, witness table and message dispatch, the protocol extension trap, what final, private and whole-module optimisation change, and how to find slow type checking.
level: advanced
tags: [swift, dispatch, vtable, witness-table, objc-runtime, optimisation, build-times]
checked: 2026-12-23
---

## Overview

A customer is charged twice for one order, although the payment class says that a payment is never retried. The first attempt had timed out on the phone after it reached the bank, and the app sent it again.

```swift
class Request {
    func send(retries: Int = 3) { /* ... */ }
}
final class PaymentRequest: Request {
    override func send(retries: Int = 0) { /* ... */ }   // never retry a payment
}

let queue: [Request] = [PaymentRequest()]
queue.forEach { $0.send() }   // PaymentRequest.send, with retries: 3
```

The call reaches the right method with the wrong number. The method is chosen at run time from the object, but the default value is filled in at compile time from the type that the array declares. One short call follows two rules, and you must know which part follows which.

Every method call in Swift is resolved in one of four ways: a direct call the compiler knows at build time, a lookup in a class's vtable, a lookup in a protocol witness table, or an Objective-C message send. Which one you get depends on **where** the method is declared and **what** the compiler can prove about the receiver, not on how the call looks in source.

Interviewers care for two reasons. First, dispatch explains more bugs like this one: a method in a protocol extension that a conforming type "overrides" but which is never called, a subclass implementation that is skipped, KVO that silently does nothing. Second, it is the foundation of performance work: `final`, `private`, whole-module optimisation and `@inlinable` all matter because they let the compiler turn dynamic calls into direct ones and then inline them.

The topic ends with the other side of compiler performance that seniors are expected to own: build times and type-checker slowness.

## How it works under the hood

### The four kinds of dispatch

| Kind | How the target is found | Cost | Can the optimiser inline? | Typical source |
| --- | --- | --- | --- | --- |
| **Static (direct)** | Address known at compile or link time | A plain `call` | Yes | Structs, enums, `final`, `private`, `static`, extensions of value types |
| **Vtable (table)** | Load the class metadata from the object, load the entry at a fixed offset, call it | Two loads and an indirect call | Only after devirtualisation | Non-final methods declared in a Swift class body |
| **Witness table** | Load the function pointer from the conformance's witness table | One load and an indirect call | Only after specialisation | Protocol requirements called through generics or existentials |
| **Message (objc_msgSend)** | Look up the selector in the class's method cache, then method lists, walking superclasses | Cache hit is fast; a miss is a hash lookup chain | No | `@objc dynamic`, Objective-C classes, `NSObject` APIs |

The direct cost difference between them is a few nanoseconds. What really matters is the "can the optimiser inline?" column: **only static calls can be inlined**, and inlining unlocks constant folding, dead code removal, ARC optimisation and vectorisation. A dynamic call is an optimisation barrier.

### Where a method is declared decides its default dispatch

| Declared in | Main declaration | Extension |
| --- | --- | --- |
| Struct or enum | Static | Static |
| Protocol requirement | Witness table | Not applicable |
| Protocol extension, not a requirement | Not applicable | **Static, based on the static type** |
| Swift class | Vtable | Static (cannot be overridden unless `@objc`) |
| `NSObject` subclass | Vtable for Swift callers, also exposed to Objective-C if `@objc` | Static unless marked `@objc`; `@objc` members in extensions use message dispatch |
| Anything marked `@objc dynamic` | Message | Message |
| `final` or `static` members | Static | Static |
| `private` or `fileprivate` class members | Static in optimised builds, once the compiler sees that nothing in the file overrides them | Static |

### Vtables

Each Swift class's metadata contains a vtable: an array of function pointers, one per overridable method, in declaration order, with subclasses appending their new methods and overwriting entries they override. A call such as `animal.speak()` compiles to:

1. load the isa (metadata pointer) from the object header;
2. load the function pointer at `speak`'s fixed offset in the vtable;
3. indirect call.

With library evolution enabled (a binary framework built for distribution), offsets are not fixed. Clients call a **dispatch thunk** exported by the framework, which does the lookup internally, so the framework can add methods without breaking clients.

### Witness tables

A **protocol witness table** exists per conformance (per type and protocol pair). It lists, for each requirement, the function that satisfies it, called the witness. Generic code receives the table as a hidden parameter; an existential carries it in its container. Calling a requirement loads the witness from the table.

The important subtlety: only **requirements** get a witness table entry. A method that exists only in a protocol extension has no entry, so the compiler dispatches it statically based on the static type of the receiver.

```mermaid
flowchart TD
  C["Call greeter.bye on a value"] --> D{"Is bye a protocol requirement?"}
  D -- "Yes" --> E["Look up bye in the witness table of the dynamic type"]
  E --> F["Conforming type's implementation runs"]
  D -- "No, only in a protocol extension" --> G{"Static type of greeter"}
  G -- "any Greeter or generic T: Greeter" --> H["Extension implementation runs"]
  G -- "Concrete type Person" --> I["Person's own method runs"]
```

The witness is chosen **when the conformance is declared**. If `class Dog: Animal` uses the protocol extension's default `speak()`, the witness table for `Dog: Animal` points at the default. A subclass `Puppy` that later declares its own `speak()` does not change that table, because `Puppy` inherits `Dog`'s conformance. Calls through the protocol still reach the default.

### Message dispatch and the Objective-C runtime

`objc_msgSend(receiver, selector, ...)` reads the class from the object, checks that class's method cache (a small hash table from selector to implementation), and on a miss searches the method lists up the superclass chain, then fills the cache. If nothing is found it goes through dynamic method resolution and message forwarding before raising "unrecognized selector".

Message dispatch is what makes the Objective-C runtime's tricks possible: method swizzling, KVO (which creates a hidden subclass at run time and swaps the object's isa), `NSProxy`, `respondsToSelector:`. Swift only uses it when asked:

- `@objc` exposes a member to Objective-C by generating a thunk with a selector. Swift callers **still** use the vtable or a direct call.
- `dynamic` (with `@objc`) forces Swift callers to go through `objc_msgSend` too, so swizzling and KVO see every call. KVO on a Swift property needs `@objc dynamic`.
- Since Swift 4 (SE-0160), members of `NSObject` subclasses are no longer implicitly `@objc`. You opt in per member or with `@objcMembers`.
- Since Swift 5, `dynamic` without `@objc` means native dynamic replacement, used by hot-reload style tooling (Xcode previews have relied on it), not Objective-C messaging.

### Devirtualisation: how the compiler turns dynamic into static

The optimiser removes dynamic dispatch whenever it can prove the target:

- **`final` and `private`**: a `final` method or class cannot be overridden, so calls are direct. `private` and `fileprivate` members cannot be overridden outside the file, so the compiler can infer `final` if nothing in the file overrides them.
- **Whole-module optimisation (WMO)**: with the whole module visible, an `internal` class with no subclasses in the module is effectively final (nothing outside the module can subclass it, since subclassing across modules needs `open`). WMO is the default for Release builds in Xcode.
- **Known concrete type**: `let d = Dog(); d.speak()` can be direct because the type is known right after construction.
- **Speculative devirtualisation**: for a likely type, the compiler emits "if isa is `Dog`, call `Dog.speak` directly (and inline it), else do the vtable call".
- **Generic specialisation**: cloning a generic function for a concrete type turns witness table calls into direct calls.

`public` classes are not `open` by default, so they cannot be subclassed outside the module either. Within the module, WMO still has to check for subclasses. Marking classes `final` remains the clearest signal, both to the compiler and to readers.

### Cross-module optimisation: `@inlinable`, `@usableFromInline`, `@frozen`

By default the body of a function is private to its module; other modules see only its signature and call it through a symbol. That blocks inlining and specialisation across module boundaries, which matters a lot in a modular app with many packages.

- `@inlinable` puts the function's body in the module's interface so clients can inline and specialise it. The body becomes part of the module's ABI: clients built against an older version keep the old body until rebuilt.
- `@usableFromInline` lets an `internal` declaration be referenced from `@inlinable` code without making it public API.
- `@frozen` (with library evolution) promises a struct's stored layout or an enum's cases will not change, so clients can access fields directly instead of through resilient accessors.

For source packages built together with the app (the common case for SwiftPM modules), recent toolchains can perform some cross-module optimisation automatically in optimised builds, but `@inlinable` is the explicit, guaranteed contract for hot generic code.

### Build times and the type checker

Swift's type checker solves constraints for each expression. Literals are polymorphic (`1` can be any `ExpressibleByIntegerLiteral`), operators like `+` have dozens of overloads, and closures without annotations add unknowns. The solver explores combinations, and in the worst case that is exponential. The symptoms are "the compiler is unable to type-check this expression in reasonable time" or one file that takes seconds.

Tools to find the slow parts:

| Tool | What it shows |
| --- | --- |
| `-Xfrontend -warn-long-expression-type-checking=200` (Other Swift Flags) | A warning on each expression that takes longer than 200 ms to type-check |
| `-Xfrontend -warn-long-function-bodies=200` | A warning on each function body over 200 ms |
| Product > Perform Action > Build With Timing Summary | Time per build phase and per task type |
| Build Timeline in the report navigator (Xcode 14+) | Parallelism and the critical path across targets |
| `-driver-time-compilation` | Per-file frontend timings |

Typical fixes: annotate types on literals and closures, split long expressions into named intermediates, avoid long chains of `??` and `+` mixing optionals and literals, give large array and dictionary literals an explicit type, and keep SwiftUI `body` properties small by extracting subviews. At the project level, module boundaries matter more than micro-fixes: smaller modules with explicit interfaces compile in parallel and rebuild less. The Swift 6.4 toolchain makes Swift Build, the build engine also used by Xcode, the default for Swift Package Manager; Xcode 27's unified `@ContentBuilder` is aimed at reducing SwiftUI type-checking time.

## Code examples

### All four kinds in one place

```swift
import Foundation

struct Point {
    var x = 0.0
    func length() -> Double { (x * x).squareRoot() }   // static
}

protocol Drawable { func draw() }                       // requirement: witness table

class Shape: Drawable {
    func draw() { print("Shape") }                      // vtable
    final func id() -> String { "shape" }               // static
    private func helper() {}                            // static
}

final class Circle: Shape {
    override func draw() { print("Circle") }            // vtable entry, class is final
}

class Observed: NSObject {
    @objc dynamic var progress = 0.0                    // message dispatch, KVO works
    @objc func legacy() {}                              // exposed to ObjC, Swift callers use vtable
}

func render(_ items: [any Drawable]) {
    for item in items { item.draw() }                   // witness table, per element
}

func renderFast<D: Drawable>(_ items: [D]) {
    for item in items { item.draw() }                   // specialised: direct when D is known
}
```

### The protocol extension trap and its fix

```swift
protocol Analytics {
    func track(_ event: String)
}

extension Analytics {
    func track(_ event: String) { print("default track \(event)") }
    func flush() { print("default flush") }             // NOT a requirement
}

struct FirebaseLike: Analytics {
    func track(_ event: String) { print("custom track \(event)") }
    func flush() { print("custom flush") }              // shadows, does not override
}

let concrete = FirebaseLike()
concrete.flush()                    // custom flush  (static type is FirebaseLike)

let erased: any Analytics = FirebaseLike()
erased.track("open")                // custom track open  (requirement, witness table)
erased.flush()                      // default flush  (extension, static dispatch)

// ✅ Fix: make flush a requirement so it gets a witness table entry.
protocol AnalyticsFixed {
    func track(_ event: String)
    func flush()
}
```

### KVO needs `@objc dynamic`

```swift
import Foundation

final class Download: NSObject {
    @objc dynamic var fraction: Double = 0     // remove dynamic and the observer never fires
}

let download = Download()
let token = download.observe(\.fraction, options: [.new]) { _, change in
    print("progress", change.newValue ?? 0)
}
download.fraction = 0.5                        // prints: progress 0.5
token.invalidate()
```

KVO works by creating a subclass at run time that overrides the setter, and swapping the object's class. Without `dynamic`, Swift calls the setter directly or through its own vtable and never enters the overridden Objective-C setter.

### A slow expression and its fix

```swift
// ❌ The risky shape: literals, optionals, ?? and + overloads all interact.
// Recent compilers handle this one quickly; add a type mismatch or a few more terms and it can take seconds.
func slowTotal(a: Int?, b: Int?, c: Int?) -> Int {
    return (a ?? 0) + (b ?? 0) * 2 + (c ?? 0) - 1 + 10 * (a ?? 1) + Int(3.0)
}

// ✅ Named intermediates with known types: linear for the solver.
func fastTotal(a: Int?, b: Int?, c: Int?) -> Int {
    let a0: Int = a ?? 0
    let b0: Int = b ?? 0
    let c0: Int = c ?? 0
    let base: Int = a0 + b0 * 2 + c0
    return base - 1 + 10 * (a ?? 1) + 3
}
```

```bash
# Other Swift Flags for the app target, Debug configuration
-Xfrontend -warn-long-expression-type-checking=150
-Xfrontend -warn-long-function-bodies=150
```

## Pitfalls and interview traps

> [!TRAP]
> "A conforming type overrides a protocol extension method." Only if that method is a **requirement**. A method that exists only in the extension is statically dispatched on the static type, so through `any P` or a generic `T: P` the extension version runs, even if the concrete type defines its own.

> [!TRAP]
> A subclass cannot "override" a protocol default that its superclass used to conform. The witness table is built for the superclass's conformance and points at the default. Fix it by implementing the method in the superclass (even if it just calls the shared logic) so subclasses can override it through the vtable.

> [!TRAP]
> Default argument values are bound to the **static** type. `let a: Base = Sub(); a.f()` runs `Sub.f` (vtable) with `Base.f`'s default argument. Never change default values in overrides.

> [!WARNING]
> `@objc` alone does not make Swift calls go through `objc_msgSend`. Swizzling an `@objc` method from Swift code that calls it directly has no effect on those calls. Use `@objc dynamic` when the runtime must intercept every call (KVO, swizzling).

> [!TRAP]
> Overloads are chosen at compile time. Inside `func f<T>(_ x: T) { g(x) }`, with overloads `g(_: Int)` and `g(_: Any)`, the call always picks `g(_: Any)`, even when `T` is `Int` at run time. Generics are not C++ templates.

> [!WARNING]
> `@inlinable` is a one-way door in binary frameworks. Clients copy the body into their own binary. A bug fix in an inlinable function does not reach apps until they rebuild against the new SDK.

> [!TRAP]
> "Use `final` everywhere for speed" is an overstatement. With WMO, internal classes without subclasses are already devirtualised. `final` is still worth adding as documentation of intent and for public classes, but it rarely shows up as a measurable win in app code.

## Interview questions

### Q1. What kinds of method dispatch does Swift use?

Four. **Static** dispatch calls a known address directly; it is used for value types, `final`, `static` and `private` members, and protocol extension methods that are not requirements. **Vtable** dispatch is used for overridable methods declared in a Swift class body: the call loads the class metadata from the object and calls the function pointer at a fixed offset. **Witness table** dispatch is used for protocol requirements called through generics or existentials: the call loads the implementation from the conformance's witness table. **Message** dispatch goes through `objc_msgSend` and the Objective-C runtime; Swift uses it only for `@objc dynamic` members, overridable `@objc` members declared in class extensions, and Objective-C APIs.

The important point is that only static calls can be inlined, and inlining enables most other optimisations. The optimiser works hard to convert vtable and witness calls into static ones through `final` inference, whole-module optimisation and generic specialisation.

### Q2. How does a vtable call differ from a witness table call?

A vtable belongs to a **class**: one table per class, stored in its metadata, with subclasses inheriting and overwriting entries. The receiver object carries a pointer to its class, so the call is "load isa, load slot, call".

A witness table belongs to a **conformance**: one per (type, protocol) pair, for structs, enums and classes alike. The value does not carry it. Generic code gets it as a hidden argument, and an existential stores it in its container next to the value. The call is "load witness from the table I was given, call".

Consequences: vtables support inheritance and overriding; witness tables support retroactive conformance (you can make `Int` conform to your protocol in an extension, which adds a new table without touching `Int`). A class conforming to a protocol has both: calls through the protocol go to the witness, which for a class usually forwards to the vtable entry so overrides still work, provided the class itself implements the requirement.

### Q3. What does this print?

```swift
protocol Greeter { func hello() }
extension Greeter {
    func hello() { print("ext hello") }
    func bye() { print("ext bye") }
}
struct Person: Greeter {
    func hello() { print("person hello") }
    func bye() { print("person bye") }
}

let p = Person()
p.hello(); p.bye()
let g: any Greeter = p
g.hello(); g.bye()
```

Output:

```bash
person hello
person bye
person hello
ext bye
```

On `p`, the static type is `Person`, so both calls are direct calls to `Person`'s methods. On `g`, `hello` is a requirement, so the call goes through the witness table of `Person: Greeter` and reaches `Person.hello`. `bye` is not a requirement; it exists only in the extension, so the compiler resolves it statically against `any Greeter` and calls the extension version. `Person.bye` merely shadows it. The fix, if polymorphism is intended, is to declare `bye()` in the protocol.

### Q4. What does this print?

```swift
protocol Animal { func speak() }
extension Animal { func speak() { print("...") } }

class Dog: Animal {}
class Puppy: Dog {
    func speak() { print("Yip") }
}

let a: any Animal = Puppy()
a.speak()
Puppy().speak()
(Puppy() as Dog).speak()
```

Output: `...`, `Yip`, `...`.

`Dog` conforms to `Animal` using the default implementation, so the witness table for `Dog: Animal` points at the extension's `speak`. `Puppy` inherits that conformance and its table. `Puppy.speak` is a new method on `Puppy`, not an override of anything (there is no `speak` in `Dog`'s vtable, which is why the compiler did not demand `override`). Through the protocol you get `...`. Called on a `Puppy` directly, static resolution finds `Puppy.speak`: `Yip`. Cast to `Dog`, the compiler finds only the extension method: `...`.

The fix is to implement `speak()` in `Dog` itself, which creates a vtable entry and makes the witness forward to it. Then `Puppy` can `override` it and all three calls print `Yip`.

### Q5. What does this print? (default arguments)

```swift
class Base {
    func describe(prefix: String = "base") { print("Base", prefix) }
}
class Sub: Base {
    override func describe(prefix: String = "sub") { print("Sub", prefix) }
}

let x: Base = Sub()
x.describe()
Sub().describe()
```

Output: `Sub base`, then `Sub sub`.

The method body is selected dynamically through the vtable, so `Sub.describe` runs both times. Default arguments are not part of the vtable entry; the caller fills them in at compile time from the declaration it sees for the **static** type. `x` is statically `Base`, so the caller passes `"base"`. This is a classic source of subtle bugs; the rule is never to change a default value when overriding, or to avoid defaults on overridable methods altogether.

### Q6. What does this print? (overloads and generics)

```swift
func describe(_ x: Int) { print("Int") }
func describe(_ x: Any) { print("Any") }

func forward<T>(_ value: T) { describe(value) }

describe(42)
forward(42)
let anyValue: Any = 42
describe(anyValue)
```

Output: `Int`, `Any`, `Any`.

Overload resolution is static. `describe(42)` picks the most specific overload, `Int`. Inside `forward`, the compiler type-checks `describe(value)` once for all `T`; the only overload that accepts an arbitrary `T` is `describe(_: Any)`. Specialisation later may clone `forward` for `Int`, but it does not re-run overload resolution, so behaviour never changes with optimisation level. The third call has static type `Any`, so it picks `Any` too. If you need behaviour to depend on the dynamic type, use a protocol requirement, a dynamic cast (`if let i = value as? Int`) or a `switch` on the value's type.

### Q7. What effect do `final`, `private` and whole-module optimisation have on dispatch?

All three let the compiler prove a method cannot be overridden, so it can call it directly and then inline it.

- `final` on a method or class says so explicitly.
- `private` and `fileprivate` limit overriding to the file, so the compiler can infer `final` if nothing in the file overrides.
- Whole-module optimisation compiles the module as one unit. An `internal` class cannot be subclassed outside the module, so if the module has no subclass, every method is effectively final. A `public` but not `open` class is the same.

Debug builds compile with optimisation off (`-Onone`) and without WMO, so the devirtualisation above does not happen and calls to non-final methods stay vtable calls. That is one reason Debug performance can be much worse than Release. In practice, for app code, WMO already devirtualises most internal classes; `final` is still good practice for intent, for `public` types in SDKs and for classes you never want subclassed in tests.

### Q8. What is the difference between `@objc`, `dynamic` and `@objc dynamic`?

`@objc` makes a Swift declaration visible to the Objective-C runtime: the compiler emits a thunk with a selector and registers it in the class's method list. Objective-C code and selectors (`#selector`, target-action, `NSPredicate` key paths) can then reach it. Swift code calling it still uses static or vtable dispatch, bypassing the runtime.

`@objc dynamic` additionally forces **Swift** callers through `objc_msgSend`. That is required whenever the runtime must be able to intercept every call: KVO (which swaps the class and overrides setters), method swizzling, and some Core Data patterns where properties are implemented at run time (`@NSManaged` is related, it tells Swift the accessors are provided dynamically).

`dynamic` without `@objc` (Swift 5+) means native dynamic replacement through `@_dynamicReplacement`, used by hot-reload tools and, historically, Xcode previews. It is not Objective-C message dispatch.

### Q9. Can you override a method declared in an extension?

Not a Swift-native one. Methods declared in a class extension are statically dispatched and do not get vtable entries, so a subclass cannot override them; the compiler reports that the instance method "is declared in extension of 'Base' and cannot be overridden". The exception is `@objc` methods in extensions of `NSObject` subclasses: they use message dispatch, so subclasses can override them, because the Objective-C runtime looks them up by selector.

The recommended pattern is to declare overridable methods in the class body and use extensions for conformances and helpers. For protocol conformances in extensions, the requirements become witness table entries; if subclasses need to customise them, implement the requirement in the class body or in an extension of the base class and have it call an overridable method declared in the class body.

### Q10. What do `@inlinable`, `@usableFromInline` and `@frozen` do?

They control what crosses a module boundary.

- `@inlinable` on a public function serialises its body into the module's interface, so client modules can inline and specialise it. This matters for generic code: without it, a generic function in another module is normally called unspecialised, with witness tables (automatic cross-module optimisation may rescue small functions, but you cannot rely on it).
- `@usableFromInline` lets an internal declaration be referenced from an `@inlinable` body. It is ABI-public but not API-public.
- `@frozen` applies to structs and enums in modules built with library evolution. It promises the stored layout or the set of cases will never change, so clients can access fields directly and switch exhaustively without `@unknown default`.

All three trade future flexibility for performance. Inlined code lives in the client's binary and only updates when the client rebuilds. For an internal SwiftPM module that ships inside the same app, the cost is low; for a binary SDK used by other teams, I would use them sparingly and only on measured hot paths.

### Q11. Does dynamic dispatch actually matter for app performance?

Usually the indirect call itself does not: a vtable or witness call costs a couple of nanoseconds. It matters when it blocks inlining in a hot loop. A generic image filter that calls a protocol requirement per pixel, unspecialised, can be ten times slower than the specialised version, because the specialised version inlines the call, keeps values in registers, removes retain and release pairs and vectorises.

So my approach is: do not micro-optimise dispatch in UI code. Profile with the Time Profiler, and when a hot path shows witness or vtable thunks, protocol witness frames or `swift_retain`/`swift_release` heavy loops, make the code specialisable: keep the generic code in the same module or mark it `@inlinable`, use concrete types or `final` classes, and avoid existentials in the inner loop. Measure again; the win comes from what inlining enables.

### Q12. How do you find out what is slowing down your build?

I start with data, not guesses.

1. **Build With Timing Summary** and the **Build Timeline** in Xcode's report navigator show which targets and phases dominate and whether the build is parallel or serialised behind one big module.
2. For Swift compile time, add `-Xfrontend -warn-long-function-bodies=150` and `-Xfrontend -warn-long-expression-type-checking=150` to Other Swift Flags in Debug. The warnings point at the exact functions and expressions.
3. Check incremental builds separately from clean builds: change one file and see what recompiles. Large rebuilds usually mean a module everyone depends on changes often, or a heavy macro or code generation step runs every time.
4. Look at script phases without declared inputs and outputs, which run on every build.

Common fixes are splitting oversized modules, moving frequently changed code out of foundational modules, typing complex expressions explicitly, breaking up large SwiftUI bodies, and caching dependencies in CI.

### Q13. Why can an expression with only a few operators take seconds to type-check?

The type checker solves a constraint system. Each integer or floating-point literal can be any type conforming to the literal protocol, each `+` or `*` has many overloads (numeric types, `String`, arrays, SIMD, `Duration`), each `??` has overloads for optional and non-optional right-hand sides, and closures without annotations add unknown parameter and return types. The solver explores combinations and backtracks; the search space grows roughly exponentially with the number of ambiguous terms.

```swift
// Many literals, mixed optionals, no annotation
let total = (a ?? 0) + 2 * (b ?? 0) + 3.5 * Double(c ?? 0) - 1
```

Fixes: give literals or intermediates explicit types (`let two: Double = 2`), split the expression into named steps, avoid mixing `Int` and `Double` without explicit conversions, and annotate closure parameter and return types in complex chains. In SwiftUI, a very large `body` is one huge expression for the result builder; extracting subviews or computed properties breaks it into smaller problems. The `-warn-long-expression-type-checking` flag finds these expressions.

### Q14. How do Swift's dispatch rules interact with protocol conformance in a class hierarchy?

When a class conforms to a protocol, the compiler builds one witness table for that class's conformance. For each requirement it picks a witness: if the class implements the method in its body, the witness is a small thunk that calls the method through the **vtable**, so subclass overrides are honoured. If the class relies on a protocol extension default, the witness is that default, and no vtable entry exists.

Subclasses inherit the superclass's conformance; they cannot provide a new witness. So:

- requirement implemented in the base class body: subclasses can `override`, and calls through the protocol reach the override;
- requirement satisfied only by a default implementation: a subclass method with the same name is a new, unrelated method, and calls through the protocol never reach it.

That is why many style guides say: if a class hierarchy conforms to a protocol and subclasses may customise behaviour, implement every requirement explicitly in the base class, even if it only calls a shared helper.

### Q15. You lead a modular app with 40 SwiftPM modules. Debug builds are slow and some screens are slow in Release. How do you approach both?

They are two different problems with a shared cause: module boundaries.

**Build time.** I measure first with the Build Timeline and the long-function warnings. Typical findings: a "Core" module everything depends on and which changes daily, so every change rebuilds everything; heavy macros or swift-syntax compiled in several places; Objective-C bridging headers importing too much. Fixes: split foundational modules into small, stable interface modules and implementation modules (features depend on interfaces, the app target wires implementations), use dependency injection so features do not import each other, and make sure CI caches resolved packages and build products.

**Runtime.** Profiling slow screens often shows generic utility code in a shared module called unspecialised from feature modules, or existential-heavy view models in tight loops. Fixes: mark small, hot generic helpers `@inlinable` (cheap for in-app modules), prefer concrete types or generics over `any` in hot paths, and check that Release uses whole-module optimisation.

> [!SENIOR]
> The senior signal is recognising the tension: more modules give better incremental builds and clearer ownership, but every boundary is an optimisation barrier unless you design for it. I keep hot code (rendering, parsing, image processing) inside one module or behind `@inlinable` APIs, and use interface modules for features where calls are infrequent and boundaries buy build speed and team independence.

## Problem solving

### Problem 1: Predict the output

```swift
class Logger {
    func log(_ message: String = "default") { print("Logger:", message) }
}
final class FileLogger: Logger {
    override func log(_ message: String = "file") { print("File:", message) }
}
protocol Trackable {}
extension Trackable {
    func identify() { print("trackable") }
}
extension Logger: Trackable {
    func identify() { print("logger") }
}

let l: Logger = FileLogger()
l.log()
(l as Trackable).identify()
l.identify()
```

#### Solution

```bash
File: default
trackable
logger
```

`l.log()` dispatches through the vtable to `FileLogger.log`, but the default argument comes from the static type `Logger`, so the message is `"default"`. `identify()` is not a requirement of `Trackable`, so calling it on `any Trackable` statically picks the extension method: `trackable`. On `l`, whose static type is `Logger`, the compiler finds `Logger.identify` from the class extension: `logger`.

### Problem 2: Fix a hierarchy so subclasses can customise a protocol method

```swift
protocol Screen { func trackView() }
extension Screen { func trackView() { print("track generic") } }

class BaseViewController: Screen {}
final class CheckoutViewController: BaseViewController {
    func trackView() { print("track checkout") }
}

func onAppear(_ screen: any Screen) { screen.trackView() }
onAppear(CheckoutViewController())   // prints "track generic", should print "track checkout"
```

#### Solution

```swift
protocol Screen { func trackView() }

extension Screen {
    // Shared logic lives in a helper, not as the witness.
    func trackGeneric(name: String) { print("track \(name)") }
}

class BaseViewController: Screen {
    // Implemented in the class body: creates a vtable entry,
    // and the Screen witness forwards to it.
    func trackView() { trackGeneric(name: "generic") }
}

final class CheckoutViewController: BaseViewController {
    override func trackView() { trackGeneric(name: "checkout") }
}

func onAppear(_ screen: any Screen) { screen.trackView() }
onAppear(CheckoutViewController())   // track checkout
```

The witness table for `BaseViewController: Screen` now points to a thunk that calls `trackView` through the vtable, so the subclass override is reached. The compiler also now requires `override`, which documents the intent and catches signature mismatches.

### Problem 3: Make a generic hot path specialisable across modules

A `Geometry` package exposes `public func sum<S: Sequence>(_ s: S) -> Double where S.Element == Double`. The app calls it with arrays of a million elements per frame and the profiler shows protocol witness calls for `Sequence.makeIterator` and `next()`. What do you change?

#### Solution

```swift
// In the Geometry package
@inlinable
public func sum<S: Sequence>(_ s: S) -> Double where S.Element == Double {
    var total = 0.0
    for value in s { total += value }
    return total
}

// Optional concrete fast path that does not need the client to specialise.
public func sum(_ values: [Double]) -> Double {
    values.withUnsafeBufferPointer { buffer in
        var total = 0.0
        for value in buffer { total += value }
        return total
    }
}
```

Without `@inlinable`, the app normally calls the unspecialised symbol, which walks the sequence through witness tables. With `@inlinable`, the body is in the module interface, so the app's optimiser specialises it for `[Double]` and inlines the iterator into a tight loop. (A plain floating-point sum is not auto-vectorised, because reordering the additions could change the result; use `vDSP` or `SIMD` types if you need that.) A concrete overload is the alternative when you do not want the body to become part of the ABI. Because it is more specific, the compiler picks it for arrays automatically.

## Recap

- Four kinds of dispatch: static, vtable, witness table, message; only static calls can be inlined.
- Declaration location decides the default: class body uses the vtable, protocol requirements use witness tables, extensions and value types are static, `@objc dynamic` uses `objc_msgSend`.
- Methods only in a protocol extension dispatch on the static type; make them requirements to get polymorphism.
- Subclasses inherit their superclass's witness table; implement requirements in the base class body so overrides are reachable.
- Default arguments and overloads are resolved statically, never by the dynamic type.
- `final`, `private`, `fileprivate` and whole-module optimisation let the compiler devirtualise and inline.
- `@inlinable`, `@usableFromInline` and `@frozen` trade ABI flexibility for cross-module specialisation.
- KVO and swizzling need `@objc dynamic`; `@objc` alone only exposes a member to Objective-C.
- Measure build times with the timing summary, Build Timeline and the long type-checking warnings; type explicitly and split expressions and modules.
