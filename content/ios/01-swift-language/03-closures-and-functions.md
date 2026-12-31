---
title: Closures and Functions
summary: Closure syntax and capture semantics, capture lists, escaping and non-escaping closures, autoclosures, higher-order functions and lazy sequences, inout and exclusivity, and key paths as functions.
level: core
tags: [swift, closures, capture-lists, escaping, higher-order-functions, inout, exclusivity, key-paths]
checked: 2026-12-23
---

## Overview

"Please use `[weak self]` here" was the only comment in the code review, so the author added it and merged. A few days later, some product reviews appeared twice in the shop.

```swift
func send(_ draft: Draft) {
    api.upload(draft) { [weak self] succeeded in
        guard let self, succeeded else { return }
        drafts.remove(draft.id)   // drafts still in the store are sent again at launch
    }
}
```

People tap Send and close the screen at once. When the upload succeeds, the view model is gone, `self` is `nil`, and the draft stays in the store. There was no cycle to break: the API client releases the closure after calling it. The closure only needed the draft store, and the capture list `[drafts]` says exactly that. Before you write `weak`, ask who keeps the closure, and for how long.

Functions are first-class values in Swift. A closure is a function value together with the variables it captured from the scope where it was written. Completion handlers, SwiftUI actions, Combine operators, `map` and `filter`, sort comparators, `Task { }` bodies and result builders all depend on closures.

Three sources of bugs meet here:

- **Capture semantics.** Closures capture variables, not values, unless you say otherwise. "What does this print" puzzles test this directly.
- **Memory.** An escaping closure stored by an object that it also captures forms a retain cycle, the most common leak in iOS code. The Memory and ARC section covers cycles in depth; here you learn why the capture happens.
- **Concurrency.** In Swift 6, closures that cross isolation boundaries must be `@Sendable` or `sending`, and that changes what they may capture.

Senior follow-ups go below the syntax: why non-escaping is the default, where the closure context is allocated, why closures are reference types, and how exclusivity enforcement interacts with `inout`.

## How it works under the hood

### Three forms of closure

Swift has three kinds of closure, and they work the same way:

| Form | Example | Captures |
| --- | --- | --- |
| Global function | `func square(_ x: Int) -> Int` | Nothing |
| Nested function | a `func` declared inside another function | Variables of the enclosing function |
| Closure expression | `{ x in x * x }` | Variables of the scope where it appears |

A function value of any form has the same type, such as `(Int) -> Int`, and can be stored, passed and returned.

### Closure expression syntax, from long to short

```swift
let numbers = [5, 2, 8]

let a = numbers.sorted(by: { (lhs: Int, rhs: Int) -> Bool in return lhs < rhs })
let b = numbers.sorted(by: { lhs, rhs in lhs < rhs })   // types inferred, implicit return
let c = numbers.sorted { $0 < $1 }                       // trailing closure, shorthand arguments
let d = numbers.sorted(by: <)                            // an operator is a function
```

Multiple trailing closures (Swift 5.3) label every closure after the first: `UIView.animate(withDuration: 0.3) { ... } completion: { _ in ... }`.

### What a closure value is in memory

A closure value is two words: a **function pointer** to the compiled body and a **context pointer** to the captured variables. A closure that captures nothing has a null context and costs nothing to create.

For a closure that captures:

- If it is **non-escaping**, the compiler knows it cannot outlive the call it was passed to. Its context can be allocated on the **stack**, captured variables can be referenced directly, and no retains are needed for the context itself.
- If it is **escaping**, the context is a **heap-allocated, reference-counted object**. Every captured variable that is mutated or that is a `var` is stored in a **heap box** shared by the closure and the enclosing function.

That is why closures are **reference types**: copying a closure value copies the two words, and both copies share the same context. Mutating a captured variable through one copy is visible through the other. Function values are not `AnyObject`, though, so you cannot compare them with `===`, and Swift offers no equality for closures.

### Capture by reference, and capture lists

By default a closure captures **the variable itself**, not a snapshot of its value. If the variable changes after the closure is created, the closure sees the change, and if the closure changes it, the enclosing scope sees the change.

```mermaid
flowchart LR
  A["var count = 0"] --> B["Heap box: count"]
  C["Closure without capture list"] --> B
  D["Enclosing function"] --> B
  E["Closure with [count]"] --> F["Copy of count taken at creation"]
```

A **capture list** changes that. `[count]` evaluates `count` **when the closure is created** and stores that value as an immutable constant inside the context. `[weak self]` stores a weak reference, `[unowned self]` an unowned one, and `[client = self.client]` captures the value of an arbitrary expression under a new name.

A by-value capture-list entry is a constant: you cannot assign to it inside the closure. For a reference type, the capture list copies the **reference**, so the object is shared, but the closure is no longer affected if the variable is reassigned to a different object.

### Escaping vs non-escaping

A closure parameter is **non-escaping by default** (since Swift 3, SE-0103). Marking it `@escaping` declares that it may outlive the function call: stored in a property, passed to an async API, dispatched to a queue, captured by another escaping closure.

Non-escaping is the default for good reasons:

1. **Performance.** The context can live on the stack, captured references need no retain, and the compiler can inline the closure.
2. **Memory safety.** A non-escaping closure cannot create a retain cycle, because it is gone when the call returns. That is why it does not require explicit `self`.
3. **Exclusivity and `inout`.** The compiler can reason about non-escaping closures statically. Escaping closures cannot capture `inout` parameters at all.
4. **API clarity.** `@escaping` in a signature tells the caller "this closure is stored", which is exactly when they must think about `[weak self]`.

Details worth knowing:

- An **optional** closure parameter, `(() -> Void)?`, is implicitly escaping, because the closure is wrapped in an `Optional` enum payload.
- Escaping closures that use members of a **class** must write `self.` explicitly, or list `[self]` in the capture list (Swift 5.3, SE-0269), so the strong capture is visible. Value types do not need it. Since Swift 5.8 (SE-0365), after `guard let self` in a `[weak self]` closure, implicit `self` is allowed again.
- `withoutActuallyEscaping(_:do:)` lets you pass a non-escaping closure to an API that requires escaping, such as a lazy sequence, as long as it really does not escape. The runtime verifies that the closure was not retained when the call ends.

### `@autoclosure`

`@autoclosure` turns an argument **expression** into a closure automatically, so the caller writes a plain expression and the function decides whether and when to evaluate it.

```swift
func log(_ message: @autoclosure () -> String, enabled: Bool) {
    if enabled { print(message()) }   // the string is only built when logging is on
}
log("User \(expensiveDescription())", enabled: false) // expensiveDescription() never runs
```

The standard library uses it for `??`, `&&`, `||`, `assert` and `precondition`, which is why their right-hand sides are evaluated lazily. Use it sparingly: the call site looks like an eager expression, so a reader cannot see that evaluation is deferred or may not happen. Combine with `@escaping` (`@autoclosure @escaping`) when the deferred expression must be stored.

### Sendable closures, briefly

When a closure crosses an isolation boundary, for example into a `Task`, a detached task, or an actor, Swift 6 checks it. A `@Sendable` closure may only capture values that are `Sendable`, and it may not capture mutable local variables (`var`), because two concurrent executions could race on the shared box. Many APIs, including `Task.init`, take a `sending` closure instead, which allows non-Sendable captures as long as the compiler proves the captured values are not used again in the original isolation region. The Concurrency section covers `Sendable`, `sending`, region-based isolation and isolated closures in full.

### Loops and capture

In a `for-in` loop, each iteration declares a **new** constant for the loop variable. A closure created in the body captures that iteration's binding, so it sees the value from its own iteration. A variable declared **outside** the loop and mutated inside is one variable shared by every closure.

```swift
var handlers: [() -> Void] = []
for i in 0..<3 { handlers.append { print(i) } }
handlers.forEach { $0() }        // 0 1 2

handlers.removeAll()
var j = 0
while j < 3 { handlers.append { print(j) }; j += 1 }
handlers.forEach { $0() }        // 3 3 3
```

### Higher-order functions and their costs

| Function | What it does | Note |
| --- | --- | --- |
| `map` | Transforms each element | Allocates a new array of exactly `count` elements |
| `compactMap` | Transforms and drops `nil` results | The sequence equivalent of `Optional.flatMap` |
| `flatMap` | Transforms each element into a sequence and concatenates | On sequences of optionals, use `compactMap` instead |
| `filter` | Keeps matching elements | New array |
| `reduce(_:_:)` | Combines into one value | Each step returns a new accumulator; costly for collections |
| `reduce(into:_:)` | Combines by mutating an `inout` accumulator | Avoids copying a growing array or dictionary on every step |
| `first(where:)`, `contains(where:)`, `allSatisfy` | Short-circuiting queries | Stop at the first decisive element |
| `count(where:)` | Counts matches | Swift 6.0 |
| `lazy` | Wraps a sequence so `map` and `filter` are evaluated on demand | No intermediate arrays; closures run on each access |

Most of these are `rethrows` (or use typed throws), so a throwing closure makes the call throwing and a non-throwing closure does not.

**Lazy sequences** chain transformations without allocating intermediate arrays and stop early when you only need part of the result. The catch: lazy closures run every time an element is produced, so iterating twice, or accessing elements through indices, can run the same closure more than once. Do not put side effects in lazy closures, and turn the result into an `Array` if you need it more than once.

### Function types, methods and currying

Function types include their effects: `(Int) -> Int`, `(Data) throws -> Model`, `(URL) async throws -> Data`, `() throws(NetworkError) -> Void` with typed throws (Swift 6.0). A non-throwing function converts implicitly to a throwing type, a synchronous one to an async type, and a `@Sendable` function to a non-Sendable type, but not the other way round.

Instance methods are **curried** functions of their type: `String.uppercased` has type `(String) -> () -> String`. Pass the instance, get a bound method back. Swift removed its special curried-declaration syntax in Swift 3, but you can still write currying by returning closures, which is useful for building configured functions:

```swift
func multiplier(_ factor: Int) -> (Int) -> Int { { $0 * factor } }
let triple = multiplier(3)
print([1, 2, 3].map(triple))   // [3, 6, 9]
```

### `inout` and the law of exclusivity

An `inout` parameter has **copy-in copy-out** semantics: the value is copied in at the call, the function works on its local copy, and the result is written back when the function returns. The optimiser usually passes a direct reference instead, but you should reason as if it were copy-in copy-out. That is why passing a computed property or an observed property as `inout` calls the getter, then the setter (and the observers) once at the end.

The **law of exclusivity** (SE-0176, Swift 4) says a variable cannot be accessed while it is being modified. An `inout` argument and a `mutating` method both start a **modify access** that lasts for the whole call. Any other read or write to the same variable during that time is a conflict.

- The compiler catches conflicts it can see statically: `swap(&a, &a)`, or `modify(&value, &value)`.
- Conflicts it cannot prove at compile time, typically involving class properties, globals and escaping closures, are caught at **runtime**. Since Swift 5, runtime enforcement is on in release builds too, and a violation traps with "Simultaneous accesses to ..., but modification requires exclusive access."

The rule exists so that copy-in copy-out and direct reference passing are indistinguishable, and so that optimisations such as in-place mutation of collections are safe.

### Key paths as functions

Since Swift 5.2 (SE-0249), a key path literal can be used wherever a function from the root type to the value type is expected:

```swift
let names = users.map(\.name)              // same as users.map { $0.name }
let active = users.filter(\.isActive)      // (User) -> Bool
let total = orders.map(\.total).reduce(0, +)
```

The compiler converts the literal into a closure at compile time, so there is normally no key-path lookup cost in optimised builds. Key paths are also values in their own right (`KeyPath`, `WritableKeyPath`, `ReferenceWritableKeyPath`), which is how `sorted(using:)` comparators, SwiftUI bindings (`$model.name`), the `#Predicate` macro and generic table builders work.

## Code examples

### Capture by reference vs capture list

```swift
var counter = 0

let byReference = { print("by reference:", counter) }
let byValue = { [counter] in print("by value:", counter) }

counter = 10
byReference()   // by reference: 10
byValue()       // by value: 0
```

### Closures share their context

```swift
func makeCounter() -> () -> Int {
    var count = 0           // moved to a heap box because an escaping closure captures it
    return {
        count += 1
        return count
    }
}

let a = makeCounter()
let b = a                   // same closure, same context
print(a(), a(), b())        // 1 2 3

let c = makeCounter()       // new call, new box
print(c())                  // 1
```

### A stored completion and the weak self pattern

```swift
@MainActor
final class ProfileViewModel {
    private let loader: ProfileLoader
    private(set) var name = ""

    init(loader: ProfileLoader) { self.loader = loader }

    func load() {
        // The loader stores the closure (escaping), so capture self weakly.
        loader.fetch { [weak self] result in
            guard let self else { return }      // SE-0365: implicit self allowed after this
            switch result {
            case .success(let profile): name = profile.name
            case .failure: name = "Unknown"
            }
        }
    }
}

struct Profile { var name: String }

@MainActor
final class ProfileLoader {
    private var pending: [(Result<Profile, Error>) -> Void] = []

    func fetch(completion: @escaping (Result<Profile, Error>) -> Void) {
        pending.append(completion)              // stored: this is why it must be @escaping
    }
}
```

In new code the same flow is an `async` function, which avoids escaping closures and the retain-cycle question entirely. Interviewers still expect you to read and fix completion-handler code.

### Escaping, non-escaping and optional closures

```swift
struct Retrier {
    // Non-escaping: runs during the call only. No explicit self needed at call sites.
    func attempt(times: Int, _ body: () throws -> Void) rethrows {
        for i in 1...times {
            do { try body(); return } catch where i < times { continue }
        }
    }
}

final class Button {
    // Optional closure parameters and stored closure properties are escaping.
    var onTap: (() -> Void)?

    func configure(onTap: (() -> Void)?) { self.onTap = onTap }
}
```

### `reduce(into:)` vs `reduce`

```swift
let words = ["swift", "kotlin", "dart", "swift", "dart", "swift"]

// ❌ Copies the dictionary on every step: O(n²) in the worst case for large inputs.
let slow = words.reduce([String: Int]()) { partial, word in
    var copy = partial
    copy[word, default: 0] += 1
    return copy
}

// ✅ Mutates one accumulator in place.
let fast = words.reduce(into: [String: Int]()) { counts, word in
    counts[word, default: 0] += 1
}
print(fast) // ["swift": 3, "kotlin": 1, "dart": 2] in some order
```

### Lazy evaluation order

```swift
let pipeline = (1...5).lazy
    .map { value -> Int in print("map", value); return value * 2 }
    .filter { value -> Bool in print("filter", value); return value > 4 }

for value in pipeline {
    print("got", value)
    break
}
// map 1, filter 2, map 2, filter 4, map 3, filter 6, got 6
```

Without `lazy`, all five `map` calls would run, then all five `filter` calls, and two arrays would be allocated before the loop even starts.

### Exclusivity violations

```swift
func increment(_ value: inout Int, by amount: Int) { value += amount }

var stepSize = 1
func incrementByStep(_ number: inout Int) { number += stepSize }
// incrementByStep(&stepSize)          // ❌ conflict: reads stepSize while it is being modified

final class Account {
    var balance = 100
    func apply(_ change: (inout Int) -> Void) { change(&balance) }
}

let account = Account()
account.apply { value in
    value += 10
    // print(account.balance)          // ❌ runtime trap: read of balance during its modify access
}
```

The commented `print` reads `account.balance` while `apply` holds an `inout` access to the same property. The compiler cannot prove the conflict because it goes through a class instance and a closure, so it traps at runtime.

### Key paths as functions and as values

```swift
struct Employee {
    var name: String
    var team: String
    var salary: Int
    var isActive: Bool
}

let staff = [
    Employee(name: "Ana", team: "iOS", salary: 120, isActive: true),
    Employee(name: "Bo", team: "Android", salary: 110, isActive: false),
    Employee(name: "Cy", team: "iOS", salary: 130, isActive: true),
]

let activeNames = staff.filter(\.isActive).map(\.name)       // ["Ana", "Cy"]

func sorted<T, V: Comparable>(_ items: [T], by key: KeyPath<T, V>) -> [T] {
    items.sorted { $0[keyPath: key] < $1[keyPath: key] }
}

let bySalary = sorted(staff, by: \.salary).map(\.name)        // ["Bo", "Ana", "Cy"]
let byTeam = Dictionary(grouping: staff, by: \.team)          // key path as (Employee) -> String
```

## Pitfalls and interview traps

> [!TRAP]
> **"Closures capture values."** By default they capture variables, so they see later changes and can make changes visible outside. Only a capture list (`[x]`) snapshots a value, and it does so at the moment the closure is **created**, not when it runs.

> [!TRAP]
> **"`[weak self]` everywhere is the safe default."** It is noise in non-escaping closures (`map` and `forEach` closures, or a `UIView.animate` animations block, are fine with a strong `self` because nothing keeps them after they run), and it can change behaviour: work you wanted to finish silently stops when the object is gone. Use `weak` when the closure is stored by something `self` owns, directly or indirectly. That is the cycle condition.

> [!TRAP]
> **`guard let self` does not remove the strong capture concern; it creates a strong reference for the duration of the closure body.** That is usually what you want. The mistake is writing `[weak self]` and then calling `self?.a(); self?.b()`, where the object may disappear between the two calls.

> [!TRAP]
> **Assuming optional closure parameters are non-escaping.** `(() -> Void)?` is implicitly escaping because the closure is stored inside an enum payload. That is also why a closure passed to one cannot capture an `inout` parameter.

> [!TRAP]
> **Side effects in lazy closures.** A lazy `map` closure can run more than once per element (iterating twice, index-based access, calling `count` on a lazy filter before iterating) and may not run at all for elements never reached. Keep lazy closures pure.

> [!WARNING]
> **Exclusivity traps in production.** Runtime exclusivity checks are on in release builds. A pattern like a class method that passes `&self.items` to a function whose callback reads `self.items` compiles fine and crashes in the field. Look for `inout` on class properties combined with closures or delegates.

> [!TRAP]
> **`reduce` with a collection accumulator.** `reduce([]) { $0 + [$1] }` copies the growing array on every step, making it quadratic. Use `reduce(into:)` or a plain loop.

## Interview questions

### Q1. What is a closure in Swift?

A closure is a self-contained block of code that can be stored and passed around as a value, together with the variables it captured from the context where it was defined. Global functions, nested functions and closure expressions are all closures; they differ only in what they capture.

Under the hood, a closure value is two words: a pointer to the compiled function body and a pointer to a context that holds its captured variables. A closure that captures nothing has no context. A non-escaping closure can keep its context on the stack. An escaping closure's context is a reference-counted heap object, and captured `var`s live in heap boxes shared with the enclosing scope.

This is why closures are reference types: copying a closure shares its context. It is also why they cause retain cycles: an escaping closure strongly retains everything in its context, including `self` if it uses it, and if `self` also stores the closure, neither can be released.

### Q2. What does this print?

```swift
var name = "Ana"
let greet = { print("Hello, \(name)") }
let greetSnapshot = { [name] in print("Hi, \(name)") }
name = "Bo"
greet()
greetSnapshot()
```

It prints `Hello, Bo` and then `Hi, Ana`.

`greet` has no capture list, so it captures the variable `name` itself. When it runs, it reads the current value, which was changed to `"Bo"` before the call.

`greetSnapshot` has the capture list `[name]`, which evaluates `name` when the closure is **created** and stores the value `"Ana"` as a constant in the closure's context. Reassigning the outer variable afterwards does not affect it.

The rule to state in an interview: closures capture variables by reference by default; a capture list captures the value at creation time. For reference types, a capture list copies the reference, so the object is still shared, but reassigning the variable no longer affects the closure.

### Q3. What is the difference between escaping and non-escaping closures, and why is non-escaping the default?

A non-escaping closure is guaranteed to finish executing before the function it was passed to returns. An escaping closure may be called after the function returns, because it is stored in a property, dispatched to a queue, passed to an asynchronous API, or captured by another escaping closure. You mark such parameters `@escaping`.

Non-escaping has been the default since Swift 3 because it is cheaper and safer. Its context can live on the stack, captured references do not need retains, and the compiler can inline it. It cannot create a retain cycle, so it does not require explicit `self`. The compiler can check exclusivity for it statically, and it is allowed to capture `inout` parameters, which escaping closures cannot.

`@escaping` in a signature is also documentation: it tells callers the closure is stored, so they must think about what it captures. Two exceptions to remember: optional closure parameters are implicitly escaping, and closures stored in properties are always escaping. If you need to pass a non-escaping closure to an API that requires escaping but does not really store it, `withoutActuallyEscaping` exists for that.

### Q4. What does this print?

```swift
var closures: [() -> Int] = []
var total = 0

for i in 1...3 {
    total += i
    closures.append { i * 10 + total }
}
total = 100
print(closures.map { $0() })
```

It prints `[110, 120, 130]`.

Each loop iteration gets its own constant `i`, so the three closures capture `i = 1`, `2` and `3`. But `total` is a single variable declared outside the loop, so all three closures capture the same variable. By the time they run, `total` has been set to 100.

So the results are `10 + 100`, `20 + 100` and `30 + 100`.

If you wanted each closure to remember the running total at the moment it was created, you would write `closures.append { [total] in i * 10 + total }`, which would give `[11, 23, 36]`. This question checks both rules at once: loop variables are fresh per iteration, and capture lists snapshot values at creation.

### Q5. When do you need `[weak self]`, and when is `[unowned self]` acceptable?

You need a weak capture when the closure is **retained, directly or indirectly, by `self`**, because then `self` owns the closure and the closure owns `self`, which is a cycle. Typical cases: a closure stored in a property of `self`, a closure passed to an object that `self` owns (a view model's network client, a timer, a Combine subscription stored in `self`'s cancellables), and notification observers stored by `self`.

You do not need it for non-escaping closures (`map`, `sorted`, `forEach`), or for escaping closures that are not stored by anything `self` owns and are released after running, such as a one-shot `DispatchQueue.main.async` block or `UIView.animate`. There, a strong capture only extends `self`'s lifetime briefly, which is often what you want.

`[unowned self]` avoids the optional and the side table, but if the closure runs after `self` is deallocated, the app traps. Use it only when the closure's lifetime is provably shorter than or equal to `self`'s, for example a lazy property closure on the same object. In practice I default to `weak` with `guard let self`, because a crash is worse than a skipped callback.

### Q6. What is `@autoclosure`, and where would you use it?

`@autoclosure` makes the compiler wrap an argument expression in a closure automatically. The caller writes a plain expression, and the function receives a `() -> T` that it can evaluate later, many times, or not at all.

The standard library uses it to make evaluation lazy: the right side of `??`, `&&` and `||` is an autoclosure, which is how short-circuiting works; `assert` and `precondition` take their condition and message as autoclosures, so the message is built only on failure, and a check that is compiled out (`assert` in release builds) does not even evaluate its condition.

```swift
func debugLog(_ message: @autoclosure () -> String) {
    #if DEBUG
    print(message())
    #endif
}
debugLog("State: \(store.expensiveDump())")  // never evaluated in release builds
```

Good uses are logging, assertions and default values that are expensive to compute. The trade-off is readability: the call site looks eager, so readers do not see that the expression may never run or may run later. I avoid it in APIs where evaluation timing matters to the caller, and I never use it for expressions with side effects. If the deferred expression must be stored, combine it with `@escaping`.

### Q7. Why are closures reference types, and what are the consequences?

Closures are reference types because a closure value points to a shared context object that holds its captured variables. Assigning a closure to another constant or passing it around copies the pointer, not the context.

Consequences:

- **Shared state.** Two references to the same closure share captured variables. A counter closure called through two names increments one count.
- **Retain cycles.** The context strongly holds captured references. If `self` stores the closure and the closure captures `self`, neither is freed.
- **No identity comparison.** Even though they are reference-like, function values are not `AnyObject`, so you cannot use `===`, and there is no `Equatable` for closures. If you need to remove a specific handler later, you return a token (an ID or a cancellable object) instead of comparing closures.
- **Concurrency.** A closure that captures a mutable variable is shared mutable state. That is why `@Sendable` closures cannot capture `var`s: two tasks running the same closure would race on the shared box.

This is also why SwiftUI views that store closures (for example `let onTap: () -> Void`) cannot be compared reliably by SwiftUI, because closures have no equality, so a parent update often re-runs their `body` even when nothing visible changed. Keeping such closures stable or moving actions into an `@Observable` model avoids extra work.

### Q8. Explain `map`, `compactMap`, `flatMap` and `reduce(into:)` with their costs.

`map` transforms every element and returns a new array of the same count. `compactMap` transforms every element and drops the results that are `nil`, so `strings.compactMap(Int.init)` parses only valid numbers. `flatMap` transforms each element into a sequence and concatenates the results, so `teams.flatMap(\.members)` gives all members. Before Swift 4.1, `flatMap` was also used for the optional-dropping behaviour; that use was renamed to `compactMap`.

`reduce(_:_:)` combines elements into one value by returning a new accumulator from each step. That is fine for numbers, but for an array or dictionary accumulator every step may copy the whole collection. `reduce(into:_:)` passes the accumulator as `inout`, so it is mutated in place, which keeps grouping and counting linear.

Costs: each eager step allocates a new array, so `array.map(...).filter(...).prefix(10)` builds two full arrays to keep ten elements. For long chains over large inputs or when you stop early, use `lazy` or a single loop. These functions are `rethrows`, so a throwing transform makes the whole call throwing. In hot paths, measure: a hand-written loop with `reserveCapacity` sometimes wins, but readable chains are usually fast enough.

### Q9. What is a lazy sequence, and when can it hurt?

`sequence.lazy` returns a wrapper whose `map`, `filter`, `compactMap` and friends do not run immediately. They build a chain of lazy adapters, and each element is pulled through the whole chain only when someone iterates.

Benefits: no intermediate arrays, and early termination. `items.lazy.filter(isValid).map(transform).first` processes elements only until the first valid one, while the eager version filters the whole array and transforms every match.

It can hurt in three ways. First, closures run every time an element is produced, so iterating the lazy sequence twice repeats all the work, `count` on a lazy filter is a full extra pass, and reading elements by index after `map` and `filter` runs the `map` closure again. Second, side effects inside the closures happen at surprising times or not at all. Third, lazy types are deeply nested generic types (`LazyMapSequence<LazyFilterSequence<...>>`), which can slow type checking and make signatures awkward, so I convert to `Array` at module boundaries.

My rule: use `lazy` for large inputs with early exit or when one pass is enough, keep the closures pure, and materialise with `Array(...)` as soon as the result is used more than once.

### Q10. What does this print?

```swift
func makeIncrementers() -> (() -> Int, () -> Int) {
    var value = 0
    let first = { value += 1; return value }
    let second = { value += 10; return value }
    return (first, second)
}

let (inc1, inc10) = makeIncrementers()
print(inc1(), inc10(), inc1())
let (other, _) = makeIncrementers()
print(other())
```

It prints `1 11 12` and then `1`.

Both closures returned from one call capture the **same** variable `value`. Because they escape, `value` lives in a heap box that both contexts reference. So `inc1()` gives 1, `inc10()` adds 10 to the same box and gives 11, and `inc1()` gives 12.

Calling `makeIncrementers()` again creates a new `value` variable and a new box, so `other()` starts from zero and returns 1.

This demonstrates that captured variables are shared between closures created in the same scope, and that each call of the outer function creates fresh captured state, which is exactly how you implement private state with closures, and also how unexpected sharing bugs appear.

### Q11. What is `inout`, and what is the law of exclusivity?

An `inout` parameter lets a function modify a caller's variable. The semantics are copy-in copy-out: the value is copied in when the call starts and written back when it ends. The optimiser usually passes a reference directly, but because the semantics are copy-in copy-out, passing a computed or observed property as `inout` calls its getter first and its setter (and `didSet`) once at the end.

The law of exclusivity, introduced in Swift 4, says that while a variable is being modified, no other access to it may overlap. An `inout` argument or a `mutating` method call starts a modify access that lasts for the whole call. Reading or writing the same variable during that window is a conflict.

The compiler rejects the conflicts it can see, such as `swap(&x, &x)`. For accesses it cannot prove safe, mainly class properties, globals and variables captured by escaping closures, it inserts runtime checks, which are enabled in release builds since Swift 5 and trap with "Simultaneous accesses".

The law exists so that the optimiser can pass references instead of copies, so that collections can be mutated in place safely, and so that the behaviour is the same whichever strategy is used. It is also a stepping stone to Swift's ownership model.

### Q12. What is a `@Sendable` closure, and how does it differ from a `sending` closure?

A `@Sendable` closure is a function value that is safe to call from multiple concurrency domains, possibly at the same time. To guarantee that, the compiler requires every captured value to be `Sendable` and forbids capturing mutable local variables, since a shared `var` box would be raced on. APIs that may run a closure concurrently or store it for use from several tasks require `@Sendable`, and so do many SDK callbacks that are delivered on arbitrary queues.

A `sending` closure (Swift 6, SE-0430) is weaker in what it promises and more flexible in what it allows. The closure value is transferred into another isolation domain once, and the compiler, using region-based isolation, checks that nothing it captured is used again in the original domain. It may capture non-Sendable values as long as they are not used afterwards by the sender. `Task.init` takes its operation this way, which is why `Task { model.update() }` can capture a non-Sendable value created locally.

Also relevant: closures formed inside a global-actor-isolated context can be isolated to that actor, and `@MainActor` closure types are treated as `Sendable` in Swift 6 because they always run on the main actor. The Concurrency section covers the full rules; for closures, the takeaway is that crossing isolation changes what you are allowed to capture.

### Q13. What does this print?

```swift
struct Logger {
    var prefix = "A"
    func makePrinter() -> () -> Void {
        { print(self.prefix) }
    }
}

final class Box {
    var prefix = "A"
    func makePrinter() -> () -> Void {
        { print(self.prefix) }
    }
}

var logger = Logger()
let p1 = logger.makePrinter()
logger.prefix = "B"

let box = Box()
let p2 = box.makePrinter()
box.prefix = "B"

p1()
p2()
```

It prints `A` and then `B`.

For the struct, `self` inside a non-mutating method is an immutable **copy** of the value at the time of the call. The returned closure captures that copy, so changing `logger.prefix` afterwards does not affect it. That is also why struct methods can return escaping closures that use `self` without the retain-cycle concerns of classes.

For the class, `self` is a reference. The closure captures the reference, and when it runs it reads the current `prefix` of the same instance, which is now `"B"`.

This is a good place to mention that a `mutating` method cannot return an escaping closure that captures `self`, because `self` is `inout` there, and escaping closures may not capture `inout` parameters.

### Q14. How do you use key paths as functions, and what else are key paths good for?

Since Swift 5.2, a key path literal like `\.name` can be used wherever a function `(Root) -> Value` is expected, so `users.map(\.name)` and `items.filter(\.isEnabled)` work without writing closures. The compiler turns the literal into a closure, so in optimised builds there is normally no key-path lookup cost in that position.

Key paths are also first-class values. `KeyPath<Root, Value>` reads, `WritableKeyPath` reads and writes value-type properties, and `ReferenceWritableKeyPath` writes through class references. That enables generic code that is parameterised by a property:

```swift
extension Sequence {
    func sum<N: AdditiveArithmetic>(of keyPath: KeyPath<Element, N>) -> N {
        reduce(into: .zero) { $0 += $1[keyPath: keyPath] }
    }
}
let total = orders.sum(of: \.amount)
```

Real-world uses: SwiftUI bindings (`$settings.volume` is built on key paths), `@dynamicMemberLookup` wrappers, `SortDescriptor` and `KeyPathComparator`, the `#Predicate` macro, KVO via `observe(\.property)`, and dependency containers or form builders that read and write fields generically. The trade-off is that dynamic key-path access through a stored `KeyPath` value is slower than a direct property access, so in hot loops I prefer closures or direct code.

### Q15. You find a retain cycle and a performance regression both caused by closures in a large codebase. How do you approach it as a lead?

I treat them as two separate problems with a shared root: closures stored longer than people realise.

For the cycle, I confirm it with the Memory Graph Debugger and the Leaks instrument, then find the storage point: which object holds the closure, and does `self` own that object directly or indirectly? The fix is usually `[weak self]` at the creation site, or better, removing the stored closure by converting the API to `async`, which ends when the call ends. I add a regression test that creates the object, releases it, and checks a weak reference is `nil`.

For performance, I profile with Time Profiler and Allocations. Typical closure-related costs are heap-allocated contexts in hot paths (escaping closures created per element or per frame), `@autoclosure` or lazy chains re-evaluating work, closures called through generic code that is not specialised, and SwiftUI views storing non-equatable closures that force `body` re-evaluation.

> [!SENIOR]
> The team-level fix matters more than the individual patch. I add a lint rule or review checklist item for `@escaping` parameters and stored closures, write a short guide on when weak captures are needed (stored by something `self` owns), and prefer `async` APIs for new code. One clear rule that people can apply in review beats a blanket "always use `[weak self]`".

## Problem solving

### Problem 1: Memoize a pure function

Write a generic `memoize` that takes a function `(Input) -> Output` with a `Hashable` input and returns a function that caches results. Then explain how to memoize a recursive function such as Fibonacci.

#### Solution

```swift
func memoize<Input: Hashable, Output>(
    _ function: @escaping (Input) -> Output
) -> (Input) -> Output {
    var cache: [Input: Output] = [:]   // captured by the returned closure: lives in a heap box
    return { input in
        if let cached = cache[input] { return cached }
        let result = function(input)
        cache[input] = result
        return result
    }
}

// Recursive memoization: the function receives the memoized version of itself.
func memoizeRecursive<Input: Hashable, Output>(
    _ body: @escaping (_ recurse: (Input) -> Output, _ input: Input) -> Output
) -> (Input) -> Output {
    var cache: [Input: Output] = [:]
    func memoized(_ input: Input) -> Output {
        if let cached = cache[input] { return cached }
        let result = body(memoized, input)
        cache[input] = result
        return result
    }
    return memoized
}

let fibonacci = memoizeRecursive { (fib: (Int) -> Int, n: Int) -> Int in
    n < 2 ? n : fib(n - 1) + fib(n - 2)
}
print(fibonacci(80)) // 23416728348467685, computed in linear time
```

The cache is a captured `var`, so it persists between calls and is private to the returned closure. The recursive version passes the memoized function into the body so that recursive calls hit the cache. Note the limits: the closure is not thread safe (the captured dictionary would race if called concurrently, and Swift 6 will not let you make it `@Sendable`), and the cache grows without bound. In production, wrap it in an actor or a `Mutex` and add eviction.

### Problem 2: A main-actor debouncer

Implement a `Debouncer` for a search field: each call schedules an action after a delay and cancels the previously scheduled one, so the action runs only after the user stops typing.

#### Solution

```swift
@MainActor
final class Debouncer {
    private let delay: Duration
    private var pending: Task<Void, Never>?

    init(delay: Duration) { self.delay = delay }

    func schedule(_ action: @escaping @MainActor () async -> Void) {
        pending?.cancel()
        pending = Task { [delay] in
            do {
                try await Task.sleep(for: delay)   // throws CancellationError if cancelled
            } catch {
                return
            }
            // The sleep may have finished just before a newer call cancelled this task.
            guard !Task.isCancelled else { return }
            await action()
        }
    }

    func cancel() {
        pending?.cancel()
        pending = nil
    }
}

// Usage in a view model
@MainActor
final class SearchViewModel {
    private(set) var results: [String] = []
    private let debouncer = Debouncer(delay: .milliseconds(300))

    func queryDidChange(_ query: String) {
        debouncer.schedule { [weak self] in
            await self?.search(query)
        }
    }

    private func search(_ query: String) async {
        results = ["Result for \(query)"]   // call the real API here
    }
}
```

The `Task` created inside a `@MainActor` method inherits main-actor isolation, so `action` runs on the main actor with no hops. Capturing `[delay]` copies the value so the task does not need `self`. The view model captures itself weakly because the debouncer, which `self` owns, stores the task that holds the closure. When the debouncer itself is released, `pending` is not cancelled automatically, so a view model should call `cancel()` when its screen goes away; the weak capture makes a late run harmless anyway. Cancellation is cooperative: `Task.sleep` throws when cancelled, and the `isCancelled` check covers a cancel that arrives after the sleep has ended but before the task resumes, so an action never starts for a superseded keystroke. In SwiftUI, `.task(id: query)` gives the same behaviour with less code, which is worth saying in the interview.

### Problem 3: Build a function pipeline operator

Define an operator `>>>` that composes two functions left to right, then use it with key paths and higher-order functions to build a reusable transformation that takes `[User]` and returns the sorted, unique email domains of active users.

#### Solution

```swift
precedencegroup ForwardComposition {
    associativity: left
    higherThan: AssignmentPrecedence
}

infix operator >>>: ForwardComposition

func >>> <A, B, C>(f: @escaping (A) -> B, g: @escaping (B) -> C) -> (A) -> C {
    { g(f($0)) }
}

struct User {
    var email: String
    var isActive: Bool
}

let activeUsers: ([User]) -> [User] = { $0.filter(\.isActive) }
let emails: ([User]) -> [String] = { $0.map(\.email) }
let domains: ([String]) -> [String] = {
    $0.compactMap { $0.split(separator: "@").last.map(String.init) }
}
let uniqueSorted: ([String]) -> [String] = { Array(Set($0)).sorted() }

let activeDomains = activeUsers >>> emails >>> domains >>> uniqueSorted

let users = [
    User(email: "ana@b.com", isActive: true),
    User(email: "bo@a.com", isActive: true),
    User(email: "cy@b.com", isActive: true),
    User(email: "di@c.com", isActive: false),
]
print(activeDomains(users)) // ["a.com", "b.com"]
```

Each step is a small, separately testable function value, and `>>>` returns a new closure that captures both functions. Custom operators need a precedence group so that chains associate predictably. In an interview, add the trade-off: operators make pipelines concise but unfamiliar operators slow down new team members, so in app code a method chain (`users.filter(\.isActive).map(\.email)...`) is often the better choice, and composition shines in libraries and parsers.

## Recap

- A closure is a function pointer plus a context of captured variables; non-escaping contexts can live on the stack, escaping ones are reference-counted heap objects.
- Closures capture variables by reference; a capture list snapshots values (or references) when the closure is created.
- `for-in` loop variables are fresh per iteration; variables declared outside the loop are shared by all closures.
- Non-escaping is the default for performance, cycle safety and exclusivity; optional and stored closures are escaping.
- Use `[weak self]` when the closure is stored by something `self` owns; `unowned` only with a provable lifetime.
- `@autoclosure` defers evaluation of an argument expression; it powers `??`, `&&`, `assert`.
- `@Sendable` closures cannot capture `var`s or non-Sendable values; `sending` closures can, if nothing is reused by the sender.
- Prefer `reduce(into:)` for collection accumulators; use `lazy` for early exit and keep its closures pure.
- `inout` is copy-in copy-out; the law of exclusivity forbids overlapping accesses and is enforced at runtime in release builds.
- Key paths convert to functions (`map(\.name)`) and are values that power bindings, sorting and predicates.
