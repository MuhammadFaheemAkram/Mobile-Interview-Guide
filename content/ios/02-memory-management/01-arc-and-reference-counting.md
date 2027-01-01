---
title: ARC & Reference Counting
summary: How the compiler and runtime count references, what strong, weak and unowned really do in memory, and why object lifetime is not the same as lexical scope.
level: core
tags: [swift, arc, memory, weak, unowned, side-table, objective-c, performance]
checked: 2026-12-23
---

## Overview

Closing a profile screen before its avatar has loaded crashes the app, and the console says that it read an unowned reference to an object that was already destroyed. In an interview, a candidate explains it well: the download callback captured `[unowned self]` and ran after the screen was released. The interviewer asks one more question: "If the object is gone, how does the runtime know?"

It knows because part of the object is still there. `deinit` has run, but the unowned reference keeps the object's memory allocated, and its header says that it is dead. A weak reference works differently and reads `nil`. The section on strong, weak and unowned in memory shows where the counts live.

Automatic Reference Counting (ARC) is how Swift and Objective-C decide when a class instance dies. The compiler inserts retain and release calls around your code. When an instance's strong count reaches zero, it is deinitialised immediately, on the thread that dropped the last reference, and its memory is freed as soon as no `unowned` reference is left.

There is no garbage collector, no tracing and no pause. That makes iOS memory behaviour predictable, but it also means the runtime never looks for cycles. If two objects own each other, they live forever.

Expect to be asked:

- what the compiler inserts and what the optimiser removes,
- how strong, weak and unowned differ **in memory**, not just in syntax,
- when an object is actually released (it is not "at the closing brace"),
- what ARC costs at runtime and how to reduce that cost in hot code.

## How it works under the hood

### The object header

Every Swift class instance starts with a two-word header on 64-bit platforms:

| Word | Contents |
| --- | --- |
| 0 | Metadata pointer (the `isa` equivalent): points at the class metadata, which holds the vtable and type information |
| 1 | Inline reference counts: one 64-bit word that packs the strong count, the unowned count and flag bits, or a pointer to a side table |

The inline word stores the **strong extra count** (strong references minus one, so a fresh object stores zero), the **unowned count** (which starts at one: all strong references together hold one unowned reference), and flags such as "is deiniting" and "use slow path". Global and static constants the compiler can prove live forever are marked **immortal**: retain and release on them do nothing.

Objective-C objects have a similar idea. On arm64 the `isa` field is a **non-pointer isa**: the class pointer uses only some bits, and the rest hold an inline `extra_rc` count, a `weakly_referenced` bit, a `has_assoc` bit for associated objects, and a `has_sidetable_rc` bit. When `extra_rc` overflows, half of it moves to a global side table of reference counts.

### What the compiler inserts

ARC is a compile-time feature with a tiny runtime. When you write:

```swift
func show(_ user: User) {
    let copy = user
    render(copy)
}
```

the compiler conceptually emits retain and release calls (`swift_retain`, `swift_release`) wherever ownership of a reference is created or ended. The intermediate representation (SIL in its ownership-SSA form) tracks every value as **owned** or **guaranteed** (borrowed), and the ARC optimiser then deletes pairs it can prove are redundant. In the example above, the final code usually has no retain or release at all, because:

- Swift parameters are passed **guaranteed** (+0) by default: the caller promises the object stays alive for the call, so the callee does not retain it.
- `copy` is a new binding to the same reference, used only for the duration of a call that also borrows it, so the copy can be eliminated.

Initialisers and property setters take their arguments **owned** (+1), because they usually store them. Since Swift 5.9 you can state the convention yourself with the `borrowing` and `consuming` parameter modifiers, and end a local binding's lifetime with `consume`.

```mermaid
flowchart LR
  A["Swift source"] --> B["SIL with ownership: owned and guaranteed values"]
  B --> C["ARC optimiser removes redundant pairs"]
  C --> D["LLVM IR with swift_retain and swift_release calls"]
  D --> E["Runtime: atomic update of the inline refcount word"]
```

### Strong, weak and unowned in memory

| | `strong` (default) | `weak` | `unowned` (safe, default) | `unowned(unsafe)` |
| --- | --- | --- | --- | --- |
| Keeps the object alive | Yes | No | No | No |
| Type | `T` | `T?`, always `var` (or `weak let` since Swift 6.3) | `T` or `T?` | `T` |
| Points at | The object | The **side table** | The object | The object |
| After the object deinits | n/a | Reads return `nil` | Reads trap with a clear error | Undefined behaviour: dangling pointer |
| Count it touches | Strong | Weak (in the side table) | Unowned | None |
| Objective-C equivalent | `strong`, `__strong` | `weak`, `__weak` | none | `assign`, `__unsafe_unretained` |

### Side tables and how Swift weak references become nil

The inline word has no room for a weak count. The first time a weak reference to an object is formed (or a count overflows), the runtime allocates a **side table entry** for the object, moves the counts into it, and replaces the inline word with a pointer to the side table plus a flag. From then on the side table holds the strong, unowned and weak counts, and it is never moved back inline.

A Swift `weak var` stores a pointer **to the side table**, not to the object. Reading it calls into the runtime, which looks at the side table: if the object is still live, it retains the object and returns it; if the object has started deiniting, it returns `nil`. Nothing walks your weak variables at deallocation time. They become `nil` lazily, at the moment you read them.

This design, introduced in Swift 4, means the object's own memory can be freed as soon as the strong and unowned counts allow it. Only the small side table entry stays until the last weak reference is overwritten or destroyed. Before Swift 4, weak references pointed straight at the object, so a deinitialised object stayed allocated as a "zombie" until every weak reference had been read or cleared.

All of this is about plain Swift classes. A class that inherits from an Objective-C class, such as a view controller, is counted by the Objective-C runtime, so its `weak` and `unowned` references go through that runtime's own weak table. What your code sees is the same: `nil` from `weak`, and a crash from `unowned`.

Objective-C does it the other way round. `__weak` variables point at the object, and the runtime registers the **address of each weak variable** in a global weak table keyed by the object. When the object deallocates, the runtime walks that table and eagerly writes `nil` into every registered variable. That is why `objc_storeWeak` and `objc_loadWeakRetained` are relatively expensive: they take a lock on a striped side table.

### The object lifecycle

The Swift runtime describes five states:

```mermaid
flowchart TD
  L["Live: strong count above zero"] -->|"last strong release"| D["Deiniting: deinit runs, weak reads return nil, unowned reads trap"]
  D -->|"deinit finished, stored properties destroyed"| X["Deinited: memory still allocated if unowned refs remain"]
  X -->|"unowned count reaches zero"| F["Freed: object memory returned to malloc"]
  F -->|"weak count reaches zero"| Z["Dead: side table entry freed"]
```

Two senior details fall out of this diagram:

- An outstanding **unowned** reference keeps the object's memory allocated (its stored properties are already destroyed). That is what lets a safe `unowned` read detect a dead object and trap with "Attempted to read an unowned reference but object 0x... was already destroyed" (runtimes before Swift 6.3 say "deallocated") instead of reading garbage.
- An outstanding **weak** reference keeps only the side table alive, which is a few words.

### Deinitialisation order

When the strong count hits zero, the release that caused it runs `deinit` synchronously on the current thread:

1. The most derived class's `deinit` body runs.
2. Each superclass `deinit` body runs in turn, up to the root. You never call `super.deinit()`; it is automatic.
3. Stored properties are destroyed as part of that chain: a class's own stored properties are released after its own `deinit` body. Releasing them may cascade into more deinits.
4. The memory is freed when the unowned count allows it.

Inside `deinit`, `self` is still fully usable, but you must not let it escape. If code in `deinit` stores `self` somewhere that outlives the call, the runtime aborts with a message saying the object was deallocated with a non-zero retain count.

`deinit` runs on whatever thread performed the last release, and it is synchronous and nonisolated. Since Swift 6.2, a class isolated to a global actor can declare `isolated deinit` (for the main actor on older iOS versions too, for others iOS 18.4+) so the body runs on that actor (hopping if needed), which makes it safe to touch actor-isolated state while tearing down.

### Object lifetime is not lexical scope

Swift guarantees that an object lives **at least until its last use**, not until the end of the enclosing scope. The optimiser is allowed to release it right after the last use. Since Swift 5.7 the optimiser follows "lexical lifetimes" and will not shorten a variable's lifetime past certain barriers (calls it cannot see into, weak reference loads, synchronisation points), which removed most surprises in practice. The language rule did not change, though. When correctness depends on an object staying alive, say so explicitly:

```swift
let observer = TokenObserver()
withExtendedLifetime(observer) {
    runLoop.run(until: deadline)   // observer guaranteed alive for the whole call
}
```

### Value types that hold references

A struct is not reference counted itself, but every class reference stored inside it is. Copying a struct retains each reference-typed stored property; destroying it releases each one. A struct with six `String` and `Array` fields (both of which can wrap heap buffers) costs up to six retains per copy. This is why large structs of collections are not free to pass around, and why copy-on-write types use `isKnownUniquelyReferenced(&buffer)` to check the strong count before mutating.

### ARC in Objective-C

Objective-C ARC (since iOS 5) applies the same idea to `id` and object pointers. Ownership is spelled with qualifiers and property attributes:

| Property attribute | Variable qualifier | Meaning |
| --- | --- | --- |
| `strong` (default for objects) | `__strong` | Retain on assignment |
| `weak` | `__weak` | Zeroing, non-owning |
| `assign` (default for scalars), `unsafe_unretained` | `__unsafe_unretained` | Non-owning, not zeroed |
| `copy` | n/a | Store `[value copy]`: used for `NSString`, collections and blocks |
| n/a | `__autoreleasing` | Used for out-parameters like `NSError **` |

ARC in Objective-C also follows the naming convention: methods in the `alloc`, `new`, `copy`, `mutableCopy` and `init` families return a +1 (owned) object, everything else returns +0, usually autoreleased. The autorelease side of this is covered in the autorelease pools topic.

### What reference counting costs

`swift_retain` and `swift_release` are atomic read-modify-write operations on the inline word. Uncontended, each costs a few nanoseconds. They become expensive when:

- a hot loop touches many class instances or existentials, so you see `swift_retain` and `swift_release` near the top of a Time Profiler trace,
- several threads retain and release the same object, so its cache line bounces between cores,
- an object has a side table (because something holds a weak reference), which adds an indirection to every count operation,
- you bridge Objective-C objects, which goes through `objc_retain` and possibly the global refcount side tables.

## Code examples

### Watching ARC with deinit logs

```swift
final class Session {
    let id: String
    init(id: String) {
        self.id = id
        print("Session \(id) init")
    }
    deinit { print("Session \(id) deinit") }
}

final class Screen {
    let session: Session              // strong: Screen owns the session
    weak var parent: Screen?          // weak: back-reference, never owns
    unowned let app: AppContext       // unowned: app always outlives a screen

    init(session: Session, parent: Screen?, app: AppContext) {
        self.session = session
        self.parent = parent
        self.app = app
    }
}

final class AppContext {}

func demo() {
    let app = AppContext()
    var root: Screen? = Screen(session: Session(id: "A"), parent: nil, app: app)
    let child = Screen(session: Session(id: "B"), parent: root, app: app)
    root = nil                              // prints "Session A deinit"
    print(child.parent == nil)              // true: the weak read sees a dead object
}                                           // "Session B deinit" after child's last use
```

### Unowned and optional unowned

```swift
final class Customer {
    let name: String
    var card: CreditCard?
    init(name: String) { self.name = name }
}

final class CreditCard {
    let number: String
    unowned let owner: Customer   // a card never outlives its customer

    init(number: String, owner: Customer) {
        self.number = number
        self.owner = owner
    }
}

final class Node {
    unowned var parent: Node?     // optional unowned (Swift 5+): may be nil, never retained
    var children: [Node] = []
}
```

Use `unowned` when there is a **structural** guarantee that the referenced object outlives the referencing one. If you cannot point to that guarantee in the code, use `weak`.

### Ending a lifetime early with `consume`

```swift
final class LargeBuffer {
    var bytes = [UInt8](repeating: 0, count: 50_000_000)
    deinit { print("buffer freed") }
}

func process() async {
    let buffer = LargeBuffer()
    let summary = summarise(buffer)
    _ = consume buffer              // Swift 5.9+: the binding ends here, the buffer is released now
    await upload(summary)           // the 50 MB are not held across this suspension
}

func summarise(_ buffer: LargeBuffer) -> Int { buffer.bytes.count }
func upload(_ value: Int) async {}
```

### Borrowing and consuming parameters

```swift
final class Image {}

struct Thumbnailer {
    // borrowing: caller keeps ownership, no retain needed (this is the default for most parameters)
    func size(of image: borrowing Image) -> Int { 0 }

    // consuming: the callee takes ownership, so storing it needs no extra retain
    mutating func enqueue(_ image: consuming Image) {
        pending.append(image)
    }

    private var pending: [Image] = []
}
```

### `withExtendedLifetime` for an object that is only referenced weakly elsewhere

```swift
import Foundation

final class PingResponder: NSObject {
    @objc func ping(_ note: Notification) { print("pong") }
}

func runPingTest() {
    let responder = PingResponder()
    NotificationCenter.default.addObserver(
        responder, selector: #selector(PingResponder.ping(_:)),
        name: .init("ping"), object: nil)       // the centre does not retain responder

    withExtendedLifetime(responder) {
        NotificationCenter.default.post(name: .init("ping"), object: nil)
    }
}
```

The notification centre keeps an unretained reference to selector-based observers. Without the explicit lifetime, nothing in the language forbids releasing `responder` right after `addObserver`.

### Objective-C property attributes

```objectivec
@interface ProfileViewController : UIViewController
@property (nonatomic, strong) UserService *service;               // owns it
@property (nonatomic, weak) id<ProfileDelegate> delegate;         // zeroing back-reference
@property (nonatomic, copy) NSString *displayName;                // defend against NSMutableString
@property (nonatomic, copy) void (^onClose)(void);                // blocks are copied
@property (nonatomic, assign) NSInteger retryCount;               // scalar, no ownership
@property (nonatomic, unsafe_unretained) UIView *legacyAnchor;    // dangling risk, avoid
@end
```

## Pitfalls and interview traps

> [!TRAP]
> "ARC is a form of garbage collection." It is reference counting done at compile time plus a small runtime. There is no tracing, no collector thread and no cycle detection. A cycle leaks forever.

> [!TRAP]
> "An object is released at the end of its scope." Swift only guarantees it lives until its last use. Code that relies on an object staying alive because a variable is still "in scope" (a token, a lock owner, an observer held only weakly elsewhere) must use `withExtendedLifetime` or keep using the object.

> [!TRAP]
> "`unowned` is just a non-optional `weak`." Weak references point to a side table and read as `nil` after deinit. Safe unowned references point at the object, keep its memory allocated, and trap on access after deinit. `unowned(unsafe)` does neither and reads freed memory.

> [!TRAP]
> "Swift weak references are zeroed when the object dies." Objective-C zeroes them eagerly at dealloc. Swift does not touch them; the read goes through the side table and returns `nil`. The visible behaviour is the same, the mechanism and cost are not.

> [!WARNING]
> `deinit` runs on whichever thread performed the last release. If a background task holds the last reference to a `@MainActor` view model, its `deinit` runs on that background thread. (UIKit moves deallocation of its own views and view controllers to the main thread, but your other classes get no such help.) Main-actor-isolated classes that touch UI in `deinit` should use `isolated deinit` (Swift 6.2+) or avoid UI work there.

> [!TRAP]
> "Structs avoid ARC." A struct is not counted, but every reference it stores is. Copying a struct with many `String`, `Array` or class fields does many retains.

> [!WARNING]
> Never let `self` escape from `deinit` (for example by registering it somewhere or capturing it in a closure that outlives the call). The runtime aborts because the object would be freed while still referenced.

## Interview questions

### Q1. What is ARC, and how is it different from garbage collection?

ARC is automatic reference counting. Each class instance has a reference count, the compiler inserts retain and release operations where references are created and destroyed, and when the strong count reaches zero the object is deinitialised and freed immediately, on the thread that released it.

A tracing garbage collector instead periodically finds reachable objects from roots and frees the rest. The trade-offs:

- ARC is **deterministic**: you know when `deinit` runs, so it works for resource cleanup (closing files, cancelling tasks). GC finalisers run "some time later".
- ARC has **no pauses** and a lower peak memory, which matters on phones with hard memory limits.
- ARC cannot reclaim **cycles**. GC handles them naturally.
- ARC pays a small cost on every reference copy (atomic increments), spread evenly over the program. GC pays in bursts.

Apple did ship a garbage collector for Objective-C on macOS, then introduced ARC in 2011 and deprecated the collector a year later. On iOS the collector was never available.

### Q2. What does the compiler actually insert, and how does the optimiser reduce it?

Conceptually, the compiler retains a reference whenever a new owner is created (storing it in a property, a variable that outlives the expression, a closure capture) and releases it when that owner goes away. Internally SIL marks every value as owned (+1) or guaranteed (+0, borrowed), and the ARC optimiser removes retain and release pairs that cancel out, sinks releases, and avoids copies of values that are only borrowed.

Key conventions: ordinary function parameters are guaranteed, so passing an object to a function usually costs nothing. Initialiser and setter parameters are owned, because they usually store the value. Since Swift 5.9 you can choose explicitly with `borrowing` and `consuming`, and `consume x` ends a binding's lifetime early. In practice, a debug build has far more retain and release calls than a release build, which is one reason performance must always be measured in release configuration.

### Q3. Explain strong, weak and unowned. When do you use each?

- **Strong** (default): the reference owns the object and keeps it alive. Use it for ownership: a view controller owns its view model, a service owns its cache.
- **Weak**: does not keep the object alive and becomes `nil` when the object dies, so it must be an optional `var` (or `weak let` in Swift 6.3+). Use it for back-references and references whose target may legitimately die first: delegates, parents, observers, `[weak self]` in long-lived closures.
- **Unowned**: does not keep the object alive and is not optional. Accessing it after the object died is a guaranteed crash. Use it only when the referenced object structurally outlives the referencing one, like a `CreditCard` that cannot exist without its `Customer`, or a child that its parent owns and destroys.

My default for anything not clearly structural is `weak`: a `nil` you can handle is better than a crash you cannot.

### Q4. Where are reference counts stored for a Swift object?

In the object's second header word. On 64-bit platforms it packs the strong extra count, the unowned count and flags (deiniting, immortal, slow path). Most objects never need anything else.

When an object first gets a weak reference, or a count overflows, the runtime allocates a **side table entry**, moves the counts there, and replaces the inline word with a pointer to it. The side table holds strong, unowned and weak counts plus a pointer back to the object. It stays for the rest of the object's life and outlives the object until the weak count drops to zero.

Objective-C keeps the common case in the non-pointer `isa` (`extra_rc` bits) and overflows into global side tables keyed by object address. It also keeps a global weak table listing the addresses of all `__weak` variables pointing at each object.

### Q5. How does a weak reference become nil in Swift, and how is that different from Objective-C?

In Swift, a weak variable points at the object's side table. When the strong count reaches zero, the object is marked as deiniting; nothing touches the weak variables. Later, when you read the weak variable, the runtime checks the side table, sees the object is no longer live, and returns `nil`. Zeroing is lazy and happens on read. The object's memory can already be freed; only the side table entry remains until the last weak reference goes away.

In Objective-C, the runtime records the address of every `__weak` variable in a global weak table. During `dealloc` it looks up the object, walks the list and writes `nil` into each variable eagerly. That is why forming and loading Objective-C weak references takes a lock and is slower than a strong reference.

The observable result is the same: a weak reference never yields a dead object.

### Q6. What is the difference between `unowned` and `unowned(unsafe)`?

Both are non-owning and non-optional. Safe `unowned` increments the object's **unowned count**. When the strong count reaches zero the object is deinitialised, but its memory stays allocated while unowned references exist. Reading an unowned reference checks the state and traps deterministically with "Attempted to read an unowned reference but object 0x... was already destroyed" ("deallocated" before Swift 6.3). So it is a guaranteed, debuggable crash.

`unowned(unsafe)` touches no count at all. It is a raw pointer, like Objective-C `__unsafe_unretained` or `assign`. Reading it after the object died is undefined behaviour: it may appear to work, crash later somewhere unrelated, or read another object that reused the address.

`unowned(unsafe)` exists for hot paths where you have proven the lifetime and want to avoid the count update. I would only accept it in code with a measured performance reason and a comment explaining the lifetime guarantee.

### Q7. What does this print?

```swift
final class Box {
    let id: Int
    init(_ id: Int) { self.id = id; print("init \(id)") }
    deinit { print("deinit \(id)") }
}

func run() {
    let a = Box(1)
    var b: Box? = Box(2)
    weak var w = b
    b = nil
    print(w == nil)
    print(a.id)
}
run()
```

Output:

```bash
init 1
init 2
deinit 2
true
1
deinit 1
```

`b = nil` drops the only strong reference to box 2, so its `deinit` runs synchronously inside that assignment. The weak variable `w` then reads as `nil`. Box 1 is released after its last use, `print(a.id)`, at the latest when `run` returns.

### Q8. What does this print, and why is "it depends" a fair answer?

```swift
func lifetimeDemo() {
    let obj = Box(7)
    weak var w = obj
    print(w?.id as Any)
}
```

In a debug build it prints `init 7`, `Optional(7)`, `deinit 7`. Swift's formal rule is that an object lives at least until its **last use**, and the last use of `obj` is the line that initialises `w`. The optimiser is therefore allowed to release `obj` before the `print`, in which case it would print `nil`.

Since Swift 5.7, the optimiser respects lexical lifetimes and does not shorten a variable's lifetime across a weak reference load or an opaque call, so today's release builds also print `Optional(7)` in this case. But that is an implementation choice, not a guarantee. If correctness depends on `obj` being alive, write `withExtendedLifetime(obj) { ... }` or keep using `obj` after the read.

> [!SENIOR]
> Real bugs of this kind show up with observation tokens, `NSObject` observers held only by a notification centre, and objects whose only strong reference is a local variable while work happens through a weak reference or a raw pointer. Mention `withExtendedLifetime` and `consume` together: one extends a lifetime explicitly, the other ends it explicitly.

### Q9. In what order does deinitialisation happen? What does this print?

```swift
final class Logger {
    let name: String
    init(_ name: String) { self.name = name }
    deinit { print("Logger \(name) deinit") }
}

class Base {
    let log = Logger("base")
    deinit { print("Base deinit") }
}

final class Child: Base {
    deinit { print("Child deinit") }
}

var c: Child? = Child()
c = nil
```

Output: `Child deinit`, `Base deinit`, `Logger base deinit`.

The most derived `deinit` body runs first, then each superclass body, automatically (there is no `super.deinit()`). A class's stored properties are destroyed after its own `deinit` body, so `log` is released after `Base deinit` prints, which triggers the logger's own `deinit`. Everything happens synchronously inside `c = nil`, on the current thread. The memory is freed afterwards unless unowned references keep it allocated.

### Q10. What happens if `self` escapes from `deinit`?

During `deinit` the object is already committed to being destroyed. If you store `self` somewhere that outlives the call, for example append it to a global array or capture it in a closure dispatched to a queue, you create a strong reference to an object whose memory is about to be freed. The Swift runtime detects the non-zero count when deinit finishes and aborts with a message that the object was deallocated with a non-zero retain count and that its deinit may have created a strong reference to self.

Safe patterns: in `deinit`, only release resources, cancel tasks, invalidate timers and remove observers. Never schedule async work that captures `self`. If cleanup must happen on another actor, either copy the needed values out first or, for global-actor-isolated classes in Swift 6.2+, use `isolated deinit`.

### Q11. Does a struct participate in ARC?

The struct value itself has no reference count: it lives inline in a variable, a stack frame or another object. But every stored property that is a reference (a class instance, a closure, an existential holding a class, and the heap buffers inside `String`, `Array`, `Dictionary`, `Data`) is counted. Copying the struct retains each of those; destroying the copy releases each. (Small strings, up to 15 UTF-8 bytes, are stored inline and need no retain.)

That has two consequences. First, a struct containing a class reference shares that object between copies, so "value semantics" only holds if the class is immutable or wrapped in copy-on-write. Second, a large struct with many reference fields is expensive to copy in hot code. Copy-on-write collections check `isKnownUniquelyReferenced` on their buffer before mutating, which is a direct read of the strong count.

### Q12. How does ARC work in Objective-C, and what do the property attributes mean?

The compiler inserts `objc_retain`, `objc_release` and `objc_autorelease` calls according to ownership qualifiers and naming conventions. Properties declare the ownership of their backing instance variable:

- `strong`: retains on set.
- `weak`: zeroing non-owning reference, registered in the runtime's weak table.
- `assign`: plain assignment, correct for scalars; for objects it is a dangling pointer risk.
- `unsafe_unretained`: explicit non-zeroing object reference.
- `copy`: stores `[newValue copy]`. Use it for `NSString`, `NSArray`, `NSDictionary` so a caller cannot mutate a mutable instance you hold, and for blocks.

Methods whose names begin with `alloc`, `new`, `copy`, `mutableCopy` or `init` return owned (+1) objects; others return +0. ARC relies on that convention, so violating it in manual code or C APIs leads to leaks or over-releases. Objective-C ARC also cannot manage Core Foundation objects, which is why CF bridging casts exist.

### Q13. What does reference counting cost, and how do you reduce it in hot code?

Each retain or release is an atomic update to the object's refcount word, a few nanoseconds when uncontended. It adds up when a tight loop touches many class instances, when objects with side tables are counted (extra indirection), when several threads hammer the same object (cache-line contention), or when Objective-C bridging is involved.

How I reduce it, after confirming in a release-build Time Profiler trace that `swift_retain` and `swift_release` are significant:

- Use structs of plain data for hot data, and arrays of values rather than arrays of objects.
- Mark classes `final` and keep code in one module (or use whole-module optimisation) so the optimiser can see more and remove more pairs.
- Avoid existentials (`any Protocol`) in hot loops; generics specialise and avoid boxing.
- Use `borrowing` and `consuming` parameters to avoid needless copies, and `consume` to end lifetimes early.
- Remove unnecessary weak references from objects created in bulk, since they force side tables.

`unowned(unsafe)` and `Unmanaged` are the last resort, not the first.

> [!SENIOR]
> A senior answer says "measure first". Most apps never have an ARC bottleneck; the times I have seen one were parsers and diffing code building millions of small class instances. Converting the model to structs fixed both the ARC traffic and the allocation count.

### Q14. What changed with `weak let` and `isolated deinit` in recent Swift?

`weak let` (SE-0481, Swift 6.3) allows a weak reference that is never reassigned. Before, weak references had to be `var`, which made any class holding one mutable from the compiler's point of view and blocked it from being `Sendable`. A `final class` with only `let` properties of `Sendable` types can now include a `weak let` to a `Sendable` object and still be `Sendable`. The reference still becomes `nil` when the target dies; `let` only means you cannot point it somewhere else.

`isolated deinit` (SE-0371, Swift 6.2) lets a deinitialiser of an actor or a global-actor-isolated class run isolated to that actor. Without it, `deinit` is nonisolated and runs on whatever thread released the last reference, so calling `@MainActor` methods or reading non-`Sendable` isolated properties there is a compile-time error in Swift 6 mode. With it, the runtime hops to the actor if the last release happened elsewhere. For the main actor the compiler adds what older systems lack, so any deployment target works. For other actors it needs runtime support, so the deployment target must be iOS 18.4 or later.

Both changes exist because strict concurrency made the old ARC rules collide with isolation checking.

### Q15. A teammate wants to mark every `weak` in the codebase `unowned` "for performance". How do you respond?

I would push back. The performance gain is small: weak references cost a side table and an indirection, unowned references cost an unowned count update. The risk is large: every place where the lifetime assumption is wrong becomes a crash instead of a no-op. Lifetimes in UI code change over time, for example a screen presented differently or a callback delivered after dismissal, so an assumption that is true today can break silently in six months.

I would ask for a profile showing weak references in a hot path. If there is one, fix that path specifically, document the lifetime guarantee, and prefer restructuring ownership (for example passing values instead of objects) over `unowned`. For the rest of the codebase, `weak` stays the default, and `unowned` is reserved for structural relationships like a child that cannot outlive its parent.

## Problem solving

### Problem 1: Predict the deinit order

Predict the output. Then explain which line triggers each `deinit`.

```swift
final class Tracker {
    let name: String
    init(_ name: String) { self.name = name }
    deinit { print("deinit \(name)") }
}

func scenario() {
    var list: [Tracker] = [Tracker("a"), Tracker("b")]
    let keep = list[0]
    list.removeAll()
    print("after removeAll")
    var holder: Tracker? = Tracker("c")
    unowned let ref = holder!
    holder = nil
    print("after holder = nil")
    print(keep.name)
}
```

#### Solution

```bash
deinit b
after removeAll
deinit c
after holder = nil
a
deinit a
```

- `removeAll()` releases the array's references. `b` has no other owner and dies inside that call. `a` survives because `keep` owns it.
- `holder = nil` drops the only strong reference to `c`, so it deinitialises immediately. The unowned `ref` keeps the memory allocated but not the object alive. Reading `ref` now would trap; the code never does.
- `a` is released after `keep`'s last use, by the end of the function.

### Problem 2: Write a lifetime-safe weak box and a leak-free registry

Write a generic `WeakBox` and a `Registry` that holds observers weakly, compacts dead entries, and notifies live ones. It must be usable from the main actor only.

#### Solution

```swift
struct WeakBox<Object: AnyObject> {
    weak var object: Object?
    init(_ object: Object) { self.object = object }
}

@MainActor
protocol PriceObserver: AnyObject {
    func priceDidChange(_ price: Decimal)
}

@MainActor
final class PriceRegistry {
    private var observers: [WeakBox<AnyObject>] = []   // WeakBox<any PriceObserver> does not compile

    func add(_ observer: any PriceObserver) {
        compact()
        guard !observers.contains(where: { $0.object === observer }) else { return }
        observers.append(WeakBox(observer))
    }

    func remove(_ observer: any PriceObserver) {
        observers.removeAll { $0.object == nil || $0.object === observer }
    }

    func publish(_ price: Decimal) {
        compact()
        // Copy the live objects first so an observer can remove itself while being notified.
        let live = observers.compactMap { $0.object as? any PriceObserver }
        for observer in live {
            observer.priceDidChange(price)
        }
    }

    private func compact() {
        observers.removeAll { $0.object == nil }
    }
}
```

Each entry costs one side table on the observer, which is fine for a registry. The registry never keeps an observer alive, dead entries are cleaned up lazily, and notifications iterate over a strong snapshot so the list can change during delivery. `WeakBox` needs `Object: AnyObject` because only class instances can be referenced weakly. The trap is that `WeakBox<any PriceObserver>` does not compile: a pure Swift protocol type does not satisfy `AnyObject` as a generic argument, even when the protocol is class-constrained. So the registry stores `WeakBox<AnyObject>` and casts back when it publishes; a non-generic box with `weak var object: (any PriceObserver)?` works too.

## Recap

- ARC is compile-time inserted retain and release plus a small runtime; no collector, no cycle detection.
- Swift objects keep counts inline in the second header word; a side table appears when a weak reference is formed or a count overflows.
- Swift weak references point at the side table and read as `nil` lazily; Objective-C weak references are zeroed eagerly through a global weak table.
- Safe `unowned` keeps the dead object's memory and traps on access; `unowned(unsafe)` is a dangling pointer.
- Object lifetime ends after last use, not at the closing brace; use `withExtendedLifetime` to guarantee, `consume` to end early.
- `deinit` runs synchronously on the releasing thread, most derived class first; never let `self` escape; `isolated deinit` exists since Swift 6.2.
- Structs are not counted, but every reference they contain is.
- Objective-C property attributes: `strong`, `weak`, `copy` for strings, collections and blocks, `assign` for scalars only.
- Retain and release are atomic: measure in a release build before optimising, and prefer structs, `final`, generics and `borrowing` over unsafe tricks.
