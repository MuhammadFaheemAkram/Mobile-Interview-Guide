---
title: Property Wrappers, Result Builders and Macros
summary: The three Swift features that generate code for you, what each one expands to, how SwiftUI and Observation are built on them, and what they cost at compile time.
level: advanced
tags: [swift, property-wrappers, result-builders, macros, swiftui, observation, swift-syntax]
checked: 2026-12-23
---

## Overview

SwiftUI looks like a new language: `@State var`, `$binding`, `VStack { if ... }`, `@Observable class`. It is not. It is ordinary Swift built on three metaprogramming features:

| Feature | Since | What it transforms | Typical uses |
| --- | --- | --- | --- |
| **Property wrappers** | Swift 5.1 | One stored property into a backing storage value plus computed accessors | `@State`, `@Binding`, `@Published`, `@AppStorage`, `@Environment`, your own `@Clamped` |
| **Result builders** | Swift 5.4 | The statements of a closure or function body into nested builder calls | `@ViewBuilder`, `RegexBuilder`, `@SceneBuilder`, test DSLs |
| **Macros** | Swift 5.9 | Syntax at the use site into new syntax, produced by a compiler plugin | `@Observable`, `#Preview`, `#expect`, `@Model`, `#Predicate`, `@Entry` |

Interviewers ask about them because they reveal whether you can see through the framework. If you can say what `$text` is, why `if` inside a `VStack` produces `_ConditionalContent`, and what `@Observable` writes into your class, you can debug SwiftUI rather than guess. Seniors are also expected to know the costs: wrappers that hide reference semantics, result builders that slow the type checker, and macros that add swift-syntax to every clean build.

## How it works under the hood

### Property wrappers: storage plus accessors

A property wrapper is a type marked `@propertyWrapper` with a `wrappedValue` property. When you write:

```swift
struct Player {
    @Clamped(0...100) var volume = 50
}
```

the compiler generates, roughly:

```swift
struct Player {
    private var _volume = Clamped(wrappedValue: 50, 0...100)
    var volume: Int {
        get { _volume.wrappedValue }
        set { _volume.wrappedValue = newValue }
    }
    // only if Clamped declares projectedValue:
    var $volume: Clamped<Int>.Projection { _volume.projectedValue }
}
```

Three names exist for one declaration:

| Name | Meaning | Access |
| --- | --- | --- |
| `volume` | The wrapped value, through computed accessors | As declared |
| `_volume` | The wrapper instance itself (backing storage) | Always `private` |
| `$volume` | The wrapper's `projectedValue`, if it has one | Same as the property |

**Initialisation forms.** The compiler picks an initialiser from how you write the attribute:

- `@Clamped(0...100) var volume = 50` calls `init(wrappedValue: 50, 0...100)`; the `= 50` becomes the `wrappedValue:` argument.
- `@Clamped(wrappedValue: 50, 0...100) var volume` is the same, written explicitly.
- `@Lazy var x: Int` with no initial value needs the wrapper to have `init()`, or the enclosing type's initialiser (including the memberwise one) supplies the value through `init(wrappedValue:)`.
- `init(projectedValue:)` lets callers pass `$x` to a function parameter that has the wrapper (SE-0293, Swift 5.5), which is how a `Binding` can be passed to a parameter declared `@Binding`.

**Composition.** `@A @B var x: Int` nests: the backing storage is `A<B<Int>>`, initialised as `A(wrappedValue: B(wrappedValue: x))`. Reading `x` goes through `_x.wrappedValue.wrappedValue`. Only the **outermost** wrapper's projection is reachable as `$x`.

**Where they work.** Stored properties of structs and classes (instance or static), local variables (Swift 5.4), and function and closure parameters (Swift 5.5). They do not work as protocol requirements, on computed properties, or with `lazy`, `weak`, `unowned` or `@NSCopying`. A wrapped property in a subclass cannot override a superclass property.

**Reaching the enclosing instance.** A wrapper is a separate value; by default it cannot see the object that owns it. Combine's `@Published` needs to call `objectWillChange.send()` on the owner, and does so through an underscored static subscript, `_enclosingInstance`, that the compiler uses for wrappers declared in classes. That is why `@Published` only works in classes: in a struct there is no stable owner to notify.

### SwiftUI's wrappers are views into the attribute graph

SwiftUI views are structs that are recreated constantly, so `@State` cannot store the value in the struct. `State<Value>` holds a reference into SwiftUI's view graph. On first render, SwiftUI allocates storage for that view identity and connects the `State` to it; `wrappedValue` reads and writes that storage and marks the view dirty. `projectedValue` is a `Binding<Value>`: a getter and setter pair pointing at the same storage, which is what `$text` passes to a `TextField`.

Most SwiftUI wrappers conform to `DynamicProperty`. Before calling `body`, SwiftUI walks the view's stored properties, finds the dynamic properties and calls their `update()`, which is how `@Environment`, `@FetchRequest`, `@Query` and `@AppStorage` refresh their values.

In Xcode 27, `@State` is implemented as a macro rather than a property wrapper, and its initial value is evaluated lazily: an `@Observable` object stored in `@State` is created once per view lifetime instead of being re-initialised every time the parent re-creates the view struct. The behaviour is back-deployed to iOS 17. It fixes a long-standing gotcha where `@State private var model = Model()` ran `Model.init` on every parent update even though SwiftUI kept the first instance.

### Result builders: statements to calls

A result builder is a type marked `@resultBuilder` with static `build...` methods. When a closure or function body is annotated with the builder (directly, or because the parameter or protocol requirement is), the compiler rewrites each statement:

| Source | Becomes |
| --- | --- |
| An expression statement `e` | `buildExpression(e)` if defined, else `e` |
| A sequence of statements | `buildBlock(c1, c2, ...)`, or `buildPartialBlock(first:)` then `buildPartialBlock(accumulated:next:)` pairwise (Swift 5.7) |
| `if` without `else` | `buildOptional(c)`, with `nil` when the condition is false |
| `if`/`else`, `switch` | `buildEither(first:)` and `buildEither(second:)`, nested into a balanced binary tree for more branches |
| `for ... in` | `buildArray([...])` |
| `if #available` | `buildLimitedAvailability(c)` |
| The final result | `buildFinalResult(c)` if defined |

`let` declarations are allowed and pass through. `return`, `break`, `continue`, `defer` and `guard` are not supported inside builder bodies (a `return` disables the transformation).

For `@ViewBuilder`:

```swift
VStack {
    Text("Title")
    if showDetails { Text("Details") } else { ProgressView() }
}
```

becomes, roughly,

```swift
VStack {
    ViewBuilder.buildBlock(
        Text("Title"),
        showDetails
            ? ViewBuilder.buildEither(first: Text("Details"))
            : ViewBuilder.buildEither(second: ProgressView())
    )
}
```

with the type `TupleView<(Text, _ConditionalContent<Text, ProgressView>)>`. The static type encodes the branch structure, which is how SwiftUI knows the `Text` in the first branch and the `ProgressView` in the second are different views with different identities. `ViewBuilder` does not implement `buildArray`, so `for` loops are not allowed in view bodies; `ForEach` provides identity per element instead. From the iOS 17 SDK, `buildBlock` uses parameter packs, which removed the old limit of 10 children. Xcode 27 folds `ViewBuilder` and its siblings into one `ContentBuilder`, which produces `TupleContent<...>` instead of `TupleView` when you target iOS 27, so avoid spelling these types in your own code.

```mermaid
flowchart TD
  A["Closure body with ViewBuilder attribute"] --> B["Each expression: buildExpression"]
  B --> C{"Control flow"}
  C -- "if without else" --> D["buildOptional: Optional of View"]
  C -- "if else or switch" --> E["buildEither first or second: _ConditionalContent"]
  C -- "plain sequence" --> F["buildBlock with parameter pack: TupleView"]
  D --> G["Nested generic calls for the type checker"]
  E --> G
  F --> G
  G --> H["Concrete view type, used for structural identity"]
```

**Why type-checking is slow.** Since Swift 5.8 the compiler solves a builder body statement by statement, but one statement can still be huge: a container, its whole nested closure and a long modifier chain (`.padding`, `.frame`, `.background` with many overloads), plus literals and operators, which the solver must type consistently. Before Xcode 27, `Group`, `Section` and `ForEach` also had one overload per builder type, so nested closures were checked again for each candidate. Errors are often reported on the outer view ("the compiler is unable to type-check this expression in reasonable time") rather than on the line that is wrong. Fixes: extract subviews and computed properties, give closures explicit types, move long ternaries and arithmetic into named values, and keep each `body` small. Xcode 27's unified `@ContentBuilder` leaves those containers with a single builder initialiser, which reduces this cost for any deployment target.

### Macros: compiler plugins that return syntax

A macro is declared in a library and implemented in a separate **compiler plugin**:

```swift
@freestanding(expression)
public macro URL(_ string: StaticString) -> URL = #externalMacro(module: "GuideMacrosPlugin", type: "URLMacro")
```

At each use site, the compiler sends the macro's syntax tree (the arguments, or the declaration the macro is attached to) to the plugin. The plugin, written with **swift-syntax**, returns new syntax. The compiler inserts the expansion and **type-checks it like hand-written code**. Expansions can be viewed in Xcode (Expand Macro), stepped into in the debugger and are visible in error messages.

Two families and several roles:

| Kind | Spelling | Role | Produces |
| --- | --- | --- | --- |
| Freestanding | `#name(...)` | `expression` | An expression (`#URL`, `#expect`, `#Predicate`) |
| Freestanding | `#name(...)` | `declaration` | One or more declarations (`#Preview`) |
| Attached | `@Name` | `peer` | Declarations next to the annotated one |
| Attached | `@Name` | `accessor` | `get`/`set`/`init` accessors, turning a stored property into a computed one |
| Attached | `@Name` | `memberAttribute` | Attributes added to each member |
| Attached | `@Name` | `member` | New members inside a type |
| Attached | `@Name` | `extension` | Extensions, usually adding conformances |
| Attached | `@Name` | `body` | A function body (Swift 6.0, SE-0415) |

Rules that keep macros predictable:

- **Additive**: a macro cannot delete or rewrite the code it is attached to, only add (the exceptions: accessor macros turn a stored property into a computed one, and body macros supply or replace a function's body).
- **Declared names**: a macro that introduces names must say so (`names: named(id)`, `prefixed(_)`, `arbitrary`), so the compiler can do name lookup without expanding everything.
- **Sandboxed**: the plugin runs as a separate process with no network access and no file system writes. It only sees the syntax it is given, not the types of other declarations. A macro cannot read a JSON file at build time; that is what build tool plugins are for.
- **Host-built**: the plugin is compiled for your Mac, not for the device, and it depends on swift-syntax.

### `@Observable` as a worked example

`@Observable` is an attached macro with `member`, `memberAttribute` and `extension` roles. For:

```swift
@Observable final class Counter {
    var count = 0
}
```

the expansion is, simplified:

```swift
final class Counter {
    @ObservationTracked var count = 0                       // memberAttribute role

    @ObservationIgnored private let _$observationRegistrar = ObservationRegistrar()  // member role

    internal nonisolated func access<Member>(keyPath: KeyPath<Counter, Member>) {
        _$observationRegistrar.access(self, keyPath: keyPath)
    }
    internal nonisolated func withMutation<Member, T>(
        keyPath: KeyPath<Counter, Member>, _ mutation: () throws -> T
    ) rethrows -> T {
        try _$observationRegistrar.withMutation(of: self, keyPath: keyPath, mutation)
    }
}
extension Counter: Observable {}                            // extension role
```

`@ObservationTracked` is itself a macro (accessor and peer roles). It moves storage to `_count` and turns `count` into a computed property whose getter calls `access(keyPath: \.count)` and whose setter wraps the write in `withMutation(keyPath:)`. It uses an `init` accessor (SE-0400) so `count = 0` still initialises storage. When SwiftUI evaluates `body` inside `withObservationTracking`, each getter records which key paths were read; a later change to one of them invalidates exactly the views that read it (recent toolchains also skip the notification when an `Equatable` value is set to the value it already has). That property-level tracking is the main difference from `ObservableObject`, where any `@Published` change invalidates every observer.

### The compile-time cost of macros

Every macro package depends on swift-syntax, a large library. Built from source, it adds significant time to clean builds and CI, in both Debug and Release, and every target that uses the macro waits for the plugin to build. SwiftPM can use **prebuilt** swift-syntax binaries instead: introduced as an opt-in in Swift 6.1.1 and Xcode 16.4, and used more widely by newer toolchains when a prebuilt matching the resolved swift-syntax version and compiler exists. Check what your Xcode does before assuming either way.

Other practical costs: Xcode asks you to trust third-party macro packages before running them (CI passes `-skipMacroValidation` to `xcodebuild`), expansions add code the type checker must process, and a macro bug shows up as confusing errors in generated code.

## Code examples

### A property wrapper with a projection

```swift
@propertyWrapper
struct Clamped<Value: Comparable> {
    private var value: Value
    let range: ClosedRange<Value>

    init(wrappedValue: Value, _ range: ClosedRange<Value>) {
        self.range = range
        self.value = min(max(wrappedValue, range.lowerBound), range.upperBound)
    }

    var wrappedValue: Value {
        get { value }
        set { value = min(max(newValue, range.lowerBound), range.upperBound) }
    }

    // $property exposes the range and whether we are at a limit.
    var projectedValue: (range: ClosedRange<Value>, atLimit: Bool) {
        (range, value == range.lowerBound || value == range.upperBound)
    }
}

struct Mixer {
    @Clamped(0...100) var volume = 50
}

var mixer = Mixer()
mixer.volume = 140
print(mixer.volume)            // 100
print(mixer.$volume.atLimit)   // true
```

### A wrapper backed by `UserDefaults`, and why `@AppStorage` exists

```swift
import Foundation

@propertyWrapper
struct UserDefault<Value> {
    let key: String
    let defaultValue: Value
    var store: UserDefaults = .standard

    var wrappedValue: Value {
        get { store.object(forKey: key) as? Value ?? defaultValue }
        set { store.set(newValue, forKey: key) }
    }
}

@MainActor            // static stored state must be isolated in Swift 6 mode
enum Settings {
    @UserDefault(key: "onboardingDone", defaultValue: false)
    static var onboardingDone: Bool
}
```

This works, but nothing observes it: a SwiftUI view reading `Settings.onboardingDone` will not update when it changes. `@AppStorage` solves that by conforming to `DynamicProperty` and subscribing to defaults changes. The lesson for interviews: a property wrapper only changes how a property is stored and accessed; it does not make anything observable unless it plugs into an observation system.

### A small result builder

```swift
import Foundation

@resultBuilder
enum HeadersBuilder {
    static func buildExpression(_ pair: (String, String)) -> [(String, String)] { [pair] }
    static func buildExpression(_ pairs: [(String, String)]) -> [(String, String)] { pairs }
    static func buildBlock(_ parts: [(String, String)]...) -> [(String, String)] { parts.flatMap { $0 } }
    static func buildOptional(_ part: [(String, String)]?) -> [(String, String)] { part ?? [] }
    static func buildEither(first: [(String, String)]) -> [(String, String)] { first }
    static func buildEither(second: [(String, String)]) -> [(String, String)] { second }
    static func buildArray(_ parts: [[(String, String)]]) -> [(String, String)] { parts.flatMap { $0 } }
}

func makeRequest(_ url: URL, @HeadersBuilder headers: () -> [(String, String)]) -> URLRequest {
    var request = URLRequest(url: url)
    for (field, value) in headers() { request.addValue(value, forHTTPHeaderField: field) }   // appends repeated fields: "en,de"
    return request
}

let token: String? = "abc"
let locales = ["en", "de"]
let request = makeRequest(URL(string: "https://api.example.com")!) {
    ("Accept", "application/json")
    if let token { ("Authorization", "Bearer \(token)") }
    for locale in locales { ("Accept-Language", locale) }
}
```

`if let` goes through `buildOptional`, the `for` loop through `buildArray`, and the whole body through `buildBlock`.

### Writing an expression macro: a compile-time checked URL

```swift
// Package.swift (excerpt)
// import CompilerPluginSupport
// .macro(name: "GuideMacrosPlugin", dependencies: [
//     .product(name: "SwiftSyntaxMacros", package: "swift-syntax"),
//     .product(name: "SwiftCompilerPlugin", package: "swift-syntax"),
// ]),
// .target(name: "GuideMacros", dependencies: ["GuideMacrosPlugin"]),

// GuideMacros/GuideMacros.swift: the declaration clients import
import Foundation

@freestanding(expression)
public macro URL(_ string: StaticString) -> URL =
    #externalMacro(module: "GuideMacrosPlugin", type: "URLMacro")

// GuideMacrosPlugin/URLMacro.swift: runs inside the compiler, on the host
import Foundation
import SwiftCompilerPlugin
import SwiftSyntax
import SwiftSyntaxMacros

struct MacroMessage: Error, CustomStringConvertible {
    let description: String
}

public struct URLMacro: ExpressionMacro {
    public static func expansion(
        of node: some FreestandingMacroExpansionSyntax,
        in context: some MacroExpansionContext
    ) throws -> ExprSyntax {
        guard let argument = node.arguments.first?.expression,
              let literal = argument.as(StringLiteralExprSyntax.self),
              literal.segments.count == 1,
              case .stringSegment(let segment)? = literal.segments.first
        else { throw MacroMessage(description: "#URL needs a plain string literal") }

        guard Foundation.URL(string: segment.content.text) != nil else {
            throw MacroMessage(description: "malformed URL: \(segment.content.text)")
        }
        return "Foundation.URL(string: \(argument))!"
    }
}

@main
struct GuideMacrosPlugin: CompilerPlugin {
    let providingMacros: [any Macro.Type] = [URLMacro.self]
}
```

At the use site, `let api = #URL("https://api.example.com")` expands to `Foundation.URL(string: "https://api.example.com")!`, and `#URL("ht tp://")` fails the build with a readable message. The force unwrap is safe because the string was validated at compile time.

### Testing the macro

```swift
import SwiftSyntaxMacros
import SwiftSyntaxMacrosTestSupport
import XCTest
@testable import GuideMacrosPlugin

final class URLMacroTests: XCTestCase {
    let macros: [String: any Macro.Type] = ["URL": URLMacro.self]

    func testValidURLExpands() {
        assertMacroExpansion(
            #"let u = #URL("https://example.com")"#,
            expandedSource: #"let u = Foundation.URL(string: "https://example.com")!"#,
            macros: macros
        )
    }

    func testInvalidURLDiagnoses() {
        assertMacroExpansion(
            #"let u = #URL("ht tp://")"#,
            expandedSource: #"let u = #URL("ht tp://")"#,
            diagnostics: [DiagnosticSpec(message: "malformed URL: ht tp://", line: 1, column: 9)],
            macros: macros
        )
    }
}
```

Macro tests run on the host against the plugin directly: they compare source text before and after expansion and check diagnostics, without building an app.

## Pitfalls and interview traps

> [!TRAP]
> "`@State` stores the value in the struct." It stores a handle. The value lives in SwiftUI's graph, keyed by the view's identity. If the view's identity changes (different branch, different `id`), the state is new, even though the struct looks the same.

> [!TRAP]
> "`$x` is always a `Binding`." `$x` is whatever the wrapper's `projectedValue` is. For `@State` and `@Binding` it is a `Binding`, for `@Published` a `Publisher`, for `@Bindable` a wrapper that produces bindings to members, and for a wrapper without a projection, it does not exist.

> [!WARNING]
> A property wrapper that is a class, or a struct holding a class, gives the "value" property reference semantics. Copying a struct that contains it shares the storage, which breaks value semantics in a way the call site cannot see.

> [!TRAP]
> "Result builders run code at run time to build a list." The transformation is entirely compile time; at run time you just execute ordinary calls to `buildBlock`, `buildEither` and so on. The cost is in the type checker, not in execution.

> [!WARNING]
> A `return` statement inside a result builder body switches the transformation off for that body. A view `body` with an early `return Text("x")` stops being a `ViewBuilder` and must then return a single concrete type on every path.

> [!TRAP]
> "Macros can do anything code generation can." They cannot read files, access the network, see types declared elsewhere or remove declarations. Generating code from a JSON schema or an OpenAPI file is a job for a build tool plugin, not a macro.

> [!WARNING]
> Adding a macro dependency to a foundational module puts swift-syntax on the critical path of every clean build and every CI run that misses the cache. Measure the clean-build impact before adopting a third-party macro across the project.

## Interview questions

### Q1. What is a property wrapper and what does the compiler generate for it?

A property wrapper is a type annotated with `@propertyWrapper` that has a `wrappedValue` property. Applying it as an attribute to a stored property (`@Clamped(0...100) var volume = 50`) makes the compiler generate:

- a private stored property `_volume` holding an instance of the wrapper, initialised with `Clamped(wrappedValue: 50, 0...100)`;
- a computed property `volume` whose getter and setter forward to `_volume.wrappedValue`;
- if the wrapper declares `projectedValue`, a computed property `$volume` that returns it.

So a wrapper is a reusable piece of property behaviour: clamping, persistence, thread confinement, validation, observation. It does not add any run-time magic: you could write the same three properties by hand. The interesting cases are those where the wrapper is a handle to storage elsewhere, like SwiftUI's `@State`, or reaches back into the owner, like `@Published`.

### Q2. What are `wrappedValue`, `projectedValue`, `_property` and `$property`?

`wrappedValue` is the value the user of the property sees: reading `volume` reads `_volume.wrappedValue`. `_property` is the wrapper instance itself, the backing storage. It is always `private`, so only code inside the type can reach it, for example to initialise it in a custom `init`: `_volume = Clamped(wrappedValue: v, 0...10)`.

`projectedValue` is an optional extra API the wrapper exposes through `$property`. It can be anything: `@State` projects a `Binding`, `@Published` projects a `Publisher`, `@Environment` has none. The projection has the same access level as the property, which is why you can pass `$text` to a child view.

In SwiftUI terms: `text` is the current value, `$text` is a two-way connection to the storage, and `_text` is the `State` handle you touch only in initialisers, for example `_count = State(initialValue: start)`.

### Q3. How do property wrappers compose, and what are their limitations?

Writing `@A @B var x: Int` nests the wrappers: the backing storage is `A<B<Int>>`, initialised as `A(wrappedValue: B(wrappedValue: initial))`, and reading `x` goes through both `wrappedValue`s. The outer wrapper's `wrappedValue` type must be the inner wrapper type. Only the outermost projection is available as `$x`, which limits how useful composition is in practice.

Limitations:

- not allowed as protocol requirements, on computed properties, or with `lazy`, `weak`, `unowned` or `@NSCopying`;
- a wrapped property cannot override a superclass property;
- the wrapper cannot see its enclosing instance except through the underscored `_enclosingInstance` static subscript, which only works in classes (this is why `@Published` is class-only);
- the wrapper's storage is part of the type's layout, so a wrapper holding a class reference silently gives the owner reference semantics.

For behaviour that needs the enclosing type, or several properties at once, a macro is now usually the better tool.

### Q4. How does `@State` keep its value when the view struct is recreated?

The view struct is a description; SwiftUI recreates it on every parent update. `State<Value>` does not hold the value inline. When SwiftUI first creates the view at a given identity in the graph, it allocates storage for each `@State` property and connects the `State` handle to it. Later struct instances at the same identity are connected to the same storage before `body` runs. The initial value in `@State private var count = 0` is used only the first time.

Reads in `body` register a dependency, writes mark the view dirty and schedule an update. `$count` is a `Binding` to that storage, which is how a child view can mutate the parent's state.

Two consequences: state is tied to **identity**, so changing a view's position in the hierarchy, branch or `.id` resets it; and the initial value expression used to run on every re-creation even though it was discarded. Xcode 27 implements `@State` as a macro and creates an `@Observable` object stored in `@State` only once per view lifetime, back-deployed to iOS 17, which removes that wasted initialisation.

### Q5. Why does `@Published` only work in classes?

`@Published` must notify the owning `ObservableObject` before the value changes, by calling `objectWillChange.send()`. A property wrapper is a separate value and cannot normally see its owner. For wrappers declared in classes, the compiler can call an underscored static subscript, `_enclosingInstance:wrapped:storage:`, passing the owning object and key paths. `@Published` implements it to find the owner's `objectWillChange` publisher.

A struct has no stable identity to pass as the enclosing instance (it is copied freely), so the compiler rejects `@Published` there. This is also one reason Observation moved to a macro: `@Observable` rewrites each property's accessors inside the class itself, so it has direct access to the object and its registrar, and it can track reads, which a property wrapper cannot do across all properties.

### Q6. What is a result builder and how does the compiler transform its body?

A result builder is a type marked `@resultBuilder` with static `build` methods. When a closure is passed to a parameter annotated with the builder, or a function or computed property is annotated with it, the compiler rewrites the body: each expression statement becomes a value (through `buildExpression` if present), sequences become `buildBlock(...)` (or pairwise `buildPartialBlock` since Swift 5.7), `if` without `else` becomes `buildOptional`, `if`/`else` and `switch` become nested `buildEither(first:)`/`buildEither(second:)`, `for` loops become `buildArray`, `if #available` becomes `buildLimitedAvailability`, and the final value can pass through `buildFinalResult`.

The transformation is purely compile time. At run time you execute ordinary function calls. That is why builders can produce strongly typed results like SwiftUI's `TupleView<(Text, _ConditionalContent<Image, EmptyView>)>`, and why the cost shows up in type-checking time rather than performance. Statements the builder does not support (`return`, `break`, `guard`) either produce errors or disable the transformation.

### Q7. How does `@ViewBuilder` handle `if`, `switch` and loops, and why does it matter?

`if`/`else` becomes `buildEither`, which produces `_ConditionalContent<TrueContent, FalseContent>`. `if` without `else` produces an `Optional<Content>`. A `switch` with several cases becomes nested `_ConditionalContent` types. `@ViewBuilder` does not implement `buildArray`, so `for` loops are not allowed; you use `ForEach`, which takes an identified collection.

It matters because SwiftUI's identity comes from this static structure. A view inside the `true` branch is a different view from one in the `false` branch, even if both are `Text`. Switching branches destroys one and creates the other, resetting state and running transitions. That is usually what you want for genuinely different content, and wrong for "the same view with a different style", where you should apply a conditional modifier value instead:

```swift
Text(title).foregroundStyle(isError ? .red : .primary)   // same identity
```

`ForEach` uses each element's `id` as explicit identity, which is why stable IDs matter for list animations and state.

### Q8. Why do large SwiftUI bodies type-check slowly, and what do you do about it?

After the result builder transformation, a `body` is a set of nested generic calls: containers with closures inside, modifiers that each have many overloads, literals whose types must be inferred and closures without annotations. Since Swift 5.8 each statement in a builder is solved separately, but a single `VStack { ... }` with its contents and modifiers is one statement. Ambiguity multiplies inside it, and an error in one leaf can make the solver fail on the whole statement, giving "unable to type-check this expression in reasonable time" with no useful location.

What I do:

- extract subviews into their own `View` types, which are separately type-checked units and also help SwiftUI diffing;
- move complex expressions into computed properties or functions with explicit return types;
- move long ternaries, `??` chains and mixed arithmetic into named values with explicit types;
- annotate closure parameters in `ForEach`, `onChange` and gestures;
- add the frontend flags `-Xfrontend -warn-long-function-bodies=200` and `-Xfrontend -warn-long-expression-type-checking=200` (milliseconds) to Other Swift Flags in Debug to find the worst offenders.

Xcode 27's unified `@ContentBuilder` reduces this cost by removing the per-builder overloads of `Group`, `Section` and `ForEach`, but keeping bodies small remains good practice for readability and diffing too.

### Q9. What is a Swift macro, and what is the difference between freestanding and attached macros?

A macro is a compile-time transformation implemented by a compiler plugin. The compiler gives the plugin the syntax of the use site, the plugin returns new syntax built with swift-syntax, and the compiler type-checks and compiles the result as if you had written it.

**Freestanding** macros are spelled with `#` and stand on their own. Expression macros produce an expression (`#expect(a == b)`, `#Predicate { ... }`, `#URL("...")`); declaration macros produce declarations (`#Preview { ... }`).

**Attached** macros are spelled with `@` and attach to a declaration. Their roles say what they may add: `peer` (declarations next to it), `accessor` (getters and setters, turning a stored property computed), `memberAttribute` (attributes on every member), `member` (new members), `extension` (extensions and conformances), and `body` (a function body, Swift 6.0). One macro can have several roles; `@Observable` uses member, memberAttribute and extension.

Macros add code rather than delete it (only a `body` macro can replace something, the function's body) and declare the names they introduce, which keeps them predictable and lets the compiler do name lookup without expanding everything.

### Q10. How are macros executed, and why are they sandboxed?

The macro's implementation is a separate executable target (a `.macro` target in SwiftPM) that depends on swift-syntax and is built for the host machine. During compilation, the compiler launches it as a plugin process and sends it serialised syntax trees; the plugin replies with expansion syntax and diagnostics. Results are inserted into the compilation and type-checked.

The plugin is sandboxed: no network, no writing to the file system, and it only sees the syntax it was given. This keeps builds deterministic and reproducible (the same input always gives the same output, so caching and incremental builds work), and limits the damage a malicious or buggy package can do on a developer machine or CI runner. Xcode also asks you to trust third-party macro packages before running them; in CI you skip that prompt with `-skipMacroValidation`.

The trade-off is that macros cannot do things like reading a schema file or querying types from other modules. For generating code from files, use a build tool plugin, which declares its inputs and outputs.

### Q11. Walk through what `@Observable` expands to and how SwiftUI uses it.

`@Observable` on a class does three things:

1. **memberAttribute role**: adds `@ObservationTracked` to each stored property (except those marked `@ObservationIgnored`).
2. **member role**: adds a private `ObservationRegistrar` and two helpers, `access(keyPath:)` and `withMutation(keyPath:_:)`.
3. **extension role**: adds `extension MyClass: Observable {}`.

`@ObservationTracked` is an accessor and peer macro: it moves storage into a private `_name` property and turns `name` into a computed property. The getter calls `access(keyPath: \.name)` before returning, the setter wraps the write in `withMutation(keyPath: \.name)`. An `init` accessor keeps `var name = ""` initialisation working.

SwiftUI evaluates `body` inside `withObservationTracking`. Every getter called during `body` registers its key path with the registrar. When a setter later changes one of those properties, the registrar fires the change handler, and SwiftUI invalidates exactly the views that read it. Compared with `ObservableObject`, there is no `@Published`, no `objectWillChange` for the whole object, tracking works through computed properties and collections of observable objects, and views that do not read a property never update for it.

### Q12. When would you use a property wrapper, a result builder or a macro?

**Property wrapper**: behaviour attached to one property that only needs that property's value, such as clamping, trimming, `UserDefaults` storage, thread-safe access through a lock, or injecting dependencies. Simple, no extra build dependencies, no swift-syntax.

**Result builder**: a declarative DSL where the user lists items with ordinary control flow and you want a typed result: view hierarchies, regex components, HTML or attributed-string builders, request configuration, test fixtures.

**Macro**: boilerplate that depends on the **shape** of a declaration (its members, cases or parameters) or needs compile-time validation: generating `Equatable` helpers, mocks, case detection properties, observation, validated literals like URLs, test assertions that capture source text (`#expect`). Macros are the most powerful and the most expensive: a swift-syntax dependency, a plugin build and harder debugging.

My rule: pick the least powerful tool that solves the problem. Many things that teams write as macros are a protocol with a default implementation or a property wrapper.

### Q13. How do you test a macro?

You test the plugin on the host, without building an app. swift-syntax ships `SwiftSyntaxMacrosTestSupport`, whose `assertMacroExpansion` takes the original source, the expected expanded source and the expected diagnostics, runs the macro implementation in process and compares the results. Recent swift-syntax versions also provide a framework-agnostic variant usable from Swift Testing, and third-party libraries offer snapshot-style macro testing.

What I test:

- the happy path expansion, compared as source text;
- each diagnostic: wrong attachment (a struct-only macro on an enum), unsupported argument forms, invalid literals, with line and column;
- edge cases in syntax: access modifiers, generic types, attributes, comments and trivia;
- one integration test in a client target that uses the macro and checks behaviour, because textual tests do not prove the expansion type-checks in a real context.

Good diagnostics are part of the macro's API. A macro that fails with a clear message at the right location is far easier to adopt than one that generates code which fails to compile somewhere else.

### Q14. What does this result builder produce?

```swift
@resultBuilder
enum Joined {
    static func buildBlock(_ parts: String...) -> String { parts.joined(separator: " ") }
    static func buildOptional(_ part: String?) -> String { part ?? "-" }
    static func buildEither(first: String) -> String { first.uppercased() }
    static func buildEither(second: String) -> String { second }
}

@Joined func line(_ vip: Bool, _ name: String?) -> String {
    "Hello"
    if let name { name }
    if vip { "vip" } else { "guest" }
}

print(line(true, nil))
print(line(false, "Ana"))
```

Output:

```bash
Hello - VIP
Hello Ana guest
```

The body becomes `buildBlock("Hello", buildOptional(...), vip ? buildEither(first: buildBlock("vip")) : buildEither(second: buildBlock("guest")))`. With `name == nil`, `buildOptional(nil)` returns `"-"`. Each branch's inner block is built first, then wrapped: `buildEither(first:)` uppercases, so the VIP case prints `VIP`, while `buildEither(second:)` passes `guest` unchanged. The `if let` branch content `name` goes through an inner `buildBlock` and then `buildOptional`.

### Q15. Your team wants to add three third-party macro packages. What do you evaluate?

I treat a macro package as a build-time dependency that runs code on every developer machine and CI runner.

- **Build cost**: does it pull in its own swift-syntax version? Measure the clean build and CI time before and after. Check whether our toolchain uses prebuilt swift-syntax for that version; if not, every clean build compiles it. Several packages pinned to different swift-syntax versions can fail to resolve at all.
- **Value**: does it replace real boilerplate, or something a protocol extension, property wrapper or small hand-written code would cover? A macro that saves ten lines per type across 200 types is worth more than one used twice.
- **Debuggability**: are diagnostics clear? Can engineers read the expansion? Generated code that is wrong produces confusing errors.
- **Trust and security**: the plugin runs on our machines; review the source, pin versions, and use `-skipMacroValidation` in CI deliberately, not as a blanket workaround.
- **Exit cost**: if we drop it later, can we expand it in place (Xcode can inline an expansion) and remove the dependency?

> [!SENIOR]
> I usually isolate macro usage behind a small number of modules, so swift-syntax is built once and not on the critical path of every feature module. Then I set a rule: a new macro needs a short write-up with its measured build cost and the boilerplate it removes. That keeps metaprogramming a deliberate choice rather than a habit.

## Problem solving

### Problem 1: A thread-safe property wrapper, and why it is not enough

Write `@Locked` so that reads and writes of a property are protected by a lock. Then explain why `counter += 1` through it is still a race.

#### Solution

```swift
import Synchronization   // iOS 18+

@propertyWrapper
final class Locked<Value: Sendable>: Sendable {
    private let storage: Mutex<Value>

    init(wrappedValue: Value) { storage = Mutex(wrappedValue) }

    var wrappedValue: Value {
        get { storage.withLock { $0 } }
        set { storage.withLock { $0 = newValue } }
    }

    // Atomic read-modify-write, exposed through $property.
    var projectedValue: Locked<Value> { self }

    func mutate<R: Sendable>(_ body: (inout Value) -> R) -> R {
        storage.withLock { body(&$0) }
    }
}

// The generated backing storage `_hits` is a `var`, so the compiler cannot prove
// Sendable; the wrapper itself is a Sendable class, so this is a checked promise.
final class Stats: @unchecked Sendable {
    @Locked var hits = 0

    func record() {
        $hits.mutate { $0 += 1 }      // ✅ one critical section
        // hits += 1                  // ❌ get then set: two critical sections, lost updates
    }
}
```

`hits += 1` expands to a locked `get` followed by a separate locked `set`. Two threads can both read 5 and both write 6. Each access is safe, the compound operation is not. Exposing a `mutate` method through the projection gives one critical section for read-modify-write. In new code an actor or a `Mutex` used directly often expresses this more clearly than a wrapper.

### Problem 2: A result builder for validation rules

Build a `@RulesBuilder` so a form can declare rules with `if` and `for`, producing an array of failure messages.

#### Solution

```swift
struct Rule {
    let message: String
    let isValid: () -> Bool
}

@resultBuilder
enum RulesBuilder {
    static func buildExpression(_ rule: Rule) -> [Rule] { [rule] }
    static func buildBlock(_ groups: [Rule]...) -> [Rule] { groups.flatMap { $0 } }
    static func buildOptional(_ group: [Rule]?) -> [Rule] { group ?? [] }
    static func buildEither(first: [Rule]) -> [Rule] { first }
    static func buildEither(second: [Rule]) -> [Rule] { second }
    static func buildArray(_ groups: [[Rule]]) -> [Rule] { groups.flatMap { $0 } }
}

func failures(@RulesBuilder _ rules: () -> [Rule]) -> [String] {
    rules().filter { !$0.isValid() }.map(\.message)
}

let email = "ana@"
let tags = ["swift", ""]
let isBusiness = true

let messages = failures {
    Rule(message: "Email required") { !email.isEmpty }
    Rule(message: "Email must contain a domain") { email.split(separator: "@").count == 2 }
    if isBusiness {
        Rule(message: "Business email cannot be free mail") { !email.hasSuffix("@gmail.com") }
    }
    for (index, tag) in tags.enumerated() {
        Rule(message: "Tag \(index + 1) is empty") { !tag.isEmpty }
    }
}
print(messages)   // ["Email must contain a domain", "Tag 2 is empty"]
```

`buildExpression` lifts each `Rule` into an array so all builder methods work on one type, `[Rule]`. That keeps the builder small and makes `if`, `if`/`else` and `for` compose naturally.

### Problem 3: A member macro that adds case detection to enums

Write `@CaseDetection` so that `enum State { case idle, loading, failed(Error) }` gains `isIdle`, `isLoading` and `isFailed`.

#### Solution

```swift
// Declaration, in the library clients import
@attached(member, names: arbitrary)
public macro CaseDetection() = #externalMacro(module: "GuideMacrosPlugin", type: "CaseDetectionMacro")

// Implementation, in the plugin target
import SwiftDiagnostics
import SwiftSyntax
import SwiftSyntaxMacros

public struct CaseDetectionMacro: MemberMacro {
    public static func expansion(
        of node: AttributeSyntax,
        providingMembersOf declaration: some DeclGroupSyntax,
        conformingTo protocols: [TypeSyntax],
        in context: some MacroExpansionContext
    ) throws -> [DeclSyntax] {
        guard declaration.is(EnumDeclSyntax.self) else {
            throw MacroMessage(description: "@CaseDetection can only be applied to an enum")
        }
        return declaration.memberBlock.members
            .compactMap { $0.decl.as(EnumCaseDeclSyntax.self) }
            .flatMap { $0.elements }
            .map { element in
                let name = element.name.text
                let property = "is" + name.prefix(1).uppercased() + name.dropFirst()
                return """
                var \(raw: property): Bool {
                    if case .\(raw: name) = self { true } else { false }
                }
                """
            }
    }
}
```

The macro walks the enum's member block, finds every case element and returns one computed property per case. `names: arbitrary` is needed because the names depend on the cases. `if case .failed = self` matches a case with associated values without binding them, so payload cases work too. Register the macro in the plugin's `providingMacros` list and test it with `assertMacroExpansion`, including the diagnostic for non-enum declarations.

## Recap

- Property wrappers generate `_x` storage, an `x` computed property and an optional `$x` projection; composition nests wrappers and exposes only the outer projection.
- `@State` is a handle to storage in SwiftUI's graph keyed by identity; `$state` is a `Binding`; in Xcode 27 `@State` is a macro and `@Observable` objects in it are created once (back-deployed to iOS 17).
- `@Published` is class-only because it notifies the owner through the enclosing-instance subscript.
- Result builders rewrite statements into `buildBlock`, `buildOptional`, `buildEither`, `buildArray` calls at compile time; `@ViewBuilder` encodes branches in types such as `_ConditionalContent`.
- Large SwiftUI bodies type-check slowly because each nested container is one big generic expression; extract subviews and annotate types.
- Macros are sandboxed compiler plugins built with swift-syntax; freestanding (`#`) produce expressions or declarations, attached (`@`) add peers, accessors, members, attributes, extensions or bodies.
- `@Observable` is a member, memberAttribute and extension macro that turns properties into tracked computed properties backed by an `ObservationRegistrar`.
- Test macros with `assertMacroExpansion` on the host, including diagnostics.
- Macros cost build time through swift-syntax; prebuilt swift-syntax helps where the toolchain supports it, and adoption should be a measured decision.
