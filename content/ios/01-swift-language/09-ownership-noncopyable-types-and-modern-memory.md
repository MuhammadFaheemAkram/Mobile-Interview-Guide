---
title: Ownership, Noncopyable Types and Modern Memory
summary: Parameter ownership, consume and copy, ~Copyable and ~Escapable types, Span and InlineArray, the Swift 6.4 containers, and when an app engineer really needs any of it.
level: senior
tags: [swift, ownership, noncopyable, consume, span, inlinearray, exclusivity, performance]
checked: 2026-12-23
---

## Overview

For most of its history Swift hid ownership. Values were copied whenever the language felt like it, ARC inserted retains and releases, and the optimiser removed what it could. That keeps everyday code simple, but it makes some things impossible to express: "this file handle has exactly one owner", "this function takes the array and the caller must not use it again", "this view into a buffer must not outlive the buffer".

Since Swift 5.9 the language has been adding explicit ownership tools, and Swift 6.0 to 6.4 built a modern memory story on them:

| Feature | Version | What it gives you |
| --- | --- | --- |
| `borrowing` and `consuming` parameters, `consume` operator | Swift 5.9 | Control over who owns an argument and when a value's lifetime ends |
| `~Copyable` structs and enums, `deinit` on `~Copyable` structs | Swift 5.9 | Unique resources with deterministic cleanup |
| Noncopyable generics, `Optional` and `Result` of noncopyable | Swift 6.0 | Generic code over unique types |
| `~Escapable`, `Span`, `InlineArray`, `[N of T]` | Swift 6.2 | Safe views into memory and fixed-size inline storage |
| `UniqueBox`, `UniqueArray`, borrowing `for-in`, noncopyable `Equatable`/`Hashable` | Swift 6.4 | Containers and protocols that work with noncopyable elements |

Interviewers at senior level ask about this to see whether you understand what Swift does with your values, not to check that you use `~Copyable` daily. Most app engineers consume these features (through `Span`-based APIs, `Mutex`, `Atomic`) far more than they write them. A strong answer knows the mechanism, a few real use cases, and when not to bother.

## How it works under the hood

### Ownership conventions you already use

Every parameter has an ownership convention, even if you never wrote one:

| Convention | Caller | Callee | Default for |
| --- | --- | --- | --- |
| **Borrowed** (guaranteed, "+0") | Keeps ownership, guarantees the value stays alive during the call | May read, must copy to keep it | Ordinary function and method parameters |
| **Owned** (consumed, "+1") | Gives up ownership | Responsible for destroying or storing it | Initialiser parameters, setter `newValue` |
| **`inout`** | Lends exclusive mutable access | May read and write, must leave a valid value | Explicit `inout` |

The defaults are good guesses: initialisers usually store their arguments, so taking ownership avoids a retain and release pair; ordinary functions usually just read. With copyable types you rarely need to override them. The new keywords make the convention explicit when the guess is wrong or when copies must be impossible.

### `borrowing`, `consuming`, `consume` and `copy`

- `func f(_ x: borrowing T)` declares the borrowed convention explicitly. Inside `f`, `x` **cannot be implicitly copied**: storing it or passing it to a consuming parameter is an error unless you write `copy x`.
- `func f(_ x: consuming T)` declares the owned convention. Inside `f`, `x` behaves like a local `var` that `f` owns: it can be mutated and moved out, and implicit copies are again not allowed.
- `consume x` (SE-0366) ends the lifetime of a local binding or parameter and moves its value out. Using `x` afterwards is a compile-time error. For copyable types it is a performance tool: it guarantees the value is moved, not copied, so an array's buffer stays uniquely referenced and copy-on-write does not trigger.
- `copy x` makes an explicit copy where implicit copies are disallowed.

For `self`, the same idea applies to methods: `borrowing func` (the default for non-mutating methods), `mutating func` (which is `inout self`) and `consuming func` (which takes `self` and ends its lifetime).

### The Law of Exclusivity

Swift 5 enforces that a variable cannot be accessed while another access to it is in progress, if at least one of them is a modification (SE-0176). An `inout` argument, a `mutating` method call or a `modify` accessor is a long-lived write access for the whole call.

- For local variables and value-type properties of locals, the compiler proves exclusivity **statically** and reports overlapping accesses as errors.
- For class properties, globals, static properties and variables captured by escaping closures, it cannot always prove it, so it inserts **dynamic** checks that trap with "Simultaneous accesses to ..., but modification requires exclusive access."

Exclusivity is what makes ownership sound: if a value is borrowed or mutated, nothing else can modify it in the meantime. It is also what lets the optimiser assume an `inout` parameter does not alias anything else.

### `~Copyable`: values with one owner

By default every Swift type is implicitly `Copyable`. Writing `~Copyable` suppresses that:

```swift
struct FileDescriptor: ~Copyable { ... }
```

Now:

- assigning or passing the value **moves** it; the source can no longer be used, enforced at compile time;
- the type may have a `deinit`, which runs exactly once when the last owner's lifetime ends, just like a class, but with no reference counting and no heap allocation;
- a `consuming func` can end the value's life early, and `discard self` inside it ends the lifetime **without** running `deinit` (allowed for types whose stored properties are trivial, such as integers);
- borrowing a noncopyable value (reading it through a `borrowing` parameter or a non-mutating method) is free.

```mermaid
flowchart LR
  A["init: one owner"] --> B["Owned"]
  B -- "borrowing calls, reads" --> B
  B -- "mutating calls, inout" --> B
  B -- "let b = a or consuming parameter" --> C["Moved to a new owner"]
  C --> B
  B -- "end of scope" --> D["deinit runs once"]
  B -- "consuming func" --> E["Consumed"]
  E -- "discard self" --> F["Gone, no deinit"]
  E -- "no discard" --> D
```

Classes cannot be `~Copyable`: copying a class reference is already just a retain, and the object's identity is shared by design. `~Copyable` is about **values** with unique ownership.

### Noncopyable generics (Swift 6.0)

SE-0427 lets generic code accept noncopyable types. Because `Copyable` is an implicit requirement on every generic parameter, you **suppress** it: `func use<T: ~Copyable>(_ value: borrowing T)` means "T may or may not be copyable", not "T must be noncopyable". Inside, you can only borrow, consume or mutate `value`, never copy it.

Types can be conditionally copyable:

```swift
struct Box<Wrapped: ~Copyable>: ~Copyable { var value: Wrapped }
extension Box: Copyable where Wrapped: Copyable {}
```

`Optional`, `Result`, `MemoryLayout` and the unsafe pointer types were generalised to support noncopyable values (SE-0437), so `FileDescriptor?` works. Protocols can also suppress `Copyable` (`protocol Resource: ~Copyable`), so noncopyable types can conform to them.

### `~Escapable`, `Span` and lifetime dependence

A `~Escapable` value (SE-0446, Swift 6.2) cannot escape the scope it was produced in: it cannot be stored in a global, a class property or an escaping closure, and it cannot be returned beyond the lifetime of the value it depends on. Its lifetime is tied to something else.

`Span<Element>` (SE-0447, Swift 6.2) is the main user. It is a non-owning, `~Escapable` (and `Copyable`) view of contiguous memory: a pointer and a count with **bounds checking** and a lifetime tied to the container it came from. It replaces most uses of `UnsafeBufferPointer` in safe code. `MutableSpan` allows in-place mutation with exclusive access, and `RawSpan` views untyped bytes.

| | `UnsafeBufferPointer` | `Span` |
| --- | --- | --- |
| Bounds checked | No (debug only) | Yes |
| Can outlive its storage | Yes, a classic use-after-free | No, enforced by the compiler |
| Obtained through | `withUnsafeBufferPointer { }` closure | A property such as `array.span`, usable in normal code |
| Requires `unsafe` code review | Yes | No |

The `Span` type itself back-deploys, but many APIs that produce one, including `Array.span`, need the iOS 26 runtime. Swift 6.4 adds borrow and mutate accessors that make `Span` and `InlineArray` easier to use in your own types.

### `InlineArray` and `[N of T]`

`InlineArray<let count: Int, Element>` (SE-0453, Swift 6.2) is a fixed-size array whose elements are stored **inline**: on the stack, or directly inside the struct or class that contains it. There is no heap buffer, no reference count and no copy-on-write. The size is a generic **value parameter** (SE-0452), so `InlineArray<4, Float>` and `InlineArray<8, Float>` are different types. Swift 6.2 adds the sugar `[4 of Float]` (SE-0483).

| | `Array<T>` | `InlineArray<N, T>` | Homogeneous tuple `(T, T, T, T)` |
| --- | --- | --- | --- |
| Storage | Heap buffer, CoW | Inline | Inline |
| Size | Dynamic | Fixed at compile time | Fixed |
| Copy cost | Retain the buffer | Copies all `N` elements | Copies all elements |
| Indexing | Yes | Yes, bounds checked | No, only `.0`, `.1` |
| `Collection` conformance | Yes | No; use `indices` and `span` | No |

It is for small, fixed-size, hot data: a 4x4 matrix, an RGBA pixel, a ring buffer of the last 8 samples, a C struct's fixed array. Copying a large `InlineArray` copies all of it, so it is not a general replacement for `Array`. `InlineArray` needs the iOS 26 runtime.

### Swift 6.4: containers and protocols for noncopyable types

Before Swift 6.4, noncopyable types were hard to use in practice because the standard containers and protocols required `Copyable`: you could not put a `FileDescriptor` in an `Array`, iterate a noncopyable container with `for-in`, or make a noncopyable type `Equatable`. Swift 6.4 fills those gaps:

- `UniqueBox`: a heap-allocated box with a single owner, for example to build recursive noncopyable data;
- `UniqueArray`: a growable array with unique ownership that can hold noncopyable elements (its fixed-capacity sibling, `RigidArray`, is in the swift-collections package, not the standard library);
- a borrowing iteration protocol, `Iterable`, so `for-in` can iterate noncopyable containers by borrowing elements;
- `Equatable`, `Comparable` and `Hashable` conformances for noncopyable types.

`UniqueBox`, `UniqueArray` and `Iterable` need the iOS 27 runtime. You do not need to know their full APIs for an interview. Knowing they exist, and why (unique ownership needs its own containers because `Array` shares its buffer through copy-on-write), is the senior-level point.

## Code examples

### A file descriptor with one owner

```swift
import Darwin

enum FileError: Error { case cannotOpen(Int32), closeFailed(Int32) }

struct FileDescriptor: ~Copyable {
    private let raw: Int32

    init(path: String) throws(FileError) {
        let fd = open(path, O_RDONLY)
        guard fd >= 0 else { throw .cannotOpen(errno) }
        raw = fd
    }

    // Borrowing: reading does not transfer ownership.
    borrowing func read(maxBytes: Int) -> [UInt8] {
        var buffer = [UInt8](repeating: 0, count: maxBytes)
        let count = buffer.withUnsafeMutableBytes { Darwin.read(raw, $0.baseAddress, maxBytes) }
        return Array(buffer.prefix(max(count, 0)))
    }

    // Consuming: explicit close that can report failure.
    consuming func close() throws(FileError) {
        let result = Darwin.close(raw)
        discard self                       // skip deinit, we already closed
        if result != 0 { throw .closeFailed(errno) }
    }

    // Implicit close if the owner just lets the value go.
    deinit { Darwin.close(raw) }
}

func readHeader(at path: String) throws(FileError) -> [UInt8] {
    let file = try FileDescriptor(path: path)
    let header = file.read(maxBytes: 16)
    try file.close()
    // file.read(maxBytes: 1)             // ❌ error: 'file' used after consume
    return header
}
```

The compiler guarantees the descriptor is closed exactly once: either by `close()` or by `deinit`, never both, never zero times, never after use.

### Moving ownership to avoid a copy-on-write copy

```swift
func appendingChecksum(_ bytes: consuming [UInt8]) -> [UInt8] {
    let sum = bytes.reduce(UInt8(0), &+)
    bytes.append(sum)                     // unique buffer: appends in place
    return bytes
}

func makePayload() -> [UInt8] {
    var payload = [UInt8](repeating: 7, count: 1_000_000)   // a local: `consume` rejects globals
    payload = appendingChecksum(consume payload)            // moved, not copied
    return payload
}
// Without `consume`, `payload` and the parameter share the buffer during the call,
// so `append` first copies 1 MB.
```

### Generic code that accepts noncopyable values

```swift
struct Pair<First: ~Copyable, Second: ~Copyable>: ~Copyable {
    var first: First
    var second: Second
}
extension Pair: Copyable where First: Copyable, Second: Copyable {}

func describe<T: ~Copyable>(_ value: borrowing T) -> String {
    String(describing: T.self)            // fine: no copy of `value` needed
}

func takeOwnership<T: ~Copyable>(_ value: consuming T) -> T? {
    .some(value)                          // Optional supports noncopyable payloads (Swift 6.0)
}
```

### `Span` and `InlineArray`

```swift
@available(iOS 26, macOS 26, *)
func average(of samples: Span<Float>) -> Float {
    guard !samples.isEmpty else { return 0 }
    var total: Float = 0
    for i in samples.indices { total += samples[i] }   // bounds checked, no unsafe code
    return total / Float(samples.count)
}

@available(iOS 26, macOS 26, *)
struct RecentSamples {
    private var storage: [8 of Float] = .init(repeating: 0)   // InlineArray<8, Float>, no heap
    private var next = 0

    mutating func add(_ value: Float) {
        storage[next] = value
        next = (next + 1) % storage.count
    }

    var mean: Float { average(of: storage.span) }
}

@available(iOS 26, macOS 26, *)
func demo() {
    let readings: [Float] = [1, 2, 3, 4]
    print(average(of: readings.span))      // 2.5
    var recent = RecentSamples()
    recent.add(10)
    print(recent.mean)                     // 1.25
}
```

`average` cannot store `samples` or return it: `Span` is `~Escapable`, so the compiler rejects any attempt to let it outlive the array.

### An exclusivity violation caught at run time

```swift
final class Wallet {
    var balance = 10

    func addBalance(to value: inout Int) {
        value += balance        // reads self.balance while it is being modified
    }
}

let wallet = Wallet()
wallet.addBalance(to: &wallet.balance)   // ❌ traps: simultaneous accesses to balance
```

`balance` is a class property, so the compiler cannot prove the overlap statically and inserts a dynamic check. The `inout` access to `wallet.balance` lasts for the whole call, and the read through `self` inside overlaps it.

## Pitfalls and interview traps

> [!TRAP]
> "`~Copyable` means the type is a reference type." It is the opposite. A noncopyable struct is a value with a single owner, stored inline, with no reference counting. Moving it transfers ownership; there is never a shared instance.

> [!TRAP]
> "`T: ~Copyable` means T must be noncopyable." It suppresses the default `Copyable` requirement, so `T` may be either. Inside the function you must treat it as if it could not be copied.

> [!TRAP]
> "`consume` frees memory." It ends a binding's lifetime and moves the value. Memory is freed when the final owner is destroyed. For a copyable array, `consume` usually means one owner fewer, so the buffer stays unique and a later mutation does not copy.

> [!WARNING]
> `borrowing` and `consuming` parameters disable implicit copies even for copyable types. Adding `borrowing` to an existing function can produce errors wherever the body stored or captured the parameter. That is the point, but do not sprinkle the keywords for style.

> [!TRAP]
> "`InlineArray` is a faster `Array`." It avoids the heap, but copying it copies every element, and it is not a `Collection`. It wins for small, fixed-size, hot data and loses for large buffers that are passed around.

> [!WARNING]
> `InlineArray` and `Array.span` need the iOS 26 runtime, even though the `Span` type itself back-deploys. Apps supporting iOS 17 or 18 need `#available` checks or fallback paths.

> [!TRAP]
> "Exclusivity violations are only a concurrency issue." They happen on one thread too: reading a global or class property inside a function that has the same variable as an `inout` argument is enough to trap.

## Interview questions

### Q1. What are the default ownership conventions for parameters in Swift?

Ordinary function and method parameters are **borrowed**: the caller keeps ownership and guarantees the value is alive for the duration of the call; the callee can read it and must copy (retain) it if it wants to keep it. Initialiser parameters and the `newValue` of setters are **owned** (consumed): the caller hands over ownership, which suits code that stores the argument, because no extra retain and release is needed. `inout` parameters get exclusive mutable access for the duration of the call.

`self` follows the same pattern: non-mutating methods borrow `self`, `mutating` methods take it `inout`, and `consuming` methods take ownership of it.

These defaults are why most Swift code never mentions ownership. The explicit `borrowing` and `consuming` keywords exist for the cases where the default is wrong (a non-initialiser function that stores its argument) or where copies must be forbidden (noncopyable types, or performance-sensitive code where you want the compiler to reject accidental copies).

### Q2. What is the difference between `borrowing`, `consuming` and `inout`?

All three describe who owns an argument during and after a call.

- `borrowing`: the caller keeps ownership; the callee gets read-only access for the call. For noncopyable types, the caller can use the value again afterwards. Inside the callee the parameter cannot be implicitly copied.
- `consuming`: ownership moves to the callee. The callee can mutate the parameter like a local `var`, store it or destroy it. For noncopyable types, the caller cannot use the value afterwards; for copyable types, the caller passes a copy unless it writes `consume x`.
- `inout`: the caller lends **exclusive mutable** access. The callee can read and write, must leave a valid value, and the caller sees the changes after the call. Exclusivity is enforced for the whole call.

A practical mapping: `borrowing` for inspecting a resource (`read` from a file), `consuming` for finishing or handing it off (`close`, `commit`, `send`), `inout` for modifying in place (`sort`, `append`).

### Q3. What does the `consume` operator do? Give a case where it matters for copyable types.

`consume x` ends the lifetime of the local binding or parameter `x` and moves its value to wherever the expression goes. Any later use of `x` is a compile-time error. It works on local `let` and `var` bindings and on parameters, not on stored properties or globals.

For noncopyable types, moves happen anyway; `consume` just makes them explicit. For copyable types it is a performance guarantee. Example: you have a large array in a local `var` and pass it to a function that appends to it and returns it. Without `consume`, the caller's variable and the parameter share the buffer during the call, so the first `append` triggers a copy-on-write copy of the whole array. With `array = f(consume array)`, the caller gives up its reference, the buffer is uniquely referenced inside `f`, and `append` mutates in place.

It also documents intent: "this value is finished here".

### Q4. What is a `~Copyable` type and what changes when you declare one?

A `~Copyable` struct or enum suppresses the implicit `Copyable` conformance, so values of the type cannot be copied. Each value has exactly one owner at any time.

What changes:

- assignment, passing to a `consuming` parameter or returning **moves** the value; the old binding becomes unusable, checked at compile time;
- reading through `borrowing` parameters and non-mutating methods is allowed and free;
- a struct may declare a `deinit`, which runs exactly once when the owner's lifetime ends (an enum cannot, so far);
- `consuming` methods end the value's lifetime and can call `discard self` to skip `deinit`;
- it cannot be used where `Copyable` is required: `Array`, `Dictionary` and `Set` still require it, and before Swift 6.4 so did `for-in` and protocols such as `Equatable`.

The model is "a struct with a destructor and move-only semantics": deterministic cleanup like a class, but stored inline, without reference counting, and without the possibility of two owners.

### Q5. Why would an app engineer use a noncopyable type? Give realistic examples.

Use one when duplicating a value would be a bug, and you want the compiler, not code review, to prevent it.

- **System resources**: file descriptors, sockets, memory-mapped regions, audio buffers handed to a C API. `deinit` closes them, and nobody can close twice or use after close.
- **One-shot tokens**: a database transaction that must be committed or rolled back exactly once; a purchase or payment confirmation token that may be redeemed once; a "permit" from a rate limiter that must be returned.
- **Typestate**: `consuming func connect() -> ConnectedClient` turns a `DisconnectedClient` into a different type, so calling `send` before connecting is a compile error.
- **Performance**: large fixed-size values where implicit copies would be expensive, though `consume` and careful design often achieve that with copyable types.

In practice, most app code never needs this. It is most valuable in infrastructure modules (persistence, networking, media) where resource bugs are expensive and the API is used by many teams.

### Q6. How do `deinit` and `discard self` work on a noncopyable struct?

A noncopyable struct may declare `deinit`; on an enum the compiler does not support it yet. Because the value has exactly one owner, the compiler knows exactly where its lifetime ends (end of scope, reassignment, or being consumed without being moved elsewhere) and inserts the `deinit` call there. There is no reference count and no heap allocation; it is fully deterministic.

Sometimes a consuming method already performs the cleanup, for example an explicit `close()` that can report an error. Running `deinit` afterwards would close twice. `discard self` inside a `consuming` method ends the value's lifetime without running `deinit`. It is only allowed inside the type's own consuming methods, in the same file, and currently only for types whose stored properties need no cleanup of their own (such as integers). If one path discards `self`, the compiler makes every other path say what happens too: it must also discard, or consume `self` explicitly (`_ = consume self`), which runs `deinit`. A path cannot forget by accident.

### Q7. What does `T: ~Copyable` mean in a generic signature, and what is conditional copyability?

All generic parameters implicitly require `Copyable`. `T: ~Copyable` **suppresses** that requirement: the function accepts both copyable and noncopyable types. Inside the body, the compiler treats `T` as if it might not be copyable, so you can borrow, consume or mutate values of `T`, but not copy them.

Generic types can be **conditionally copyable**:

```swift
struct Box<Wrapped: ~Copyable>: ~Copyable { var value: Wrapped }
extension Box: Copyable where Wrapped: Copyable {}
```

`Box<Int>` is copyable, `Box<FileDescriptor>` is not. The standard library uses the same pattern for `Optional` and `Result` (Swift 6.0, SE-0437), which is why `FileDescriptor?` works.

The interview point: suppression is not a constraint. `~Copyable` removes a default guarantee; it never adds a requirement that a type be noncopyable.

### Q8. Why can't you put a noncopyable value in an `Array`, and what changed in Swift 6.4?

`Array` is a copy-on-write type: copying an array shares its buffer, and the elements are copied when one of the copies is mutated. That requires `Element: Copyable`. A noncopyable element cannot be duplicated, so `Array<FileDescriptor>` cannot exist. The same applied to `Dictionary`, `Set`, `for-in` (which copies elements out of a sequence) and protocols like `Equatable` and `Hashable`.

Before 6.4 you worked around it with `Optional` slots in fixed structures, unsafe pointers, or wrapping the value in a class (giving up uniqueness). Swift 6.4 adds containers designed for unique ownership: `UniqueArray` (growable, uniquely owned) and `UniqueBox` (a uniquely owned heap box), both needing the iOS 27 runtime, plus a borrowing iteration protocol (`Iterable`) so `for-in` can borrow elements, and noncopyable conformances to `Equatable`, `Comparable` and `Hashable`. Together they make noncopyable types practical outside of very small examples. The swift-collections package adds `RigidArray`, a fixed-capacity version that never reallocates.

### Q9. What is `~Escapable`, and why does `Span` need it?

A `~Escapable` type's values cannot escape the scope they were created in. They cannot be stored in a global, a class property or an escaping closure, and cannot be returned past the lifetime of whatever they depend on. The compiler tracks a **lifetime dependency** between the value and its source.

`Span` is a pointer and a count into memory owned by something else, such as an array. If a `Span` could outlive the array, it would be a dangling pointer: the classic `UnsafeBufferPointer` bug of saving the pointer from `withUnsafeBufferPointer` and using it later. Making `Span` `~Escapable` lets the compiler prove that every use happens while the owner is alive, and exclusivity rules prevent the owner from being mutated while a span is reading it. That is how Swift gets pointer-like performance without unsafe code: bounds checks for memory safety in space, and lifetime checks for safety in time.

### Q10. When would you use `Span` instead of `UnsafeBufferPointer` or `Data`?

`Span` is for **borrowing contiguous memory** in performance-sensitive code without `unsafe`: parsers, checksums, image and audio processing, binary protocols. Compared with `UnsafeBufferPointer`:

- it is bounds checked;
- it cannot outlive its storage, so use-after-free is impossible;
- it is available as a property such as `array.span` instead of a closure-based `withUnsafe...` API, so code reads linearly.

Compared with passing `Data` or `[UInt8]`, a `Span` parameter accepts any contiguous storage (array, `InlineArray`, a buffer from a C API) without copying and without generics, and it makes clear that the function only reads.

Caveats: `Span` is `~Escapable`, so it cannot be stored for later; many APIs that produce spans, including `Array.span`, need the iOS 26 runtime; and teams supporting older OS versions still need the unsafe or `Data` paths there.

### Q11. Compare `InlineArray`, `Array` and a homogeneous tuple.

`Array` stores elements in a heap buffer with copy-on-write. Its size is dynamic, copying is cheap (a retain), and it conforms to all collection protocols. The costs are a heap allocation, reference counting, and uniqueness checks on mutation.

`InlineArray<N, T>`, written `[N of T]` since Swift 6.2, stores exactly `N` elements inline, on the stack or inside the containing type. No allocation, no reference counting, no CoW. It is indexable with bounds checks and offers `span`, but it is not a `Collection`, and copying it copies every element.

A tuple `(T, T, T, T)` is also inline and fixed, but has no subscript, so you cannot loop over it without unsafe tricks. It is also how Swift imports C fixed-size arrays.

Use `InlineArray` for small fixed-size data on hot paths: matrices, pixels, short history buffers, C interop. Keep `Array` for anything dynamic or large, and remember `InlineArray` needs the iOS 26 runtime.

### Q12. What does this code do?

```swift
struct Token: ~Copyable {
    let id: Int
    deinit { print("deinit \(id)") }
    consuming func redeem() { print("redeem \(id)"); discard self }
}

func run() {
    let a = Token(id: 1)
    let b = Token(id: 2)
    let c = b
    a.redeem()
    print("end")
}
run()
```

Output:

```bash
redeem 1
end
deinit 2
```

`a.redeem()` consumes `a`, prints and calls `discard self`, so `deinit` does not run for token 1. `let c = b` moves token 2 from `b` to `c`; `b` is no longer usable and its lifetime does not end there. `c` is never consumed, so token 2 is destroyed when its owner's scope ends, after `end` is printed, and `deinit 2` runs. Token 1 never prints a `deinit` line: one value, one cleanup.

### Q13. What is the Law of Exclusivity, and when is it checked at run time?

It says that a variable may not be accessed while a **modifying** access to it is in progress. Reads can overlap with reads; a write cannot overlap with anything. `inout` arguments, `mutating` method calls and `modify` accessors are modifying accesses that last for the whole call.

The compiler checks statically whenever it can: local variables, `let` constants, and stored properties of local value types. It inserts dynamic checks where static proof is impossible: class instance properties, globals and static properties, and variables captured by escaping closures. A dynamic violation traps with "Simultaneous accesses to ..., but modification requires exclusive access."

Classic examples: `swap(&array[0], &array[1])` is an error (use `array.swapAt(0, 1)`), and a method that receives an `inout` reference to a property and also reads that property through `self`. The rule is what makes `inout` non-aliasing, which the optimiser relies on, and it is the foundation for borrowing and consuming to be sound.

### Q14. You lead an app team. When would you actually adopt these ownership features?

I separate consuming from producing.

**Consuming** them is cheap and often free: use `Mutex` and `Atomic` from the `Synchronization` module (iOS 18+), adopt `Span`-based APIs when the deployment target allows, and accept that the standard library uses ownership internally to avoid copies.

**Producing** them, writing our own `~Copyable` types or `borrowing`/`consuming` APIs, I limit to infrastructure where a resource bug is expensive and the API is used widely: a database transaction type, a file or socket wrapper, a media buffer pool, a one-time purchase token. There, compile-time guarantees replace runtime assertions and code review.

For performance, I reach for `consume`, `Span` and `InlineArray` only after profiling shows copies, allocations or retain/release traffic in a hot path such as parsing, image processing or a large diff. In feature code, the cognitive cost for the team outweighs the benefit.

> [!SENIOR]
> The judgement interviewers look for is proportion. Ownership features are a precise tool: they turn classes of bugs into compile errors and remove copies you can measure. Using them in view models or networking DTOs adds friction for every engineer who touches the code without changing any outcome. I want each use to point to a bug class or a profile.

## Problem solving

### Problem 1: A transaction that must be committed or rolled back exactly once

Design a `Transaction` type for a persistence layer so that forgetting to finish it, finishing it twice, or using it after finishing are all impossible or handled safely.

#### Solution

```swift
final class Database {
    func begin() { print("BEGIN") }
    func execute(_ sql: String) { print(sql) }
    func commit() { print("COMMIT") }
    func rollback() { print("ROLLBACK") }
}

struct Transaction: ~Copyable {
    private let database: Database

    init(database: Database) {
        self.database = database
        database.begin()
    }

    borrowing func execute(_ sql: String) {
        database.execute(sql)
    }

    consuming func commit() {
        database.commit()
        discard self                 // ❌ rejected today: Database is not a trivial field
    }

    consuming func rollback() {
        database.rollback()
        discard self                 // ❌ same restriction
    }

    deinit {
        // Owner let the transaction go without finishing it: fail safe.
        database.rollback()
    }
}

func transfer(in database: Database, shouldFail: Bool) {
    let transaction = Transaction(database: database)
    transaction.execute("UPDATE accounts SET balance = balance - 10 WHERE id = 1")
    if shouldFail { return }         // deinit runs: ROLLBACK
    transaction.execute("UPDATE accounts SET balance = balance + 10 WHERE id = 2")
    transaction.commit()
    // transaction.execute("...")    // ❌ compile error: used after consume
}
```

This first version expresses the intent, but `discard self` is only allowed when the type's stored properties are trivial. `Database` is a class reference, which is not trivial, so the compiler rejects it. The common fix is to make `deinit` the single cleanup path and record the decision in a stored flag:

```swift
struct SafeTransaction: ~Copyable {
    private let database: Database
    private var committed = false

    init(database: Database) { self.database = database; database.begin() }

    borrowing func execute(_ sql: String) { database.execute(sql) }

    consuming func commit() {
        database.commit()
        committed = true             // deinit runs right after and sees the flag
    }

    deinit {
        if !committed { database.rollback() }
    }
}
```

Both versions get the key guarantees from `~Copyable`: there is exactly one owner, a finished transaction cannot be used again, and an abandoned one is rolled back deterministically at the end of scope. Pointing out the `discard self` restriction and the flag pattern is the kind of detail that shows real use.

### Problem 2: Replace an unsafe parser with `Span`

The following parses length-prefixed records (2-byte big-endian length, then payload) with an unsafe buffer pointer. Rewrite it with `Span` so it is bounds checked and cannot escape the buffer.

```swift
func recordRanges(_ data: [UInt8]) -> [Range<Int>] {
    data.withUnsafeBufferPointer { buffer in
        var result: [Range<Int>] = []
        var offset = 0
        while offset + 2 <= buffer.count {
            let length = Int(buffer[offset]) << 8 | Int(buffer[offset + 1])
            result.append(offset + 2 ..< offset + 2 + length)   // ❌ may run past the end
            offset += 2 + length
        }
        return result
    }
}
```

#### Solution

```swift
@available(iOS 26, macOS 26, *)
func recordRanges(in bytes: Span<UInt8>) -> [Range<Int>] {
    var result: [Range<Int>] = []
    var offset = 0
    while offset + 2 <= bytes.count {
        let length = Int(bytes[offset]) << 8 | Int(bytes[offset + 1])
        let start = offset + 2
        let end = start + length
        guard end <= bytes.count else { break }   // truncated record: stop, do not overrun
        result.append(start..<end)
        offset = end
    }
    return result
}

@available(iOS 26, macOS 26, *)
func parse(_ data: [UInt8]) -> [[UInt8]] {
    let bytes = data.span
    return recordRanges(in: bytes).map { range in
        range.map { bytes[$0] }                 // every access is bounds checked
    }
}

if #available(iOS 26, macOS 26, *) {
    print(parse([0, 2, 65, 66, 0, 1, 67, 0, 5, 1]))   // [[65, 66], [67]]
}
```

The original never validated `end`, so a corrupt length produced ranges past the buffer, and reading them through the unsafe pointer is undefined behaviour. With `Span`, an out-of-range read traps deterministically instead of reading random memory, and the explicit `guard` handles truncated input gracefully. The function takes `Span<UInt8>`, so it works for arrays, `InlineArray` and buffers from C without copying, and the compiler guarantees the span is not kept after `parse` returns.

## Recap

- Parameters are borrowed by default; initialiser and setter arguments are owned; `inout` is exclusive mutable access.
- `borrowing` and `consuming` make the convention explicit and forbid implicit copies; `copy x` makes one deliberately.
- `consume x` ends a binding's lifetime and moves its value; with copyable arrays it keeps buffers unique so CoW does not copy.
- `~Copyable` structs and enums have one owner and move on assignment, and a struct may have a deterministic `deinit`; `discard self` skips it for trivially destructible types.
- `T: ~Copyable` suppresses the default requirement; `Optional` and `Result` support noncopyable payloads since Swift 6.0, and types can be conditionally `Copyable`.
- `~Escapable` ties a value's lifetime to its source; `Span` uses it to give bounds-checked, non-dangling views of memory (many producing APIs need iOS 26).
- `InlineArray<N, T>` / `[N of T]` stores fixed-size data inline without heap or CoW; it needs iOS 26 and is not a `Collection`.
- Swift 6.4 adds `UniqueBox`, `UniqueArray`, borrowing `for-in` and noncopyable `Equatable`/`Hashable`, making unique types practical.
- The Law of Exclusivity is checked statically for locals and dynamically for class properties, globals and escaping captures.
- App teams should consume these features freely and produce them only for infrastructure resources or profiled hot paths.
