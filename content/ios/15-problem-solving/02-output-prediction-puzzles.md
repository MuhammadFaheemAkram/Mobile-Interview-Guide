---
title: Output Prediction Puzzles
summary: Over forty "what does this print" and "does it compile" Swift puzzles on value semantics, copy-on-write, closures, defer, dispatch, inheritance, optionals, ARC, property observers, GCD, Swift concurrency and errors.
level: advanced
tags: [swift, puzzles, value-semantics, closures, arc, dispatch, gcd, concurrency, actors]
checked: 2026-12-23
---

## Overview

Output prediction is a favourite screening tool for iOS roles because it is fast, hard to bluff and exposes how deep your Swift goes. The interviewer shows ten lines and asks what prints, in what order, whether it compiles, or whether it crashes. Getting it right needs the actual rules: value versus reference semantics, how closures capture, which calls are dispatched statically, when ARC frees an object, and how GCD queues and Swift concurrency order work.

Each puzzle has the code and a collapsed solution with the output and the reason. Cover the solution, say your prediction out loud with the reason, then check. The reason matters more than the output: the follow-up is always "why?" and then "how would you fix it?" or "where have you seen this in production?".

Unless a puzzle says otherwise, assume the code runs as top-level code in a `main.swift` file (or a playground), built in debug, in the Swift 6 language mode. Puzzles marked with a main-thread or main-actor context assume they run inside an app, where the main run loop keeps the process alive.

> [!NOTE]
> Every puzzle here is deterministic except where the solution says otherwise. When ordering depends on timing, the solution says so, gives the typical output, and explains which part is guaranteed. Saying "this part is not guaranteed" is itself a strong answer in an interview.

## How it works under the hood

Seven rules explain almost every puzzle on this page. Learn them before you start.

**1. Value types copy, reference types share.** Assigning a struct, enum, tuple, `Array`, `Dictionary`, `Set` or `String` produces an independent value. Assigning a class instance copies the reference, so both names point at the same object. A struct that contains a class reference copies the reference, not the object: the copy is shallow.

**2. Copy-on-write is a library technique, not a language feature.** Standard collections share one buffer between copies and copy it on the first mutation while it is shared, checked with `isKnownUniquelyReferenced`. Your own struct that wraps a class gets no such behaviour unless you write it.

**3. Closures capture variables, not values.** A closure that uses a variable sees its current value when it runs, and its writes are visible outside. A capture list, `[x]`, copies the value at the moment the closure is created. For a class reference, the capture list copies the reference, so later mutations of the object are still visible.

**4. `defer` runs when its scope exits, last registered first.** The scope is the enclosing block, not the function. The return value is evaluated before deferred blocks run.

**5. Dispatch depends on how a method is declared, not only on how it is called.**

| Call | Dispatch |
| --- | --- |
| Protocol requirement through `any P` or a generic `T: P` | Witness table, dynamic |
| Method declared only in a protocol extension | Static, chosen by the static type |
| Non-final class method | Virtual table, dynamic |
| `final`, `private`, struct and enum methods | Static, often inlined |
| `@objc dynamic` | Objective-C message send |
| Choosing between overloads | Static, at compile time |

```mermaid
flowchart TD
  A["Method call"] --> B{"Declared as a protocol requirement?"}
  B -->|"Yes"| C["Witness table: runtime type's implementation"]
  B -->|"No"| D{"Declared only in a protocol extension?"}
  D -->|"Yes"| E["Static: implementation for the static type"]
  D -->|"No"| F{"Non-final class method?"}
  F -->|"Yes"| G["Virtual table: subclass override wins"]
  F -->|"No"| H["Static dispatch"]
```

**6. ARC frees an object when its last strong reference goes away.** `weak` references do not count and become `nil`; `unowned` references do not count and trap if used after the object is freed. The language guarantees only that an object lives until its last use. In debug builds that is usually the end of the scope; optimised builds may release earlier, so code that depends on `deinit` timing should use `withExtendedLifetime`.

**7. Queues and actors order work, they do not start it early.**

| Construct | When the work runs |
| --- | --- |
| `serialQueue.async { }` | Later, after earlier blocks on that queue, in FIFO order |
| `queue.sync { }` | Now, on the calling thread, after the queue is free; blocks the caller |
| `DispatchQueue.main.async { }` from the main thread | After the current main-thread code returns to the run loop |
| `Task { }` in a main-actor context | Later, on the main actor, once the current synchronous code finishes |
| `Task.immediate { }` (iOS 26+) | Now, synchronously, until its first suspension |
| `async let` | Starts immediately as a child task; cancelled and awaited at scope exit if not awaited |
| Code after `await` inside an actor | May interleave with other calls to the same actor (reentrancy) |

## Pitfalls and interview traps

> [!TRAP]
> **"Structs are always copied deeply."** A struct holding a class reference copies the reference. Two copies of the struct then mutate the same object, which is how "value types" end up with reference bugs.

> [!TRAP]
> **"A protocol extension method can be overridden by the conforming type."** Only methods declared in the protocol body are requirements and dispatch dynamically. A method that exists only in the extension is chosen by the static type, so a conforming type's method with the same name is ignored when called through the protocol.

> [!TRAP]
> **"`[weak self]` fixes every closure leak."** It fixes cycles where the object owns the closure. A `lazy var` closure that uses `self`, a timer that retains its target, and a stored `Task` that captures `self` strongly and never finishes are the common leaks that survive a quick review.

> [!TRAP]
> **"`Task { }` runs in the background."** A `Task` created in a main-actor context inherits the main actor. It runs on the main thread, later, after the current synchronous code finishes. Use `@concurrent` functions or `Task.detached` when you really need to leave the actor.

> [!TRAP]
> **"Code inside an actor method is atomic."** Only the code between suspension points is. After an `await`, other calls may have run on the same actor and changed its state, so check state again after every `await`.

> [!WARNING]
> Several puzzles compile and then crash at runtime: reading an `unowned` reference after its object is freed, calling `DispatchQueue.main.sync` from the main thread, and calling `sync` on the serial queue you are already running on. These reach production regularly, so always state the fix along with the output.

> [!SENIOR]
> After the output, connect the puzzle to a real failure and to the tool that prevents it. "This is why our view controller never deallocated: the lazy closure captured `self`; the memory graph debugger showed the cycle." "This is the reentrancy bug that double-spent a wallet balance; we fixed it by re-checking after the `await`." Naming the Instruments template, the strict-concurrency diagnostic or the test that catches it is what separates a senior answer from a correct one.

## Interview questions

### Q1. How do you explain the difference between value and reference semantics in one minute?

With value semantics, every variable holds its own independent value: assigning or passing it gives the receiver a copy, and mutating one copy never affects another. With reference semantics, variables hold references to a shared instance, so a mutation through one reference is visible through all of them. In Swift, structs, enums, tuples and the standard collections have value semantics; classes and actors have reference semantics. The subtle part is composition: a struct is only as "value" as its stored properties, so a struct containing a class reference has shared mutable state. Choose value types by default for models, and classes when you need identity, shared mutable state or inheritance.

### Q2. How does copy-on-write work, and how do you implement it for your own type?

The type stores its data in a private class instance. Copies of the struct share that instance. Before any mutation, a mutating method checks `isKnownUniquelyReferenced(&storage)`; if the buffer is shared, it clones it first, so the mutation only affects this copy. Reads never copy. This gives value semantics with O(1) copies. The traps are that the check needs a `var` stored property passed `inout`, and that every mutating path must go through the check, including setters. The standard library's `Array`, `Dictionary`, `Set` and `String` do exactly this, which is why passing them around is cheap and the first write after a copy costs O(n).

```swift
struct Bag {
    private final class Storage {
        var values: [Int]
        init(_ values: [Int]) { self.values = values }
    }
    private var storage = Storage([])

    var values: [Int] { storage.values }

    mutating func add(_ value: Int) {
        if !isKnownUniquelyReferenced(&storage) {
            storage = Storage(storage.values) // Clone only when shared.
        }
        storage.values.append(value)
    }
}
```

### Q3. What exactly does a closure capture, and what does a capture list change?

By default, a closure captures variables by reference: it keeps the variable's storage alive (boxing it on the heap if needed) and reads its current value whenever it runs. So a closure created in a loop that reads a variable mutated later sees the later value, and writes inside the closure are visible outside. A capture list, `[x]`, evaluates `x` when the closure is created and stores that value as an immutable constant inside the closure. For a value type that freezes the value. For a class reference it freezes the reference, so mutations of the object remain visible, but reassigning the outer variable does not. `[weak self]` and `[unowned self]` are capture lists that also change the ownership of the captured reference.

### Q4. What are the rules for `defer`?

A `defer` block runs when control leaves the scope it is declared in, whether by reaching the end, `return`, `break`, `continue` or a thrown error. Multiple `defer` blocks in one scope run in reverse order of declaration. The scope is the nearest block, so a `defer` inside a `do` block or a loop body runs at the end of that block or iteration. A `defer` only registers when execution reaches it, so a `defer` after an early `return` never runs. The return value is computed before deferred code runs, so a `defer` that changes a local variable does not change the returned value. A `defer` cannot `return` or `throw` out of the scope. Swift 6.4 also allows `await` inside `defer` for async cleanup.

### Q5. When is a method call dispatched statically and when dynamically?

Protocol requirements are dispatched through the witness table, so calls through `any P` or a generic `T: P` reach the conforming type's implementation. Methods that exist only in a protocol extension are dispatched statically using the static type, so the conforming type's same-named method is not called through the protocol. Non-final class methods go through the class's virtual table, so overrides win. `final` methods, `private` methods, and struct and enum methods are static and can be inlined. `@objc dynamic` methods use Objective-C message sending, which is what KVO and method swizzling rely on. Overload selection is always static: it uses compile-time types, never the runtime type of an argument.

### Q6. Why does a subclass method not "override" a protocol's default implementation?

Because the conformance belongs to the superclass. When `Base` conforms to `P` and relies on the extension's default for a requirement, the compiler fills `Base`'s witness table with the default implementation. `Derived` inherits that conformance and that witness table. Declaring a same-named method in `Derived` does not override anything, because `Base` has no class method to override, so the witness table still points at the default. The fix is to implement the requirement in `Base` itself (even if it just calls the default behaviour) so it becomes a class method in the vtable, and then `override` it in `Derived`.

### Q7. Why is it safe in Swift for a superclass initialiser to call an overridden method, when it is dangerous in Java or Kotlin?

Because of Swift's two-phase initialisation. In phase one, each class initialises all of its own stored properties before calling `super.init`, all the way up the chain. Only after the topmost initialiser has finished phase one can methods be called on `self`. So when `Animal.init` calls an overridden `setup()`, the `Dog` part of the object is already fully initialised, including properties with default values. In Java or Kotlin, superclass constructors run before subclass field initialisers, so an overridden method called from the superclass constructor sees default or `null` fields. Swift's compiler enforces the ordering, which is why you cannot use `self` before `super.init` in a designated initialiser.

### Q8. Which optional rules catch people out in output puzzles?

Three. First, `??` has lower precedence than arithmetic, so `count ?? 0 + 10` means `count ?? (0 + 10)`. Second, optional chaining always returns an optional, even for a non-optional property or a `Void` method, so `a?.b = c` evaluates to `Void?`, which is `nil` when the chain fails; that is how you check whether an assignment through a chain happened. Third, `try?` flattens since Swift 5: `try?` on a function returning `Int?` gives `Int?`, not `Int??`. Also remember that comparing an optional with a non-optional promotes the non-optional, so `flag == true` is false and `flag != false` is true when `flag` is `nil`.

### Q9. When exactly does `deinit` run, and can you rely on scope end?

`deinit` runs synchronously when the last strong reference is released, on the thread that released it (an `isolated deinit`, Swift 6.2, runs on its actor instead). In a debug build, a local variable's reference is usually released at the end of its scope. The language only guarantees that the object lives until its last use; the optimiser may release it earlier, although in practice it is conservative about moving a release past calls with side effects. If correctness depends on an object staying alive (a token, an observation, a lock owner), use `withExtendedLifetime(object) { ... }` or keep a stored reference. Never put work in `deinit` that must happen at a precise moment or that touches main-actor UI state from another thread.

### Q10. What is the difference between `weak`, `unowned` and `unowned(unsafe)`?

All three avoid a strong reference. `weak` is always optional and becomes `nil` automatically when the object is freed; it costs a side-table entry and an atomic load. `unowned` is usually non-optional and assumes the object outlives the reference; accessing it after the object is freed traps deterministically with a clear error. `unowned(unsafe)` skips the check entirely, so a use after free is undefined behaviour, like `__unsafe_unretained` in Objective-C. Use `weak` by default for delegates and closure captures, `unowned` only when the lifetimes are tied by design (a child that cannot outlive its parent), and `unowned(unsafe)` almost never.

### Q11. What are the rules for property observers?

`willSet` and `didSet` run on every assignment, even when the new value equals the old one, except during the declaring type's own initialiser (they do run when a subclass initialiser assigns an inherited property after `super.init`). Mutating a collection property in place, such as `items.append(x)` or `items[0] = y`, counts as an assignment of the whole property, so observers fire once per mutation with the full old value. Passing an observed property as `inout` uses copy-in copy-out: the function works on a temporary, and observers fire once when the value is written back. `lazy` properties can have observers with current compilers (old ones rejected them), and their initialisation is not thread-safe.

### Q12. What is the difference between `sync` and `async`, and when does `sync` deadlock?

`async` enqueues the block and returns immediately. `sync` enqueues the block and blocks the calling thread until the block has run; as an optimisation, the block usually runs on the calling thread. On a serial queue, a block submitted with `sync` waits for every block already queued, so ordering is still FIFO. `sync` deadlocks when the calling code is itself running on the target serial queue, because the queue cannot start the new block until the current one finishes, and the current one is waiting for the new one. The classic case is `DispatchQueue.main.sync` from the main thread. Modern libdispatch detects the simple case and crashes with "dispatch_sync called on queue already owned by current thread", even when the same thread gets back to the queue through another queue's `sync`. A cycle across two threads (one on A syncs to B while one on B syncs to A) is not detected and hangs.

### Q13. How do `Task { }`, `Task.detached { }` and `Task.immediate { }` differ?

`Task { }` creates an unstructured task that inherits the current actor isolation, priority and task-local values. Created on the main actor, its body runs on the main actor, but later: it is enqueued and runs after the current synchronous code finishes. `Task.detached { }` inherits nothing: no actor, no priority, no task locals, so its body runs on the concurrent pool. `Task.immediate { }` (Swift 6.2, iOS 26+) starts running synchronously in the caller's context until its first suspension point, then continues like a normal task; it is useful when the first part of the work must happen before the caller continues, such as updating UI state from a synchronous callback. None of the three is cancelled when the creating scope ends; only structured tasks are.

### Q14. What is actor reentrancy and how do you defend against it?

An actor runs one piece of code at a time, but when an actor method suspends at an `await`, the actor is free to run other calls. When the method resumes, the actor's state may have changed. This avoids deadlocks but allows logic races: two withdrawals that both checked the balance before either subtracted it. Defences: do the check and the mutation in the same synchronous section with no `await` between them; re-check invariants after every `await`; reserve the state before suspending (subtract first, refund on failure); or deduplicate concurrent work by storing an in-flight `Task` in a dictionary so later callers await the same task. Reentrancy is a design property, not a bug in the compiler, so strict concurrency checking does not catch it.

### Q15. What happens to an `async let` you never await, and how does it differ from a task group?

An `async let` starts a child task immediately. If the scope exits without awaiting it, Swift cancels the child and then implicitly awaits it before the scope exits, so the function does not return until the child has finished, cancelled or not. That is structured concurrency: no child outlives its parent. A task group is the dynamic version for a variable number of children; results arrive in completion order, so you collect them by key or index if order matters. Both propagate cancellation to children automatically, and in both an error thrown by one child does not cancel its siblings unless the error propagates out of the scope, which cancels the rest.

### Q16. Is cancellation in Swift concurrency preemptive?

No, it is cooperative. Calling `cancel()` sets a flag on the task and its child tasks and runs any cancellation handlers; it does not stop running code. The task's code must check `Task.isCancelled`, call `try Task.checkCancellation()`, or await an API that responds to cancellation. `Task.sleep` throws `CancellationError` immediately, `URLSession` async methods cancel the request and throw `URLError(.cancelled)`, and `addTaskUnlessCancelled` adds nothing to a cancelled group (plain `addTask` still adds a child, already marked cancelled). A CPU-bound loop that never checks keeps running to completion. For cleanup that must finish even when cancelled, Swift 6.4 adds `withTaskCancellationShield`.

## Problem solving

### Value and reference semantics

### Problem 1: Struct versus class assignment

What does this print?

```swift
struct Point { var x = 0 }
final class Box { var x = 0 }

var p1 = Point()
var p2 = p1
p2.x = 5

let b1 = Box()
let b2 = b1
b2.x = 5

print(p1.x, p2.x, b1.x, b2.x)
```

#### Solution

`0 5 5 5`.

`p2` is an independent copy of `p1`, so changing it leaves `p1` at 0. `b1` and `b2` are two references to one `Box`, so the change through `b2` is visible through `b1`. Note that `b1` and `b2` are `let`: a constant reference to a class instance still allows mutating the instance's `var` properties. For a struct the rule is the opposite: `p2` must be a `var` to change `x`, because mutating a property replaces the whole value.

### Problem 2: A struct that holds a class

What does this print?

```swift
final class Engine { var horsepower = 100 }

struct Car {
    var name: String
    let engine: Engine
}

let original = Car(name: "A", engine: Engine())
var copy = original
copy.name = "B"
copy.engine.horsepower = 300

print(original.name, original.engine.horsepower, copy.name, copy.engine.horsepower)
```

#### Solution

`A 300 B 300`.

Copying `Car` copies its fields. `name` is a `String`, a value, so the copies are independent. `engine` is a class reference, so both cars point at the same `Engine`, and the horsepower change is shared. `let engine` only stops reassigning the reference, not mutating the object. Fix: make `Engine` a struct, or give `Car` copy-on-write storage, or document that the engine is shared on purpose.

### Problem 3: An array of class instances

What does this print?

```swift
final class Item {
    var count: Int
    init(_ count: Int) { self.count = count }
}

var first = [Item(1), Item(2)]
var second = first
second[0].count = 10
second.append(Item(3))

print(first.count, first[0].count, second.count)
```

#### Solution

`2 10 3`.

The arrays are independent values, so appending to `second` does not change `first`'s length. The elements are references, and copying the array copied the references, so `second[0]` and `first[0]` are the same `Item`. Mutating the object through one array is visible through the other. This is the same shallow-copy rule as Problem 2, one level down.

### Problem 4: Mutating inside a for-in loop

What does this print?

```swift
struct Counter { var value = 0 }

var counters = [Counter(), Counter()]

for var counter in counters {
    counter.value += 1
}
print(counters.map(\.value))

for index in counters.indices {
    counters[index].value += 1
}
print(counters.map(\.value))
```

#### Solution

```swift
// [0, 0]
// [1, 1]
```

`for var counter in counters` binds a mutable copy of each element; changing the copy does not change the array. Mutating through the subscript, `counters[index].value += 1`, changes the element in place. If `Counter` were a class, both loops would mutate the shared objects and the second line would print `[2, 2]`.

### Problem 5: Mutating through let

Which marked line fails to compile, and with what error?

```swift
struct Settings { var volume = 1 }
final class Player { var volume = 1 }

let settings = Settings()
let player = Player()

settings.volume = 2   // Line A
player.volume = 2     // Line B
print(player.volume)
```

#### Solution

Line A fails: "cannot assign to property: 'settings' is a 'let' constant". For a struct, `let` makes the whole value immutable, including its `var` properties, because mutating a property means replacing the value. Line B compiles, because `let` only fixes which object `player` refers to; the object itself is mutable. With line A removed, the program prints `2`.

### Copy-on-write

### Problem 6: Does copying an array copy its elements?

What does this print?

```swift
var a = [1, 2, 3]
var b = a

a.withUnsafeBufferPointer { pa in
    b.withUnsafeBufferPointer { pb in
        print(pa.baseAddress == pb.baseAddress)
    }
}

b.append(4)

a.withUnsafeBufferPointer { pa in
    b.withUnsafeBufferPointer { pb in
        print(pa.baseAddress == pb.baseAddress)
    }
}
```

#### Solution

`true`, then `false`.

`var b = a` copies only the reference to the array's buffer, so both arrays read from the same memory. `b.append(4)` is the first mutation while the buffer is shared, so `b` allocates its own buffer and copies the elements before appending. This is copy-on-write: copies are O(1), and the first write after sharing costs O(n). The buffer address is an implementation detail; use it only to demonstrate the mechanism, never in production logic.

### Problem 7: A value type that is not a value

What does this print?

```swift
final class Storage { var values: [Int] = [] }

struct Bag {
    private let storage = Storage()
    var values: [Int] { storage.values }
    func add(_ value: Int) { storage.values.append(value) }
}

let a = Bag()
let b = a
b.add(1)
print(a.values, b.values)
```

#### Solution

`[1] [1]`.

`Bag` is a struct, but its only stored property is a class reference, so `a` and `b` share one `Storage`. `add` is not even `mutating`, because it mutates the referenced object rather than the struct, which is why it works on a `let`. The type looks like a value and behaves like a reference. The fix is copy-on-write: store the reference in a `var`, make `add` `mutating`, and clone the storage when `isKnownUniquelyReferenced(&storage)` returns `false` (see Q2).

### Closures and capture lists

### Problem 8: Capture versus capture list

What does this print?

```swift
var x = 1
let byReference = { print("reference:", x) }
let byValue = { [x] in print("value:", x) }
x = 2
byReference()
byValue()
```

#### Solution

```swift
// reference: 2
// value: 1
```

`byReference` captures the variable `x` itself, so it reads its value when called, which is 2. `byValue` has a capture list, which evaluated `x` when the closure was created and stored 1 as a constant inside the closure. The same is true for local variables inside a function: Swift boxes a captured local so the closure and the function share it.

### Problem 9: Closures created in loops

What does this print?

```swift
var fromFor: [() -> Void] = []
for i in 0..<3 {
    fromFor.append { print(i, terminator: " ") }
}
fromFor.forEach { $0() }
print()

var j = 0
var fromWhile: [() -> Void] = []
while j < 3 {
    fromWhile.append { print(j, terminator: " ") }
    j += 1
}
fromWhile.forEach { $0() }
print()
```

#### Solution

```swift
// 0 1 2
// 3 3 3
```

A `for-in` loop binds a new constant `i` for each iteration, so each closure captures a different constant. The `while` loop has one variable `j` shared by all closures, and they read it when called, after the loop has left it at 3. To freeze the value, use a capture list, `{ [j] in print(j) }`.

### Problem 10: Capturing a reference in a capture list

What does this print?

```swift
final class Counter { var n = 0 }

var counter = Counter()
let report = { [counter] in print(counter.n) }

counter.n = 5
counter = Counter()
counter.n = 9

report()
```

#### Solution

`5`.

The capture list copied the reference to the first `Counter` when the closure was created. Setting `n = 5` mutates that same object, so the closure sees it. Reassigning `counter` to a new object does not affect the closure's copy of the reference, so the 9 is never seen. A capture list freezes the reference, not the object's state.

### Problem 11: Escaping closures and mutating self

Does this compile?

```swift
struct Ticker {
    var ticks = 0

    mutating func start(schedule: (@escaping () -> Void) -> Void) {
        schedule {
            self.ticks += 1
        }
    }
}
```

#### Solution

No. The error is "escaping closure captures mutating 'self' parameter".

Inside a `mutating` method, `self` is effectively an `inout` parameter, which is only valid until the method returns. An escaping closure could run later and write to a value that no longer exists in that form. Fixes: make `Ticker` a class if it needs shared mutable state with identity; or capture a copy (`[ticks]`) and report changes back through a callback; or move the state into an `@Observable` class or an actor that the closure can reference safely.

### Problem 12: weak self in a stored closure

What does this print?

```swift
final class Screen {
    let name = "Home"
    var onTap: (() -> Void)?

    init() {
        onTap = { [weak self] in print(self?.name ?? "gone") }
    }

    deinit { print("deinit") }
}

var screen: Screen? = Screen()
let tap = screen!.onTap!
tap()
screen = nil
tap()
```

#### Solution

```swift
// Home
// deinit
// gone
```

The closure holds only a weak reference, so the external `tap` constant keeps the closure alive but not the screen. Setting `screen` to `nil` releases the last strong reference, `deinit` runs, and the weak reference becomes `nil`. With a strong capture, the screen would own the closure and the closure would own the screen: no `deinit`, and the second call would print `Home`.

### defer

### Problem 13: Nested defer scopes

What does this print?

```swift
func work() {
    defer { print("1") }
    defer { print("2") }
    print("3")
    do {
        defer { print("4") }
        print("5")
    }
    print("6")
}
work()
```

#### Solution

`3 5 4 6 2 1`, one per line.

`defer` runs when its own scope exits. The `do` block is a scope, so `4` runs right after `5`, before `6`. The two function-level `defer` blocks run when `work` returns, in reverse order of declaration: `2`, then `1`.

### Problem 14: defer and the return value

What does this print?

```swift
func value() -> Int {
    var x = 1
    defer {
        x = 100
        print("defer", x)
    }
    return x
}
print(value())
```

#### Solution

```swift
// defer 100
// 1
```

The `return x` expression is evaluated first, capturing 1 as the return value. Then the deferred block runs, changing the local `x` to 100 and printing it. The caller receives the value that was already computed, 1. A `defer` can change state that outlives the function (a property, a lock), but not a value that has already been returned.

### Problem 15: defer in a loop with continue

What does this print?

```swift
for i in 1...3 {
    defer { print("end", i) }
    if i == 2 { continue }
    print("body", i)
}
```

#### Solution

```swift
// body 1
// end 1
// end 2
// body 3
// end 3
```

The loop body is a scope, so the `defer` runs at the end of every iteration, including the one left early by `continue`. This makes `defer` useful for per-iteration cleanup such as releasing a resource acquired at the top of the loop body.

### Protocol extension dispatch

### Problem 16: Requirement versus extension-only method

What does this print?

```swift
protocol Greeter {
    func greet()
}

extension Greeter {
    func greet() { print("protocol greet") }
    func wave() { print("protocol wave") }
}

struct Robot: Greeter {
    func greet() { print("robot greet") }
    func wave() { print("robot wave") }
}

let robot = Robot()
robot.greet()
robot.wave()

let greeter: any Greeter = robot
greeter.greet()
greeter.wave()
```

#### Solution

```swift
// robot greet
// robot wave
// robot greet
// protocol wave
```

Called on a `Robot`, both methods resolve statically to `Robot`'s own methods. Through `any Greeter`, `greet` is a protocol requirement, so it dispatches through the witness table to `Robot.greet`. `wave` is not a requirement; it exists only in the extension, so the call is resolved statically against the static type, `any Greeter`, and the extension's version runs. Fix: declare `wave()` in the protocol body to make it a customisation point.

### Problem 17: The same rule in generic code

What does this print?

```swift
func perform<T: Greeter>(_ greeter: T) {
    greeter.greet()
    greeter.wave()
}

perform(Robot()) // Robot and Greeter from Problem 16.
```

#### Solution

```swift
// robot greet
// protocol wave
```

Inside the generic function, the only thing the compiler knows about `T` is that it conforms to `Greeter`. `greet` is a requirement, so it goes through the witness table. `wave` resolves at compile time to the extension's method, even after specialisation, because the meaning of a generic function does not change when the optimiser specialises it.

### Problem 18: A subclass and a default implementation

What does this print?

```swift
protocol Describable {
    func describe()
}

extension Describable {
    func describe() { print("default") }
}

class Base: Describable {}

class Derived: Base {
    func describe() { print("derived") }
}

let items: [any Describable] = [Base(), Derived()]
for item in items { item.describe() }

Derived().describe()

let base: Base = Derived()
base.describe()
```

#### Solution

```swift
// default
// default
// derived
// default
```

`Base` gets its conformance from the extension's default, so its witness table entry for `describe` points at the default. `Derived` inherits that conformance; its own `describe` is a new method, not an override (no `override` keyword is required, because `Base` has no class method called `describe`). Through the protocol, both print `default`. Called on a `Derived` static type, the class's own method wins. Called on a `Base` static type, the extension method is the only candidate. Fix: implement `describe()` in `Base`, then `override` it in `Derived`.

### Class inheritance and overriding

### Problem 19: Overridden method called from a superclass initialiser

What does this print?

```swift
class Animal {
    init() { setup() }
    func setup() { print("Animal setup") }
    func speak() { print("...") }
}

class Dog: Animal {
    var name = "Rex"
    override func setup() { print("Dog setup", name) }
    override func speak() {
        super.speak()
        print("Woof")
    }
}

let pet: Animal = Dog()
pet.speak()
```

#### Solution

```swift
// Dog setup Rex
// ...
// Woof
```

`Dog` declares no initialisers and gives every new property a default, so it inherits `init()`. Before the inherited initialiser delegates to `Animal.init`, `Dog`'s stored properties are set to their defaults (phase one of two-phase initialisation). So when `Animal.init` calls the dynamically dispatched `setup()`, `name` is already `"Rex"`. In Java or Kotlin, the equivalent code would see an uninitialised field. `speak` dispatches dynamically to `Dog.speak`, which calls up to the superclass first.

### Problem 20: Class methods, Self and the named type

What does this print?

```swift
class A {
    class func who() -> String { "A" }
    func show() { print(A.who(), Self.who()) }
}

class B: A {
    override class func who() -> String { "B" }
}

B().show()
A().show()
```

#### Solution

```swift
// A B
// A A
```

`A.who()` names the type explicitly, so it always calls `A`'s implementation. `Self` inside an instance method of a class refers to the dynamic type of the instance, so for a `B` it calls `B.who()`. `class func` can be overridden; a `static func` could not. `type(of: self).who()` is the older spelling of `Self.who()`.

### Problem 21: Overload resolution versus overriding

What does this print?

```swift
class Shape {}
class Circle: Shape {}

func draw(_ shape: Shape) { print("shape") }
func draw(_ circle: Circle) { print("circle") }

let shape: Shape = Circle()
draw(shape)
draw(Circle())
```

#### Solution

```swift
// shape
// circle
```

Choosing an overload happens at compile time using the static type of the argument. `shape` is declared as `Shape`, so `draw(_: Shape)` is chosen even though the object is a `Circle`. Only method calls on the receiver are dynamically dispatched. If you want behaviour to depend on the runtime type, make `draw` a method of the class hierarchy and override it, or use a protocol requirement.

### Optionals and nil-coalescing

### Problem 22: map versus compactMap

What does this print?

```swift
let inputs = ["1", "two", "3"]
print(inputs.map { Int($0) })
print(inputs.compactMap { Int($0) })
```

#### Solution

```swift
// [Optional(1), nil, Optional(3)]
// [1, 3]
```

`Int("two")` returns `nil`. `map` keeps one output per input, so the result type is `[Int?]` and printing an array of optionals shows the `Optional(...)` wrappers. `compactMap` drops the `nil` results and unwraps the rest, giving `[Int]`.

### Problem 23: Precedence of ??

What does this print?

```swift
let count: Int? = nil
let present: Int? = 5

print(count ?? 0 + 10)
print((count ?? 0) + 10)
print(present ?? 0 + 10)
```

#### Solution

```swift
// 10
// 10
// 5
```

`??` has lower precedence than `+`, so `count ?? 0 + 10` means `count ?? (0 + 10)`, which is 10 because `count` is `nil`. With `present` set, the same expression returns 5, not 15, a real bug when someone writes `price ?? 0 + shipping`. Parenthesise whenever `??` meets arithmetic.

### Problem 24: Assigning through optional chaining

What does this print?

```swift
final class Node {
    var value = 0
    var next: Node?
}

let head = Node()

if (head.next?.value = 5) == nil {
    print("assignment skipped")
}

head.next = Node()
if (head.next?.value = 5) != nil {
    print("assigned", head.next!.value)
}
```

#### Solution

```swift
// assignment skipped
// assigned 5
```

An assignment through optional chaining has type `Void?`. When any link is `nil`, the assignment does not happen and the expression is `nil`. When the chain succeeds, it is `.some(())`. Comparing with `nil` is the idiomatic way to know whether a chained assignment or a chained `Void` method call actually ran.

### Problem 25: Optional Bool comparisons

What does this print?

```swift
let flag: Bool? = nil

if flag == true { print("A") } else { print("B") }
if flag != false { print("C") } else { print("D") }
```

#### Solution

```swift
// B
// C
```

Comparing an optional with a literal promotes the literal to an optional. `nil == Optional(true)` is false, so `B`. `nil != Optional(false)` is true, so `C`. The trap is reading `flag != false` as "flag is true". With an optional `Bool` there are three states, so write what you mean: `flag == true`, or `flag ?? false`, or a `switch`.

### ARC and deinit timing

### Problem 26: When locals are freed

What does this print?

```swift
final class Resource {
    let id: Int
    init(_ id: Int) {
        self.id = id
        print("init", id)
    }
    deinit { print("deinit", id) }
}

func run() {
    let first = Resource(1)
    var second: Resource? = Resource(2)
    second = nil
    print("end of run", first.id)
}

run()
print("after")
```

#### Solution

```swift
// init 1
// init 2
// deinit 2
// end of run 1
// deinit 1
// after
```

Setting `second` to `nil` releases the only strong reference, so `deinit 2` runs immediately and synchronously. `first` is released when it is no longer used, which here is at the end of `run`, so `deinit 1` comes before `after`. This is what you see in debug builds and in practice in release builds. The guarantee, though, is only that `first` lives until its last use; if correctness depended on `first` staying alive longer, wrap the code in `withExtendedLifetime(first) { ... }`.

### Problem 27: A retain cycle between two objects

What does this print? Then, what changes if `tenant` is declared `weak var tenant: Person?`?

```swift
final class Person {
    let name: String
    var apartment: Apartment?
    init(name: String) { self.name = name }
    deinit { print("\(name) freed") }
}

final class Apartment {
    let unit: String
    var tenant: Person?
    init(unit: String) { self.unit = unit }
    deinit { print("\(unit) freed") }
}

do {
    let person = Person(name: "Ana")
    let apartment = Apartment(unit: "4A")
    person.apartment = apartment
    apartment.tenant = person
}
print("scope ended")
```

#### Solution

As written, only `scope ended` prints. Each object holds a strong reference to the other, so when the local constants go away, both reference counts stay at 1 and neither `deinit` runs. That memory is leaked.

With `weak var tenant`, it prints:

```swift
// Ana freed
// 4A freed
// scope ended
```

The person is now held only by the local constant. When it is released, `Ana freed` prints, and destroying the person releases its strong reference to the apartment. Whichever local is released first, the apartment is freed after the person. Use `weak` on the side that does not own the other, typically the back reference.

### Problem 28: unowned after the owner is gone

What happens?

```swift
final class Owner {
    let name = "Owner"
    deinit { print("owner freed") }
}

final class Watcher {
    unowned let owner: Owner
    init(owner: Owner) { self.owner = owner }
}

var owner: Owner? = Owner()
let watcher = Watcher(owner: owner!)
owner = nil
print(watcher.owner.name)
```

#### Solution

It prints `owner freed` and then crashes with a fatal error similar to "Attempted to read an unowned reference but object 0x... was already destroyed" (older runtimes say "deallocated").

`unowned` does not keep the owner alive, so setting `owner` to `nil` frees it. Unlike `weak`, an `unowned` reference does not become `nil`; reading it after the object is gone traps deterministically. That is safer than undefined behaviour, but still a crash. Use `unowned` only when the referenced object is guaranteed to outlive the reference; otherwise use `weak` and handle `nil`.

### Problem 29: A lazy closure property

What does this print?

```swift
final class Greeting {
    let name = "Ana"
    lazy var text: () -> String = { "Hi, \(self.name)" }
    deinit { print("deinit") }
}

var greeting: Greeting? = Greeting()
print(greeting!.text())
greeting = nil
print("done")
```

#### Solution

```swift
// Hi, Ana
// done
```

`deinit` never prints. The lazy property's closure captures `self` strongly, and the object stores the closure, so they form a cycle as soon as `text` is first accessed. A `lazy` initialiser is allowed to use `self`, which is exactly why this leak slips through reviews. Fix: `{ [unowned self] in "Hi, \(self.name)" }` (safe here because the closure cannot outlive its owner unless you hand it out), or `[weak self]` with a fallback, or make `text` a computed property or a method.

### Lazy properties and property observers

### Problem 30: Lazy initialisation runs once, on first access

What does this print?

```swift
struct Config {
    lazy var heavy: Int = {
        print("computing")
        return 42
    }()
}

var config = Config()
print("created")
print(config.heavy)
print(config.heavy)
```

#### Solution

```swift
// created
// computing
// 42
// 42
```

The initialiser runs on first access, not when the struct is created, and the result is stored. Reading a lazy property mutates the struct, which is why `config` must be a `var`; on a `let` struct the read would not compile. Lazy initialisation is not thread-safe: two threads reading it for the first time at the same time can both run the initialiser. For shared state, use a `static let` (initialised once, thread-safe) or protect the value with a lock.

### Problem 31: didSet in init and on in-place mutation

What does this print?

```swift
final class Model {
    var items: [Int] = [] {
        didSet { print("didSet", oldValue.count, "->", items.count) }
    }

    init() {
        items = [1]
    }
}

let model = Model()
model.items.append(2)
model.items[0] = 9
let same = model.items
model.items = same
```

#### Solution

```swift
// didSet 1 -> 2
// didSet 2 -> 2
// didSet 2 -> 2
```

Observers do not fire for assignments in the class's own initialiser, so `items = [1]` is silent. Appending and assigning through a subscript mutate the array in place, but for observers that counts as setting the whole property, so each fires once with the complete old array. Assigning an equal value still fires: observers do not compare values. (Writing `model.items = model.items` directly is a compile error, "assigning a property to itself".) If you need "only on real change", compare `oldValue` with the new value inside `didSet`.

### Problem 32: An observed property passed inout

What does this print?

```swift
var total = 0 {
    didSet { print("didSet", oldValue, "->", total) }
}

func addTwice(_ value: inout Int) {
    value += 5
    value += 5
}

addTwice(&total)
print(total)
```

#### Solution

```swift
// didSet 0 -> 10
// 10
```

Passing an observed property `inout` uses copy-in copy-out: the function works on a temporary copy, and the result is written back once when the function returns. So the observer fires once, with the original old value and the final new value, not twice. Without observers, the compiler may pass the storage address directly, but the semantics are the same.

### GCD and the main queue

### Problem 33: async then sync on a serial queue

What does this print?

```swift
import Foundation

let queue = DispatchQueue(label: "serial")
print("1")
queue.async { print("2") }
queue.sync { print("3") }
print("4")
```

#### Solution

`1 2 3 4`, one per line.

The queue is serial and FIFO. The `async` block is enqueued first. The `sync` call enqueues its block behind it and blocks the caller until that block has run, so `2` must run before `3`, and `4` only prints after `sync` returns. This ordering is guaranteed. On a concurrent queue, `2` and `3` could run in either order.

### Problem 34: main.async and a synchronous detour

This runs on the main thread inside an app, for example in `viewDidLoad`. What does it print?

```swift
print("A")
DispatchQueue.main.async { print("B") }
DispatchQueue.global().sync { print("C") }
print("D")
```

#### Solution

```swift
// A
// C
// D
// B
```

`main.async` enqueues `B` on the main queue, which can only run it after the current main-thread code finishes and control returns to the run loop. `global().sync` runs `C` synchronously before returning (in practice on the calling thread), so `C` comes before `D`. This is why `DispatchQueue.main.async` is used to "run after the current layout pass" and why it never runs before the code that follows it.

### Problem 35: sync onto the queue you are on

What happens in each case?

```swift
// Case 1: on the main thread
print("before")
DispatchQueue.main.sync { print("inside") }
print("after")

// Case 2: on a private serial queue
let queue = DispatchQueue(label: "work")
queue.async {
    print("outer")
    queue.sync { print("inner") }
    print("done")
}
```

#### Solution

Case 1 prints `before` and then crashes. Case 2 prints `outer` and then crashes.

Both are self-deadlocks. `sync` waits for its block to run, and a serial queue cannot start that block until the currently running block finishes, which is the one that is waiting. Modern libdispatch detects this exact situation and terminates with "BUG IN CLIENT OF LIBDISPATCH: dispatch_sync called on queue already owned by current thread", which is better than a silent hang. It also catches A syncing to B and back to A on one thread. When two threads are involved (one on A syncs to B while another on B syncs to A), nothing detects the cycle and both hang. Fixes: use `async`, or assert `dispatchPrecondition(condition: .notOnQueue(queue))` before the `sync`, or move the state to an actor.

### Problem 36: DispatchGroup with notify

This runs inside an app. What does it print?

```swift
let group = DispatchGroup()
let queue = DispatchQueue(label: "serial")

for i in 1...3 {
    queue.async(group: group) { print("task", i) }
}

group.notify(queue: queue) { @Sendable in print("all done") }
print("scheduled")
```

#### Solution

`scheduled` first, then `task 1`, `task 2`, `task 3`, `all done`.

Strictly, `scheduled` races with `task 1`: the queue may start running on another thread before the main thread prints. What is guaranteed is the relative order of the queue's output: the serial queue runs the tasks in FIFO order, and `notify` submits `all done` to the same queue only after every task in the group has finished. In practice `scheduled` prints first because starting a queue's thread takes longer than one `print`. On a concurrent queue, the task lines could appear in any order, but `all done` would still be last. The `@Sendable` matters in the Swift 6 language mode: without it, a closure written in main-actor code belongs to the main actor, and the app crashes when `queue` runs it.

### Swift concurrency

### Problem 37: Task inside a main-actor function

What does this print? What changes with `Task.immediate`?

```swift
@MainActor
func schedule() {
    print("1")
    Task { print("2") }
    print("3")
}
```

#### Solution

`1 3 2`.

`Task { }` inherits the main actor from its context. The main actor is busy running `schedule()`, so the task's body is enqueued and can only start after `schedule()` returns. The order is guaranteed.

With `Task.immediate { print("2") }` (Swift 6.2, iOS 26+), the task starts running synchronously in the caller's context until its first suspension point, so the output is `1 2 3`. This is the tool for "start work from a synchronous callback but make the first, synchronous part happen now".

### Problem 38: An inherited Task and await

What does this print?

```swift
@MainActor
final class Logger {
    var log: [String] = []

    func run() async {
        log.append("a")
        let task = Task { self.log.append("b") } // Inherits the main actor.
        log.append("c")
        await task.value
        log.append("d")
        print(log)
    }
}

// Called from a main-actor context:
// await Logger().run()
```

#### Solution

`["a", "c", "b", "d"]`.

`run()` and the task share the main actor, so they cannot run at the same time. The task is enqueued when created and can only start when `run()` suspends, which first happens at `await task.value`. After the task appends `b` and completes, `run()` resumes and appends `d`. Note that `Task.detached { self.log.append("b") }` would not compile in Swift 6, because `log` is main-actor isolated and the detached task is not.

### Problem 39: An async let that is never awaited

What does this print?

```swift
func slowValue() async -> Int {
    do {
        try await Task.sleep(for: .seconds(2))
        print("slow finished")
    } catch {
        print("slow cancelled")
    }
    return 1
}

func demo() async {
    async let value = slowValue()
    print("leaving scope")
}

await demo()
print("demo returned")
```

#### Solution

```swift
// leaving scope
// slow cancelled
// demo returned
```

`async let` starts a child task immediately. When `demo()` reaches the end of its scope without awaiting `value`, Swift cancels the child and then implicitly awaits it. `Task.sleep` responds to cancellation by throwing `CancellationError` at once, so the child prints `slow cancelled` and returns. Only then does `demo()` return, which is why `demo returned` is last, and why it takes milliseconds, not 2 seconds. The compiler warns that `value` is never used; that warning is the hint that the work is being thrown away.

### Problem 40: Cancellation is cooperative

What does this print?

```swift
@MainActor
func demo() {
    let task = Task {
        print("started, cancelled:", Task.isCancelled)
        for step in 1...2 {
            print("step", step)
        }
        do {
            try await Task.sleep(for: .seconds(1))
            print("slept")
        } catch {
            print("sleep threw", type(of: error))
        }
    }
    task.cancel()
    print("cancel requested")
}
```

#### Solution

```swift
// cancel requested
// started, cancelled: true
// step 1
// step 2
// sleep threw CancellationError
```

The task inherits the main actor, so it cannot start until `demo()` returns, which means `cancel()` always happens before the body runs. Cancelling does not stop the task: it only sets a flag. The body starts anyway, sees the flag, and the loop runs to completion because it never checks it. `Task.sleep` is cancellation-aware, so it throws `CancellationError` immediately instead of sleeping. Real code should check `Task.isCancelled` or call `try Task.checkCancellation()` at sensible points in long loops.

### Problem 41: Actor reentrancy

What does this typically print, and why is it a bug?

```swift
actor Account {
    private(set) var balance = 100

    func withdraw(_ amount: Int) async -> Bool {
        guard balance >= amount else { return false }
        await recordAudit()   // Suspension point: other calls may run now.
        balance -= amount
        return true
    }

    private func recordAudit() async {
        try? await Task.sleep(for: .milliseconds(100))
    }
}

func demo() async {
    let account = Account()
    async let first = account.withdraw(80)
    async let second = account.withdraw(80)
    let results = await [first, second]
    print(results, await account.balance)
}
```

#### Solution

Typically: `[true, true] -60`.

The first call checks the balance (100, enough) and suspends at `await recordAudit()`. While it is suspended the actor is free, so the second call runs, also sees 100 and suspends. Both then resume and subtract 80. No data race occurs, since every access is isolated, but the invariant "balance never goes negative" is broken by a logic race. The exact interleaving depends on timing: if the second call arrived more than 100 ms later, you would see `[true, false] 20`. The fix is to make check and mutation atomic: subtract before the `await` and refund if the audit fails, or move the `await` after the state change, or re-check `balance >= amount` after resuming.

### Problem 42: Collecting results from a task group

What does this print?

```swift
func squares() async -> [Int] {
    await withTaskGroup(of: (Int, Int).self) { group in
        for i in 1...3 {
            group.addTask { (i, i * i) }
        }
        var byIndex: [Int: Int] = [:]
        for await (i, square) in group {
            byIndex[i] = square
        }
        return (1...3).compactMap { byIndex[$0] }
    }
}

print(await squares())
```

#### Solution

`[1, 4, 9]`.

Child tasks in a group finish in any order, and `for await` yields results in completion order, so the order of iterations is not deterministic. The code is deterministic anyway because each result carries its index and the final array is built in index order. Returning `group` results directly in iteration order is a common bug that passes tests on a fast machine and fails under load.

### Error handling

### Problem 43: try? and flattening

What does this print?

```swift
enum ParseError: Error { case invalid }

func parse(_ text: String) throws -> Int {
    guard let value = Int(text) else { throw ParseError.invalid }
    return value
}

func lookup(_ key: String) throws -> Int? {
    key == "a" ? 1 : nil
}

let a = try? parse("1")
let b = try? parse("x")
let c = try? lookup("b")
print(a as Any, b as Any, c as Any)
print(type(of: c))
```

#### Solution

```swift
// Optional(1) nil nil
// Optional<Int>
```

`try?` turns a thrown error into `nil` and wraps a success in an optional. Since Swift 5, `try?` flattens: applied to a function that already returns `Int?`, the result is `Int?`, not `Int??`. That also means you cannot tell "threw" from "returned nil" with `try?`; use `do`/`catch` or `Result` when the difference matters.

### Problem 44: defer when an error is thrown

What does this print?

```swift
enum StepError: Error { case failed }

func step() throws {
    print("start")
    defer { print("cleanup") }
    throw StepError.failed
}

do {
    try step()
} catch {
    print("caught", error)
}
```

#### Solution

```swift
// start
// cleanup
// caught failed
```

Throwing exits the function's scope, so registered `defer` blocks run before the error reaches the caller's `catch`. That is why `defer` is the right place for unlocking, closing files and ending signposts. Printing an enum case without associated values prints its name.

### Problem 45: catch clauses are tried in order

What does this print?

```swift
enum NetworkError: Error {
    case timeout
    case status(Int)
}

func load() throws { throw NetworkError.status(404) }

do {
    try load()
} catch NetworkError.status(let code) where code >= 500 {
    print("server", code)
} catch NetworkError.status(let code) {
    print("client", code)
} catch {
    print("other")
}
```

#### Solution

`client 404`.

Catch clauses are checked top to bottom, and the first matching pattern wins. The first clause matches the case but its `where` condition fails for 404, so matching continues. The second clause matches. A final bare `catch` makes the `do` statement exhaustive, which is required unless the enclosing function itself throws. Even with typed throws, listing every case as its own `catch` clause does not count as exhaustive; use a plain `catch` and `switch` over the typed `error`.

## Recap

- Structs copy and classes share; a struct holding a class reference copies only the reference.
- Collections use copy-on-write: copies are O(1) and the first write while shared copies the buffer.
- Closures capture variables and read them when they run; a capture list copies the value, or the reference, at creation.
- `defer` runs at the end of its own scope, last registered first, after the return value is computed.
- Only protocol requirements dispatch dynamically through a protocol; extension-only methods use the static type; overloads are always static.
- Two-phase initialisation makes overridden calls from a superclass initialiser see initialised subclass properties.
- `??` binds looser than `+`; optional chaining returns an optional, even for assignments; `try?` flattens.
- `weak` becomes `nil`, `unowned` traps when used after free; lazy closure properties and strong `self` captures in stored closures leak.
- Observers fire on every set (not in the type's own init), once per in-place mutation, and once for `inout` write-back.
- `sync` onto the queue you are on deadlocks; `Task { }` on the main actor runs later, `Task.immediate` runs now; actor state can change across every `await`.
