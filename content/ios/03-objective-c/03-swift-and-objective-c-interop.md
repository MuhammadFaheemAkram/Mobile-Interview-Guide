---
title: Swift & Objective-C Interop
summary: How Swift and Objective-C see each other, what can and cannot cross the boundary, how errors and async calls bridge, the newer @implementation and @c tools, and how to migrate a large codebase.
level: advanced
tags: [swift, objective-c, interop, bridging-header, objc, nullability, migration, modules]
checked: 2026-12-23
---

## Overview

Most mature iOS codebases are mixed: an Objective-C core from the 2010s, Swift for everything newer, and a boundary in between that everyone touches and few people fully understand. Senior interviews probe that boundary because it is where real costs hide: build times from a huge bridging header, crashes from wrong nullability, performance from repeated bridging, and migration plans that stall halfway.

What you should be able to explain:

- how each language sees the other (bridging header, generated `-Swift.h` header, modules),
- what `@objc`, `@objcMembers` and `dynamic` do, and which Swift features cannot cross,
- how the Clang importer reshapes Objective-C APIs: names, nullability, errors, completion handlers to `async`,
- the costs of bridged types such as `String` and `Array`,
- the newer tools: `@objc @implementation` (Swift 6.1) and `@c` (Swift 6.3),
- a realistic strategy for migrating a large Objective-C codebase.

## How it works under the hood

### Two directions, two mechanisms

```mermaid
flowchart LR
  subgraph ObjC["Objective-C side"]
    H["Headers .h"]
    M["Implementation .m"]
  end
  subgraph Swift["Swift side"]
    S["Swift files"]
  end
  H -->|"Clang importer via bridging header or module"| S
  S -->|"compiler writes Module-Swift.h"| G["Generated header"]
  G -->|"#import in .m files"| M
```

**Objective-C to Swift.** Swift does not parse `.m` files. It reads **headers** through an embedded Clang, the Clang importer, and synthesises Swift declarations from them. In an app or test target, the headers come from the **bridging header** (`App-Bridging-Header.h`), which simply `#import`s the Objective-C headers Swift should see. In a framework, bridging headers are not supported by default; Swift sees the framework's own public Objective-C headers through its umbrella header and **module map**, and other modules through `import`.

**Swift to Objective-C.** The Swift compiler writes a **generated header**, `ModuleName-Swift.h`, containing Objective-C declarations for every Swift declaration exposed to Objective-C. In an app target that includes `@objc` internal declarations; in a framework only `public` and `open` ones. Objective-C `.m` files `#import "ModuleName-Swift.h"` (or `@import ModuleName;` for a framework). Headers should not import it, because the generated header itself imports the Objective-C headers Swift depends on, which creates cycles; use `@class` and `@protocol` forward declarations in `.h` files instead.

### What the importer does to Objective-C APIs

| Objective-C | Swift |
| --- | --- |
| `- (instancetype)initWithName:(NSString *)name` | `init(name: String)` |
| `+ (instancetype)userWithName:(NSString *)name` | `convenience init(name: String)` (factory method import) |
| `- (void)insertObject:(id)object atIndex:(NSUInteger)index` | `func insert(_ object: Any, at index: Int)` (needless words omitted) |
| `nonnull`, `nullable`, unannotated pointer | `T`, `T?`, `T!` |
| `- (BOOL)save:(NSError **)error` | `func save() throws` |
| `- (nullable Data *)loadWithError:(NSError **)error` | `func load() throws -> Data` |
| `- (void)fetchWithCompletion:(void (^)(User * _Nullable, NSError * _Nullable))completion` | `func fetch(completion: @escaping (User?, Error?) -> Void)` **and** `func fetch() async throws -> User` |
| `NS_ENUM`, `NS_OPTIONS`, `NS_TYPED_ENUM` | `enum`, `OptionSet` struct, struct of static constants |
| `NSArray<NSString *> *`, `NSDictionary<K, V> *` | `[String]`, `[K: V]` |
| `id`, `id<Protocol>` | `Any`, `any Protocol` |

`NSUInteger` becomes `Int` in Apple's system frameworks but `UInt` in your own headers, `BOOL` becomes `Bool`, and C structs and functions import as Swift structs and global functions.

### What crosses from Swift to Objective-C

`@objc` asks the compiler to give a declaration an Objective-C entry point: a selector, a method list entry and a thunk that converts arguments. The declaration must be representable in Objective-C.

| Crosses | Does not cross |
| --- | --- |
| Classes inheriting from `NSObject` (directly or indirectly) | Swift structs (unless bridged, like `String`, `Array`, `Date`) |
| `@objc` protocols (class-only) | Enums with associated values, or with non-integer raw values |
| `@objc enum` with an integer raw type | Generic classes and generic functions |
| Methods, properties, initialisers, subscripts with representable types | Tuples, variadic generics, opaque `some` types |
| `throws` (as `NSError **`), `async` (as completion handler) | Optionals of non-object types, like `Int?` or `Bool?` |
| Closures with representable parameters (as blocks) | Protocols with associated types or `Self` requirements, protocol extensions' default implementations |
| Bridged value types: `String`, `Array`, `Dictionary`, `Set`, `Data`, `Date`, `URL`, numbers | Top-level functions and global variables (use `@c` for C, or a class method) |

`@objcMembers` on a class infers `@objc` for all of its members that can be represented. Since Swift 4 (SE-0160), members of `NSObject` subclasses are **not** `@objc` by default, which reduced binary size; you opt in where needed.

`dynamic` is separate: combined with `@objc`, it tells Swift callers to dispatch through `objc_msgSend` instead of the vtable, so runtime changes (KVO, swizzling) affect Swift callers too. `@objc` alone exposes the member, but Swift code still calls it through the vtable, or directly if it is `final` (an `@objc` member declared in a class extension is the exception: it uses message dispatch).

Objective-C **cannot subclass** a Swift class. The generated header marks Swift classes with `objc_subclassing_restricted`. Swift subclassing Objective-C classes works normally.

### Shaping the import with annotations

| Annotation | Effect |
| --- | --- |
| `NS_ASSUME_NONNULL_BEGIN/END`, `nullable` | Correct optionality in Swift |
| `NS_SWIFT_NAME(name)` | Rename a type, method, enum case, global function or constant for Swift, including turning a C function into a method (`NS_SWIFT_NAME(Point.distance(self:to:))`) |
| `NS_REFINED_FOR_SWIFT` | Import with a `__` prefix and hide from autocomplete, so a Swift extension can wrap it with a better API under the clean name |
| `NS_SWIFT_UNAVAILABLE("message")` | Hide from Swift entirely |
| `NS_SWIFT_ASYNC_NAME`, `NS_SWIFT_DISABLE_ASYNC` | Rename or suppress the generated `async` variant of a completion-handler method |
| `NS_SWIFT_UI_ACTOR` | Import the class or method as `@MainActor` |
| `NS_SWIFT_SENDABLE`, `NS_SWIFT_NONSENDABLE` | Declare `Sendable` conformance, or its absence, for Swift's concurrency checking |
| `NS_DESIGNATED_INITIALIZER`, `NS_UNAVAILABLE` | Correct initialiser inheritance rules in Swift |

### Bridged types and what they cost

`String`, `Array`, `Dictionary`, `Set`, `Data`, `Date`, `URL` and the numeric types bridge to their Foundation counterparts with `as`. Bridging is designed to be cheap at the boundary, but it is not always free:

- **Strings.** Native Swift strings store UTF-8 (since Swift 5); `NSString` APIs think in UTF-16. A Swift string passed to Objective-C is wrapped without copying, and an `NSString` arriving in Swift is wrapped lazily. The cost shows up later: UTF-16 offsets and `NSRange` conversions on native strings, and Swift operations on foreign `NSString` storage that is not UTF-8, which can be slower than on native strings. Converting repeatedly inside a tight loop is the real problem.
- **Arrays of class instances** bridge in constant time, because a Swift array of objects can be presented as an `NSArray` without copying. **Arrays of value types** (`[Int]`, `[CGPoint]`) need every element boxed as `NSNumber` or `NSValue`, which costs linear time and allocations, at the boundary or on first access. Going the other way, `nsArray as! [String]` has to check element types.
- **Dictionaries** follow the same rules for keys and values.
- **Numbers.** `Int` and `Double` become `NSNumber` only when they cross as `id` or inside a collection.

Rule of thumb: bridge once at the edge of a subsystem, not in the middle of a hot loop.

### Errors

An Objective-C method whose last parameter is `NSError **` and that returns `BOOL` or a nullable object is imported as `throws`: a `NO` or `nil` return means "throw the error". In the other direction, an `@objc` Swift `throws` method is exported with an `error:` parameter.

Any Swift `Error` can become an `NSError`. By default its domain is derived from the type's qualified name and its code from the case. Conform to `CustomNSError` to control `errorDomain`, `errorCode` and `errorUserInfo`, and to `LocalizedError` so `localizedDescription` works for Objective-C callers. An `@objc enum` that conforms to `Error` (integer raw type) is exported with a real domain constant and code enum in the generated header. Coming back, an `NSError` caught in Swift can be matched by domain and code, and imported error domains declared with `NS_ERROR_ENUM` become Swift error types you can `catch` by case.

### Completion handlers and `async`

Since Swift 5.5, an Objective-C method whose last parameter is a completion block (with conventional names such as `completion`, `completionHandler` or `reply`) and that returns `void` is imported twice: the original completion-handler form and an `async` form. If the block has an `NSError *` parameter, the `async` version `throws`. The other direction works too: an `@objc` Swift `async` method is exported to Objective-C as a method taking a completion handler.

The bridge uses a continuation internally, so the Objective-C contract matters: if the implementation never calls the block, the Swift `await` never resumes; if it calls it twice, the program traps or misbehaves.

### `@objc @implementation` and `@c`

**`@objc @implementation`** (SE-0436, Swift 6.1) lets you write the **implementation** of a class whose interface is declared in an Objective-C header, in Swift:

```swift
@objc @implementation extension LegacyFormatter { ... }
```

The header stays the source of truth for Objective-C callers, so nothing changes for them: no generated-header entry, no `@objc` class name juggling, and Objective-C subclasses of the class keep working because it is still declared as an Objective-C class. The compiler checks that the Swift members match the header's declarations. You can move a class's implementation category by category with `@objc(CategoryName) @implementation extension`. It is the most direct tool for migrating implementation while keeping the interface stable.

**`@c`** (SE-0495, Swift 6.3) exposes Swift functions and enums to C: `@c func checksum(...)` adds a C declaration to the generated header, `@c(MyLib_checksum)` picks the C name, and `@c @implementation` implements a function that is already declared in a C header. It formalises what the old underscored `@_cdecl` did and is useful for C libraries, plugins and cross-platform cores.

### Modules and mixed targets

A **module map** describes a set of C or Objective-C headers as a Clang module: a name, an umbrella header, and what it exports. Frameworks generate one when `DEFINES_MODULE` is on, which is what lets Swift `import` them and Objective-C use `@import`. Modules make header parsing cacheable and avoid the textual-include problems of large bridging headers.

Up to Swift 6.4, Swift Package Manager targets are single-language: a target is either Swift or C-family (SE-0541 lifts this in Swift 6.5, for packages that adopt the new tools version). Objective-C code goes in its own target with public headers in `include/`, SwiftPM generates the module map, and a Swift target depends on it. If Objective-C needs to call Swift in a package, you depend on the Swift target's generated header or invert the dependency through a protocol, which is one reason packages push you to clean layering.

## Code examples

### An Objective-C header written for Swift

```objectivec
// PaymentClient.h
#import <Foundation/Foundation.h>

NS_ASSUME_NONNULL_BEGIN

typedef NS_ENUM(NSInteger, PaymentStatus) {
    PaymentStatusPending,
    PaymentStatusSucceeded,
    PaymentStatusFailed,
} NS_SWIFT_NAME(Payment.Status);

extern NSErrorDomain const PaymentErrorDomain;
typedef NS_ERROR_ENUM(PaymentErrorDomain, PaymentError) {   // imported as struct PaymentError: Error
    PaymentErrorDeclined = 1,
    PaymentErrorNetwork  = 2,
};

NS_SWIFT_SENDABLE
@interface Payment : NSObject
@property (nonatomic, copy, readonly) NSString *identifier;
@property (nonatomic, readonly) PaymentStatus status;
@property (nonatomic, copy, readonly, nullable) NSString *receiptURL;
- (instancetype)init NS_UNAVAILABLE;
@end

@interface PaymentClient : NSObject
- (instancetype)initWithBaseURL:(NSURL *)baseURL NS_DESIGNATED_INITIALIZER;
- (instancetype)init NS_UNAVAILABLE;

/// Imported as `charge(amount:currency:completion:)` and `charge(amount:currency:) async throws -> Payment`.
- (void)chargeAmount:(NSDecimalNumber *)amount
            currency:(NSString *)currency
          completion:(void (^)(Payment * _Nullable payment, NSError * _Nullable error))completion
    NS_SWIFT_NAME(charge(amount:currency:completion:));

/// Imported as `func cachedPayments() throws -> [Payment]`.
- (nullable NSArray<Payment *> *)cachedPaymentsAndReturnError:(NSError **)error;

/// Raw API refined in Swift below; imported as `__statistics()`.
- (NSDictionary<NSString *, NSNumber *> *)statistics NS_REFINED_FOR_SWIFT;
@end

NS_ASSUME_NONNULL_END
```

### Using it from Swift

```swift
// Thanks to NS_REFINED_FOR_SWIFT, we can offer a typed API under the clean name.
struct PaymentStatistics: Sendable {
    let total: Int
    let failed: Int
}

extension PaymentClient {
    var statistics: PaymentStatistics {
        let raw = __statistics()
        return PaymentStatistics(total: raw["total"]?.intValue ?? 0,
                                 failed: raw["failed"]?.intValue ?? 0)
    }
}

@MainActor
func pay(_ client: PaymentClient) async {
    do {
        let amount = NSDecimalNumber(string: "9.99")
        let payment = try await client.charge(amount: amount, currency: "EUR")   // generated async form
        switch payment.status {
        case .succeeded: print("Paid", payment.identifier)
        case .pending, .failed: print("Not yet")
        @unknown default: break                                     // NS_ENUM is non-frozen
        }
    } catch PaymentError.declined {                                 // NS_ERROR_ENUM gives typed catches
        print("Card declined")
    } catch {
        print("Other error:", error.localizedDescription)
    }
}
```

### Exposing Swift to Objective-C

```swift
import Foundation

// A Swift-native model that cannot cross: struct, associated values, Int?.
struct Coupon: Sendable {
    enum Kind: Sendable { case percent(Int), fixed(Decimal) }
    let code: String
    let kind: Kind
    let maxUses: Int?
}

// A thin @objc facade for Objective-C callers.
@objcMembers
final class CouponBridge: NSObject {
    private let coupon: Coupon

    init(coupon: Coupon) { self.coupon = coupon }

    var code: String { coupon.code }                       // String bridges to NSString
    var maxUses: NSNumber? { coupon.maxUses.map(NSNumber.init(value:)) }   // Int? cannot cross; NSNumber? can

    var percentOff: Int {                                   // flatten the enum for Objective-C
        if case .percent(let value) = coupon.kind { return value }
        return 0
    }

    func apply(to amount: NSDecimalNumber) throws -> NSDecimalNumber {   // exported with error:
        guard amount.compare(NSDecimalNumber.zero) == .orderedDescending else {
            throw CouponError.invalidAmount
        }
        switch coupon.kind {
        case .percent(let p):
            return amount.multiplying(by: NSDecimalNumber(value: 100 - p))
                         .dividing(by: NSDecimalNumber(value: 100))
        case .fixed(let value):
            return amount.subtracting(NSDecimalNumber(decimal: value))
        }
    }

    func validate() async throws -> Bool { true }          // exported as validateWithCompletionHandler:
}

@objc enum CouponError: Int, Error {                        // real domain and codes in -Swift.h
    case invalidAmount = 1
    case expired = 2
}
```

```objectivec
// CheckoutViewController.m
#import "CheckoutViewController.h"
#import "MyApp-Swift.h"          // only in .m files

- (void)applyCoupon:(CouponBridge *)coupon {
    NSError *error = nil;
    NSDecimalNumber *total = [coupon applyTo:self.subtotal error:&error];
    if (!total) {
        if ([error.domain isEqualToString:CouponErrorDomain] && error.code == CouponErrorInvalidAmount) {
            [self showInvalidAmount];
        }
        return;
    }
    [coupon validateWithCompletionHandler:^(BOOL valid, NSError * _Nullable validationError) {
        dispatch_async(dispatch_get_main_queue(), ^{ [self updateTotal:total valid:valid]; });
    }];
}
```

### A custom `NSError` mapping for a Swift error

```swift
enum SyncError: Error, CustomNSError, LocalizedError {
    case conflict(recordID: String)
    case quotaExceeded

    static var errorDomain: String { "com.example.sync" }

    var errorCode: Int {
        switch self {
        case .conflict: 409
        case .quotaExceeded: 507
        }
    }

    var errorUserInfo: [String: Any] {
        if case .conflict(let id) = self { return ["recordID": id] }
        return [:]
    }

    var errorDescription: String? {
        switch self {
        case .conflict: "This record was changed on another device."
        case .quotaExceeded: "Your storage is full."
        }
    }
}
```

An Objective-C caller now sees `com.example.sync` and code `409` with a `recordID` in `userInfo`, and `localizedDescription` returns the message.

### Migrating an implementation with `@objc @implementation`

```objectivec
// LegacyFormatter.h stays exactly as it was: Objective-C callers and subclasses are unaffected.
NS_ASSUME_NONNULL_BEGIN
@interface LegacyFormatter : NSObject
- (NSString *)stringFromAmount:(double)amount currencyCode:(NSString *)currencyCode;
- (NSString *)percentStringFromValue:(double)value;
@end
NS_ASSUME_NONNULL_END
```

```swift
// LegacyFormatter.swift replaces LegacyFormatter.m (Swift 6.1+).
import Foundation

@objc @implementation
extension LegacyFormatter {
    func string(fromAmount amount: Double, currencyCode: String) -> String {
        amount.formatted(.currency(code: currencyCode))
    }

    func percentString(fromValue value: Double) -> String {
        value.formatted(.percent.precision(.fractionLength(0...1)))
    }
}
```

The Swift members must match the header declarations; the compiler reports anything declared in the header but missing or mismatched here. The header must be visible to Swift (bridging header or the module's umbrella header).

### Exposing a Swift function to C with `@c`

```swift
// Swift 6.3+
@c(Checksum_crc32)
func crc32(_ bytes: UnsafePointer<UInt8>, _ count: Int) -> UInt32 {
    var crc: UInt32 = 0xFFFF_FFFF
    for byte in UnsafeBufferPointer(start: bytes, count: count) {
        crc ^= UInt32(byte)
        for _ in 0..<8 { crc = (crc >> 1) ^ (0xEDB8_8320 & (0 &- (crc & 1))) }
    }
    return ~crc
}
// The generated header now declares: uint32_t Checksum_crc32(const uint8_t *, ptrdiff_t);
```

### A module map for an Objective-C library

```bash
# Sources/LegacyCore/include/module.modulemap (SwiftPM generates one if you omit it)
module LegacyCore {
    umbrella header "LegacyCore.h"
    export *
}
```

## Pitfalls and interview traps

> [!TRAP]
> "Marking a method `@objc` makes Swift dispatch it dynamically." `@objc` only adds an Objective-C entry point. Swift callers still use the vtable unless the member is also `dynamic` (or is declared in a class extension).

> [!TRAP]
> "Objective-C can subclass any `NSObject`-derived Swift class." It cannot: Swift classes are marked as not subclassable from Objective-C. This shapes migrations: a base class with Objective-C subclasses must stay Objective-C (or use `@objc @implementation`) until those subclasses move.

> [!WARNING]
> A `nonnull` annotation that is wrong is worse than none. Swift imports the value as non-optional, so nothing catches a `nil` coming from Objective-C: a string, a collection or a `Data` arrives empty, a `Date` or `URL` crashes in the call, and an object ignores messages or crashes at an unrelated line. Audit nullability against real behaviour, not intent.

> [!TRAP]
> Importing `MyApp-Swift.h` in an Objective-C header leads to circular imports and build failures that look random. Import it in `.m` files and forward-declare with `@class` in headers.

> [!WARNING]
> The generated `async` variant of an Objective-C completion-handler method relies on the block being called exactly once. An Objective-C path that forgets to call the completion (an early `return`) makes the Swift caller hang forever, and calling it twice is a runtime error.

> [!TRAP]
> "Bridging `String` to `NSString` copies the string." The boundary is usually O(1). The cost moves to later operations (UTF-16 indexing, `NSRange` conversions) and to code that crosses the boundary many times in a loop.

> [!WARNING]
> A bridging header that imports most of the Objective-C codebase makes every Swift file depend on every imported header. Small header changes then recompile all Swift files. Keep it minimal, or split code into modules.

## Interview questions

### Q1. How does Swift see Objective-C code, and how does Objective-C see Swift code, in an app target?

Swift sees Objective-C through **headers**. The Swift compiler embeds Clang; the Clang importer reads the headers listed in the target's bridging header and synthesises Swift declarations from them, renaming methods, applying nullability, turning `NSError **` into `throws` and completion handlers into `async`. Swift never looks at `.m` files.

Objective-C sees Swift through the **generated header**, `ModuleName-Swift.h`, which the Swift compiler writes during the build. It contains Objective-C declarations for every `@objc`-exposed Swift class, protocol, method and enum (including internal ones in an app target). Objective-C `.m` files import it.

In a framework there is no bridging header: the framework's public Objective-C headers form a module through its umbrella header and module map, and Objective-C clients import the framework module, which includes the generated header for its public Swift API.

### Q2. Why should the generated `-Swift.h` header only be imported in `.m` files?

Because it depends on your Objective-C headers. The generated header has to declare Swift classes that subclass Objective-C classes or use Objective-C types, so it imports the headers Swift needs (through the bridging header or the module). If an Objective-C header in turn imports the generated header, you get a cycle: building the generated header needs that header, which needs the generated header. The symptoms are confusing "unknown type" errors that come and go with file order.

The pattern: in `.h` files, forward-declare Swift types with `@class SwiftThing;` and `@protocol SwiftProtocol;`, and import `MyApp-Swift.h` only in `.m` files. A side benefit is build performance: every file importing the generated header recompiles when any `@objc` Swift API changes.

### Q3. What do `@objc`, `@objcMembers` and `dynamic` each do?

- `@objc` gives one declaration an Objective-C entry point: a selector, an entry in the class's method list, and a thunk that bridges argument types. It is required for `#selector`, target-action, `@objc` protocols and Objective-C callers. It fails to compile if the types are not representable in Objective-C.
- `@objcMembers` on a class applies `@objc` to every member that can be represented, which is convenient for classes used heavily from Objective-C but increases binary size and metadata.
- `dynamic`, used with `@objc`, changes how **Swift** calls the member: through `objc_msgSend` instead of the vtable or a direct call. That is needed when the Objective-C runtime modifies behaviour at runtime: KVO-observed properties and swizzled methods. Without it, Swift callers would bypass the change.

So `@objc` is about visibility, `dynamic` is about dispatch. `@objc dynamic var progress` is the typical combination for KVO.

### Q4. Which Swift features cannot be exposed to Objective-C, and how do you work around it?

Objective-C has no equivalent for Swift structs (other than the bridged ones), enums with associated values or non-integer raw types, generics, tuples, optionals of non-object types (`Int?`), protocols with associated types, default implementations in protocol extensions, and top-level functions.

Workarounds:

- Wrap structs and rich enums in a small `NSObject` facade class that exposes flattened properties.
- Represent `Int?` as `NSNumber?`, and tuples as a small class or two properties.
- Use `@objc enum Name: Int` for simple enums.
- Replace generic APIs with concrete overloads or `id`-typed methods at the boundary.
- Expose free functions as class methods, or to C with `@c` (Swift 6.3).

> [!SENIOR]
> I keep these facades thin and in one place per module, named so it is obvious they exist for Objective-C. When the last Objective-C caller disappears, the facade is deleted without touching the Swift model.

### Q5. How does nullability affect Swift, and what goes wrong without it?

The importer maps `nonnull` to a non-optional `T`, `nullable` to `T?`, and missing or `null_unspecified` annotations to an implicitly unwrapped `T!`. `null_resettable` properties become `T!` too, because the setter accepts `nil` but the getter never returns it.

Without annotations, every Objective-C pointer is `T!`: Swift lets you use it as non-optional and crashes on the first access if it is actually `nil`, far from where the `nil` came from. Wrong annotations are worse: a `nonnull` return that can be `nil` produces a Swift value that is assumed non-optional, which can crash or misbehave without even the implicit unwrap check at the point of use.

So the first step of any interop work is auditing headers: wrap them in `NS_ASSUME_NONNULL_BEGIN/END`, mark the truly nullable pointers, and check against real behaviour, especially for return values that come from dictionaries or the network.

### Q6. When do you use `NS_SWIFT_NAME` versus `NS_REFINED_FOR_SWIFT`?

`NS_SWIFT_NAME` renames: the declaration keeps its behaviour and simply gets a better Swift spelling. Use it when the automatic translation is awkward, for example a factory method that should be an initialiser, an enum nested in a type (`NS_SWIFT_NAME(Payment.Status)`), or a C function that should read as a method (`NS_SWIFT_NAME(Matrix.inverted(self:))`).

`NS_REFINED_FOR_SWIFT` keeps the declaration but imports it with a double-underscore prefix and hides it from code completion. You then write a Swift extension that provides the real API under the clean name, calling the underscored version internally. Use it when the Objective-C shape cannot be expressed well by renaming alone: an untyped dictionary you want to return as a struct, a pair of out-parameters you want to return as a tuple, or a method that should become a computed property with a richer type.

### Q7. What does bridging between `String` and `NSString`, or `Array` and `NSArray`, cost?

At the boundary it is usually cheap. A native Swift string passed as `NSString` is wrapped without copying, and an `NSString` coming into Swift is wrapped lazily. A Swift array of class instances can be presented as an `NSArray` in constant time.

The costs appear elsewhere. Native Swift strings are UTF-8 while `NSString` APIs index in UTF-16, so `NSRange` and UTF-16 offset conversions on a native string involve translation work, and some operations on a lazily bridged `NSString` are slower in Swift than on native storage. Arrays of value types (`[Int]`, `[CGRect]`) need each element boxed into `NSNumber` or `NSValue`, which is linear time with allocations, and `as! [T]` from an `NSArray` has to check element types.

In practice this matters only when code crosses the boundary repeatedly in hot loops, such as text processing with `NSRegularExpression` over many strings, or a table data source returning bridged arrays on every call. The fix is to convert once at the edge and keep the hot code in one world.

### Q8. How do errors bridge between Swift and Objective-C?

From Objective-C to Swift: a method with a trailing `NSError **` parameter that returns `BOOL` or a nullable object is imported as `throws`, and the `error:` parameter disappears. A `NO` or `nil` return means the error is thrown. Error domains declared with `NS_ERROR_ENUM` become Swift error types, so you can `catch PaymentError.declined`.

From Swift to Objective-C: an `@objc` method that `throws` gets an `error:` out-parameter (and returns `BOOL` if it returned `Void`). The thrown Swift `Error` is converted to `NSError`. By default the domain comes from the error type's name and the code from the case, which is rarely what Objective-C callers want. Conform to `CustomNSError` to set `errorDomain`, `errorCode` and `errorUserInfo`, and to `LocalizedError` for `localizedDescription`. Or declare an `@objc enum` with an integer raw type conforming to `Error`, which exports a domain constant and codes in the generated header.

### Q9. How do completion-handler APIs become `async`, and what can go wrong?

Since Swift 5.5 the importer recognises Objective-C methods that return `void` and take a completion block as their last parameter (with conventional names such as `completion`, `completionHandler`, `withCompletion`, `reply`), and imports an additional `async` version. If the block has an `NSError *` parameter, the `async` version `throws`, and the block's other parameters become the return value (a tuple if there are several). `NS_SWIFT_ASYNC_NAME` renames that version and `NS_SWIFT_DISABLE_ASYNC` suppresses it. Swift `@objc async` methods are exported in the opposite direction as completion-handler methods.

Under the hood the `async` version calls the original method with a block that resumes a continuation. So the Objective-C implementation must call the block **exactly once**. If an error path returns without calling it, the Swift task hangs forever, holding whatever it captured. If it calls it twice, the continuation is resumed twice, which is a runtime error. The other subtle point is threading: the completion may arrive on any queue, but the Swift `await` resumes on the caller's actor, so callers no longer need `dispatch_async` to the main queue.

### Q10. What is `@objc @implementation`, and when would you use it?

It is a Swift 6.1 feature (SE-0436) that lets a Swift extension provide the implementation of a class declared in an Objective-C header: `@objc @implementation extension LegacyFormatter { ... }` replaces the `@implementation` block in the `.m` file. The header remains the interface, so Objective-C callers, and Objective-C subclasses, see no change; the compiler checks the Swift members against the header.

It solves two old migration pains. Normally, rewriting a class in Swift changes its interface to a generated one, Objective-C subclasses become impossible, and every call site is affected. With `@implementation`, you can move the implementation of a widely used Objective-C class to Swift without touching any caller, even one category at a time with `@objc(CategoryName) @implementation extension`. It is the right tool for core classes deep in the dependency graph that are hard to migrate top-down. It is less useful for classes you want to redesign, since the Objective-C header still dictates the API.

### Q11. How do mixed-language frameworks and Swift packages handle Objective-C?

By default a framework target cannot use a bridging header. (Recent versions of Xcode accept one when the build setting Bridging Header is Internal to the Module is on.) Instead, its public Objective-C headers are listed in the umbrella header, `DEFINES_MODULE` produces a module map, and the framework's own Swift code sees those headers through the module. Private Objective-C headers can be exposed to the framework's Swift through a private module map, though it is simpler to keep the Objective-C surface small. Objective-C code inside or outside the framework sees Swift through the framework's generated header, and only `public` or `open` `@objc` declarations appear there.

Swift Package Manager targets are single-language up to Swift 6.4 (SE-0541 allows mixed-source targets from Swift 6.5). Objective-C lives in its own target with public headers in an `include/` directory (SwiftPM generates the module map if you do not provide one), and the Swift target depends on it. Objective-C code calling Swift in the same package therefore needs a separate dependency direction, often a protocol declared on the Objective-C side and implemented in Swift. This forces cleaner layering, which is useful during migrations.

### Q12. Can you subclass between the two languages?

Swift can subclass Objective-C classes freely: `class MyViewController: UIViewController` is the everyday case, and overriding Objective-C methods works as expected.

Objective-C cannot subclass a Swift class, even one that inherits from `NSObject`. The generated header marks Swift classes with `objc_subclassing_restricted`, because Swift class layout, vtables and metadata are managed by the Swift compiler and cannot be extended from Objective-C. You can still use and call Swift classes from Objective-C, and implement `@objc` Swift protocols in Objective-C classes.

This has migration consequences: if `BaseViewController` has fifty Objective-C subclasses, rewriting it in Swift breaks all of them. Options are to migrate the subclasses first, to put shared behaviour behind a protocol or composition, or to move the base class's implementation to Swift with `@objc @implementation`, which keeps it an Objective-C class.

### Q13. How does Swift 6 concurrency checking interact with Objective-C code?

Objective-C has no `Sendable` or actor isolation, so the importer needs annotations. `NS_SWIFT_UI_ACTOR` marks a class or method as `@MainActor`; Apple's UIKit headers use it, which is why `UIView` is main-actor isolated in Swift. `NS_SWIFT_SENDABLE` and `NS_SWIFT_NONSENDABLE` declare whether a type is `Sendable`. Unannotated Objective-C classes are treated as non-`Sendable`, so passing them across actors is an error in Swift 6 mode unless the compiler can prove the value is no longer used on the sending side.

Practical approach in a mixed codebase:

- Annotate your own Objective-C headers: immutable, thread-safe value objects get `NS_SWIFT_SENDABLE`, UI classes get `NS_SWIFT_UI_ACTOR`.
- For modules you do not control and that are not annotated yet, `@preconcurrency import` downgrades their concurrency diagnostics to warnings while you migrate.
- Remember that completion handlers imported as `async` resume on the caller's isolation, but the Objective-C side may still call the block on a background queue; the generated bridging handles the hop.
- Do not wrap non-`Sendable` Objective-C objects in `@unchecked Sendable` without actually confining them to one queue or actor.

### Q14. How would you migrate a large Objective-C codebase to Swift?

I treat it as a multi-year programme with measurable steps, not a rewrite:

1. **Stop the bleeding**: all new code is Swift. New features call Objective-C through a curated bridging header or module imports.
2. **Prepare the Objective-C**: audit nullability, add lightweight generics, convert constants to `NS_ENUM` and `NS_TYPED_ENUM`, add `NS_SWIFT_NAME` and designated initialisers. This makes the Objective-C APIs pleasant from Swift and catches bugs.
3. **Modularise**: split the app into modules along feature and layer lines. This shrinks the bridging header, improves build times and makes each module migratable on its own.
4. **Migrate top-down by default**: convert screens and features (callers) before core services (callees), because Swift calling Objective-C is easy, while Objective-C calling Swift is limited to `@objc` types and cannot subclass Swift classes.
5. **Use `@objc @implementation` for the core**: widely used base classes and services keep their Objective-C headers while their implementation moves to Swift (Swift 6.1+), without breaking callers or subclasses.
6. **Test at the boundary**: add tests before moving a class, keep behaviour identical, then refactor to idiomatic Swift in a separate step.
7. **Measure**: percentage of code in Swift, size of the generated header and bridging header, clean and incremental build times, crash rate around migrated areas.

> [!SENIOR]
> The failure mode I watch for is a migration that converts syntax but keeps Objective-C design: `NSObject` subclasses everywhere, `@objcMembers` on everything, `NSDictionary` payloads. That costs Swift's benefits and adds bridging overhead. "Translate, then refactor" must actually include the refactor, which is why I plan both steps per area and track them separately.

### Q15. What is `@c` in Swift 6.3, and how is it different from `@objc`?

`@c` (SE-0495) exposes Swift **functions and enums to C**, not to Objective-C. Annotating a global function with `@c` adds a C declaration to the generated header so C, C++ and Objective-C files can call it as a plain C function, with no class, selector or runtime involved. `@c(Name)` chooses the C symbol name, and `@c @implementation` implements a function already declared in a C header, with the compiler checking that the signatures match. The parameter and return types must be representable in C: integers, floating point, pointers, C structs and `@c` enums, not Swift strings or arrays.

It formalises the old underscored `@_cdecl`, which people used for exactly this. `@objc` remains the tool for classes, methods and protocols that Objective-C code calls through the runtime. Typical uses of `@c`: implementing a C library's callbacks or plugin entry points in Swift, sharing a cross-platform core with C or C++ code, and embedded or Android targets where there is no Objective-C runtime at all.

## Problem solving

### Problem 1: Make this Swift API callable from Objective-C

An Objective-C screen needs to call this Swift service. Write an Objective-C-compatible facade without changing the service, and show the Objective-C call.

```swift
struct Quote: Sendable {
    let symbol: String
    let price: Decimal
    let change: Double?
}

enum QuoteError: Error { case unknownSymbol(String), rateLimited }

actor QuoteService {
    func quotes(for symbols: [String]) async throws -> [Quote] { [] }
}
```

#### Solution

```swift
import Foundation

@objcMembers
final class QuoteObject: NSObject {
    let symbol: String
    let price: NSDecimalNumber
    let change: NSNumber?                 // Double? cannot cross

    init(_ quote: Quote) {
        symbol = quote.symbol
        price = NSDecimalNumber(decimal: quote.price)
        change = quote.change.map(NSNumber.init(value:))
    }
}

@objc enum QuoteErrorCode: Int, Error {
    case unknownSymbol = 1
    case rateLimited = 2
}

@objcMembers
final class QuoteServiceBridge: NSObject {
    private let service: QuoteService

    init(service: QuoteService) { self.service = service }

    /// Exported as -quotesForSymbols:completionHandler:
    @MainActor
    func quotes(forSymbols symbols: [String]) async throws -> [QuoteObject] {
        do {
            return try await service.quotes(for: symbols).map(QuoteObject.init)
        } catch QuoteError.unknownSymbol {
            throw QuoteErrorCode.unknownSymbol
        } catch QuoteError.rateLimited {
            throw QuoteErrorCode.rateLimited
        }
    }
}
```

```objectivec
#import "MyApp-Swift.h"

- (void)reloadQuotes {
    [self.bridge quotesForSymbols:@[@"AAPL", @"MSFT"]
                completionHandler:^(NSArray<QuoteObject *> * _Nullable quotes, NSError * _Nullable error) {
        dispatch_async(dispatch_get_main_queue(), ^{     // do not assume which queue calls back
            if ([error.domain isEqualToString:QuoteErrorCodeDomain] && error.code == QuoteErrorCodeRateLimited) {
                [self showRateLimit];
                return;
            }
            self.quotes = quotes ?: @[];
            [self.tableView reloadData];
        });
    }];
}
```

The service and its struct stay idiomatic Swift. The facade converts the struct to an `NSObject` with Objective-C-representable properties, maps the Swift error to an `@objc` error enum so Objective-C gets a real domain constant and code enum in the generated header, and uses an `async throws` method that Swift exports as a completion-handler method.

### Problem 2: Wrap a callback-based Objective-C API safely

The Objective-C geocoder below sometimes forgets to call its completion on a cancellation path, and you cannot change it yet. Swift callers use the auto-imported `async` version and occasionally hang forever. The class is annotated `NS_SWIFT_UI_ACTOR`. Write a Swift wrapper that cannot hang and supports task cancellation.

```objectivec
NS_SWIFT_UI_ACTOR
@interface LegacyGeocoder : NSObject
- (void)lookupAddressForLocation:(CLLocation *)location
                      completion:(void (^)(NSString * _Nullable address, NSError * _Nullable error))completion;
- (void)cancelAllLookups;
@end
```

#### Solution

```swift
import CoreLocation

enum GeocodeError: Error { case timedOut, noResult }

/// Holds a continuation and resumes it at most once, from any thread.
private final class OneShot<Value: Sendable>: @unchecked Sendable {
    private let lock = NSLock()
    private var continuation: CheckedContinuation<Value, any Error>?
    private var pending: Result<Value, any Error>?
    private var finished = false

    func install(_ continuation: CheckedContinuation<Value, any Error>) {
        let early: Result<Value, any Error>? = lock.withLock {
            if let pending { return pending }          // cancelled before install
            self.continuation = continuation
            return nil
        }
        if let early { continuation.resume(with: early) }
    }

    /// Returns true only for the call that actually finished the operation.
    @discardableResult
    func finish(_ result: Result<Value, any Error>) -> Bool {
        let (target, won): (CheckedContinuation<Value, any Error>?, Bool) = lock.withLock {
            guard !finished else { return (nil, false) }
            finished = true
            if continuation == nil { pending = result }  // body has not installed yet
            defer { continuation = nil }
            return (continuation, true)
        }
        target?.resume(with: result)
        return won
    }
}

extension LegacyGeocoder {
    func address(for location: CLLocation, timeout: Duration = .seconds(10)) async throws -> String {
        let once = OneShot<String>()
        return try await withTaskCancellationHandler {
            try await withCheckedThrowingContinuation { continuation in
                once.install(continuation)
                // @Sendable: the block may be called on any thread, so it must not inherit main-actor isolation.
                lookupAddress(for: location) { @Sendable address, error in
                    if let address { once.finish(.success(address)) }
                    else { once.finish(.failure(error ?? GeocodeError.noResult)) }
                }
                Task { @MainActor in                         // guarantees progress
                    try? await Task.sleep(for: timeout)
                    if once.finish(.failure(GeocodeError.timedOut)) { self.cancelAllLookups() }
                }
            }
        } onCancel: {
            if once.finish(.failure(CancellationError())) {
                Task { @MainActor in self.cancelAllLookups() }
            }
        }
    }
}
```

The imported `async` variant trusts the Objective-C contract, so the wrapper uses its own continuation. `OneShot` makes sure it is resumed exactly once, whichever happens first: the completion, the timeout or task cancellation, and it also handles cancellation that arrives before the continuation is installed. Late or duplicate completions are ignored instead of crashing. `cancelAllLookups` also stops other callers' lookups on the same instance, so give each concurrent lookup its own geocoder. The class is main-actor isolated (from `NS_SWIFT_UI_ACTOR`), so `self` is `Sendable` and can be captured by the cancellation handler. Once the Objective-C side always calls its completion, the timeout can go and callers can use the generated `async` method directly.

## Recap

- Swift reads Objective-C headers through the Clang importer (bridging header in apps, modules in frameworks); Objective-C reads Swift through the generated `ModuleName-Swift.h`, imported in `.m` files only.
- `@objc` exposes, `@objcMembers` exposes everything representable, `dynamic` makes Swift callers use `objc_msgSend`.
- Structs, rich enums, generics, tuples, `Int?` and protocols with associated types cannot cross; use thin `NSObject` facades.
- Nullability decides `T`, `T?` or `T!`; wrong `nonnull` annotations cause silently empty values or distant crashes.
- `NS_SWIFT_NAME` renames; `NS_REFINED_FOR_SWIFT` hides the raw API so a Swift extension can wrap it.
- Bridging is cheap at the boundary; repeated crossing and value-type collections cost.
- `NSError **` becomes `throws`; control Swift-to-NSError mapping with `CustomNSError` or an `@objc` error enum.
- Completion handlers import as `async` and must be called exactly once.
- `@objc @implementation` (Swift 6.1) moves implementations to Swift behind unchanged headers; `@c` (Swift 6.3) exposes Swift functions and enums to C.
- Migrate top-down by default, modularise, annotate headers first, and plan the refactor after the translation.
