---
title: Objective-C Essentials
summary: The Objective-C you need to read, write and discuss in a senior interview, from properties and blocks to categories, nullability and enums.
level: core
tags: [objective-c, properties, blocks, categories, nullability, generics, enums]
checked: 2026-12-23
---

## Overview

Objective-C is C plus a dynamic object model borrowed from Smalltalk. Every method call is a **message** resolved at runtime, objects are always heap allocated and handled through pointers, and the language has stayed almost unchanged since ARC, blocks, literals, nullability and lightweight generics were added between 2010 and 2015.

You may not write much of it any more, but senior iOS interviews still ask about it for three reasons:

- Large apps and many SDKs still contain Objective-C, and someone has to maintain, wrap and migrate it.
- UIKit and Foundation are designed around Objective-C ideas (delegates, selectors, KVO, `NSObject`), so explaining their behaviour often means explaining Objective-C.
- Questions like "why is `NSString` property `copy`?", "is `atomic` thread-safe?" or "what happens when you message `nil`?" are quick checks of platform depth.

This topic covers the language. The next topic covers the runtime that makes it dynamic, and the third covers interoperability with Swift.

## How it works under the hood

### Files, classes and messages

A class has an **interface** (usually in a `.h` header) and an **implementation** (in a `.m` file). Headers are textually included with `#import`, or imported as Clang modules with `@import Foundation;`.

```objectivec
// User.h
#import <Foundation/Foundation.h>

NS_ASSUME_NONNULL_BEGIN

@interface User : NSObject
@property (nonatomic, copy, readonly) NSString *name;
@property (nonatomic, assign) NSInteger loginCount;
- (instancetype)initWithName:(NSString *)name NS_DESIGNATED_INITIALIZER;
- (instancetype)init NS_UNAVAILABLE;
+ (instancetype)userWithName:(NSString *)name;
- (BOOL)hasRole:(NSString *)role inTeam:(nullable NSString *)team;
@end

NS_ASSUME_NONNULL_END
```

`-` declares an instance method, `+` a class method. The method's name is its **selector**, including all the colons: the last method above is `hasRole:inTeam:`. A call such as `[user hasRole:@"admin" inTeam:nil]` is a **message send**. The compiler turns it into a call to `objc_msgSend(user, @selector(hasRole:inTeam:), @"admin", nil)`, and the runtime finds the implementation at run time. Dot syntax (`user.loginCount = 3`) is only sugar for the accessor messages `setLoginCount:` and `loginCount`.

### Properties and their attributes

A property declares a pair of accessor methods. The compiler **auto-synthesises** an instance variable named with a leading underscore (`_name`) and the accessors, unless you implement them yourself.

| Attribute group | Options | Default |
| --- | --- | --- |
| Atomicity | `atomic`, `nonatomic` | `atomic` |
| Ownership | `strong`, `weak`, `copy`, `assign`, `unsafe_unretained` | `strong` for objects, `assign` for scalars |
| Mutability | `readwrite`, `readonly` | `readwrite` |
| Nullability | `nullable`, `nonnull`, `null_resettable`, `null_unspecified` | unspecified, unless inside an audited region |
| Accessor names | `getter=isEnabled`, `setter=...` | derived from the name |
| Class property | `class` | instance |

**atomic** does not mean thread-safe. A synthesised atomic object getter calls `objc_getProperty`, which takes a small lock from a striped lock table, retains the value and autoreleases it; the setter uses `objc_setProperty` with the same lock. This guarantees you never read a half-written pointer or an object freed mid-read. It does nothing for compound operations (`self.count = self.count + 1`), for invariants across two properties, or for mutating a mutable collection the property returns. Almost all iOS code uses `nonatomic` and protects state explicitly.

**readonly in the header, readwrite in the class extension** is the standard way to expose a property that only the class itself may set:

```objectivec
// User.m
@interface User ()
@property (nonatomic, copy, readwrite) NSString *name;   // private redeclaration
@end
```

### `nil` messaging

Sending a message to `nil` is legal and does nothing. `objc_msgSend` checks for a `nil` receiver first and returns zero: `nil` for objects, `0` for integers, `NO` for `BOOL`, `0.0` for floating-point values, and a zero-filled struct on modern 64-bit runtimes. This removes most null checks, and also hides bugs: a `nil` dependency silently turns every call into a no-op.

Note that `nil` messaging is different from passing `nil` as an argument. `[array addObject:nil]` throws an exception, because `addObject:` explicitly forbids it.

### `id`, `instancetype`, `Class` and `SEL`

- `id`: a pointer to any object. The compiler allows any message to an `id` as long as some visible class declares that selector, so you lose type checking.
- `instancetype`: a return type meaning "an instance of the receiving class". `[MyView viewWithFrame:...]` called on a subclass is typed as the subclass. The compiler already infers this for `alloc`, `new` and `init...` methods; you need it explicitly for factory methods like `userWithName:`.
- `Class`: a pointer to a class object. `SEL`: a selector, essentially a unique interned method name. `IMP`: a function pointer to a method implementation.

### Blocks

A block is a closure: a C function pointer plus captured state, laid out as an Objective-C object (it has an `isa`, so it can be retained and stored in collections). There are three kinds:

| Kind | When | Lifetime |
| --- | --- | --- |
| Global block | The literal captures nothing | Static, never freed |
| Stack block | The literal captures variables | Lives in the creating stack frame |
| Heap block | A stack block after `Block_copy` / `[block copy]` | Reference counted |

A stack block dies with its frame, so any block that escapes must be copied to the heap. Under ARC the compiler does that for you when a block is assigned to a strong variable or property, or returned. Properties of block type are still declared `copy` by convention, which documents the intent.

Captured variables are copied **by value** into the block when it is created, and captured object pointers are retained when the block is copied to the heap. To let a block modify a local variable, declare it `__block`: the variable lives in a small shared box, moved to the heap when the block is copied, that both the scope and the block point to. Under ARC a `__block` object variable is retained (unlike manual reference counting, where `__block` was a trick to avoid retains), so it does not break cycles. Use `__weak` for that.

### Categories and class extensions

A **category** adds methods to an existing class, including classes you do not own: `@interface NSString (Slug)`. Categories are compiled separately, and the runtime attaches their methods to the class when the image loads. They cannot add instance variables (a category property gets no storage; you implement it with associated objects). If a category method has the same name as an existing method, the category wins; if two categories define the same method, which one wins depends on load order, so it is effectively undefined.

A **class extension** (`@interface User ()`) is an anonymous category that must be compiled with the class's `@implementation`. It can add instance variables, private properties and private method declarations, and redeclare `readonly` properties as `readwrite`.

### Protocols

Protocols declare methods a class promises to implement, with `@required` (default) and `@optional` sections. Calling an optional method requires checking first with `respondsToSelector:`, otherwise an object that does not implement it throws "unrecognized selector". Delegates are protocol-typed: `id<UITableViewDelegate>`.

### Nullability and lightweight generics

Nullability annotations (Xcode 6.3+) say whether a pointer may be `nil`. They do not change runtime behaviour; the compiler warns on obvious violations, and Swift uses them to choose `T` or `T?`. `NS_ASSUME_NONNULL_BEGIN` / `NS_ASSUME_NONNULL_END` make every unannotated simple pointer in the region `nonnull`, so you only mark the `nullable` exceptions.

Lightweight generics (`NSArray<NSString *> *`, `NSDictionary<NSString *, NSNumber *> *`) are **compile-time only**. At run time an `NSArray` is still an `NSArray` of `id`. They give warnings in Objective-C and typed collections in Swift (`[String]`, `[String: NSNumber]`). `__kindof UIView *` means "a `UIView` or any subclass", so the result can be assigned to a subclass-typed variable without a cast; `__covariant` lets `Box<Subclass *>` be used where `Box<Superclass *>` is expected.

### Enumerations and constants

| Macro | Swift import | Use |
| --- | --- | --- |
| `NS_ENUM(NSInteger, Name)` | Non-frozen `enum` with raw values; `switch` needs `@unknown default` | Mutually exclusive cases |
| `NS_CLOSED_ENUM` | Frozen `enum`; exhaustive `switch` | Cases that will never grow |
| `NS_OPTIONS(NSUInteger, Name)` | `struct` conforming to `OptionSet` | Bit masks combined with `\|` |
| `NS_TYPED_ENUM` / `NS_STRING_ENUM` | `struct` with static constants | Typed string constants, like file attribute keys |

Constants are declared `extern` in the header and defined once in a `.m` file. `#define` has no type and no scope, so prefer real constants.

## Code examples

### A complete small class

```objectivec
// User.m
#import "User.h"

@interface User ()
@property (nonatomic, copy, readwrite) NSString *name;
@property (nonatomic, strong) NSMutableSet<NSString *> *roles;   // private storage
@end

@implementation User

- (instancetype)initWithName:(NSString *)name {
    self = [super init];                 // super may return a different object or nil
    if (self) {
        _name = [name copy];             // use ivars in init and dealloc, not accessors
        _roles = [NSMutableSet set];
    }
    return self;
}

+ (instancetype)userWithName:(NSString *)name {
    return [[self alloc] initWithName:name];   // `self` here is the class, so subclasses work
}

- (BOOL)hasRole:(NSString *)role inTeam:(NSString *)team {
    NSString *key = team ? [NSString stringWithFormat:@"%@/%@", team, role] : role;
    return [self.roles containsObject:key];
}

- (BOOL)isEqual:(id)object {
    if (self == object) return YES;
    if (![object isKindOfClass:[User class]]) return NO;
    return [self.name isEqualToString:((User *)object).name];
}

- (NSUInteger)hash {
    return self.name.hash;               // equal objects must have equal hashes
}

- (NSString *)description {
    return [NSString stringWithFormat:@"<User %p name=%@>", self, self.name];
}

@end
```

### Why `copy` for strings

```objectivec
NSMutableString *source = [NSMutableString stringWithString:@"Ada"];

User *user = [[User alloc] initWithName:source];   // stores [source copy]
[source appendString:@" Lovelace"];

NSLog(@"%@", user.name);   // "Ada": the property holds an immutable copy
// With `strong`, user.name would now print "Ada Lovelace".
```

Calling `copy` on an immutable `NSString` simply returns the same object retained, so `copy` costs nothing in the common case.

### Blocks and the weak-strong dance

```objectivec
@interface FeedViewController ()
@property (nonatomic, strong) FeedLoader *loader;
@property (nonatomic, copy) NSArray<Post *> *posts;
@end

@implementation FeedViewController

- (void)reload {
    __weak typeof(self) weakSelf = self;          // the loader stores the block
    [self.loader loadWithCompletion:^(NSArray<Post *> *posts, NSError *error) {
        __strong typeof(weakSelf) strongSelf = weakSelf;
        if (!strongSelf) { return; }               // screen is gone: do nothing
        strongSelf.posts = posts;                  // self stays alive for both lines
        [strongSelf.tableView reloadData];
        // ❌ _posts = posts; would capture self strongly through the ivar access
    }];
}

@end
```

### `__block` for a counter

```objectivec
__block NSInteger finished = 0;
dispatch_group_t group = dispatch_group_create();
for (NSURL *url in urls) {
    dispatch_group_enter(group);
    [downloader fetch:url completion:^(BOOL ok) {
        dispatch_async(dispatch_get_main_queue(), ^{
            finished += 1;                          // mutates the shared __block box
            dispatch_group_leave(group);
        });
    }];
}
dispatch_group_notify(group, dispatch_get_main_queue(), ^{
    NSLog(@"%ld of %lu finished", (long)finished, (unsigned long)urls.count);
});
```

### A category, an optional protocol method and safe delegation

```objectivec
// NSString+Slug.h
@interface NSString (Slug)
- (NSString *)xyz_slug;   // prefix category methods to avoid clashes with Apple or other SDKs
@end

// NSString+Slug.m
@implementation NSString (Slug)
- (NSString *)xyz_slug {
    NSString *lower = self.lowercaseString;
    NSArray<NSString *> *parts = [lower componentsSeparatedByCharactersInSet:
                                  NSCharacterSet.alphanumericCharacterSet.invertedSet];
    return [[parts filteredArrayUsingPredicate:
             [NSPredicate predicateWithFormat:@"length > 0"]] componentsJoinedByString:@"-"];
}
@end

// Uploader.h
@protocol UploaderDelegate <NSObject>
- (void)uploaderDidFinish:(Uploader *)uploader;
@optional
- (void)uploader:(Uploader *)uploader didProgress:(double)fraction;
@end

// Uploader.m
- (void)reportProgress:(double)fraction {
    id<UploaderDelegate> delegate = self.delegate;            // one weak load
    if ([delegate respondsToSelector:@selector(uploader:didProgress:)]) {
        [delegate uploader:self didProgress:fraction];
    }
}
```

### Enumerations, options and constants

```objectivec
// PaymentTypes.h
typedef NS_ENUM(NSInteger, PaymentState) {
    PaymentStatePending,
    PaymentStateAuthorised,
    PaymentStateFailed,
};

typedef NS_OPTIONS(NSUInteger, PaymentMethods) {
    PaymentMethodsCard   = 1 << 0,
    PaymentMethodsWallet = 1 << 1,
    PaymentMethodsCash   = 1 << 2,
};

typedef NSString *PaymentEventName NS_TYPED_ENUM;
FOUNDATION_EXPORT PaymentEventName const PaymentEventNameStarted;   // declaration only

// PaymentTypes.m
PaymentEventName const PaymentEventNameStarted = @"payment.started";   // single definition
static const NSTimeInterval kPaymentTimeout = 30.0;                    // file-private constant
```

In Swift these become `enum PaymentState: Int`, `struct PaymentMethods: OptionSet` and `struct PaymentEventName` with a static `started` member.

### Lightweight generics and `__kindof`

```objectivec
@interface Box<__covariant ObjectType> : NSObject
@property (nonatomic, strong, readonly) ObjectType value;
- (instancetype)initWithValue:(ObjectType)value;
@end

Box<NSString *> *stringBox = [[Box alloc] initWithValue:@"hello"];
Box<NSObject *> *objectBox = stringBox;    // allowed because of __covariant

// __kindof lets you avoid a cast when the caller knows the subclass:
UITableViewCell *cell = [tableView dequeueReusableCellWithIdentifier:@"Cell"];
ProfileCell *profile = [tableView dequeueReusableCellWithIdentifier:@"Profile"];  // returns __kindof UITableViewCell *
```

## Pitfalls and interview traps

> [!TRAP]
> "`atomic` makes a property thread-safe." It only makes each individual get and set indivisible. `self.count += 1` is still a race, and mutating an `NSMutableArray` returned by an atomic getter is still a race.

> [!TRAP]
> `@property (copy) NSMutableArray *items;` compiles, but the setter stores `[value copy]`, which is an immutable `NSArray`. The first `addObject:` throws "unrecognized selector". Use `strong` with a mutable type, or expose an immutable `copy` property and keep a private mutable ivar.

> [!TRAP]
> Accessing an instance variable directly inside a block (`_name`) means `self->_name`, which captures `self` strongly even when you carefully used `weakSelf` elsewhere in the block.

> [!WARNING]
> If you implement both the getter and setter of a `readwrite` property (or the getter of a `readonly` one), the compiler no longer synthesises the `_name` instance variable. Add `@synthesize name = _name;` if you still need it.

> [!TRAP]
> "Lightweight generics check types at runtime." They are erased: `NSArray<NSString *>` can still contain an `NSNumber` if a caller ignores the warning, and Swift will crash or misbehave when it bridges that array as `[String]`.

> [!WARNING]
> Unprefixed category methods on system classes can collide with private Apple methods or another SDK's category, and which one wins is undefined. Prefix them (`xyz_slug`).

> [!TRAP]
> Overriding `isEqual:` without `hash` breaks `NSSet`, `NSDictionary` keys and diffable data sources: two "equal" objects land in different hash buckets.

## Interview questions

### Q1. What happens when you send a message to `nil`?

Nothing, and the call returns zero. `objc_msgSend` checks the receiver first; if it is `nil`, it returns immediately with zeroed return registers, so you get `nil`, `0`, `NO`, `0.0`, or a zero-filled struct on modern 64-bit runtimes. No exception is thrown.

That is convenient: `[self.delegate didFinish]` needs no check, and chains like `user.address.city` yield `nil` if anything in the chain is `nil`. The downside is silent failure: a dependency that was never injected turns every call into a no-op, and the bug shows up far away. It also differs from passing `nil` **as an argument**, which many APIs forbid with an exception (`addObject:nil`, `setObject:nil forKey:`). Swift made the opposite choice: optionals force you to handle absence explicitly, and optional chaining is the deliberate, visible version of `nil` messaging.

### Q2. Is an `atomic` property thread-safe?

No. `atomic` guarantees that a single read or write of that property is indivisible: a reader never sees a torn pointer, and the synthesised getter retains and autoreleases the value under a lock so it cannot be freed mid-read. That is all.

It does not protect read-modify-write sequences (`self.count = self.count + 1` can lose updates), consistency between two properties (`firstName` and `lastName` updated separately), or the contents of a mutable object returned by the getter. For object properties it also costs a lock on every access. Thread safety needs a design: confine the state to one queue or actor, or protect a whole operation with a lock. That is why almost everything in UIKit and in app code is `nonatomic`.

### Q3. Why are `NSString` properties declared `copy`? What does this print?

```objectivec
@property (nonatomic, strong) NSString *title;
...
NSMutableString *m = [NSMutableString stringWithString:@"Draft"];
self.title = m;
[m appendString:@" v2"];
NSLog(@"%@", self.title);
```

It prints `Draft v2`. `NSMutableString` is a subclass of `NSString`, so a caller can legally pass a mutable string, and with `strong` the property shares that object. When the caller mutates it later, your object's state changes behind your back, which breaks invariants, hash-based collections and thread safety.

With `copy`, the setter stores `[m copy]`, an immutable snapshot, and the log prints `Draft`. The cost is negligible: `copy` on an already immutable `NSString` returns the same instance with an extra retain. The same reasoning applies to `NSArray`, `NSDictionary`, `NSSet`, `NSData` and `NSURLRequest` properties, and to blocks.

### Q4. What is the difference between `id`, `instancetype` and `NSObject *`?

`id` is "any object", with static type checking switched off: the compiler accepts any message that some visible class declares. `NSObject *` is a real static type: only `NSObject` methods are allowed without a cast, and objects that are not `NSObject` subclasses (like `NSProxy`) do not match.

`instancetype` is only valid as a method return type and means "an instance of the class that received this message". With `+ (instancetype)userWithName:`, calling it on `AdminUser` gives an expression typed `AdminUser *`. If the method returned `id`, you would lose type checking; if it returned `User *`, a subclass would need a cast. The compiler infers `instancetype` automatically for `alloc`, `new` and `init` families, so you write it explicitly for factory methods. Swift imports such factories as initialisers, for example `+[UIImage imageNamed:]` becomes `UIImage(named:)`.

### Q5. Categories versus class extensions: what can each do?

A **category** adds methods to any class, including system classes, and is compiled separately. The runtime attaches its methods when the image loads. It cannot add instance variables: a property declared in a category gets no backing storage, so you implement its accessors yourself, usually with associated objects. Categories are good for splitting a large class into files, adding helpers to system types, and declaring internal methods of your own class for the few files that need them.

A **class extension** is the anonymous `@interface ClassName ()`. It must be compiled together with the class's `@implementation`, so it can add instance variables, private properties and private method declarations, and redeclare a public `readonly` property as `readwrite`. It is how Objective-C does encapsulation: the header is the public interface, the extension in the `.m` file is the private one.

### Q6. What happens if a category defines a method that already exists?

When a category is attached, its methods are added in front of the class's existing methods in the lookup order, so the category implementation **replaces** the original for every caller, and the original is unreachable through a normal message (there is no `super` call to the class's own version, because the category is not a subclass). If two categories on the same class define the same selector, the one attached last wins, which depends on link and load order, so the behaviour can change between builds.

This is why category methods on classes you do not own must be prefixed, and why overriding a method in a category is considered a bug. If you really need to change behaviour of an existing method, subclass it, or swizzle deliberately with the original implementation kept (covered in the runtime topic).

### Q7. Explain the weak-strong dance in blocks. Why the strong reference inside?

When a block is stored by an object that `self` owns, capturing `self` strongly makes a cycle. So you capture a weak reference: `__weak typeof(self) weakSelf = self;`.

Inside the block, you convert it back to a strong local: `__strong typeof(weakSelf) strongSelf = weakSelf; if (!strongSelf) return;`. That does three things:

1. It guarantees `self` stays alive for the whole block body. Without it, `self` could be deallocated on another thread between two lines, so the first message goes to the object and the second to `nil`, leaving state half-updated.
2. It lets you bail out cleanly when the object is already gone.
3. It avoids repeated weak loads, each of which takes a lock in the runtime.

The strong local only lives while the block runs, so it does not create a cycle. Watch out for direct instance variable access (`_items`), which is `self->_items` and captures `self` strongly; use `strongSelf->_items` instead. Swift's `[weak self]` plus `guard let self else { return }` is the same pattern.

### Q8. What does `__block` do, and how did its meaning change with ARC?

By default, a block captures a **copy** of each local variable's value at creation time, and the copy is read-only. `__block` changes the storage: the variable lives in a small structure that is moved to the heap when the block is copied, and both the enclosing scope and the block refer to that shared box. So the block can modify the variable and the scope sees the change, and vice versa.

Under manual reference counting, a `__block` object variable was **not** retained by the block, so `__block MyVC *blockSelf = self;` was the classic way to avoid a retain cycle. Under ARC, `__block` object variables are retained like any strong variable, so that trick creates a cycle. In ARC code, use `__weak` to avoid cycles, and `__block` only when you genuinely need a mutable captured variable (counters, results set from a callback).

### Q9. What are global, stack and heap blocks? Why must escaping blocks be copied?

A block literal that captures nothing is a **global** block: a static object with no state, never freed. A literal that captures variables is created on the **stack** as part of the current frame, because that is cheap. Calling `Block_copy` (or `[block copy]`) moves it to the **heap**, copies its captured values, retains captured objects, and gives it a reference count.

A stack block is valid only until its frame returns. If you store it in an ivar or a collection, or return it, without copying, you later call into freed stack memory. Under ARC the compiler copies blocks automatically when they are assigned to strong variables, stored in strong properties or returned, so this bug mostly belongs to manual reference counting code. Block properties are still declared `copy` to document that semantics and to be correct if the code is ever compiled without ARC.

### Q10. How do you call an `@optional` protocol method safely, and how does that compare to Swift?

Ask the object first: `if ([delegate respondsToSelector:@selector(uploader:didProgress:)]) { [delegate uploader:self didProgress:p]; }`. Without the check, a delegate that does not implement the method throws "unrecognized selector sent to instance". Hot paths sometimes cache the result in a bit field when the delegate is set, because `respondsToSelector:` is a runtime lookup.

In Swift, optional requirements exist only in `@objc` protocols: `@objc optional func uploader(_:didProgress:)`, and the caller writes `delegate?.uploader?(self, didProgress: p)`, which performs the same runtime check. Pure Swift protocols have no optional requirements; the idiomatic replacement is a protocol extension that provides a default (empty) implementation, which the compiler puts in the conforming type's witness table, so there is no `respondsToSelector:` check.

### Q11. What do nullability annotations do, and what happens without them?

They document whether a pointer may be `nil`: `nonnull`, `nullable`, `null_unspecified` and `null_resettable` (getter never returns `nil` but setter accepts `nil`, as on `UIView.tintColor`). Inside `NS_ASSUME_NONNULL_BEGIN` and `NS_ASSUME_NONNULL_END`, unannotated pointers are `nonnull`, so you mark only the nullable ones. The compiler uses them for warnings, such as passing `nil` literally to a `nonnull` parameter, but nothing is enforced at runtime.

Their biggest effect is in Swift. `nonnull` imports as `T`, `nullable` as `T?`, and unannotated or `null_unspecified` as an implicitly unwrapped `T!`, which crashes when used if the value is actually `nil`. A wrong `nonnull` annotation is worse than none: Swift trusts it, treats the value as non-optional, and fails at a distance. Auditing headers for nullability is the first step of any migration toward Swift.

### Q12. What are lightweight generics, and what do `__kindof` and `__covariant` mean?

They are type parameters on Objective-C collections and classes, such as `NSArray<NSString *> *`, added mainly for Swift interop. The compiler uses them for warnings, and Swift imports them as typed collections (`[String]`) and typed generic classes. They are completely erased at runtime: the array has no idea what its elements should be, so a wrong element only surfaces when Swift bridges or casts it.

`__kindof UIView *` means "a `UIView` or a subclass". APIs like `dequeueReusableCellWithIdentifier:` return `__kindof UITableViewCell *`, so you can assign the result to `MyCell *` without a cast, while still getting `UITableViewCell` methods checked. `__covariant` on a generic parameter makes `Box<NSString *>` assignable to `Box<NSObject *>`, which is how `NSArray` behaves; mutable collections are not covariant because that would let you insert the wrong type.

### Q13. Compare `NS_ENUM`, `NS_OPTIONS`, `NS_CLOSED_ENUM` and `NS_TYPED_ENUM`.

- `NS_ENUM(NSInteger, Name)` declares a C enum with a fixed underlying type and mutually exclusive values. Swift imports it as an `enum` with raw values, treated as **non-frozen**, so a `switch` over it should include `@unknown default`: the library may add cases later, and the compiler warns when it does.
- `NS_CLOSED_ENUM` is the same but promises no new cases, so Swift imports a frozen enum and an exhaustive `switch` needs no default.
- `NS_OPTIONS(NSUInteger, Name)` declares bit flags combined with `|`. Swift imports an `OptionSet` struct, so you write `[.card, .wallet]` and `contains(.cash)`.
- `NS_TYPED_ENUM` (and the older `NS_STRING_ENUM`) applies to a typedef of a type like `NSString *`, and its constants become static members of a Swift struct, as with `FileAttributeKey`. Use `NS_TYPED_EXTENSIBLE_ENUM` when other modules may add values, as with `NSNotification.Name` and `NSAttributedString.Key`.

Always give the enum a fixed underlying type through these macros; a plain C `enum` has a compiler-chosen size and imports poorly.

### Q14. What is the contract between `isEqual:` and `hash`?

If two objects are equal according to `isEqual:`, they must return the same `hash`. The reverse is not required: unequal objects may share a hash, which only costs performance. Hash-based collections (`NSSet`, `NSDictionary` keys, `NSCache`, `NSOrderedSet`) use `hash` to pick a bucket and `isEqual:` to confirm a match. If you override `isEqual:` but not `hash`, two equal objects usually land in different buckets, so lookups fail and duplicates appear.

Also: `hash` must not change while the object is inside a hash-based collection, so mutable fields used for equality are dangerous; equality should normally be based on immutable identity fields, like an identifier. For performance, add a type-specific method (`isEqualToUser:`) and call it from `isEqual:` after checking the class. In Swift, the same rules apply to `Hashable` and to `NSObject` subclasses, which must override `isEqual(_:)` and `hash` rather than `==` and `hash(into:)`.

### Q15. You are adding a new Objective-C API to a codebase that is migrating to Swift. How do you design the header?

I design it to import well into Swift, because Swift is where it will mostly be called:

- Wrap the header in `NS_ASSUME_NONNULL_BEGIN/END` and mark every `nullable` deliberately.
- Use lightweight generics for every collection, and `NS_ENUM`, `NS_OPTIONS` and `NS_TYPED_ENUM` instead of raw integers and string constants.
- Mark the designated initialiser with `NS_DESIGNATED_INITIALIZER` and hide unusable ones with `NS_UNAVAILABLE`.
- Use `NS_SWIFT_NAME` where the automatic import produces an awkward name, and `NS_REFINED_FOR_SWIFT` when a Swift extension should provide the real API.
- Use completion handlers with the standard shape (last parameter, `(Result * _Nullable, NSError * _Nullable)`), so Swift also imports an `async` version; methods that can fail take `NSError **` so Swift imports them as `throws`.
- Annotate concurrency: `NS_SWIFT_UI_ACTOR` for main-thread-only classes, `NS_SWIFT_SENDABLE` for types that are thread-safe.
- Keep the API immutable at the boundary: `copy` properties, immutable collection types.

> [!SENIOR]
> The test I apply: open the generated Swift interface in Xcode (the "Generated Interface" related item) and ask whether a Swift developer would write it that way. If not, fix the header before anyone depends on it.

## Problem solving

### Problem 1: Find the bugs in this class

```objectivec
@interface Cart : NSObject
@property (copy) NSMutableArray *items;
@property (strong) NSString *currency;
@property (nonatomic, copy) void (^onChange)(void);
@end

@implementation Cart
- (void)addItem:(id)item {
    [self.items addObject:item];
    self.onChange = ^{ NSLog(@"%lu items in %@", (unsigned long)_items.count, _currency); };
    if (self.onChange) self.onChange();
}
@end
```

#### Solution

Four problems:

1. `copy` on `NSMutableArray`: the setter stores an immutable `NSArray`, so `addObject:` crashes with an unrecognized selector. Until someone sets `items` it is `nil`, and `addItem:` silently stores nothing.
2. `strong` on `NSString`: a caller passing an `NSMutableString` can change the currency later. Use `copy`.
3. The block uses `_items` and `_currency`, which capture `self` strongly; `self` stores the block, so this is a retain cycle.
4. The properties are `atomic` by default, which adds locking without making `addItem:` thread-safe.

```objectivec
NS_ASSUME_NONNULL_BEGIN

@interface Cart : NSObject
@property (nonatomic, copy, readonly) NSArray *items;          // immutable view for callers
@property (nonatomic, copy) NSString *currency;
@property (nonatomic, copy, nullable) void (^onChange)(Cart *cart);
- (void)addItem:(id)item;
@end

NS_ASSUME_NONNULL_END

@implementation Cart {
    NSMutableArray *_storage;                                    // private mutable storage
}

- (instancetype)init {
    self = [super init];
    if (self) {
        _storage = [NSMutableArray array];
        _currency = @"USD";
    }
    return self;
}

- (NSArray *)items {
    return [_storage copy];                                      // snapshot, never the mutable array
}

- (void)addItem:(id)item {
    [_storage addObject:item];
    void (^callback)(Cart *) = self.onChange;
    if (callback) callback(self);   // pass the cart in, so the block never needs to capture it
}

@end
```

Passing the cart as a block parameter removes the reason to capture `self` at all, which is cleaner than the weak-strong dance. Thread safety, if needed, should come from confining the cart to one queue.

### Problem 2: Predict the output

```objectivec
NSString *name = nil;
NSUInteger length = [name length];
NSArray *list = @[@1, @2];
NSNumber *first = [list.firstObject copy];
__block int counter = 0;
void (^increment)(void) = ^{ counter += 1; };
increment();
increment();
int captured = counter;
void (^printer)(void) = ^{ NSLog(@"%d %lu %@ %d", captured, (unsigned long)length, first, counter); };
counter = 10;
printer();
```

#### Solution

It prints `2 0 1 10`.

- `[name length]` messages `nil`, which returns `0`.
- `first` is `@1`; `copy` on an immutable `NSNumber` returns the same object.
- `counter` is `__block`, so both calls to `increment` modify the shared variable: it becomes 2, and `captured` takes that value.
- `printer` captures `captured`, `length` and `first` **by value** when the block is created, so later changes would not affect them. `counter` is `__block`, so the block reads the shared box at execution time and sees `10`.

## Recap

- Every method call is a message; the compiler emits `objc_msgSend`, and dot syntax is accessor sugar.
- Properties default to `atomic`, `strong` (objects) or `assign` (scalars), `readwrite`; `atomic` is not thread safety.
- Use `copy` for `NSString`, collections and blocks; never `copy` on a mutable collection property.
- Messaging `nil` returns zero; passing `nil` to an API that forbids it throws.
- `instancetype` keeps factory methods subclass-correct; `id` turns off type checking.
- Blocks capture by value, `__block` shares a heap box, and ARC retains `__block` objects; use `__weak` plus a strong local to break cycles.
- Categories add methods (no storage) and silently replace clashes; class extensions add private state.
- Nullability, lightweight generics and the `NS_ENUM` family exist mostly for Swift import quality.
- Override `hash` whenever you override `isEqual:`.
