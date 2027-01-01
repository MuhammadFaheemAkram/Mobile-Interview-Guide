---
title: Value and Reference Types
summary: Structs, enums, classes and actors, what value semantics really means, where values live in memory, and how copy-on-write keeps copies cheap.
level: core
tags: [swift, structs, classes, actors, enums, value-semantics, copy-on-write, memory]
checked: 2026-12-23
---

## Overview

The tester's report says that Cancel does not cancel. On the edit profile screen they change the name and the city, tap Cancel and go back. The old name is there again, but the new city has stayed. The code looks safe, because the screen edits a copy of a struct:

```swift
final class Address { var city = "Lahore" }
struct Profile {
    var name: String
    var address: Address
}

let profile = Profile(name: "Sara", address: Address())
var draft = profile              // the screen edits this copy, Cancel throws it away
draft.name = "Sara K."
draft.address.city = "Karachi"
print(profile.name, profile.address.city)   // Sara Karachi
```

`Profile` is a struct, but `Address` is a class, so both copies point at the same `Address` object. The name was copied and the city was shared. The keyword `struct` alone does not protect you: copying the struct copies its fields, and one of these fields is a reference.

Swift has four kinds of nominal type: **structs** and **enums** are value types, **classes** and **actors** are reference types. Assigning or passing a value type gives the receiver its own independent value. Assigning or passing a reference type gives the receiver another reference to the same instance.

That one rule drives most of Swift's design. The standard library's `Array`, `Dictionary`, `String` and `Set` are structs. SwiftUI views are structs. Foundation's `Data`, `Date` and `URL` are structs that bridge to Objective-C classes. UIKit's `UIView` and `UIViewController` are classes. A strong candidate knows why each choice was made.

Interviewers test this topic in three ways:

- "What does this print" puzzles with structs, classes and arrays.
- Bugs from real apps: a shared reference inside a struct, a model mutated on one thread while another reads it, a `didSet` that fires far more often than expected.
- Questions below the syntax: "Are structs always on the stack?", "How does `Array` avoid copying?", "Implement copy-on-write yourself", "Why are SwiftUI views structs?"

## How it works under the hood

### Four kinds of type

| | Struct | Enum | Class | Actor |
| --- | --- | --- | --- | --- |
| Semantics | Value | Value | Reference | Reference |
| Inheritance | No | No | Single | No |
| Identity (`===`) | No | No | Yes | Yes |
| Reference counted | No (but its stored references are) | No (unless `indirect`) | Yes | Yes |
| Deinitialiser | Only for `~Copyable` structs | No (not even for `~Copyable` enums) | Yes | Yes |
| Mutation through `let` | Not allowed | Not allowed | Allowed for `var` properties | Allowed inside the actor |
| Thread safety | Copies are independent | Copies are independent | None by default | State isolated to the actor, access with `await` from outside |
| Implicit `Sendable` | Yes, if non-public and all stored properties are `Sendable` | Same | Only `final` with immutable `Sendable` state, declared explicitly | Always |
| Memberwise init | Yes | No (cases instead) | No | No |

### Value semantics vs value types

These two terms are not the same, and the difference is a favourite senior question.

- A **value type** is a language category: structs, enums and tuples. Assignment copies the bits of the value.
- **Value semantics** is a behaviour: mutating one variable can never be observed through another variable. It is about independence, not about the keyword.

A struct that stores a class reference is a value type **without** value semantics. Copy the struct and both copies point at the same object, so a mutation through one is visible through the other. In the other direction, a `final class` whose stored properties are all `let` constants of value-semantic types has value semantics, because nobody can mutate it. `Array` is a struct whose elements live in a heap buffer shared between copies; it has value semantics because it copies the buffer before any mutation of a shared buffer. That is copy-on-write.

```mermaid
flowchart LR
  A["var a = [1, 2, 3]"] --> B["Array struct a"]
  B --> H["Heap buffer: refcount 1, elements 1 2 3"]
  C["var b = a"] --> D["Array struct b"]
  D --> H
  E["b.append 4"] --> F{"Buffer uniquely referenced?"}
  F -- "No, refcount 2" --> G["Copy buffer for b, then append"]
  F -- "Yes" --> I["Append in place"]
```

### Where values actually live

The common line "structs live on the stack, classes on the heap" is a useful first approximation and wrong in detail. Where a value lives depends on its **context**, not on its kind.

A value type is stored **inline** in whatever contains it:

- A local `let` or `var` of a struct type usually lives on the stack or only in registers.
- A struct stored property of a class lives **inside the class instance on the heap**.
- Elements of an `Array` live in the array's heap buffer.
- A struct inside another struct is laid out inline in the outer struct.

A value type ends up in a **heap allocation of its own** in these cases:

| Situation | What happens |
| --- | --- |
| A local `var` captured by an escaping closure | The variable is moved into a heap box so both the closure and the function see the same storage |
| A value stored in an existential (`any P`) that does not fit in the inline buffer | The value is copied into a heap box and the existential holds a pointer to it |
| An `indirect` enum case | The payload is boxed on the heap, which is how recursive enums get a finite size |
| Locals that live across an `await` in an async function | Stored in the async frame, allocated from the task's allocator instead of the thread stack |
| Collections and strings | The struct itself is small (a pointer or two); the elements are in a reference-counted heap buffer |

The existential case is worth knowing precisely. On 64-bit platforms, a value of type `any P` (where `P` is not class-constrained) is an **existential container**: a three-word inline value buffer, a pointer to the type's metadata, and one pointer to a protocol witness table per protocol in the composition. A value of up to three words (24 bytes) is stored directly in the buffer. A larger value is allocated in a heap box, and the buffer stores the box pointer. Copying such an existential shares the box, and the runtime copies it lazily before a mutation. So an array of `any Shape`, where each shape is a 40-byte struct, performs one heap allocation per element, which is exactly what you used structs to avoid. Generics and `some P` avoid this, because the compiler knows the concrete type.

In the other direction, class instances do not always cost a heap allocation: if the optimiser proves an instance never escapes the function, it can **promote it to the stack**. You cannot rely on that, but it explains why micro-benchmarks sometimes show classes as free.

### What a class instance costs

Every class instance starts with a two-word header on 64-bit Apple platforms: a pointer to its type metadata (the `isa` pointer for Objective-C compatible objects) and an inline reference count. Allocation goes through `swift_allocObject`, which calls the system `malloc`. Retain and release are atomic operations, because any thread may hold a reference. Weak references move the count into a side table. Calls to non-final methods go through the class vtable (or `objc_msgSend` for `@objc dynamic`). That is the price of identity and sharing.

Copying a struct is a bit copy of its fields, **plus a retain for every reference it contains**. A struct with ten `String` and `Array` properties is cheap to store, but each copy performs up to ten atomic retains and later ten releases. For large models that are copied often, that traffic can be measurable. The fix is usually to pass `borrowing` or reduce copies, not to switch to a class by reflex.

### Copy-on-write in the standard library

`Array`, `Dictionary`, `Set`, `String` and `Data` all use the same pattern:

1. The struct holds one reference to a heap-allocated storage object.
2. Copying the struct copies the reference and increments the storage's reference count. No elements are copied.
3. Every mutating operation first asks whether the storage is **uniquely referenced**. If the count is 1, it mutates in place. If not, it allocates new storage, copies the elements, releases its hold on the old storage, and then mutates.

The uniqueness check is `isKnownUniquelyReferenced(_:)`, which takes the reference `inout`. The `inout` is essential: it gives the function exclusive access to the variable, so the check reads the true count without taking an extra retain of its own.

COW is **not automatic** for your own structs. A struct that contains a class reference gets reference behaviour for that field unless you write the uniqueness check yourself.

### `mutating`, `let` and `var`

A `mutating` method receives `self` as an implicit `inout` parameter. It can change stored properties or even assign a whole new value to `self`. Calling it requires a mutable variable, so `let` structs cannot call mutating methods, and neither can computed property getters or non-mutating methods inside the struct.

For classes, `let` only fixes the **reference**. `let user = User()` can still have `user.name = "x"` if `name` is a `var`, because you are not changing the reference, you are changing the instance it points to.

When you write `model.items[3].isDone = true`, Swift does not copy the array and write it back. Subscripts and properties have a `modify` coroutine accessor (spelled `_modify` in the standard library) that **yields** in-place access to the element. Combined with uniqueness checks, nested mutation through several layers of structs is usually done in place with no copies.

### Identity

Only reference types have identity. `===` compares two references and is true when they point to the same instance. `==` comes from `Equatable` and compares values, whatever "value" means for the type. `ObjectIdentifier(obj)` gives a hashable identity for an instance, useful as a dictionary key for caches keyed by object. For value types, identity has to be modelled explicitly, usually with an `id` property and `Identifiable`. SwiftUI's `ForEach` and diffable data sources depend on that explicit identity.

### Memberwise initialisers

Structs get a synthesised memberwise initialiser. Its access level is `internal`, or `fileprivate` or `private` if any property it takes as a parameter is that restrictive, so a `public struct` in a framework still needs a hand-written `public init`. Since Swift 5.1, `var` properties with default values become defaulted parameters. Since Swift 6.4 (SE-0502), a `private` property with a default value is left out instead of making the whole initialiser private. Writing your own `init` in the struct body removes the synthesised one; writing it in an extension keeps both. Classes get no memberwise initialiser because designated and convenience initialisers, inheritance and two-phase initialisation make a synthesised one ambiguous.

### Why Apple picks each kind

| Type | Kind | Why |
| --- | --- | --- |
| `Int`, `Double`, `Bool` | Struct | Plain data, no identity, fits in registers |
| `Array`, `String`, `Dictionary` | Struct with COW storage | Value semantics without copy cost |
| `Data`, `Date`, `URL`, `UUID` | Struct, bridging to Foundation classes | Thread-safe sharing and predictable mutation |
| `Optional`, `Result` | Enum | A closed set of states |
| `UIView`, `UIViewController` | Class | Identity, a long lifecycle, inheritance, Objective-C runtime |
| `URLSession`, `FileManager` | Class | Shared resources with identity |
| SwiftUI `View` types | Struct | Cheap descriptions recreated constantly; state lives in the framework |
| `@Observable` models | Class | Shared mutable state with identity that many views observe |
| A cache or a connection manager in Swift 6 | Actor | Shared mutable state accessed from many tasks |

Apple's own guidance is: use structs by default, use classes when you need identity or Objective-C interoperability, and use protocols to share behaviour. In Swift 6, add a fourth line: use an actor when mutable state must be shared across concurrency domains.

### Why SwiftUI views are structs

A SwiftUI `View` value is not a view on screen. It is a description that SwiftUI asks for, compares with the previous description, and uses to update its own retained graph of nodes (the attribute graph) and the underlying platform views or layers. Several design decisions follow:

- **They are recreated constantly.** A parent's `body` creates its children's view values each time it runs. Allocating and reference counting thousands of class instances per frame would be expensive; structs are created on the stack and thrown away.
- **Identity comes from structure, not objects.** SwiftUI decides that "this is the same view as last time" from its position in the view tree and explicit `.id` or `ForEach` identifiers, not from `===`. A class would invite people to rely on object identity that SwiftUI does not honour.
- **State is stored outside the struct.** `@State` and `@Environment` are handles to storage that SwiftUI owns and keeps alive for the lifetime of the view's identity. The struct can die and be recreated without losing state.
- **Value semantics make diffing safe.** SwiftUI can compare stored properties of the old and new value to decide whether `body` must run again. Mutation through a shared reference would bypass that check.
- **No inheritance and fewer retain cycles.** Composition replaces subclassing, and a closure that captures `self` in a struct view captures a copy, not an owner.

## Code examples

### Struct vs class assignment

```swift
struct PointValue { var x = 0 }
final class PointObject { var x = 0 }

var a = PointValue()
var b = a          // independent copy
b.x = 10
print(a.x, b.x)    // 0 10

let c = PointObject()
let d = c          // second reference to the same instance
d.x = 10           // allowed through let: the reference is constant, not the instance
print(c.x, d.x)    // 10 10
print(c === d)     // true
```

### A value type without value semantics

```swift
final class Settings { var theme = "light" }

struct Profile {
    var name: String
    var settings: Settings   // a reference inside a value type
}

var first = Profile(name: "Ana", settings: Settings())
var second = first           // copies the struct, shares the Settings instance
second.name = "Bo"
second.settings.theme = "dark"

print(first.name, first.settings.theme)   // Ana dark  ❌ mutation leaked through the "copy"
print(second.name, second.settings.theme) // Bo dark
```

### Implementing copy-on-write

```swift
/// A value-semantic wrapper over class storage, with copy-on-write.
struct Document {
    private final class Storage {
        var lines: [String]
        var metadata: [String: String]

        init(lines: [String], metadata: [String: String]) {
            self.lines = lines
            self.metadata = metadata
        }

        func copy() -> Storage {
            Storage(lines: lines, metadata: metadata)
        }
    }

    private var storage: Storage

    init(lines: [String] = []) {
        storage = Storage(lines: lines, metadata: [:])
    }

    /// Called before every mutation. Copies only if storage is shared.
    private mutating func makeUnique() {
        if !isKnownUniquelyReferenced(&storage) {
            storage = storage.copy()
        }
    }

    var lines: [String] { storage.lines }

    mutating func append(_ line: String) {
        makeUnique()
        storage.lines.append(line)
    }

    subscript(key: String) -> String? {
        get { storage.metadata[key] }
        set {
            makeUnique()
            storage.metadata[key] = newValue
        }
    }
}

var original = Document(lines: ["a"])
var copy = original          // no allocation, storage refcount is 2
copy.append("b")             // makeUnique copies storage once, then appends
print(original.lines, copy.lines) // ["a"] ["a", "b"]
```

The `Storage` class is `private` so no outside code can hold a second reference to it, which would make the uniqueness check meaningless.

### Seeing copy-on-write happen

```swift
func address(of array: [Int]) -> String {
    array.withUnsafeBufferPointer { String(describing: $0.baseAddress) }
}

var a = Array(0..<1_000)
var b = a
print(address(of: a) == address(of: b)) // true: shared buffer

b[0] = -1                               // first mutation of a shared buffer copies it
print(address(of: a) == address(of: b)) // false

b[1] = -2                               // b is now unique: mutates in place, no copy
```

### Mutating methods and replacing `self`

```swift
enum TrafficLight {
    case red, yellow, green

    mutating func advance() {
        // A mutating method can assign a whole new value to self.
        self = switch self {
        case .red: .green
        case .green: .yellow
        case .yellow: .red
        }
    }
}

var light = TrafficLight.red
light.advance()
print(light)        // green

let fixed = TrafficLight.red
// fixed.advance()  // error: cannot use mutating member on immutable value
```

### Memory layout

```swift
struct Small { var a: Int32; var b: Bool }
struct Padded { var b: Bool; var a: Int64; var c: Bool }
final class Box { var value = 0 }

print(MemoryLayout<Small>.size, MemoryLayout<Small>.stride)    // 5 8
print(MemoryLayout<Padded>.size, MemoryLayout<Padded>.stride)  // 17 24
print(MemoryLayout<Box>.size)          // 8: a variable of class type is one pointer
print(MemoryLayout<Int?>.size)         // 9: Int has no spare bits, so one extra tag byte
print(MemoryLayout<Box?>.size)         // 8: nil uses the null pointer, no extra byte
print(MemoryLayout<any Equatable>.size) // 40: 3-word buffer + metadata + witness table
```

`size` is the bytes the value occupies, `stride` is the distance between elements in an array (size rounded up to alignment). Reordering `Padded` to put the `Int64` first brings its size down, which matters only for very large arrays.

### An actor for shared mutable state

```swift
actor ImageCache {
    private var images: [URL: Data] = [:]

    func image(for url: URL) -> Data? { images[url] }

    func insert(_ data: Data, for url: URL) { images[url] = data }
}

let cache = ImageCache()

func load(_ url: URL) async throws -> Data {
    if let cached = await cache.image(for: url) { return cached }
    let (data, _) = try await URLSession.shared.data(from: url)
    await cache.insert(data, for: url)
    return data
}
```

An actor is a reference type like a class, but the compiler only lets code outside the actor touch its state through `await`, and the runtime runs one piece of actor-isolated code at a time. Note the classic reentrancy gap: two callers can both miss the cache and both download. The concurrency section covers how to fix that with an in-flight task dictionary.

## Pitfalls and interview traps

> [!TRAP]
> **"Structs live on the stack, classes on the heap."** Say instead: value types are stored inline wherever their container lives. A struct inside a class is on the heap, array elements are in a heap buffer, and a struct can get its own heap box when captured by an escaping closure, stored in a large existential or used as an `indirect` enum payload. Class instances can occasionally be stack-promoted by the optimiser.

> [!TRAP]
> **"Swift copies arrays every time you assign them."** It copies a pointer and bumps a reference count. The element copy happens only on the first mutation of a shared buffer. The opposite trap is assuming your own struct gets this behaviour for free: it does not.

> [!TRAP]
> **Assuming a struct is thread safe.** Copies are independent, but a single `var` of struct type mutated from two threads is still a data race, and a struct that holds a class reference shares that object between all copies. Swift 6 catches the first case at compile time; the second depends on whether that class is `Sendable`.

> [!TRAP]
> **`didSet` on a struct property fires for nested mutations.** If a class has `var items: [Item] { didSet { save() } }`, then `items[0].title = "x"` calls `didSet` with the whole array, because mutating any part of a value mutates the value. Wrapping a large array in a property with an observer can turn every small edit into a full save or a full UI reload.

> [!TRAP]
> **Large structs in existentials.** Replacing classes with structs and then storing them as `[any Shape]` can increase allocations, because each value over 24 bytes is boxed. Use generics, `some`, or an enum when the set of types is closed.

> [!WARNING]
> **`isKnownUniquelyReferenced` on a reference that leaks.** If your storage class is accessible outside the struct, or you hand out the reference (for example, returning it from a property), another owner can mutate it after your uniqueness check says "unique". Keep the storage private and never return it.

> [!TRAP]
> **Value types and identity in lists.** A struct model with no stable `id` makes SwiftUI `ForEach` and diffable data sources treat edited items as new items, which loses scroll position, row state and animations. Value semantics does not remove the need for identity; it forces you to model it.

## Interview questions

### Q1. What is the difference between a struct and a class in Swift?

A struct is a value type and a class is a reference type. Assigning or passing a struct gives the receiver its own copy; assigning a class instance gives the receiver another reference to the same object.

The other differences follow from that. Classes support single inheritance, deinitialisers, identity comparison with `===`, Objective-C interoperability and reference counting through ARC. Structs have no inheritance, get a memberwise initialiser, and need `mutating` on methods that change their properties. Structs are stored inline in their container and are not reference counted themselves, though any references they hold are.

For thread safety, independent copies cannot race, which is why the standard library and SwiftUI favour structs. In Swift 6, a non-public struct whose stored properties are all `Sendable` is implicitly `Sendable`; a class must be `final` with immutable `Sendable` state, or protected another way, to be `Sendable`.

My default is a struct for models and data, a class when I need identity, a lifecycle, inheritance or Objective-C, and an actor when mutable state must be shared across tasks.

### Q2. What does this print?

```swift
final class Counter { var value = 0 }
struct Wrapper { var counter = Counter(); var count = 0 }

var w1 = Wrapper()
var w2 = w1
w2.count += 1
w2.counter.value += 1
print(w1.count, w1.counter.value, w2.count, w2.counter.value)
```

It prints `0 1 1 1`.

`var w2 = w1` copies the struct. The `count` field is an `Int`, so `w2.count` is independent and `w1.count` stays 0. The `counter` field is a class reference, so the copy duplicates the reference, not the object. Both wrappers point to the same `Counter`, and incrementing it through `w2` is visible through `w1`.

This is the shortest demonstration that a value type does not guarantee value semantics. To fix it, either make `Counter` a struct, or implement copy-on-write in `Wrapper` so that mutating `counter` through a shared reference copies it first.

### Q3. What is the difference between value types and value semantics?

A value type is a language category: structs, enums and tuples, where assignment copies the value's representation. Value semantics is a property of behaviour: no mutation through one variable can ever be observed through another.

The two usually coincide, but not always. A struct that stores a mutable class reference is a value type without value semantics, because copies share that object. A `final class` with only `let` properties of value-semantic types has value semantics even though it is a reference type, because nothing can mutate it. `Array` is a struct whose elements live in a shared heap buffer; it has value semantics only because every mutating method checks uniqueness and copies the buffer first.

The reason interviewers care: value semantics is what makes local reasoning and thread safety work. When you design a model type, the question is not "struct or class" but "can any mutation leak between copies?". That also maps directly onto `Sendable` in Swift 6.

### Q4. Are structs always allocated on the stack?

No. A value type is stored inline in whatever contains it, so its location depends on context.

A local struct variable is usually on the stack or only in registers. A struct stored property of a class is inside the class instance on the heap. Array elements live in the array's heap buffer. A struct inside another struct is inline in the outer one.

A struct gets its own heap allocation in a few specific cases: when it is a local `var` captured by an escaping closure, the variable is moved into a heap box; when it is stored in an existential like `any P` and is larger than the three-word inline buffer, it is boxed; when it is the payload of an `indirect` enum case; and in async functions, locals that live across an `await` are stored in the async frame allocated by the task allocator rather than the thread stack.

The opposite also happens: the optimiser can promote a class instance to the stack when it proves the instance never escapes. So the real performance question is "how many heap allocations and reference-count operations does this code do", which you answer with the Allocations instrument, not with the keyword.

### Q5. How does copy-on-write work, and how would you implement it for your own type?

Copy-on-write lets a value type share its storage between copies and copy only when a shared copy is mutated.

The type wraps a private, reference-counted storage class. Copying the struct copies the reference, so copies are cheap. Every mutating method first calls `isKnownUniquelyReferenced(&storage)`. If it returns true, no other value shares the storage and the method mutates in place. If false, the method replaces `storage` with a fresh copy and then mutates. The parameter is `inout` so the check sees the real reference count without adding its own retain.

```swift
struct Buffer {
    private final class Storage { var bytes: [UInt8] = []; init(_ b: [UInt8]) { bytes = b } }
    private var storage = Storage([])

    mutating func append(_ byte: UInt8) {
        if !isKnownUniquelyReferenced(&storage) { storage = Storage(storage.bytes) }
        storage.bytes.append(byte)
    }
}
```

Three rules make it correct: keep the storage class private, never return or store the reference elsewhere, and route every mutation through the uniqueness check. In practice I only hand-write COW for large custom containers; if my storage is already made of standard collections, they are COW themselves and a plain struct is enough.

### Q6. What does `mutating` mean, and why can't you call a mutating method on a `let` constant?

`mutating` marks a method of a struct or enum that changes `self`. Under the hood, `self` is passed as an implicit `inout` parameter, so the method can modify stored properties or assign an entirely new value to `self`, which is how an enum method can switch its own case.

Because `inout` requires a mutable storage location, you can only call a mutating method on a `var`. A `let` constant of a value type is immutable as a whole, including all its stored properties, so the compiler rejects the call. Computed property getters and non-mutating methods inside the type also cannot call mutating methods, since their `self` is immutable.

Classes do not need `mutating`: methods can always change `var` properties of the instance, because `self` is a reference and the reference itself is not being changed. Protocols use `mutating` on requirements so that value types can conform; a class conforming to such a protocol simply implements the method without the keyword.

The `inout` model also brings exclusivity enforcement: you cannot access the same variable while a mutating method is running on it, which Swift checks at compile time where it can and at runtime otherwise.

### Q7. What does `let` mean for a class instance compared to a struct?

For a struct, `let` makes the entire value immutable: no stored property can change, and mutating methods cannot be called, even on `var` properties inside it.

For a class, `let` makes only the **reference** constant. You cannot point the constant at a different instance, but you can change any `var` property of the instance it points to, and so can every other holder of a reference to it. `let user = User(); user.name = "x"` compiles.

This difference matters for reasoning about code and concurrency. A `let` struct is truly frozen (apart from any objects it references), so it is safe to share across threads if its contents are `Sendable`. A `let` class reference tells you nothing about whether the object changes. That is why Swift 6 requires a class to be `final` with only immutable stored properties to be implicitly checkable as `Sendable`, and why a struct with a `var` property is still safe to send: the receiver gets its own copy.

### Q8. What is the difference between `==` and `===`?

`===` is identity: it returns true when two references point to the same instance. It exists only for class instances (and actors), via `AnyObject`. `==` is equality from `Equatable`: it compares values according to the type's definition, which may be synthesised from the stored properties or hand-written.

Two different instances can be `==` but not `===`, for example two `User` objects with the same id. One instance is always `===` to itself, but a buggy `==` could still say it is not equal.

For value types identity does not exist, so you model it explicitly with an `id` property and `Identifiable`. That matters in SwiftUI, where `ForEach` uses the `id` to track rows, and in diffable data sources, where item identifiers must be stable while content changes. When you need an object's identity as a key, for example in a cache of per-object state, use `ObjectIdentifier(object)`, which is `Hashable`, rather than relying on a mutable `hash`.

### Q9. When is copying a struct expensive?

Copying a struct copies its stored fields bit for bit, and **retains every reference** it contains. So the cost depends on its size and on how many references it holds, not only on the fact that it is a struct.

A struct with fifty `Int` fields is a 400-byte memcpy on each copy, cheap but not free in a hot loop. A struct with ten `String`, `Array` and class fields is small in bytes but each copy does up to ten atomic retains, and each discarded copy as many releases. Collections inside the struct do not copy their elements thanks to copy-on-write, but they still add reference-count traffic.

Copies are hidden in several places: passing to a function that stores the value, capturing in a closure, `for item in array` loops (each iteration binds a copy), storing in an existential, and property observers that receive `oldValue`.

The fixes, in order: measure first with Instruments, then reduce copies (pass `borrowing` parameters, iterate with indices or `withUnsafeBufferPointer` in hot paths, avoid `oldValue` observers), group many references into one COW storage object, and only then consider a class. Swift 5.9 ownership modifiers (`borrowing`, `consuming`, `consume`) make these copies explicit for performance-critical code.

### Q10. Why are SwiftUI views structs?

Because a SwiftUI view value is a short-lived description, not the thing on screen. SwiftUI calls `body`, compares the result with the previous description, and updates its own persistent graph and the underlying rendering objects. View values are created and discarded constantly, so they must be cheap: structs are built on the stack with no allocation or reference counting.

Structs also enforce the right mental model. Identity in SwiftUI comes from position in the view tree and explicit identifiers, not from object identity, so a class would mislead people into storing state in instances that SwiftUI throws away. Real state lives in framework-managed storage referenced by `@State`, `@Environment` and similar property wrappers, which survives as long as the view's identity does. Value semantics also lets SwiftUI compare the old and new values of a view's stored properties to skip `body` when nothing relevant changed.

The practical consequences for interviews: never rely on a view's `init` running once, never do expensive work in `init` or `body`, keep model objects outside the view (an `@Observable` class held in `@State` or passed in), and keep stored properties small and comparable. Since Xcode 27, `@State` is implemented as a macro and an `@Observable` object stored in `@State` is created once per view lifetime instead of on every parent re-initialisation, which removes a long-standing source of wasted work.

### Q11. When would you choose a class over a struct, and when an actor?

Choose a class when you need what only a reference type provides:

- **Identity and a shared lifecycle.** A view controller, a network session, a player, a database connection: something that exists once, is referenced from several places and must be cleaned up in `deinit`.
- **Inheritance**, mostly when subclassing framework classes like `UIView` or `NSObject`.
- **Objective-C interoperability**, KVO, or APIs that require `AnyObject`, such as `NSCache` keys or `weak` references.
- **Observation**: `@Observable` models are classes because many views must observe the same instance.

Choose a struct for data and models, configuration, view descriptions, and anything you want to pass around without worrying who else mutates it.

Choose an **actor** when mutable state must be shared across concurrency domains: caches, token refreshers, download managers, repositories that both the UI and background tasks call. An actor gives you reference identity plus compiler-checked isolation. If the state is only touched from the UI, a `@MainActor` class is simpler than an actor, because callers on the main actor do not need `await`.

The senior addition: these choices interact with Swift 6. A class shared across tasks without isolation is a compile error waiting to happen. Many teams' rule of thumb is "struct by default, `@MainActor` class for UI state, actor for shared background state, and a plain class only with a written reason".

### Q12. What is the difference between an actor and a class?

Both are reference types with identity, reference counting and `deinit`. The difference is **isolation**. An actor protects its mutable state: code outside the actor can only reach its isolated properties and methods with `await`, and the runtime executes one piece of actor-isolated code at a time on the actor's serial executor. The compiler enforces this, so data races on actor state are impossible in Swift 6 mode.

A class has no such protection. Any thread holding a reference can read and write its properties at any time, and you must add a lock, a serial queue or `@MainActor` yourself.

Actors also have limits. They do not support inheritance. They are **reentrant**: when an actor method suspends at an `await`, other calls can run on the actor before it resumes, so invariants must hold at every suspension point and state read before an `await` may be stale after it. Calling them from synchronous code needs a `Task`. Values that cross the actor's boundary must be `Sendable`, or provably transferred (`sending`).

I use a class (usually `@MainActor`) for UI-bound state and an actor for shared state that background tasks touch, and I keep actor methods short and synchronous inside where possible to avoid reentrancy surprises.

### Q13. What does this print?

```swift
final class Store {
    var items: [Int] = [1, 2, 3] {
        didSet { print("didSet", items) }
    }
}

let store = Store()
store.items[0] = 10
store.items.append(4)
var copy = store.items
copy.append(5)
```

It prints:

```swift
// didSet [10, 2, 3]
// didSet [10, 2, 3, 4]
```

`store.items[0] = 10` mutates part of the array, but for an observed property any mutation of the value counts as setting the property, so `didSet` runs with the whole new array. The same happens for `append`. Since Swift 5.3, an observer that does not mention `oldValue` lets Swift mutate the array in place and then call `didSet`. If the observer does read `oldValue`, Swift must keep the old array alive while mutating, so the shared buffer is copied on every single edit.

`copy` is a separate variable, so appending to it triggers nothing on `store`. The buffer was shared after the assignment and is copied on that first `append`.

The production lesson: observers on large collections run on every element edit. If `didSet` saves to disk or reloads a table, batch the edits in a local copy and assign once.

### Q14. When does an enum need `indirect`, and what does it cost?

A recursive enum, where a case's associated value contains the enum itself, needs `indirect` because an enum value must have a fixed, finite size. Without indirection, `case node(Tree, Tree)` would make the size of `Tree` contain two `Tree`s, infinitely.

`indirect` tells the compiler to store that case's payload in a heap-allocated, reference-counted box. The enum value then holds a pointer, so its size is bounded. You can mark single cases (`indirect case node(Tree, Tree)`) or the whole enum.

```swift
indirect enum Expr {
    case number(Int)
    case add(Expr, Expr)
    case multiply(Expr, Expr)

    var value: Int {
        switch self {
        case .number(let n): n
        case .add(let l, let r): l.value + r.value
        case .multiply(let l, let r): l.value * r.value
        }
    }
}
```

The cost is one allocation per indirect node and reference counting on copy, similar to a class-based tree. Value semantics remains: boxes are immutable, so "mutating" a node builds a new one. Most enums do not need `indirect`; an `Array` of the enum inside a case is already indirect because the array's elements live in a heap buffer.

### Q15. How would you design the model layer of a large app: structs or classes?

I default to immutable or mostly immutable **structs** for domain models and API DTOs, and put the **mutable, shared state** in a small number of reference types with clear isolation.

Concretely: DTOs and domain entities are `Codable`, `Sendable`, `Identifiable` structs. Features hold their screen state in a `@MainActor @Observable` class that owns arrays of those structs and exposes intent methods. Shared background state, such as caches, sync engines and token refresh, lives in actors. Persistence objects that have identity by nature, like Core Data managed objects or SwiftData models, stay inside the persistence layer and are mapped to structs at the boundary, so they never cross threads.

The benefits are predictable: structs make data flow explicit, are automatically `Sendable`, and make tests trivial to write. Mutation happens in a few places that are easy to audit.

The costs I watch: identity must be explicit (stable `id`s for lists and diffing), large models copied in hot paths can add retain traffic, and nested updates like `state.orders[i].items[j].quantity += 1` need index-based or key-path based helpers to stay readable. When a struct grows large and is copied frequently, I wrap rarely-changed parts in COW storage.

> [!SENIOR]
> In a migration from class-based models (often inherited from Objective-C), I do not convert everything at once. I start at the network boundary with struct DTOs, then convert read-only screens, and leave persistence objects until last. Each step reduces the number of types that can race, which makes the later Swift 6 migration much cheaper.

## Problem solving

### Problem 1: Make a struct with reference storage value-semantic

The `Canvas` type below leaks mutations between copies. Fix it so copies are independent, without copying the pixel storage on every assignment.

```swift
final class PixelBuffer {
    var pixels: [UInt32]
    init(count: Int) { pixels = Array(repeating: 0, count: count) }
}

struct Canvas {
    var buffer: PixelBuffer
    init(width: Int, height: Int) { buffer = PixelBuffer(count: width * height) }
    func pixel(at index: Int) -> UInt32 { buffer.pixels[index] }
    func setPixel(_ value: UInt32, at index: Int) { buffer.pixels[index] = value }
}
```

#### Solution

```swift
final class PixelBuffer {
    var pixels: [UInt32]
    init(count: Int) { pixels = Array(repeating: 0, count: count) }
    init(copying other: PixelBuffer) { pixels = other.pixels }
}

struct Canvas {
    private var buffer: PixelBuffer   // private: no one else can hold this reference

    init(width: Int, height: Int) {
        buffer = PixelBuffer(count: width * height)
    }

    func pixel(at index: Int) -> UInt32 {
        buffer.pixels[index]
    }

    mutating func setPixel(_ value: UInt32, at index: Int) {
        if !isKnownUniquelyReferenced(&buffer) {
            buffer = PixelBuffer(copying: buffer)  // copy only when shared
        }
        buffer.pixels[index] = value
    }
}

var a = Canvas(width: 2, height: 2)
var b = a                     // shares the buffer, no copy
b.setPixel(0xFF, at: 0)       // copies once, then writes
print(a.pixel(at: 0), b.pixel(at: 0)) // 0 255
```

Three changes: the buffer is private, `setPixel` is `mutating` (it was a non-mutating method that silently mutated shared state), and the uniqueness check guards the write. In this case `pixels` is itself an `Array`, so even simpler would be to drop the class and store `[UInt32]` directly; hand-written COW pays off when the storage holds several collections or non-COW resources that must be copied together.

### Problem 2: Predict the output

```swift
struct Item { var title: String }
final class Row { var item: Item; init(item: Item) { self.item = item } }

var items = [Item(title: "A"), Item(title: "B")]
let rows = items.map { Row(item: $0) }
items[0].title = "Z"
rows[1].item.title = "Y"
let rowsCopy = rows
rowsCopy[0].item.title = "X"

print(items.map(\.title), rows.map(\.item.title))
```

#### Solution

It prints `["Z", "B"] ["X", "Y"]`.

- `map` creates `Row` instances, each holding a **copy** of an `Item` struct. Changing `items[0]` afterwards does not affect `rows[0].item`, so `items` becomes `["Z", "B"]`.
- `rows[1].item.title = "Y"` mutates the struct stored inside the second `Row` object, which is allowed through `let rows` because the array holds references.
- `let rowsCopy = rows` copies the array of references, not the `Row` objects. Both arrays point to the same instances, so setting the first title to `"X"` through `rowsCopy` changes what `rows[0]` shows.

The pattern to say out loud: copying a collection of value types copies values; copying a collection of reference types copies references.

### Problem 3: Value-semantic undo stack

Design a small `Editor` that supports `insert(_:)`, `undo()` and `redo()` by storing snapshots of its state. Explain why snapshots are cheap.

#### Solution

```swift
struct EditorState: Equatable {
    var text: String = ""
    var cursor: Int = 0
}

struct Editor {
    private(set) var state = EditorState()
    private var undoStack: [EditorState] = []
    private var redoStack: [EditorState] = []

    mutating func insert(_ input: String) {
        undoStack.append(state)          // snapshot: shares the String buffer
        redoStack.removeAll()
        state.text.insert(contentsOf: input,
                          at: state.text.index(state.text.startIndex, offsetBy: state.cursor))
        state.cursor += input.count
    }

    mutating func undo() {
        guard let previous = undoStack.popLast() else { return }
        redoStack.append(state)
        state = previous
    }

    mutating func redo() {
        guard let next = redoStack.popLast() else { return }
        undoStack.append(state)
        state = next
    }
}

var editor = Editor()
editor.insert("Hello")
editor.insert(" world")
editor.undo()
print(editor.state.text) // Hello
editor.redo()
print(editor.state.text) // Hello world
```

Pushing `state` onto the stack copies a small struct whose `String` shares its heap buffer with the live state. The first edit after a snapshot triggers copy-on-write of the string, so each undo step costs one string copy at most, and unchanged snapshots cost nothing extra. With a class-based state you would need explicit deep copies, and a forgotten copy would corrupt history.

## Recap

- Structs and enums are value types; classes and actors are reference types with identity, ARC and `deinit`.
- Value semantics means no mutation is visible through another variable. A struct holding a mutable class reference is a value type without value semantics.
- Values are stored inline in their container. They get their own heap box when captured by escaping closures, stored in large existentials, used as `indirect` payloads, or kept across `await` in async frames.
- Standard collections use copy-on-write: copies share a buffer, and the first mutation of a shared buffer copies it after `isKnownUniquelyReferenced` returns false.
- Your own structs get COW only if you write it: private storage class, uniqueness check before every mutation, never leak the reference.
- `mutating` passes `self` as `inout`; `let` freezes a whole struct but only the reference of a class.
- Copying a struct retains every reference inside it; measure before converting to classes.
- SwiftUI views are structs because they are cheap, short-lived descriptions; state and identity live in the framework.
- Default: struct for data, `@MainActor` class for UI state, actor for shared background state, plain class only with a reason.
