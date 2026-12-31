---
title: Optionals, Enums and Pattern Matching
summary: Optional as a plain enum, every way to unwrap it, enums with raw and associated values, frozen and non-frozen enums, the full pattern-matching toolbox, and modelling state with enums.
level: core
tags: [swift, optionals, enums, pattern-matching, switch, state-modelling]
checked: 2026-12-23
---

## Overview

`Optional` is not special syntax bolted onto the language. It is an ordinary generic enum with two cases, and almost everything about it (unwrapping, chaining, `nil`, `?` patterns) is sugar over that enum. Once you see it that way, enums and pattern matching become one topic: Swift's enums are algebraic data types, and `switch`, `if case`, `guard case` and `for case` are the tools to take them apart.

Interviewers use this topic in two ways. Fundamentals rounds check that you can unwrap safely and know what `??`, optional chaining, `try?` and implicitly unwrapped optionals really do. Senior rounds check whether you **model state** with enums instead of a pile of booleans and optionals, whether you understand exhaustiveness and why `default` can hide bugs, and whether you know what `@unknown default` and `@frozen` mean for Apple's SDK enums.

## How it works under the hood

### Optional is an enum

The standard library declares it roughly like this:

```swift
@frozen
public enum Optional<Wrapped: ~Copyable>: ~Copyable {
    case none
    case some(Wrapped)
}
```

Everything else is sugar:

| You write | The compiler sees |
| --- | --- |
| `String?` | `Optional<String>` |
| `nil` | `Optional.none` (via `ExpressibleByNilLiteral`) |
| `let x: Int? = 5` | `Optional.some(5)` (implicit promotion) |
| `if let x = y` | `if case .some(let x) = y` |
| `y!` | a switch that traps on `.none` with "Unexpectedly found nil" |
| `a ?? b` | a switch that returns the wrapped value or evaluates `b` |
| `case let x?` in a pattern | `case .some(let x)` |
| `a?.b?.c` | nested switches that stop at the first `.none` |

Because `Optional` is `@frozen`, the compiler knows its layout and can optimise it heavily. The layout trick interviewers like: if the wrapped type has **spare bits or invalid bit patterns**, `.none` is stored in one of them and the optional costs no extra space. A class reference has a null pointer that is never a valid object, so `UIView?` is 8 bytes like `UIView`. `Bool` uses one bit of its byte, so `Bool?` is still 1 byte. `Int` uses all 64 bits, so `Int?` needs an extra tag byte and has a size of 9 (stride 16).

### Unwrapping, from safest to most dangerous

| Technique | Use it when |
| --- | --- |
| `if let x` (Swift 5.7 shorthand) or `if let x = expr` | You need the value only inside a branch |
| `guard let x else { return }` | The rest of the function needs the value; early exit keeps the happy path unindented |
| `x ?? defaultValue` | A sensible default exists; the right side is an `@autoclosure`, so it is evaluated only when needed |
| `x?.property` | You want to continue only if the value exists; the result is optional |
| `x.map { }` / `x.flatMap { }` | You want to transform the wrapped value without unwrapping |
| `switch x { case .some(let v): ... case .none: ... }` | You need both branches with patterns, or to match specific values |
| `x!` | Only when `nil` is a programmer error that should crash, and you can say why it cannot happen |

`Optional.map` applies a function to the wrapped value and wraps the result again. `flatMap` takes a function that itself returns an optional and avoids a double optional. Both return `nil` immediately for `.none`.

```swift
let input: String? = "42"
let doubled = input.flatMap { Int($0) }.map { $0 * 2 }   // Optional(84)
```

### Optional chaining flattens

`user?.address?.city` has type `String?` even though two optionals are involved. Each `?.` short-circuits: if anything to its left is `nil`, the whole expression is `nil` and the rest is not evaluated, including method calls and their arguments. A method returning `Void` through chaining returns `Void?`, which tells you whether the call happened:

```swift
if delegate?.didFinish() != nil { /* the delegate exists and was called */ }
```

`try?` also flattens since Swift 5 (SE-0230): `try? decoder.decode(T?.self, from: data)` gives `T?`, not `T??`.

### Double optionals still exist

Flattening applies to chaining and `try?`, not to the type system. You can still have `Int??`, and the most common place is a dictionary whose values are optional:

```swift
var scores: [String: Int?] = ["ana": 10, "bo": nil]
scores["bo"]          // Optional(nil): the key exists, the value is nil
scores["cy"]          // nil: the key does not exist
scores["bo"] = nil    // removes the key "bo"
scores["cy"] = .some(nil) // stores an explicit nil for "cy"
```

### Implicitly unwrapped optionals

Since Swift 4.2 (SE-0054), `String!` is **not a separate type**. It is an `Optional<String>` with an attribute on the declaration that tells the compiler: "if this value is used where a non-optional is required, force unwrap it". If an optional is acceptable in context, it stays optional.

```swift
let name: String! = "Ana"
let a = name          // type is String?, the attribute does not propagate
let b: String = name  // force unwrapped here; traps if nil
```

They exist for two-phase initialisation that the type system cannot express: `@IBOutlet weak var label: UILabel!` is `nil` until the storyboard connects it, but non-nil for the whole time your code uses it. In new code, prefer a real optional, a `lazy var`, or an initialiser that receives the dependency.

### Enums: raw values and associated values

An enum is a value type whose value is exactly one of its cases. Cases can carry **raw values** or **associated values**, but not both.

- **Raw values** are compile-time constants of one type (`Int`, `String`, `Character`, floating point). `Int` raw values auto-increment from 0 or from the last explicit value. `String` raw values default to the case name. The compiler synthesises `rawValue` and a failable `init?(rawValue:)`.
- **Associated values** are payloads chosen at runtime, and each case can have a different shape. `Result<Success, Failure>` is the canonical example.

Memory layout: an enum is as large as its largest payload plus a tag to tell cases apart. The compiler packs the tag into spare bits of the payload when it can, just as with `Optional`. An enum with no payloads and 2 to 256 cases is one byte. An `indirect` case stores its payload in a heap box.

Conformances are synthesised generously: `Equatable` and `Hashable` when all associated values conform, `Comparable` for enums without raw values whose associated values, if any, are `Comparable` (Swift 5.3, ordered by declaration order), `CaseIterable` for enums without associated values, and `Codable` for enums with or without associated values (Swift 5.5).

### Frozen and non-frozen enums

Apple's frameworks are built with **library evolution** enabled so that a new SDK can add cases without breaking compiled apps. Every enum in such a library is non-frozen by default, which means a future version may add cases. When you switch over one, the compiler cannot treat your switch as exhaustive, and it asks for `@unknown default`:

```swift
switch UIApplication.shared.applicationState {
case .active: resume()
case .inactive, .background: pause()
@unknown default: pause()   // runs for cases added in a future SDK
}
```

`@unknown default` behaves like `default` at runtime, but the compiler still **warns** you if a known case is missing. Plain `default` silences that warning forever. `@frozen` is the opposite promise: the library author guarantees no cases will ever be added, as with `Optional`, so clients can switch exhaustively. In your own app modules (no library evolution), enums are effectively frozen and you never need `@unknown default`.

### How pattern matching works

`switch` tries patterns from top to bottom and runs the first matching case. It must be **exhaustive**: every possible value must be covered, either explicitly or by `default`. Swift's pattern kinds:

| Pattern | Example | Matches |
| --- | --- | --- |
| Wildcard | `_` | Anything, discards it |
| Identifier | `let x` | Anything, binds it |
| Value binding | `case .success(let value)` | The case, binds payload |
| Tuple | `case (0, let y)` | Tuples element by element |
| Enum case | `case .failure` | The case, ignoring payload |
| Optional | `case let x?` | `.some`, binds the wrapped value |
| Type casting | `case let v as UIButton`, `case is String` | Dynamic type checks |
| Expression | `case 200..<300`, `case "admin"` | Uses the `~=` operator |

The **expression pattern** is the extensible one. When a case contains a plain expression, Swift calls `pattern ~= value`. The standard library defines `~=` for `Equatable` (falls back to `==`), for ranges (`contains`), and since Swift 5.7 for `Regex`. You can overload it for your own types, which is how you write `case .successStatus:` or match with predicates.

`where` clauses add an arbitrary Boolean condition to a case. `if case`, `guard case` and `for case` let you use a single pattern outside a `switch`.

```mermaid
flowchart TD
  A["switch value"] --> B{"Case 1 pattern matches?"}
  B -- "No" --> C{"Case 2 pattern matches?"}
  B -- "Yes" --> D{"where clause true?"}
  D -- "No" --> C
  D -- "Yes" --> E["Bind variables, run case 1, stop"]
  C -- "Yes" --> F["Run case 2, stop"]
  C -- "No" --> G["... next cases, then default or @unknown default"]
```

### `if` and `switch` expressions (Swift 5.9)

Since Swift 5.9 (SE-0380), `if` and `switch` can be used as **expressions** when you return them, assign them, or initialise a variable with them. Each branch must be a single expression (or a `throw`, or a call that never returns, such as `fatalError`), and all branches must produce the same type.

```swift
let label = switch status {
case 200..<300: "OK"
case 400..<500: "Client error"
default: "Server error"
}
```

This replaces the old pattern of declaring an uninitialised `let` and assigning it in each branch, and it works well with exhaustive enums because the compiler checks every case.

## Code examples

### Unwrapping styles side by side

```swift
struct User { var name: String; var email: String? }

func greeting(for user: User?) -> String {
    guard let user else { return "Hello, guest" }        // Swift 5.7 shorthand

    if let email = user.email, email.hasSuffix("@example.com") {
        return "Hello, colleague \(user.name)"
    }

    let domain = user.email?.split(separator: "@").last.map(String.init) ?? "unknown"
    return "Hello \(user.name) from \(domain)"
}
```

### `??` is lazy because its right side is an autoclosure

```swift
func expensiveDefault() -> Int {
    print("computing default")
    return 0
}

let cached: Int? = 7
let value = cached ?? expensiveDefault()   // prints nothing: the autoclosure is never called

let missing: Int? = nil
let other = missing ?? expensiveDefault()  // prints "computing default"
```

### Modelling screen state with an enum

```swift
// ❌ Impossible states are representable: isLoading == true with an error and data at once.
struct ProfileScreenFlags {
    var isLoading = false
    var profile: Profile?
    var error: Error?
}

// ✅ Exactly one state at a time, and each state carries only the data it needs.
enum Loadable<Value> {
    case idle
    case loading(previous: Value?)
    case loaded(Value)
    case failed(Error, previous: Value?)

    var value: Value? {
        switch self {
        case .idle: nil
        case .loading(let previous), .failed(_, let previous): previous
        case .loaded(let value): value
        }
    }
}

struct Profile { var name: String }
```

The `loading(previous:)` and `failed(_:previous:)` payloads keep stale data on screen during a refresh, a detail a flag-based model tends to get wrong. Multiple patterns in one case can bind the same name as long as the types match.

### Raw values and failable init

```swift
enum Endpoint: String, CaseIterable {
    case users            // rawValue "users"
    case orders = "v2/orders"

    var url: URL { URL(string: "https://api.example.com/\(rawValue)")! }
}

enum Priority: Int, Comparable {
    case low = 1, medium, high   // 1, 2, 3
    // Written by hand: `<` is not synthesised for enums with raw values.
    static func < (a: Priority, b: Priority) -> Bool { a.rawValue < b.rawValue }
}

let fromServer = Endpoint(rawValue: "v2/orders")    // .orders
let unknown = Endpoint(rawValue: "admin")           // nil
print(Endpoint.allCases.map(\.rawValue))            // ["users", "v2/orders"]
```

### Pattern matching toolbox

```swift
enum Event {
    case tap(x: Double, y: Double)
    case swipe(direction: Direction, velocity: Double)
    case key(Character)
}
enum Direction { case left, right }

func describe(_ event: Event) -> String {
    switch event {
    case .tap(let x, let y) where x < 0 || y < 0:
        "tap outside"
    case .tap(x: 0, y: 0):
        "tap at origin"
    case let .tap(x, y):
        "tap at \(x), \(y)"
    case .swipe(.left, let velocity) where velocity > 1_000:
        "fast swipe left"
    case .swipe(let direction, _):
        "swipe \(direction)"
    case .key("a"..."z"):
        "lowercase letter"
    case .key:
        "other key"
    }
}

// Pattern matching outside switch
let events: [Event] = [.key("q"), .tap(x: 1, y: 2), .swipe(direction: .right, velocity: 300)]

for case let .tap(x, y) in events {          // iterates only over taps
    print("tap", x, y)
}

let maybeNumbers: [Int?] = [1, nil, 3]
for case let n? in maybeNumbers { print(n) } // 1 3

if case .swipe(_, let v) = events[2], v > 100 {
    print("swipe with velocity", v)
}
```

### Overloading `~=` for custom patterns

```swift
struct StatusRange {
    let range: Range<Int>
    static let success = StatusRange(range: 200..<300)
    static let clientError = StatusRange(range: 400..<500)
}

func ~= (pattern: StatusRange, value: Int) -> Bool {
    pattern.range.contains(value)
}

// Predicate patterns: any (T) -> Bool can be a case.
func ~= <T>(predicate: (T) -> Bool, value: T) -> Bool {
    predicate(value)
}

func isEven(_ n: Int) -> Bool { n % 2 == 0 }

func handle(status: Int) -> String {
    switch status {
    case StatusRange.success: "success"
    case StatusRange.clientError: "client error"
    case isEven: "even server code"
    default: "other"
    }
}
```

### Indirect enum with exhaustive evaluation

```swift
indirect enum JSONValue {
    case null
    case bool(Bool)
    case number(Double)
    case string(String)
    case array([JSONValue])
    case object([String: JSONValue])

    subscript(key: String) -> JSONValue? {
        if case .object(let dict) = self { dict[key] } else { nil }
    }
}

let json: JSONValue = .object(["user": .object(["name": .string("Ana")])])
if case .string(let name)? = json["user"]?["name"] {
    print(name) // Ana
}
```

`case .string(let name)?` combines an enum case pattern with an optional pattern, because the subscript returns `JSONValue?`. Strictly, `indirect` is not required here since arrays and dictionaries already store elements on the heap, but it does no harm.

## Pitfalls and interview traps

> [!TRAP]
> **"Optionals are a special language feature."** They are a generic enum, `Optional<Wrapped>`, with cases `.none` and `.some`. Saying this up front makes every follow-up (chaining, `map`, patterns, double optionals) easy to explain.

> [!TRAP]
> **Using `default` on your own enums.** A `default` case makes the switch compile today and silently swallows every case you add tomorrow. List cases explicitly so the compiler points at every switch that needs a decision. For SDK enums use `@unknown default`, which keeps the warning.

> [!TRAP]
> **`let x = implicitlyUnwrapped` gives a non-optional.** It does not: inference produces `T?`. The implicit unwrap happens only where a non-optional is required. This surprises people when they pass outlets into generic code.

> [!TRAP]
> **`dict[key] = nil` on `[K: V?]`.** It removes the key instead of storing `nil`. To store an explicit `nil` value, write `dict[key] = .some(nil)` or use `updateValue(nil, forKey:)`.

> [!TRAP]
> **Booleans for mutually exclusive states.** `isLoading`, `hasError` and an optional result allow impossible combinations, and every view must guess which flag wins. Interviewers expect a senior engineer to reach for an enum with payloads and to explain "make illegal states unrepresentable".

> [!WARNING]
> **Raw values from the server.** `Status(rawValue: json["status"])` returns `nil` for any value the app does not know, and a force unwrap crashes the moment the backend adds a status. Decode unknown values into an explicit `.unknown(String)` case or fall back safely, and test with a value the app has never seen.

> [!TRAP]
> **Comparing optionals with `<`.** `==` works on optionals of `Equatable` types, because `nil == nil` is well defined. `<` on optionals was removed in Swift 3 because "is `nil` less than 5?" has no good answer. Unwrap or provide a default first.

## Interview questions

### Q1. What is an optional in Swift, really?

An optional is a value of the generic enum `Optional<Wrapped>`, which has two cases: `.none`, meaning there is no value, and `.some(Wrapped)`, which holds a value. `String?` is shorthand for `Optional<String>`, and `nil` is shorthand for `.none` through `ExpressibleByNilLiteral`.

All the syntax around optionals is sugar over this enum. `if let x = y` is `if case .some(let x) = y`. `y!` switches on the enum and traps on `.none`. Optional chaining is a sequence of switches that stops at the first `.none`. Because it is a normal enum, you can switch on it, use `map` and `flatMap`, and extend it with your own methods.

The point of the design is that the type system tracks absence. A `String` can never be `nil`, so the compiler can prove that code using it is safe, and the places where absence is possible are visible in the signature. Compared to Objective-C, where messaging `nil` silently returns zero, this moves a whole class of bugs from runtime to compile time.

### Q2. What are the ways to unwrap an optional, and when do you use each?

- **`if let`** (with the Swift 5.7 shorthand `if let name`) when the value is only needed inside a branch.
- **`guard let ... else`** when the rest of the function depends on the value. It keeps the happy path at the top level and forces an exit in the `else`.
- **`??`** when a sensible default exists. The right side is an autoclosure, so it is evaluated only when the left side is `nil`, and it can be chained: `a ?? b ?? c`.
- **Optional chaining `a?.b`** when you want to continue only if the value exists. The result is optional.
- **`map` and `flatMap`** to transform without unwrapping, for example `urlString.flatMap(URL.init(string:))`.
- **`switch` or `if case`** when you need pattern matching on the wrapped value.
- **`!`** only when `nil` is a programmer error and crashing is the right outcome, such as a URL built from a literal. I add a comment or use `guard let ... else { preconditionFailure("reason") }` so the crash explains itself.

In code review I treat a force unwrap on data from outside the app (network, disk, user input) as a bug.

### Q3. What does this print?

```swift
let a: Int? = nil
let b: Int?? = a
let c: Int?? = nil

print(b == nil, c == nil)
if case .some(.none) = b { print("b holds a nil") }
if let inner = b { print("unwrapped once:", inner == nil) }
```

It prints:

```swift
// false true
// b holds a nil
// unwrapped once: true
```

`b` is a double optional that **contains** a nil: it is `.some(.none)`, because assigning `a` (an `Int?`) to `Int??` wraps it once more. So `b == nil` is false. `c` is the outer `nil`, `.none`, so `c == nil` is true.

The pattern `.some(.none)` matches exactly that wrapped nil. For the last line, `if let` unwraps one level only: `b` is not `nil` at the outer level, so the binding succeeds, and `inner` is the inner `Int?`, which is `nil`.

Double optionals appear in real code with dictionaries of optional values and with generic code where `T` itself is optional. Knowing that flattening only happens for chaining and `try?` explains the behaviour.

### Q4. What is an implicitly unwrapped optional, and when is it acceptable?

An implicitly unwrapped optional, written `T!`, is a normal `Optional<T>` with an attribute on the declaration. When the value is used where a non-optional `T` is required, the compiler inserts a force unwrap. Where an optional is acceptable, it stays optional, and type inference gives `T?`, not `T!`. Since Swift 4.2 it is not a separate type at all.

It exists for values that are `nil` during a short initialisation phase that the type system cannot express, and non-nil for every use after that. The standard case is `@IBOutlet weak var titleLabel: UILabel!`: the property is nil while the view controller is initialised, then the nib loader connects it before `viewDidLoad`. Some APIs imported from Objective-C without nullability annotations also appear as `T!`.

The cost is a crash with no context if the assumption is wrong, for example accessing an outlet before the view loads. In new code I prefer real optionals, `lazy var`, dependency injection through the initialiser, or programmatic layout where views are non-optional `let` constants.

### Q5. What is optional chaining, and what is the type of `user?.address?.street.count`?

Optional chaining lets you call properties, methods and subscripts on an optional, stopping at the first `nil`. If any link in the chain is `nil`, the whole expression evaluates to `nil` and the rest is not executed, including argument evaluation of later method calls.

The type of `user?.address?.street.count` is `Int?`, assuming `street` is a non-optional `String`. The chain produces **one** level of optional no matter how many `?` it contains, because each `?.` short-circuits into the same result rather than wrapping again. `count` is non-optional, but once you are inside a chain the final result is optional.

Two useful details. Calling a `Void` method through a chain returns `Void?`, so `if delegate?.update() != nil` tells you whether the call happened. And assignment through a chain, `user?.name = "Ana"`, is skipped when `user` is `nil`, and the assignment expression itself has type `Void?`.

### Q6. What is the difference between `map` and `flatMap` on `Optional`?

`map` takes a closure from `Wrapped` to `U` and returns `U?`. If the optional is `nil`, the closure is not called and the result is `nil`; otherwise the result is the closure's return wrapped in `.some`.

`flatMap` takes a closure from `Wrapped` to `U?`. It does the same, but does not add another level of wrapping, so you get `U?` instead of `U??`.

```swift
let text: String? = "42"
let a = text.map { Int($0) }      // Int??  (Optional(Optional(42)))
let b = text.flatMap { Int($0) }  // Int?   (Optional(42))
let url = text.flatMap(URL.init(string:))
```

They make transformation pipelines readable without nested `if let`. A common senior addition: do not chain too many of them; past two or three steps, a `guard let` sequence is easier for the next reader. Also note that `compactMap` on sequences is the collection equivalent of `flatMap` on optionals: it transforms each element and drops `nil`s.

### Q7. What is the difference between raw values and associated values?

Raw values are fixed, compile-time constants attached to each case, all of the same type: integers, strings, characters or floating-point numbers. They are the same for every instance of that case. The compiler synthesises a `rawValue` property and a failable `init?(rawValue:)`, which makes raw-value enums a natural fit for mapping server strings, user defaults keys or table sections. Integer raw values auto-increment and string raw values default to the case name.

Associated values are payloads supplied when you create the value, and each case can have different types and labels. `case success(Data)` and `case failure(Error)` carry different data, and two `.success` values can hold different `Data`. You extract them with pattern matching.

An enum can use one or the other, not both. If you need a stable string representation for an enum with payloads, for example for analytics or `Codable`, you add a computed property or custom coding. With associated values, the enum behaves like a sum type, which is the tool for modelling states, results and events.

### Q8. What do `@unknown default` and `@frozen` mean?

They are about enums that can gain cases in future versions of a library compiled with library evolution, which includes Apple's SDKs.

An enum in such a library is **non-frozen** by default: the author may add cases later, and an app compiled against today's SDK may receive a value it has never seen. A switch over it therefore cannot be exhaustive. `@unknown default` is a catch-all that runs for those future cases, but unlike a plain `default`, it still makes the compiler warn you when a case that exists today is not handled. So when you update the SDK and a new case appears, you get a warning instead of silent fallthrough.

`@frozen` is the library author's promise that the enum will never gain cases, so clients can switch exhaustively without a catch-all. `Optional` is frozen. Frozen also lets the compiler use the known layout for performance.

In your own app modules, there is no library evolution, so enums behave as frozen and you should switch exhaustively without `default`. In a binary framework you ship to others, think hard before marking an enum `@frozen`, because you can never add a case again without breaking clients.

### Q9. How does pattern matching work, and what is the `~=` operator?

A `switch` checks each case's pattern against the value from top to bottom and runs the first match. Patterns can destructure enums, tuples and optionals, bind values with `let`, check types with `is` and `as`, ignore parts with `_`, and add conditions with `where`. The switch must be exhaustive, which the compiler verifies for enums, `Bool`, tuples of those and so on.

When a case contains a plain expression, such as a number, a range or a string, Swift uses the **expression pattern**: it evaluates `pattern ~= value`. The standard library defines `~=` to use `==` for `Equatable` values, `contains` for ranges, and since Swift 5.7, regex matching. Because `~=` is an ordinary operator, you can overload it:

```swift
func ~= <T>(predicate: (T) -> Bool, value: T) -> Bool {
    predicate(value)
}

func isValidEmail(_ s: String) -> Bool { s.contains("@") }

let input = "ana@example.com"
switch input {
case isValidEmail: print("email")
default: print("other")
}
```

With that one overload, any function from the value's type to `Bool` can be used as a case.

The same patterns work outside `switch`: `if case`, `guard case`, `for case` and `while case`. A senior caution: custom `~=` is powerful but surprising for readers, so I keep it for clear domain types like HTTP status ranges.

### Q10. What does this print?

```swift
let point = (2, -2)

switch point {
case (let x, let y) where x == y:
    print("diagonal")
case (let x, let y) where x == -y:
    print("anti-diagonal")
case (0, _), (_, 0):
    print("on an axis")
default:
    print("somewhere else")
}

let values: [Any] = [1, "two", 3.0, [4]]
for case let n as Int in values { print("int", n) }
```

It prints:

```swift
// anti-diagonal
// int 1
```

The first case binds `x = 2` and `y = -2` but its `where` clause is false, so matching continues. The second case binds again and `2 == -(-2)` is true, so it prints "anti-diagonal" and the switch stops. There is no fallthrough in Swift unless you write `fallthrough`.

The `for case let n as Int in values` loop applies a type-casting pattern to each element. Only the first element is an `Int`; `3.0` is a `Double` and is not converted, and `[4]` is an array. So the loop body runs once.

This kind of question tests three rules: cases are tried in order, `where` failures fall through to the next case, and type-casting patterns check the dynamic type without numeric conversion.

### Q11. What are `if` and `switch` expressions, and what are their limits?

Since Swift 5.9, `if` and `switch` can produce a value when used as the right side of an assignment, a variable initialiser, or a return value (including implicit returns in single-expression functions and closures).

```swift
let icon = if isError { "xmark" } else { "checkmark" }

func title(for state: Loadable<String>) -> String {
    switch state {
    case .idle: "Start"
    case .loading: "Loading"
    case .loaded(let name): name
    case .failed: "Retry"
    }
}
```

The rules: each branch must be a single expression, a `throw`, or a call to a function that never returns such as `fatalError`. Every branch must produce the same type, and the type checker checks each branch independently, so sometimes you need an explicit type annotation, for example `let x: Double = if flag { 1 } else { 2.5 }`. An `if` expression must have an `else`. You cannot use them as arbitrary sub-expressions such as function arguments.

The benefit is mostly correctness: a `let` initialised by an exhaustive `switch` expression cannot be left unassigned or assigned twice, and adding an enum case forces you to handle it there.

### Q12. How do you model a screen's state, and why prefer an enum over booleans and optionals?

I model mutually exclusive states as an enum with associated values, so that each state carries exactly the data that is valid in it.

```swift
enum CheckoutState: Equatable {
    case editing(Cart)
    case submitting(Cart)
    case confirmed(orderID: String)
    case failed(Cart, CheckoutError)
}
```

With `isLoading`, `error` and `order` as separate properties, there are eight combinations of flags and only four are meaningful. Every view has to decide what to show when `isLoading` is true and `error` is non-nil, and different views decide differently. The enum makes illegal states unrepresentable, and the compiler forces every `switch` to handle every state, including new ones.

Trade-offs: enums with payloads are harder to mutate partially, because you must pattern-match, change and reassign. Data that survives every state (a cart that is edited, submitted and shown on failure) is duplicated across cases or kept outside the enum. A common design is a struct with the stable data plus an enum for the phase: `struct CheckoutModel { var cart: Cart; var phase: Phase }`. I also keep previous data in loading and failure cases so refreshes do not flash an empty screen.

In SwiftUI this maps nicely to a `switch` in `body`, and in tests it allows exact assertions such as `#expect(model.state == .confirmed(orderID: "42"))`.

### Q13. How do you decode an enum safely when the server may add new values?

The risk is that a raw-value enum's synthesised `Decodable` throws on an unknown string, which can fail an entire response or, with a force unwrap, crash. The server will add values eventually, often before the app update ships.

I add an explicit unknown case and a custom decoder:

```swift
enum PaymentStatus: Equatable, Decodable {
    case pending, paid, refunded
    case unknown(String)

    init(from decoder: Decoder) throws {
        let raw = try decoder.singleValueContainer().decode(String.self)
        self = switch raw {
        case "pending": .pending
        case "paid": .paid
        case "refunded": .refunded
        default: .unknown(raw)
        }
    }
}
```

The UI then decides what an unknown status means, usually a neutral label, and analytics can log the raw value so the team learns about new values early. This is the client-side equivalent of `@unknown default`: plan for cases you do not know yet.

The senior addition is the contract side: agree with the backend that enums in the API are open sets, add a test that decodes an unknown value, and version breaking changes. For a closed set that the app controls, like local settings, the plain raw-value enum is fine.

### Q14. How do enums with associated values compare to class hierarchies for modelling variants?

Both model "one of several kinds". They differ in which direction is easy to extend.

An enum is a **closed** set. Adding a new operation is easy: write a function with a `switch`, and the compiler checks it covers every case. Adding a new case is harder, because every switch in the codebase must be updated, which is exactly what you want when the cases are a fixed domain concept like payment states. Enums are value types, so they are `Sendable` when their payloads are, and they carry no inheritance or identity overhead.

A class hierarchy, or a protocol with several conforming types, is an **open** set. Adding a new kind is easy: write a new type, even in another module. Adding a new operation means touching every type, or adding a protocol requirement with a default. This fits plug-in style designs, such as cells registered by features in a modular app.

This trade-off is known as the expression problem. My rule: if the set of variants is defined by the domain and owned by one module, use an enum. If other modules must add variants, use a protocol. I avoid using a protocol just to get polymorphism when an enum and a switch would be simpler and checked by the compiler.

### Q15. How does pattern matching interact with performance and the compiler's exhaustiveness checks in large switches?

For enums, the compiler lowers a `switch` to a jump on the case tag, so matching cost does not grow with the number of cases. Payload extraction is a projection of the enum's storage; for `indirect` cases it reads through the heap box. Expression patterns are different: each `case` with a value calls `~=`, tried in order, so a switch over 50 string literals is 50 comparisons in the worst case. For hot paths over strings, map the input to an enum once and switch over the enum afterwards.

Exhaustiveness checking is done by the compiler's space engine, which reasons about the set of values each pattern covers. It handles nested enums, tuples and optionals well, but `where` clauses are opaque to it: a case with a `where` clause does not count as covering its pattern, so you often need a final unguarded case. It also cannot reason about numeric ranges, so a switch over `Int` always needs a `default`.

A practical senior note: very large switches over many tuple combinations can slow type checking and exhaustiveness analysis noticeably. Splitting them into nested switches or helper functions keeps build times and readability under control.

## Problem solving

### Problem 1: A media player state machine

Model a player with states idle, loading a URL, playing at a position, paused at a position, and failed with an error. Implement `func handle(_ event: PlayerEvent) -> PlayerState` so that invalid transitions leave the state unchanged. Events: `load(URL)`, `ready`, `play`, `pause`, `tick(seconds)`, `fail(String)`.

#### Solution

```swift
enum PlayerState: Equatable {
    case idle
    case loading(URL)
    case playing(URL, position: Double)
    case paused(URL, position: Double)
    case failed(message: String)
}

enum PlayerEvent {
    case load(URL)
    case ready
    case play
    case pause
    case tick(Double)
    case fail(String)
}

extension PlayerState {
    func handle(_ event: PlayerEvent) -> PlayerState {
        switch (self, event) {
        case (_, .load(let url)):
            .loading(url)
        case (.loading(let url), .ready):
            .paused(url, position: 0)
        case (.paused(let url, let position), .play):
            .playing(url, position: position)
        case (.playing(let url, let position), .pause):
            .paused(url, position: position)
        case (.playing(let url, let position), .tick(let delta)):
            .playing(url, position: position + delta)
        case (.loading, .fail(let message)), (.playing, .fail(let message)):
            .failed(message: message)
        default:
            self   // invalid transition: ignore
        }
    }
}

let url = URL(string: "https://example.com/a.mp3")!
var state = PlayerState.idle
for event in [PlayerEvent.play, .load(url), .ready, .play, .tick(1.5), .pause] {
    state = state.handle(event)
}
print(state) // paused(https://example.com/a.mp3, position: 1.5)
```

Switching on the `(state, event)` tuple makes the transition table explicit and readable. Here `default` is deliberate: the set of invalid pairs is large, and the rule "ignore" is the same for all of them. In an interview, say that explicitly, and mention that a test per valid transition plus one for an invalid pair documents the machine.

### Problem 2: Flatten a deeply optional structure

Given `let settings: [String: [String: Int?]]?`, write a function that returns the value at `section`/`key`, distinguishing three outcomes: the key is missing, the key exists with an explicit `nil`, or the key has a value.

#### Solution

```swift
enum Lookup: Equatable {
    case missing
    case explicitNil
    case value(Int)
}

func lookup(_ settings: [String: [String: Int?]]?, section: String, key: String) -> Lookup {
    switch settings?[section]?[key] {
    case .none:                 // settings nil, section missing or key missing
        .missing
    case .some(.none):          // key present, value is nil
        .explicitNil
    case .some(.some(let v)):   // key present with a value
        .value(v)
    }
}

let data: [String: [String: Int?]]? = ["ui": ["fontSize": 14, "theme": nil]]
print(lookup(data, section: "ui", key: "fontSize")) // value(14)
print(lookup(data, section: "ui", key: "theme"))    // explicitNil
print(lookup(data, section: "ui", key: "color"))    // missing
print(lookup(nil, section: "ui", key: "theme"))     // missing
```

Optional chaining flattens the outer optionals (`settings?` and the section lookup) into one level, but the dictionary's own `Int?` value type adds a second level, so the expression has type `Int??`. Nested `.some(.none)` patterns separate "present but nil" from "absent".

### Problem 3: Route deep links with pattern matching

Parse paths like `/products/42`, `/products/42/reviews`, `/cart` and `/search?q=shoes` into a `Route` enum. Unknown paths return `nil`.

#### Solution

```swift
enum Route: Equatable {
    case product(id: Int)
    case productReviews(id: Int)
    case cart
    case search(query: String)
}

func route(from url: URL) -> Route? {
    let parts = url.pathComponents.filter { $0 != "/" }
    let query = URLComponents(url: url, resolvingAgainstBaseURL: false)?
        .queryItems?.first { $0.name == "q" }?.value

    return switch (parts.count, parts.first) {
    case (2, "products"):
        Int(parts[1]).map { .product(id: $0) }
    case (3, "products") where parts[2] == "reviews":
        Int(parts[1]).map { .productReviews(id: $0) }
    case (1, "cart"):
        .cart
    case (1, "search"):
        query.map { .search(query: $0) }
    default:
        nil
    }
}

print(route(from: URL(string: "app://shop/products/42")!) as Any)          // Optional(Route.product(id: 42)), plus the module name
print(route(from: URL(string: "app://shop/products/42/reviews")!) as Any)  // Optional(Route.productReviews(id: 42))
print(route(from: URL(string: "app://shop/search?q=shoes")!) as Any)       // Optional(Route.search(query: "shoes"))
print(route(from: URL(string: "app://shop/products/abc")!) as Any)         // nil
```

Switching on a tuple of the component count and the first component keeps each route on one line. `parts.first` is a `String?`, and the literal `"products"` matches it because the literal is promoted to an optional and compared with the `~=` for `Equatable`. `Optional.map` turns a failed `Int` conversion into `nil` without a nested `if let`. In production you would add a test table with every supported URL and a few malformed ones.

## Recap

- `Optional<Wrapped>` is a frozen enum with `.none` and `.some`; all optional syntax is sugar over it.
- Optionals of class types and types with spare bits cost no extra space; `Int?` needs a tag byte.
- Unwrap with `if let`, `guard let`, `??` (lazy right side), chaining, `map` and `flatMap`; force unwrap only for programmer errors.
- Chaining and `try?` flatten to one optional level; double optionals still exist, notably in `[K: V?]` dictionaries.
- `T!` is an optional with an implicit-unwrap attribute; inference gives `T?`.
- Enums have raw values or associated values, never both; `init?(rawValue:)` fails on unknown input, so plan for new server values.
- Non-frozen SDK enums need `@unknown default`; avoid plain `default` on your own enums.
- Expression patterns call `~=`, which you can overload; `where`, `if case`, `for case` and tuple switches cover most matching needs.
- `if` and `switch` expressions (Swift 5.9) give exhaustive, single-assignment initialisation.
- Model mutually exclusive state with enums to make illegal states unrepresentable.
