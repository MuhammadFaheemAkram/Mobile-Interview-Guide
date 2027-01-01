---
title: The Objective-C Runtime & Message Sending
summary: How objc_msgSend finds a method, classes and metaclasses, forwarding, swizzling, associated objects, KVC and KVO internals, and why Swift is static by default.
level: advanced
tags: [objective-c, runtime, objc-msgsend, swizzling, kvo, kvc, associated-objects, dispatch]
checked: 2026-12-23
---

## Overview

The Objective-C runtime is a C library (`libobjc`) that turns Objective-C into a dynamic language. Classes are data structures you can inspect and modify while the app runs, methods are looked up by name on every call, and an object that does not implement a method gets several chances to handle the message before the app crashes.

That dynamism is what powers a lot of Apple's frameworks: KVO, Core Data's managed properties, `NSUndoManager`, target-action, Interface Builder connections and the responder chain all depend on it. It is also what makes method swizzling, associated objects and runtime introspection possible.

Senior interviews use the runtime to see whether you understand the machinery under UIKit and under `@objc` in Swift. Typical questions: walk me through `objc_msgSend`, what is a metaclass, what happens when a method is not found, how does KVO work, how do you swizzle safely and should you, and why are Swift methods not dynamic by default.

## How it works under the hood

### Objects, classes and metaclasses

An Objective-C object is a struct whose first field is `isa`, a pointer to its class. A class is itself an object (`objc_class`) with:

- `isa`: the class's own class, its **metaclass**,
- `superclass`,
- `cache`: a hash table of recently used selectors and their implementations,
- `bits`: a pointer to the class data, which contains the method lists, properties, protocols, instance variable layout and name.

Instance methods live in the class. Class methods live in the **metaclass**, because sending `[User userWithName:]` is a message to the class object, and a message is always looked up in the receiver's `isa`.

```mermaid
flowchart LR
  I["user instance"] -->|"isa"| C["User class"]
  C -->|"isa"| MC["User metaclass"]
  C -->|"superclass"| NS["NSObject class"]
  MC -->|"superclass"| NSM["NSObject metaclass, the root metaclass"]
  NS -->|"isa"| NSM
  NSM -->|"isa"| NSM
  NSM -->|"superclass"| NS
```

The two loops at the root are the interview favourites: the root metaclass's `isa` points to itself, and its `superclass` is the root class. That is why class objects respond to `NSObject` **instance** methods such as `respondsToSelector:`.

Class data is split into a read-only part produced by the compiler (`class_ro_t`: base methods, ivars, name) that lives in clean memory, and a read-write part created at runtime. Since iOS 14 the runtime only allocates the extra writable structure for classes that actually get methods added at runtime (categories, swizzling), which saves dirty memory across the system. On arm64, `isa` is usually a **non-pointer isa**: the class pointer occupies some bits, and the rest store the inline retain count and flags such as "has associated objects" and "is weakly referenced".

### Selectors, IMPs and Methods

| Term | What it is |
| --- | --- |
| `SEL` | A unique, interned method name such as `viewDidAppear:`. Equal names give the same `SEL` pointer in the whole process, whatever the class |
| `IMP` | A C function pointer: `id (*)(id self, SEL _cmd, ...)`. Every method receives the receiver and the selector as hidden first arguments |
| `Method` | A runtime record pairing a `SEL`, an `IMP` and a type encoding string such as `v@:B` (returns void, takes self, `_cmd`, a `BOOL`) |

### What `objc_msgSend` does

`objc_msgSend` is written in assembly and optimised for the cache hit:

1. If the receiver is `nil`, return zero.
2. If the receiver is a **tagged pointer** (small `NSNumber`, `NSDate`, short `NSString` values encoded directly in the pointer bits), find its class from the tag.
3. Load `isa`, mask out the class pointer.
4. Hash the selector into the class's method cache. On a hit, **tail-call** the `IMP`: a jump, not a call, so `objc_msgSend` leaves no frame in the backtrace and the arguments in registers pass straight through.
5. On a miss, take the slow path (`lookUpImpOrForward`): make sure the class is realised and initialised (this is when `+initialize` runs), search the class's method lists, then each superclass's cache and method lists. When found, put the `IMP` in the **receiver class's** cache and call it.
6. If no class in the chain implements it, start **dynamic method resolution** and then **forwarding**.

Caches are flushed when method lists change (attaching categories, `class_addMethod`, swizzling), so the next call re-resolves.

### When a method is not found

```mermaid
flowchart TD
  A["No IMP found in class chain"] --> B["resolveInstanceMethod or resolveClassMethod"]
  B -->|"added a method, returned YES"| R["Retry the lookup"]
  B -->|"NO"| C["forwardingTargetForSelector"]
  C -->|"returns another object"| D["Resend the message to that object"]
  C -->|"returns nil"| E["methodSignatureForSelector"]
  E -->|"returns a signature"| F["forwardInvocation with an NSInvocation"]
  E -->|"returns nil"| G["doesNotRecognizeSelector: crash with unrecognized selector"]
```

- **Dynamic resolution** lets a class add an implementation lazily with `class_addMethod`. Core Data uses this idea for `@dynamic` properties.
- **Fast forwarding**, `forwardingTargetForSelector:`, redirects the message to another object, an order of magnitude faster than full forwarding. Good for wrappers and composition.
- **Full forwarding** packages the call into an `NSInvocation` (target, selector, arguments, return value) that you can inspect, modify, send to several targets or drop. It is slow but maximally flexible: proxies, multicast delegates and mocking libraries use it.
- `NSProxy` is a root class designed for this: it implements almost nothing, so nearly every message goes through forwarding.

### Method swizzling

Swizzling replaces the `IMP` behind a selector at runtime, usually to run extra code before or after an existing method you cannot edit (analytics in `viewDidAppear:`, debugging hooks, SDK instrumentation). The runtime functions are `method_exchangeImplementations`, `method_setImplementation`, `class_addMethod` and `class_replaceMethod`.

Doing it correctly requires care:

- **Do it once and early.** `+load` runs before `main` for every class and category that implements it, and `dispatch_once` protects against a second call (for example, a subclass calling `[super load]`).
- **Do not modify the superclass by accident.** If the class only inherits the method, exchanging implementations swaps the **superclass's** method for every subclass. Call `class_addMethod` first: if it succeeds, the class now has its own copy to replace.
- **Keep the original callable.** The common pattern calls `[self xyz_viewDidAppear:animated]` inside the swizzled method, which after the exchange runs the original. Some originals inspect `_cmd`, and with exchange they receive the swizzled selector. Storing the original `IMP` in a function pointer and calling it with the original selector avoids that.
- **Swift needs `@objc dynamic`.** A Swift method is called through its vtable, not `objc_msgSend`, so swizzling the Objective-C entry only affects Objective-C callers unless the method is `dynamic`.

### Associated objects

`objc_setAssociatedObject(object, key, value, policy)` attaches a value to any object, which is how categories and Swift extensions get "stored" properties. The runtime keeps a global hash map from the object to its associations, and sets the `has_assoc` bit in `isa`. When the object deallocates, the runtime removes and releases all its associations. Keys are compared by pointer, so you use the address of a static variable or a selector. Policies mirror property attributes: `RETAIN_NONATOMIC`, `COPY_NONATOMIC`, `RETAIN`, `COPY`, and `ASSIGN`, which is **not** weak: it is an unretained pointer that dangles if the value dies.

### Key-value coding

KVC (`valueForKey:`, `setValue:forKey:`) reads and writes properties by string name. For `valueForKey:@"name"` the default implementation searches, in order, for accessor methods (`getName`, `name`, `isName`, `_name`), then collection accessor patterns, then, if `+accessInstanceVariablesDirectly` returns `YES` (the default), instance variables named `_name`, `_isName`, `name`, `isName`. If all fail it calls `valueForUndefinedKey:`, which throws `NSUnknownKeyException`. Scalars are boxed in `NSNumber` or `NSValue`. Key paths (`address.city`) and collection operators (`@count`, `@sum.price`, `@distinctUnionOfObjects.tag`) build on it.

### Key-value observing internals

KVO is built on the runtime with **isa-swizzling**. The first time an object is observed for a key:

1. Foundation creates (once per class) a dynamic subclass named `NSKVONotifying_ClassName`.
2. In that subclass it overrides the setter of the observed property so it calls `willChangeValueForKey:`, the original setter, then `didChangeValueForKey:`, which notifies observers.
3. It also overrides `class` to return the original class (hiding the trick), `dealloc` for cleanup, and a private `_isKVOA`.
4. It sets the observed object's `isa` to the new subclass.

So `[obj class]` still says `Person`, but `object_getClass(obj)` reveals `NSKVONotifying_Person`. Changes made through the setter (including dot syntax and KVC) notify; direct instance variable writes do not, unless you call `willChange` and `didChange` yourself. Dependent keys are declared with `keyPathsForValuesAffecting<Key>`, and you can turn off automatic notification with `automaticallyNotifiesObserversForKey:`.

### `+load` versus `+initialize`

| | `+load` | `+initialize` |
| --- | --- | --- |
| When | When the image is loaded, before `main` | Lazily, before the first message to the class |
| Called for | Every class **and every category** that implements it | Once per class; if a subclass does not implement it, the superclass's runs again for the subclass |
| Inheritance | Not inherited; superclasses before subclasses, classes before categories | Normal message, so inherited; a category's version replaces the class's |
| Environment | Very early: other classes' `+load` and your C++ static initialisers may not have run yet | Runtime fully set up; thread-safe, blocks other threads messaging the class |
| Cost | Adds to launch time for every launch | Paid on first use |
| Typical use | Swizzling (carefully) | One-time setup of statics; guard with `if (self == [MyClass class])` |

### Why Swift classes are not dynamic by default

Swift uses static dispatch where it can and **vtable** dispatch for overridable class methods: the call site loads a function pointer at a fixed offset in the class metadata and calls it. Protocol requirements go through **witness tables**. Neither involves a selector, a cache or a runtime lookup, and both allow inlining and specialisation when the compiler can see the concrete type (`final`, `private`, whole-module optimisation).

On Apple platforms Swift classes still have Objective-C-compatible metadata, and `NSObject` subclasses are real Objective-C classes. But a method only appears in the Objective-C method list if it is `@objc`, and Swift call sites still use the vtable even then (the exception is an `@objc` member declared in a class extension, which has no vtable slot and uses message dispatch). For members in the class body, only `@objc dynamic` forces Swift callers through `objc_msgSend`, which is why KVO and swizzling need `@objc dynamic`.

## Code examples

### Exploring the class hierarchy at runtime

```objectivec
#import <objc/runtime.h>

void DumpClass(Class cls) {
    unsigned int count = 0;
    Method *methods = class_copyMethodList(cls, &count);
    NSLog(@"%@ has %u instance methods", NSStringFromClass(cls), count);
    for (unsigned int i = 0; i < count; i++) {
        NSLog(@"  %@  %s", NSStringFromSelector(method_getName(methods[i])),
              method_getTypeEncoding(methods[i]));
    }
    free(methods);   // class_copy* functions return malloc'd memory you own

    Class meta = object_getClass(cls);                 // the metaclass
    NSLog(@"metaclass: %@, isMeta=%d", meta, class_isMetaClass(meta));
}
```

### Dynamic method resolution for `@dynamic` properties

```objectivec
#import <objc/runtime.h>

@interface Settings : NSObject
@property (nonatomic, copy, nullable) NSString *theme;
@property (nonatomic, copy, nullable) NSString *language;
@end

@implementation Settings {
    NSMutableDictionary<NSString *, id> *_values;
}
@dynamic theme, language;   // no synthesized accessors: they are resolved at runtime

- (instancetype)init {
    if ((self = [super init])) { _values = [NSMutableDictionary dictionary]; }
    return self;
}

static id SettingsGetter(Settings *self, SEL _cmd) {
    return self->_values[NSStringFromSelector(_cmd)];
}

static NSString *PropertyNameForSetter(NSString *setter) {             // "setTheme:" -> "theme"
    if (setter.length < 5 || ![setter hasPrefix:@"set"] || ![setter hasSuffix:@":"]) return nil;
    NSString *key = [setter substringWithRange:NSMakeRange(3, setter.length - 4)];
    return [[[key substringToIndex:1] lowercaseString] stringByAppendingString:[key substringFromIndex:1]];
}

static void SettingsSetter(Settings *self, SEL _cmd, id value) {
    self->_values[PropertyNameForSetter(NSStringFromSelector(_cmd))] = [value copy];
}

+ (BOOL)resolveInstanceMethod:(SEL)sel {
    NSString *name = NSStringFromSelector(sel);
    NSString *setterKey = PropertyNameForSetter(name);
    if (setterKey && class_getProperty(self, setterKey.UTF8String) != NULL) {
        class_addMethod(self, sel, (IMP)SettingsSetter, "v@:@");
        return YES;
    }
    if (class_getProperty(self, name.UTF8String) != NULL) {          // only declared properties
        class_addMethod(self, sel, (IMP)SettingsGetter, "@@:");
        return YES;
    }
    return [super resolveInstanceMethod:sel];
}

@end
```

The method is added on first use and cached like any other, so the resolution cost is paid once per selector.

### A multicast delegate with full forwarding

```objectivec
@interface MulticastDelegate : NSObject
- (void)addDelegate:(id)delegate;
@end

@implementation MulticastDelegate {
    NSHashTable *_delegates;
}

- (instancetype)init {
    if ((self = [super init])) { _delegates = [NSHashTable weakObjectsHashTable]; }
    return self;
}

- (void)addDelegate:(id)delegate { [_delegates addObject:delegate]; }

- (BOOL)respondsToSelector:(SEL)sel {
    if ([super respondsToSelector:sel]) return YES;
    for (id delegate in _delegates) {
        if ([delegate respondsToSelector:sel]) return YES;
    }
    return NO;
}

- (NSMethodSignature *)methodSignatureForSelector:(SEL)sel {
    NSMethodSignature *signature = [super methodSignatureForSelector:sel];
    if (signature) return signature;
    for (id delegate in _delegates) {
        signature = [delegate methodSignatureForSelector:sel];
        if (signature) return signature;
    }
    return nil;   // nil leads to doesNotRecognizeSelector:
}

- (void)forwardInvocation:(NSInvocation *)invocation {
    for (id delegate in _delegates.allObjects) {          // strong snapshot
        if ([delegate respondsToSelector:invocation.selector]) {
            [invocation invokeWithTarget:delegate];
        }
    }
}

@end

// scrollView.delegate = (id<UIScrollViewDelegate>)multicast;  now several objects receive scroll callbacks
// Keep a strong reference to multicast (delegate is weak), and add the delegates before assigning it:
// UIKit caches which optional methods the delegate responds to.
```

This only makes sense for `void` delegate methods: with several targets, a return value would come from whichever ran last.

### Swizzling the safe way

```objectivec
#import <objc/runtime.h>

typedef void (*ViewDidAppearIMP)(UIViewController *, SEL, BOOL);
static ViewDidAppearIMP OriginalViewDidAppear;

static void Tracking_viewDidAppear(UIViewController *self, SEL _cmd, BOOL animated) {
    OriginalViewDidAppear(self, _cmd, animated);           // original IMP, original _cmd
    [ScreenTracker trackAppearanceOf:self];
}

@implementation UIViewController (Tracking)

+ (void)load {
    static dispatch_once_t onceToken;
    dispatch_once(&onceToken, ^{
        Class cls = [UIViewController class];
        SEL selector = @selector(viewDidAppear:);
        Method method = class_getInstanceMethod(cls, selector);

        // Make sure UIViewController has its own entry before replacing it,
        // so a superclass implementation is never modified by accident.
        if (class_addMethod(cls, selector, (IMP)Tracking_viewDidAppear, method_getTypeEncoding(method))) {
            OriginalViewDidAppear = (ViewDidAppearIMP)method_getImplementation(method);   // inherited IMP
        } else {
            OriginalViewDidAppear = (ViewDidAppearIMP)method_setImplementation(method, (IMP)Tracking_viewDidAppear);
        }
    });
}

@end
```

`method_setImplementation` returns the previous `IMP` atomically, and the original is always called with the original selector, which avoids the `_cmd` problem of the exchange pattern.

### Associated objects in Swift

```swift
import ObjectiveC
import UIKit

// The key's address is what matters. nonisolated(unsafe) because it is never mutated.
nonisolated(unsafe) private var screenNameKey: UInt8 = 0

extension UIViewController {
    var screenName: String? {
        get { objc_getAssociatedObject(self, &screenNameKey) as? String }
        set {
            objc_setAssociatedObject(self, &screenNameKey, newValue,
                                     .OBJC_ASSOCIATION_COPY_NONATOMIC)
        }
    }
}
```

### Watching KVO's isa-swizzle

```objectivec
@interface Person : NSObject
@property (nonatomic, copy) NSString *name;
@end
@implementation Person
@end

Person *person = [Person new];
NSLog(@"%@ / %@", [person class], object_getClass(person));    // Person / Person

[person addObserver:observer forKeyPath:@"name" options:NSKeyValueObservingOptionNew context:NULL];
NSLog(@"%@ / %@", [person class], object_getClass(person));    // Person / NSKVONotifying_Person

[person removeObserver:observer forKeyPath:@"name"];
```

In Swift, the block-based API returns a token that stops observing when it is released:

```swift
final class Upload: NSObject {
    @objc dynamic var progress: Double = 0   // @objc dynamic: setter must go through objc_msgSend
}

let upload = Upload()
let token = upload.observe(\.progress, options: [.new]) { _, change in
    print("progress", change.newValue ?? 0)
}
upload.progress = 0.5        // prints "progress 0.5"
token.invalidate()
```

## Pitfalls and interview traps

> [!TRAP]
> "`[obj class]` tells you the real class." KVO overrides `class` to hide its dynamic subclass, and `NSProxy` subclasses can forward it. `object_getClass(obj)` reads `isa` and tells the truth.

> [!TRAP]
> `[[NSArray array] isMemberOfClass:[NSArray class]]` is `NO`. Foundation collections are class clusters: the object is a private subclass such as `__NSArray0` or `__NSArrayI`. Use `isKindOfClass:` for type checks.

> [!WARNING]
> Exchanging implementations for a method the class only inherits swaps the superclass's method, changing behaviour for every sibling class. Always `class_addMethod` first, or use `method_setImplementation` on a method you have confirmed the class defines.

> [!TRAP]
> "Marking a Swift method `@objc` lets you swizzle it." `@objc` adds an Objective-C entry point, but Swift callers still use the vtable. Only `@objc dynamic` routes Swift calls through `objc_msgSend`.

> [!WARNING]
> `OBJC_ASSOCIATION_ASSIGN` is not a weak reference. If the associated object dies, the association holds a dangling pointer. For a weak association, store a small wrapper object with a `weak` property under a retain policy.

> [!TRAP]
> "KVO notices any change to the property." It only notices changes made through the KVO-compliant setter or KVC. Writing the instance variable directly, or mutating the contents of a collection property, sends nothing unless you use the mutable collection proxies or call `willChange` and `didChange`.

> [!WARNING]
> `+load` runs for every launch, before `main`, on the main thread. Heavy work there shows up directly in launch time, and the order between classes in different images is not something to rely on.

## Interview questions

### Q1. Walk me through what happens when you call `[view setNeedsLayout]`.

The compiler emits `objc_msgSend(view, @selector(setNeedsLayout))`. At runtime `objc_msgSend` checks for `nil` (return zero if so) and for a tagged pointer, then loads the object's `isa` and masks out the class pointer. It hashes the selector into that class's method cache. On a hit, it tail-jumps to the cached `IMP`, a plain C function receiving `self`, `_cmd` and the arguments.

On a miss it takes the slow path: realise and, if needed, initialise the class (this is where `+initialize` runs), search the class's method lists, then walk up superclasses checking their caches and method lists. When it finds the implementation, it inserts it into the receiver class's cache so the next call is fast, and calls it. If nothing implements the selector, it goes through dynamic method resolution and forwarding, and finally `doesNotRecognizeSelector:` raises "unrecognized selector sent to instance".

The hot path is a few dozen instructions, which is why message sending is cheap in practice despite being dynamic.

### Q2. What is a metaclass? What do these lines print?

```objectivec
Class cls = [NSObject class];
Class meta = object_getClass(cls);
NSLog(@"%d", class_isMetaClass(meta));
NSLog(@"%d", object_getClass(meta) == meta);
NSLog(@"%d", class_getSuperclass(meta) == cls);
```

All three print `1`.

A class is an object, so it needs an `isa`; that `isa` points to its metaclass, which stores the class methods. Every class has one metaclass, and the metaclass hierarchy parallels the class hierarchy. At the root, the root metaclass's `isa` points to itself (second line), and its superclass is the root class `NSObject` (third line). That last link is why you can send `NSObject` instance methods, such as `respondsToSelector:` or `performSelector:`, to class objects: lookup on a class object walks the metaclass chain and ends in `NSObject`'s instance methods.

### Q3. What is the difference between `SEL`, `IMP` and `Method`?

A `SEL` is the method's name, interned by the runtime so that equal names are the same pointer everywhere in the process. It carries no type information and no class. An `IMP` is the implementation: a C function pointer whose first two parameters are `self` and `_cmd`. A `Method` is the runtime's record tying a `SEL` to an `IMP` plus a type encoding string describing the argument and return types.

Message sending maps a `SEL` to an `IMP` for a given class. Swizzling changes which `IMP` a class's `Method` holds. Fetching an `IMP` with `methodForSelector:` and calling it directly skips the lookup, which old code used for tight loops; you must cast it to the correct function type, including `self` and `_cmd`, or the call is undefined behaviour.

Because a `SEL` has no type, two unrelated classes declaring the same selector with different argument types can confuse the compiler when the receiver is `id`.

### Q4. What happens when an object receives a message it does not implement?

The runtime gives it three chances before crashing:

1. **Dynamic method resolution**: `+resolveInstanceMethod:` (or `+resolveClassMethod:`) is called. If it adds an implementation with `class_addMethod` and returns `YES`, the lookup is retried.
2. **Fast forwarding**: `-forwardingTargetForSelector:`. Returning another object resends the same message to it. This is slower than a normal send, but still cheap.
3. **Full forwarding**: `-methodSignatureForSelector:` must return a signature, then `-forwardInvocation:` receives an `NSInvocation` it can inspect, modify, redirect, send to many targets, or swallow.
4. If none of these handles it, `-doesNotRecognizeSelector:` raises `NSInvalidArgumentException` with "unrecognized selector sent to instance".

Real uses: `@dynamic` accessors (resolution), wrappers that expose an inner object's API (fast forwarding), proxies, multicast delegates and mocks (full forwarding).

### Q5. When would you use `forwardingTargetForSelector:` instead of `forwardInvocation:`?

Use `forwardingTargetForSelector:` when the whole message should go unchanged to exactly one other object, for example a decorator that adds a few methods and passes everything else to the wrapped object. The runtime just resends the message to the returned object; no `NSInvocation` is created, so it costs far less than full forwarding.

Use `forwardInvocation:` when you need to do something with the call itself: send it to several targets (multicast delegate), change arguments, record it (undo, mocking), delay it to another thread, or decide per call whether to drop it. The price is building an `NSInvocation` and a method signature for every call, which is an order of magnitude slower, and you must implement `methodSignatureForSelector:` correctly or the forward fails. `NSProxy` subclasses typically implement full forwarding for everything.

### Q6. How do you swizzle a method correctly?

Steps I follow:

1. Do it in `+load` of a category, wrapped in `dispatch_once`, so it happens exactly once before any instance is used.
2. Get the `Method` for the original selector on the exact class you mean.
3. Call `class_addMethod` with the new implementation first. If it succeeds, the class only inherited the method, and now has its own entry; keep the inherited `IMP` as the original. If it fails, the class defines the method; replace it with `method_setImplementation`, which returns the original `IMP` atomically.
4. Store the original `IMP` in a typed function pointer and call it from the replacement with the original `_cmd`. The older exchange pattern (`method_exchangeImplementations` and calling `[self xyz_method]`) works, but the original receives the swizzled selector as `_cmd`, which breaks code that inspects it.
5. Always call the original, unless the whole point is to replace behaviour.

For Swift, the target must be `@objc dynamic`, or Swift callers will bypass the swizzle.

### Q7. What are the risks of swizzling, and when is it acceptable?

Risks:

- **Global effect**: it changes behaviour for every instance in the process, including SDK and system code paths you did not test.
- **Order and conflicts**: two libraries swizzling the same method stack up in load order, which can change between builds; one may not call the original.
- **Fragility**: Apple can rename, restructure or stop calling the method in a new OS version; private methods are worse.
- **Debuggability**: backtraces show unexpected frames, and new team members cannot see the behaviour by reading the class.
- **Superclass accidents and `_cmd` issues** if done incorrectly, and `+load` launch-time cost.

It is acceptable for debug tooling (leak trackers, layout debugging), for SDKs that must instrument apps without code changes (analytics and crash reporting do this), and as a temporary workaround for a system bug with a tracked removal. In app code I prefer explicit alternatives: a base class or composition, delegate proxies, `UIViewController` lifecycle observation through a container, or the responder chain.

> [!SENIOR]
> In a code review I ask "what happens when two of these exist?" and "how do we turn it off?". Every swizzle should be isolated in one file, behind a flag, call the original, and have a test that fails if the original method disappears in a new SDK.

### Q8. How do associated objects work, and when are they released?

`objc_setAssociatedObject(object, key, value, policy)` stores `value` in a global, lock-protected hash map from objects to their association tables, keyed by the `key` pointer. The policy says whether the value is retained or copied, and whether access is atomic. The runtime sets a flag in the object's `isa`, and when the object deallocates, the runtime removes all its associations and releases the values. You do not need to clean up manually.

Key choice matters because keys compare by address: use the address of a `static` variable, or a selector such as `@selector(myProperty)`. In Swift, use the address of a private global (`&key`), which under Swift 6 needs `nonisolated(unsafe)` because it is a mutable global, even if you never write to it.

Watch out for `OBJC_ASSOCIATION_ASSIGN`, which is unretained but **not** zeroing, and for cycles: retaining a closure that captures the owner creates the same cycle as a stored property would.

### Q9. How does KVO work internally? What does this print?

```objectivec
[person addObserver:self forKeyPath:@"name" options:0 context:NULL];
NSLog(@"%@ %@", [person class], object_getClass(person));
```

It prints `Person NSKVONotifying_Person`.

When an object is first observed, Foundation creates a subclass of its class named `NSKVONotifying_` plus the class name, and changes the object's `isa` to that subclass (isa-swizzling). The subclass overrides the setter for each observed key so it calls `willChangeValueForKey:`, then the original setter, then `didChangeValueForKey:`, which delivers notifications to registered observers. It also overrides `class` to return the original class, so `[person class]` hides the trick, while `object_getClass` reads the real `isa`.

Consequences: only changes through the setter or KVC notify; direct ivar writes do not. In Swift, the property must be `@objc dynamic` so Swift's own calls go through the overridden setter. The observation API `observe(\.keyPath)` returns an `NSKeyValueObservation` that stops observing when invalidated or deallocated.

### Q10. How does KVC look up a key, and why is it risky?

For `valueForKey:@"name"`, the default `NSObject` implementation tries accessor methods first (`getName`, `name`, `isName`, `_name`), then indexed collection accessors (`countOfName` and friends), then, if `+accessInstanceVariablesDirectly` returns `YES`, instance variables `_name`, `_isName`, `name`, `isName`. Failing all, it calls `valueForUndefinedKey:`, which throws `NSUnknownKeyException`. Setting works similarly, and `setNilValueForKey:` handles `nil` for scalar properties.

It is powerful (bindings, collection operators like `@sum.price`, generic serialisers) but risky: keys are strings, so typos and renames are runtime crashes; it can reach private instance variables, which is fragile and, against system classes, may break with any OS update; and it boxes scalars. A classic crash is a storyboard outlet connection left pointing to a removed property, which is a KVC `setValue:forUndefinedKey:` exception at load time. In Swift, `KeyPath` covers most of these uses with compile-time checking.

### Q11. Compare `+load` and `+initialize`.

`+load` is called by the runtime for every class and every category that implements it, when its image is loaded, before `main`. It is not inherited: each implementation is called exactly once, superclasses before subclasses and classes before their categories. Since it runs during launch with only part of the program loaded, it should do almost nothing; its legitimate use is swizzling.

`+initialize` is sent lazily, the first time the class receives a message. It is a normal message, so it is inherited: if `Subclass` does not implement it, `Superclass`'s implementation runs a second time on behalf of `Subclass`, which is why implementations guard with `if (self == [MyClass class])`. A category's `+initialize` replaces the class's. The runtime makes it thread-safe: other threads messaging the class wait until it finishes.

Prefer `+initialize` (or a `dispatch_once` static) for one-time setup, because it does not add to every launch. Swift classes do not allow overriding `initialize`; use static stored properties, which are lazily and atomically initialised.

### Q12. What is the difference between `isKindOfClass:`, `isMemberOfClass:` and `respondsToSelector:`?

`isKindOfClass:` returns `YES` if the receiver is an instance of the class or any subclass. `isMemberOfClass:` returns `YES` only for that exact class. `respondsToSelector:` asks whether the object can handle a message, including through dynamic resolution or forwarding if the class overrides it (proxies do).

Class clusters make `isMemberOfClass:` almost always the wrong choice: `[[NSArray array] isMemberOfClass:[NSArray class]]` is `NO` because the object is a private subclass, and `[@"x" isMemberOfClass:[NSString class]]` is `NO` too. KVO changes what `object_getClass` returns, but `class` and `isMemberOfClass:` are unaffected because KVO overrides `class`, and `isKindOfClass:` still works because the KVO class is a subclass.

In practice, prefer `respondsToSelector:` for optional protocol methods and capability checks, `isKindOfClass:` for type checks, and `conformsToProtocol:` for protocol checks, which only reports declared conformance, not whether the methods are implemented.

### Q13. Why are Swift classes not dynamic by default, and what do `@objc` and `dynamic` change?

Swift prefers dispatch the compiler can reason about. Calls on structs, enums, `final` classes and non-overridden private methods are **static**: a direct call that can be inlined. Overridable class methods use **vtable** dispatch: load a function pointer at a fixed offset in the class metadata and call it. Protocol requirements use **witness tables**. None of these involve selector lookup, and all allow the optimiser to specialise and devirtualise.

`@objc` makes a member visible to the Objective-C runtime: it gets a selector, a method list entry and a thunk, so Objective-C code, selectors, `#selector` and `respondsToSelector:` work. Swift callers still use the vtable. `dynamic` (in practice `@objc dynamic`) makes Swift callers use `objc_msgSend` too, so runtime changes such as KVO's setter override or swizzling are seen by everyone. The cost is losing inlining and devirtualisation for that member.

Since Swift 4, `@objc` is no longer inferred for `NSObject` subclass members, which shrank binaries; you add it where you need it or use `@objcMembers` on the class.

### Q14. How expensive is `objc_msgSend`, and how can you avoid it in hot code?

A cache hit costs roughly a few nanoseconds: a handful of loads, a hash, a compare and a jump. That is slower than a direct or vtable call mainly because the compiler cannot inline across it, so the bigger loss is the missed optimisation, not the lookup. A cache miss costs much more but happens once per selector per class until caches are flushed.

Options when profiling shows message sends matter:

- Move the hot loop into C or Swift operating on plain data.
- Cache the `IMP` with `methodForSelector:` and call it as a typed function pointer (old but valid).
- Mark Objective-C methods `__attribute__((objc_direct))` (Clang, Xcode 12+), or a whole `@implementation` with `objc_direct_members`: the method is compiled as a direct C function call, invisible to the runtime, which also saves metadata size. Direct methods cannot be overridden, swizzled, called via `performSelector:` or KVO-observed.
- In Swift, avoid `dynamic` and `@objc` on hot members and mark classes `final`.

For almost all UI code, message sending is not a bottleneck and none of this is needed.

### Q15. Your team wants automatic screen-view analytics for every view controller. Would you swizzle `viewDidAppear:`?

I would consider it, but not as the first choice for our own code. Swizzling gives full coverage with no code changes, including view controllers from libraries, which is why analytics SDKs do it. The downsides are global, hidden behaviour, interaction with other SDKs that swizzle the same method, and no type-safe way to give each screen a meaningful name.

Alternatives I would compare:

- A shared base class or a small protocol (`TrackableScreen` with a `screenName`) adopted by feature screens, with tracking in one place. Explicit and testable, but misses screens that do not adopt it.
- Tracking at the navigation layer: a coordinator or router that knows each destination already logs transitions, with semantic names instead of class names.
- For SwiftUI, a view modifier applied to destinations.

If we did swizzle, I would follow the safe pattern (`class_addMethod` first, keep and call the original `IMP` with the original selector), keep it in one file behind a remote flag, ignore container controllers (`UINavigationController`, `UITabBarController`) and private system controllers by default, and add a test confirming the swizzle installed.

## Problem solving

### Problem 1: Write a weak timer proxy using forwarding

`NSTimer` and `CADisplayLink` retain their target. Write an `NSProxy` subclass that holds the real target weakly and forwards every message to it, so a view controller can be the effective target without a retain cycle.

#### Solution

```objectivec
@interface WeakProxy : NSProxy
+ (instancetype)proxyWithTarget:(id)target;
@property (nonatomic, weak, readonly) id target;
@end

@implementation WeakProxy

+ (instancetype)proxyWithTarget:(id)target {
    WeakProxy *proxy = [WeakProxy alloc];      // NSProxy has no init
    proxy->_target = target;
    return proxy;
}

// Fast path: when the target is alive, resend the message straight to it.
- (id)forwardingTargetForSelector:(SEL)selector {
    return self.target;
}

// Slow path, reached only when the target is nil: swallow the message instead of crashing.
- (NSMethodSignature *)methodSignatureForSelector:(SEL)selector {
    return [NSObject instanceMethodSignatureForSelector:@selector(init)];
}

- (void)forwardInvocation:(NSInvocation *)invocation {
    void *nullPointer = NULL;
    [invocation setReturnValue:&nullPointer];
}

- (BOOL)respondsToSelector:(SEL)selector {
    return [self.target respondsToSelector:selector];
}

@end

// Usage
self.timer = [NSTimer scheduledTimerWithTimeInterval:1.0
                                              target:[WeakProxy proxyWithTarget:self]
                                            selector:@selector(tick:)
                                            userInfo:nil
                                             repeats:YES];
// dealloc can now run, and should call [self.timer invalidate].
```

The timer retains the proxy, the proxy holds the controller weakly, so the controller can be deallocated and invalidate the timer. When the target is alive, `forwardingTargetForSelector:` keeps the forward cheap. When it is `nil`, `forwardingTargetForSelector:` returns `nil`, so the runtime falls back to full forwarding, which returns a harmless dummy signature and drops the call instead of crashing.

### Problem 2: Implement a minimal KVO by hand

Without using Foundation's KVO, write a function `ObserveSetter(id object, NSString *key, void (^handler)(id newValue))` that makes the given object call `handler` whenever its setter for `key` (an object-typed property) is called, using a dynamic subclass, as KVO does. Keep it to one observer per object for simplicity.

#### Solution

```objectivec
#import <objc/runtime.h>
#import <objc/message.h>

static const void *HandlerKey = &HandlerKey;

static void ObservedSetter(id self, SEL _cmd, id newValue) {
    // Call the original setter on the real superclass (the class before we swizzled isa).
    struct objc_super superInfo = { self, class_getSuperclass(object_getClass(self)) };
    ((void (*)(struct objc_super *, SEL, id))objc_msgSendSuper)(&superInfo, _cmd, newValue);

    void (^handler)(id) = objc_getAssociatedObject(self, HandlerKey);
    if (handler) handler(newValue);
}

static Class ObservedClassGetter(id self, SEL _cmd) {
    return class_getSuperclass(object_getClass(self));   // hide the subclass, like KVO does
}

void ObserveSetter(id object, NSString *key, void (^handler)(id newValue)) {
    NSString *setterName = [NSString stringWithFormat:@"set%@%@:",
                            [[key substringToIndex:1] uppercaseString], [key substringFromIndex:1]];
    SEL setter = NSSelectorFromString(setterName);
    Class original = object_getClass(object);
    NSString *subclassName = [@"Observed_" stringByAppendingString:NSStringFromClass(original)];
    Class subclass = NSClassFromString(subclassName);

    if (!subclass) {
        subclass = objc_allocateClassPair(original, subclassName.UTF8String, 0);
        Method classMethod = class_getInstanceMethod(original, @selector(class));
        class_addMethod(subclass, @selector(class), (IMP)ObservedClassGetter,
                        method_getTypeEncoding(classMethod));
        objc_registerClassPair(subclass);
    }

    Method setterMethod = class_getInstanceMethod(original, setter);
    NSCAssert(setterMethod != NULL, @"No setter for key %@", key);
    class_addMethod(subclass, setter, (IMP)ObservedSetter, method_getTypeEncoding(setterMethod));

    objc_setAssociatedObject(object, HandlerKey, handler, OBJC_ASSOCIATION_COPY_NONATOMIC);
    object_setClass(object, subclass);                      // isa-swizzle this one instance
}
```

This mirrors Foundation's approach: one dynamic subclass per observed class, a setter override that calls `super` through `objc_msgSendSuper` and then notifies, a `class` override that hides the subclass, and `object_setClass` on the observed instance only. Real KVO adds thread safety, multiple observers, change dictionaries, dependent keys, scalar setters and cleanup on removal. `objc_msgSendSuper` must be cast to the exact function type before calling, because it is declared without a usable prototype.

## Recap

- Objects point to classes through `isa`, classes point to metaclasses; class methods live in the metaclass; the root metaclass points to itself and inherits from `NSObject`.
- `objc_msgSend`: `nil` check, tagged pointer check, `isa`, per-class cache, then slow lookup up the superclass chain, then resolution and forwarding.
- Forwarding order: `resolveInstanceMethod:`, `forwardingTargetForSelector:`, `methodSignatureForSelector:` plus `forwardInvocation:`, `doesNotRecognizeSelector:`.
- Swizzle once in `+load` with `dispatch_once`, `class_addMethod` first, keep and call the original `IMP` with the original selector; treat it as a last resort in app code.
- Associated objects live in a global table and are released at dealloc; `ASSIGN` is not weak.
- KVO isa-swizzles to `NSKVONotifying_Class`, overrides setters and `class`; only setter and KVC changes notify.
- `+load` runs for every class and category before `main`; `+initialize` runs lazily, once per class, and is inherited.
- Swift uses static, vtable and witness-table dispatch; `@objc` exposes, `dynamic` makes Swift callers use `objc_msgSend`.
