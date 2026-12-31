---
title: Java Essentials for Kotlin Developers
summary: "Reading and reasoning about legacy Java on Android: static and final, access modifiers, inner classes and the leaks they cause, interfaces, checked exceptions, try-with-resources, Object methods, Strings, boxing, pass-by-value, switch and the traps of converting Java to Kotlin."
level: core
tags: [android, java, kotlin, jvm, inner-classes, exceptions, strings, boxing, migration]
checked: 2026-12-23
---

## Overview

Most Android interviews in 2026 are Kotlin interviews, but Java still turns up in three ways. First, almost every app older than a few years has Java in it: a networking layer, a custom View, an old SDK wrapper, a module nobody has migrated. You are expected to read it fluently and change it safely. Second, Kotlin compiles to the same JVM bytecode, so Java concepts (static initialisation, the `Object` contract, boxing, the string pool, inner class references) explain Kotlin behaviour that otherwise looks magical. Third, interviewers like Java questions because they separate people who know the platform from people who know one syntax.

This page covers the Java you need to read legacy code and explain the JVM underneath Kotlin. It does not repeat the language features Kotlin topics own. Interop annotations such as `@JvmStatic` live in **Java & Kotlin Interop**, collections and generics in **Java Collections, equals/hashCode & Generics**, threads and `volatile` in **Java Threads, Executors & the Memory Model**, and records, streams and desugaring in **Modern Java Features & Desugaring**.

The questions you should expect: "Why does a non-static Handler leak an Activity?", "What is the difference between a static nested class and an inner class?", "Why does `Integer a = 128; a == b` print false?", "Is Java pass-by-reference?", "Why does Kotlin not have checked exceptions, and what breaks when Java calls Kotlin?", and "What goes wrong when you run the Java-to-Kotlin converter on a large class?"

## How it works under the hood

### Classes, files and initialisation

A Java source file may hold at most one top-level `public` class, and its name must match the file name. Everything lives inside a class: there are no top-level functions, so utility code becomes `final` classes with `static` methods and a private constructor (`TextUtils`, `Objects`, `Collections`).

Class initialisation is lazy. The JVM (and ART) runs a class's static initialiser (`<clinit>`, made of `static` field initialisers and `static {}` blocks in source order) the first time the class is actively used: an instance is created, a static method is called, or a non-constant static field is read or written. Reading a compile-time constant (`static final int MAX = 10`) does not trigger initialisation because `javac` inlines the value into the caller.

Instance construction runs in a fixed order:

1. The superclass constructor runs first (explicitly via `super(...)` or implicitly).
2. Instance field initialisers and instance initialiser blocks run, in source order.
3. The rest of the constructor body runs.

That order is the root of a classic bug: a superclass constructor that calls an overridable method sees subclass fields that are not yet initialised. The same happens in Kotlin when an `open` class calls an `open` member from `init`, which is why the IDE warns about it.

```mermaid
flowchart TD
  A["new Child()"] --> B["Child constructor starts"]
  B --> C["super() runs Parent constructor"]
  C --> D["Parent calls overridable describe()"]
  D --> E["Child.describe() runs, Child fields still default: null, 0, false"]
  E --> F["Child field initialisers run"]
  F --> G["Rest of Child constructor body runs"]
```

### Access modifiers: Java versus Kotlin

| Modifier | Java meaning | Kotlin equivalent | Note |
| --- | --- | --- | --- |
| `public` | Everywhere | `public` (the default) | Kotlin's default is public, Java's is package-private |
| `protected` | Subclasses **and the same package** | `protected` (subclasses only) | Java code in the same package can call a Kotlin `protected` member, Kotlin code cannot |
| none (package-private) | Same package only | No equivalent | Kotlin code in the same package can still see Java package-private members |
| `private` | Same top-level class, including nested classes | `private` (class or file) | Java nested classes see each other's privates through synthetic accessors or nestmates |
| none | n/a | `internal` (same module) | Compiles to `public` with a mangled name, see the interop topic |

Two details matter in reviews. Java has no module visibility, so "internal" Java APIs are usually package-private, which forces tests into the same package. And Kotlin's `internal` is public in bytecode, so Java code in another module can call it if it uses the mangled name.

### `final`, `static` and Kotlin's defaults

- `final` on a class: cannot be subclassed. Kotlin classes are final by default and need `open`.
- `final` on a method: cannot be overridden. Kotlin members are final by default; an `override` is open unless marked `final override`.
- `final` on a field or local: assigned exactly once. Kotlin's `val`. A `final` reference does not make the object immutable: `final List<String> items` can still be mutated.
- `static` on a field or method: belongs to the class, not an instance. Kotlin has no `static` keyword; it uses top-level declarations, `object` and `companion object`, plus `const val` for compile-time constants.
- `static final` fields of primitive or `String` type initialised with a constant expression are **compile-time constants** and are inlined into every caller. Changing the value in a library without recompiling the callers leaves them using the old value. Kotlin's `const val` has the same property.

### Nested, inner, local and anonymous classes

Java has four kinds of classes declared inside another:

| Kind | Declaration | Holds a reference to the outer instance? | Kotlin equivalent |
| --- | --- | --- | --- |
| Static nested | `static class Row {}` | No | `class Row` (Kotlin nested classes are static by default) |
| Inner | `class Row {}` | Yes, a synthetic field `this$0` | `inner class Row` |
| Local | `class Row {}` inside a method | Yes if declared in an instance method | Local class |
| Anonymous | `new Runnable() { ... }` | Yes if created in an instance context | `object : Runnable { ... }` (captures only what it uses) |

An inner class compiles to a separate class file (`Outer$Inner.class`) with a constructor that takes the outer instance as a hidden first parameter and stores it in `this$0`. That reference is what lets the inner class call outer methods. It is also what leaks. Newer `javac` versions (JDK 18 onwards) can omit the field when the inner class never touches the outer instance, but code that leaks almost always uses it (it calls a method on the Activity), so treat the reference as always there.

Java lambdas are different from anonymous classes: a lambda captures `this` only if its body uses an instance member, and it compiles to an `invokedynamic` call site (which D8 desugars into a synthetic class on Android). Kotlin lambdas and `object :` expressions also capture only what they use.

### The classic Handler leak

A `Handler` subclass declared as an inner class of an Activity, used with `postDelayed`, creates this reference chain:

```mermaid
flowchart LR
  A["Main thread Looper"] --> B["MessageQueue"]
  B --> C["Message, delayed 60 s"]
  C -->|"target"| D["Handler, inner class"]
  D -->|"this$0"| E["Activity, already destroyed"]
  E --> F["View tree, Bitmaps, Context"]
```

The `Looper` of the main thread lives as long as the process and is reachable from a GC root. While the delayed `Message` sits in the queue, the destroyed Activity and its whole view hierarchy cannot be collected. Lint's `HandlerLeak` check ("This Handler class should be static or leaks might occur") catches Handlers built without an explicit `Looper`; one built with `Looper.getMainLooper()` leaks the same way without a warning. The fix is a static nested class holding a `WeakReference` to the Activity, plus removing callbacks in `onDestroy`. In modern Kotlin you rarely write a `Handler` at all: `lifecycleScope.launch { delay(60_000); ... }` is cancelled with the lifecycle. The full catalogue of leaks is in **Memory Leaks & LeakCanary**.

### Interfaces and abstract classes

Since Java 8, interfaces can have `default` and `static` methods, and since Java 9, `private` methods. They still cannot hold instance state: no instance fields, only `public static final` constants.

| | Interface | Abstract class |
| --- | --- | --- |
| Instance state | No (constants only) | Yes |
| Constructors | No | Yes |
| Multiple inheritance | A class implements many | A class extends one |
| Method bodies | `default`, `static`, `private` (Java 9+) | Any |
| Typical Android use | Listeners, callbacks, repository contracts | `BaseActivity`, `RecyclerView.Adapter`, template methods |

On Android, `default` and `static` interface methods are native from API 24. For a lower `minSdk`, D8 desugars them by moving bodies into a companion class. Kotlin interfaces compile to Java default methods (the `-jvm-default=enable` mode is the default in current Kotlin), with compatibility `DefaultImpls` bridges kept for older Kotlin callers.

A Java interface with exactly one abstract method is a **functional interface** (SAM): Kotlin lambdas convert to it automatically. A Kotlin interface gets that conversion only if it is declared `fun interface`.

### Exceptions: checked versus unchecked

```mermaid
flowchart TD
  T["Throwable"] --> E["Error: OutOfMemoryError, StackOverflowError"]
  T --> X["Exception: checked"]
  X --> IO["IOException, InterruptedException, ParseException"]
  X --> R["RuntimeException: unchecked"]
  R --> N["NullPointerException, IllegalStateException, IllegalArgumentException"]
```

- **Checked** exceptions are `Exception` subclasses that are not `RuntimeException`. The Java compiler forces callers to catch them or declare them with `throws`.
- **Unchecked** exceptions are `RuntimeException` and `Error` subclasses. No declaration required.
- Kotlin has no checked exceptions. It can throw and catch them, but the compiler never forces you to. When Java calls a Kotlin function that throws `IOException`, Java cannot write `catch (IOException e)` unless the Kotlin function is annotated `@Throws(IOException::class)`: javac rejects catching a checked exception the try block cannot throw.

Checked exceptions are enforced only by `javac`. The bytecode has no such rule, which is why Kotlin, and Java code using tricks like "sneaky throw", can throw a checked exception from a method that does not declare it.

`finally` always runs when the try block exits normally or by exception, but a `return` inside `finally` **replaces** the try block's return value and **swallows** any exception in flight. It does not run if the process is killed or `System.exit` is called.

### try-with-resources

```java
try (InputStream in = new FileInputStream(file);
     BufferedReader reader = new BufferedReader(new InputStreamReader(in))) {
    return reader.readLine();
}
```

Any object implementing `AutoCloseable` can be declared in the resource list. The compiler generates a `finally` that closes resources in **reverse order of declaration**, null-checks them, and, if both the body and `close()` throw, keeps the body's exception as primary and attaches the close exception with `addSuppressed`. Before Java 7, the `close()` exception in a hand-written `finally` would replace the real error.

On Android, `Throwable.addSuppressed` is native from API 19 and D8 desugars try-with-resources for older targets. Kotlin's equivalent is the `use {}` extension on `Closeable` and `AutoCloseable`, which also preserves suppressed exceptions.

### The methods every object inherits

| Method | Contract or behaviour | Android relevance |
| --- | --- | --- |
| `equals(Object)` | Default is identity (`==`) | Override with `hashCode`, see the collections topic |
| `hashCode()` | Default is identity-based; must agree with `equals` | Keys in `HashMap` and `HashSet` |
| `toString()` | Default `ClassName@hex hash` | Logging; data classes generate a readable one |
| `getClass()` | Runtime class | `::class.java` in Kotlin |
| `clone()` | Shallow copy, needs `Cloneable`, protected by default | Avoid; prefer copy constructors or `copy()` |
| `finalize()` | Called by GC before reclaiming, unreliable | Deprecated for removal since Java 18; never rely on it |
| `wait()`, `notify()`, `notifyAll()` | Monitor condition operations | Threads topic; rarely written by hand today |

Kotlin's `Any` exposes only `equals`, `hashCode` and `toString`. The other methods still exist on the object; you reach them by casting to `java.lang.Object` when you truly need `wait`/`notify`.

### Strings: immutability, the pool and `==`

A `String` is immutable: every "modification" creates a new object. That makes strings safe to share across threads, safe as `HashMap` keys (the hash is computed once and cached), and safe for security checks (a path validated cannot change underneath you).

String **literals** and compile-time constant expressions are interned: the same literal anywhere in the app refers to one object in the string pool. Strings built at run time (concatenation with a variable, `new String(...)`, `StringBuilder.toString()`, reading from JSON) are new objects unless you call `intern()`.

```java
String a = "hello";
String b = "hel" + "lo";        // constant expression, folded at compile time
String c = new String("hello"); // new object on the heap
String part = "hel";
String d = part + "lo";         // built at run time

a == b   // true: same pooled object
a == c   // false: different objects
a == d   // false: built at run time
a.equals(d) // true
```

In Kotlin, `==` calls `equals`, so this trap disappears for Kotlin code, and `===` is identity. In Java, `==` on objects is identity, which is why `if (status == "OK")` sometimes works in a test (both literals) and fails in production (the value came from the network).

Java strings are UTF-16: `length()` counts code units, not characters. An emoji outside the Basic Multilingual Plane is two `char`s, so `substring` by index can split it. Kotlin strings are the same `java.lang.String` and have the same behaviour.

String concatenation in a loop copies all the accumulated text into a new `String` on every iteration, which is quadratic. Use one `StringBuilder` (Kotlin: `buildString {}`).

### Autoboxing and the Integer cache

Java primitives (`int`, `long`, `boolean`, `char`, `double`, ...) are not objects. Collections and generics need objects, so the compiler **autoboxes** (`Integer.valueOf(x)`) and **unboxes** (`x.intValue()`) automatically.

Two consequences:

- `Integer.valueOf` returns cached instances for values from -128 to 127 (the Java Language Specification requires at least that range; HotSpot can widen the upper bound with a flag). Outside the cache each boxing creates a new object, so `==` on two `Integer`s compares identity and gives different results for 127 and 128. `Long`, `Short`, `Byte` and `Character` (0 to 127) have similar caches; `Float` and `Double` do not.
- Unboxing `null` throws `NullPointerException`. `int count = map.get(key);` crashes when the key is missing. In Kotlin, a Java `Integer` arrives as a platform type `Int!` and assigning it to `Int` performs the same unboxing.

In Kotlin, `Int` compiles to a primitive `int` where possible and to `Integer` when nullable (`Int?`), used as a generic type argument (`List<Int>`) or stored as `Any`. `===` on boxed `Int?` values shows the same cache behaviour, which is why the compiler warns against identity equality on those types.

### Pass-by-value, always

Java passes everything by value. For a primitive, the value is the number. For an object, the value is the **reference**. A method can mutate the object the reference points to, but reassigning the parameter has no effect on the caller.

```java
void reset(List<String> items) {
    items.clear();              // visible to the caller: same object
    items = new ArrayList<>();  // not visible: only the local copy of the reference changed
}
```

Kotlin parameters are `val`, so the reassignment line does not even compile, but the semantics are identical.

### `switch` in classic Java

Before Java 14, `switch` was a statement with **fall-through**: without `break`, execution continues into the next case. It works on `int`-like primitives, their boxes (unboxing, so `null` throws), enums and, since Java 7, `String` (compiled to a `switch` on `hashCode()` followed by `equals` checks; a `null` string throws `NullPointerException`). A `switch` on an enum compiles to a lookup through a synthetic `$SwitchMap` array keyed by `ordinal()`, so that reordering the enum in a library does not break compiled callers. Kotlin's `when` on an enum generates a similar `WhenMappings` class.

Modern switch expressions and pattern matching are covered in **Modern Java Features & Desugaring**. When converting to Kotlin, intentional fall-through must become a combined branch (`1, 2 -> ...`); accidental fall-through bugs in the Java code are worth fixing rather than preserving.

### `final` and effectively final

A lambda or anonymous class in Java may capture a local variable only if it is `final` or **effectively final** (never reassigned after initialisation). The captured value is copied into the lambda object, so allowing reassignment would make the copy and the original diverge. The workaround in Java is a one-element array or an `AtomicInteger`.

Kotlin lets lambdas capture and modify a `var`: the compiler wraps it in a `Ref` object (`Ref.IntRef`) that both sides share. It is convenient, and it is also how a "local" counter ends up shared between threads without any synchronisation. The Kotlin side is covered in **Functions, Lambdas & Inline Functions**.

### Java arrays are covariant

Java arrays are covariant: a `String[]` is an `Object[]`. The compiler accepts writing an `Integer` into it, and the runtime throws `ArrayStoreException`. Generics are invariant, which is the safer design (see the generics topic). Kotlin's `Array<T>` is invariant, so `Array<String>` is not an `Array<Any>`; Java `String[]` appears in Kotlin as `Array<(out) String>!`.

## Code examples

### Fixing the leaking Handler, in Java and in Kotlin

```java
// Leaks: inner class holds this$0 to the Activity while a delayed message is queued.
public class PlayerActivity extends AppCompatActivity {

    private final Handler handler = new Handler(Looper.getMainLooper()) {
        @Override
        public void handleMessage(@NonNull Message msg) {
            updateProgress(); // uses the outer Activity
        }
    };

    @Override
    protected void onStart() {
        super.onStart();
        handler.sendEmptyMessageDelayed(0, 60_000);
    }

    private void updateProgress() { /* touch views */ }
}
```

```java
// Fixed: static nested class, weak reference, and callbacks removed with the lifecycle.
public class PlayerActivity extends AppCompatActivity {

    private static final class ProgressHandler extends Handler {
        private final WeakReference<PlayerActivity> activityRef;

        ProgressHandler(PlayerActivity activity) {
            super(Looper.getMainLooper());
            this.activityRef = new WeakReference<>(activity);
        }

        @Override
        public void handleMessage(@NonNull Message msg) {
            PlayerActivity activity = activityRef.get();
            if (activity == null || activity.isFinishing() || activity.isDestroyed()) return;
            activity.updateProgress();
        }
    }

    private final ProgressHandler handler = new ProgressHandler(this);

    @Override
    protected void onStart() {
        super.onStart();
        handler.sendEmptyMessageDelayed(0, 60_000);
    }

    @Override
    protected void onStop() {
        handler.removeCallbacksAndMessages(null); // the real fix: nothing outlives the screen
        super.onStop();
    }

    void updateProgress() { /* touch views */ }
}
```

```kotlin
// Kotlin: no Handler at all. The coroutine is cancelled when the lifecycle drops below STARTED.
class PlayerActivity : AppCompatActivity() {

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        lifecycleScope.launch {
            repeatOnLifecycle(Lifecycle.State.STARTED) {
                while (true) {
                    delay(60_000)
                    updateProgress()
                }
            }
        }
    }

    private fun updateProgress() { /* touch views */ }
}
```

The weak reference alone is a band-aid: the message still sits in the queue and the handler still runs. Removing callbacks when the screen stops is what ties the work to the lifecycle, which is exactly what `repeatOnLifecycle` gives you for free.

### try-with-resources and Kotlin `use`

```java
public static String firstLine(File file) throws IOException {
    // Resources close in reverse order: reader first, then the stream.
    try (FileInputStream in = new FileInputStream(file);
         BufferedReader reader = new BufferedReader(new InputStreamReader(in, StandardCharsets.UTF_8))) {
        return reader.readLine();
    }
    // If readLine() throws and close() also throws, the readLine() exception is thrown
    // and the close() exception is available via getSuppressed().
}
```

```kotlin
// Kotlin: use {} closes the resource and keeps suppressed exceptions the same way.
fun firstLine(file: File): String? =
    file.inputStream().bufferedReader(Charsets.UTF_8).use { reader ->
        reader.readLine()
    }

// Several resources: nest use, or let the outer wrapper own the inner stream.
fun copy(from: File, to: File) {
    from.inputStream().use { input ->
        to.outputStream().use { output ->
            input.copyTo(output)
        }
    }
}
```

### Boxing traps side by side

```java
Integer a = 127, b = 127;
Integer c = 128, d = 128;
System.out.println(a == b);       // true: both from the Integer cache
System.out.println(c == d);       // false: two distinct objects
System.out.println(c.equals(d));  // true

Map<String, Integer> counts = new HashMap<>();
int n = counts.get("missing");    // NullPointerException: unboxing null

Long total = 0L;
for (int i = 0; i < 1_000_000; i++) {
    total += i;                   // unbox, add, box: about a million allocations
}
```

```kotlin
val c: Int? = 128
val d: Int? = 128
println(c == d)   // true: Kotlin == is equals()
println(c === d)  // false, and the compiler warns: identity on boxed numbers is meaningless

val counts = HashMap<String, Int>()
val n: Int = counts["missing"] ?: 0   // Kotlin forces you to handle the null
val m: Int = counts.getValue("x")     // throws NoSuchElementException with a clear message

var total = 0L                         // primitive long in bytecode, no boxing
for (i in 0 until 1_000_000) total += i
```

### Initialisation order and the holder idiom

```java
// Superclass constructor calling an overridable method sees an uninitialised subclass.
abstract class BaseScreen {
    BaseScreen() {
        render(); // virtual call during construction
    }
    abstract void render();
}

final class ProfileScreen extends BaseScreen {
    // Not a String literal: javac would inline a constant and hide the bug.
    private final List<String> rows = new ArrayList<>();
    @Override
    void render() {
        System.out.println(rows.size()); // NullPointerException: rows not assigned yet
    }
}
```

```java
// Lazy, thread-safe singleton without locks: the initialization-on-demand holder idiom.
public final class Analytics {
    private Analytics() {}

    private static final class Holder {
        // Runs once, when Holder is first used. Class initialisation is thread-safe by JVM spec.
        static final Analytics INSTANCE = new Analytics();
    }

    public static Analytics getInstance() {
        return Holder.INSTANCE;
    }
}
```

```kotlin
// Kotlin's object compiles to a class with a static INSTANCE field set in <clinit>,
// so it is lazy (on first access to the class) and thread-safe in the same way.
object Analytics {
    fun track(event: String) { /* ... */ }
}
```

### `split` behaves differently in Java and Kotlin

```java
"a.b.c".split(".");      // [] : the argument is a regex, "." matches everything
"a,b,,".split(",");      // ["a", "b"] : trailing empty strings removed
"a.b.c".split("\\.");    // ["a", "b", "c"]
```

```kotlin
"a.b.c".split(".")             // [a, b, c] : the String overload is a literal delimiter
"a,b,,".split(",")             // [a, b, , ] : trailing empty strings kept
"a.b.c".split(Regex("\\."))    // regex only when you ask for it
```

A mechanical conversion that keeps `.split(".")` changes behaviour silently in both directions. Tests on parsing code are the safety net.

### A Java class and its careful Kotlin conversion

```java
public class Session {
    public static final String TAG = "Session";
    private static Session current;

    private final String userId;
    private String token;               // may be null before login
    protected int retries;

    public Session(String userId) { this(userId, null); }
    public Session(String userId, String token) {
        this.userId = userId;
        this.token = token;
    }

    public static Session getCurrent() { return current; }
    public static void setCurrent(Session s) { current = s; }

    public String getUserId() { return userId; }
    public String getToken() { return token; }
    public boolean isLoggedIn() { return token != null; }

    public interface Listener { void onExpired(Session session); }
}
```

```kotlin
// Kept callable from the remaining Java code: same method names, same statics, same overloads.
open class Session @JvmOverloads constructor( // open: the Java class was not final
    val userId: String,               // was never null in Java: decided by reading callers
    val token: String? = null,        // genuinely nullable; a var would add a public setter
) {
    // Java's protected also meant package access. Kotlin's does not: check same-package callers.
    @JvmField                         // Java subclasses still read it as a field
    protected var retries: Int = 0

    val isLoggedIn: Boolean get() = token != null   // Java still sees isLoggedIn()

    fun interface Listener {                        // fun interface keeps lambda SAM conversion in Kotlin
        fun onExpired(session: Session)
    }

    companion object {
        const val TAG = "Session"                   // still a static final field for Java

        @JvmStatic
        var current: Session? = null                // getCurrent() and setCurrent() stay static
    }
}
```

The decisions are the point: which fields are really nullable, which members Java still calls, whether `protected` was relied on for package access, and whether a global mutable `current` should survive the migration at all (usually it should become an injected dependency later, in a separate change).

## Pitfalls and interview traps

> [!TRAP]
> **"Java passes objects by reference."** Java passes references by value. A method can mutate the object through the copied reference, but assigning a new object to the parameter never affects the caller. Swapping two objects through a `swap(a, b)` method is impossible in Java and Kotlin.

> [!TRAP]
> **"A static nested class and an inner class are the same thing with different syntax."** An inner class stores a hidden reference to the outer instance (`this$0`) and cannot be created without one. A static nested class has no such reference. In Kotlin the default is the safe one: `class` inside a class is static, and you must write `inner` to get the reference.

> [!TRAP]
> **"`Integer` comparison with `==` works, I tested it."** It works for values from -128 to 127 because of the Integer cache, and fails above that. The bug appears only when the user's ID or a server count crosses 127. Use `equals` or compare primitives.

> [!TRAP]
> **"A `return` in `finally` is harmless."** It overrides the try block's return value and discards any exception being thrown, so failures disappear without a trace. Lint and most static analysis flag it. Kotlin has the same rule when `finally` contains `return` or `throw`.

> [!TRAP]
> **"Kotlin has no checked exceptions, so Java callers are fine."** Java cannot catch a checked exception that the called method does not declare: the catch block does not compile. Annotate Kotlin APIs used from Java with `@Throws(IOException::class)`, otherwise Java callers end up catching `Exception`.

> [!TRAP]
> **"`protected` means the same in Java and Kotlin."** Java's `protected` also grants access to the whole package. After converting a class, same-package Java or Kotlin helpers that used a protected member stop compiling (Kotlin) or keep working by accident (Java), which hides the dependency.

> [!WARNING]
> Running the Java-to-Kotlin converter on a large class and merging it as "no behaviour change" is how production NPEs appear. The converter guesses nullability from annotations and usage; it introduces `!!`, `lateinit` and platform-typed values, and tidying its output by hand is where `split`, character arithmetic and integer handling quietly change. Convert one class at a time, review nullability by reading callers, and keep tests green before and after.

> [!TRAP]
> **"`'a' + 1` is the same in both languages."** In Java it is the `int` 98. In Kotlin, `Char + Int` returns a `Char` (`'b'`), and `Char` is not a number: use `'a'.code + 1`. Converted encoding and checksum code is a common source of this bug.

> [!WARNING]
> `static` fields holding an `Activity`, another UI `Context` or a `View` leak it for the life of the process. A Kotlin `companion object` or top-level `var` holding them is the same static field. Hold the `applicationContext` if you must, and prefer injection.

> [!TRAP]
> **"Strings with the same content are the same object."** Only literals and compile-time constants are pooled. Strings from JSON, user input or concatenation with variables are separate objects. `==` on them is false in Java. In Kotlin, `==` is `equals`, so the bug survives only in Java code or with `===`.

## Interview questions

### Q1. What is the difference between a static nested class and an inner class in Java, and how does Kotlin map them?

A static nested class is just a class scoped inside another: it has no link to an outer instance and can be created on its own, `new Outer.Row()`. An inner (non-static) class has a hidden constructor parameter and a synthetic field, `this$0`, pointing to the outer instance, which is how it calls outer methods and reads outer fields. You create it through an instance: `outer.new Row()`.

Kotlin inverts the default. A class declared inside another is static nested unless marked `inner`. That is a deliberate safety choice, because the outer reference is the cause of a whole family of Android leaks: adapters, handlers, listeners and tasks declared as inner classes of an Activity.

In reviews, I look at any inner or anonymous class that can outlive its outer object: anything posted to a `Handler`, registered with a system service, handed to a thread pool, or stored in a static field. Those must be static nested or must be unregistered with the lifecycle.

### Q2. Explain exactly why a non-static Handler leaks an Activity.

A Message posted to a Handler stores the Handler in its `target` field. The Message lives in the main thread's `MessageQueue`, which belongs to the main `Looper`, which lives for the life of the process and is reachable from a GC root. If the Handler is an inner or anonymous class of the Activity, it holds `this$0` to the Activity. So the chain is: Looper, MessageQueue, Message, Handler, Activity, view tree.

As long as the message is pending (say a `postDelayed` of 60 seconds) the destroyed Activity cannot be collected. Rotate the device a few times and you have several Activity copies with all their Bitmaps.

Fixes, from weakest to strongest: make the Handler static with a `WeakReference` to the Activity; remove callbacks and messages in `onStop` or `onDestroy`; or stop using raw Handlers for lifecycle-bound work and use `lifecycleScope` with `repeatOnLifecycle`, which cancels the work for you.

> [!SENIOR]
> Point out that the weak reference only stops the leak; the work still runs after the screen is gone. The real design fix is scoping the work to the lifecycle. Mention that LeakCanary reports this exact chain, with `Message.target` and `this$0` in the leak trace.

### Q3. What are checked and unchecked exceptions, and why does Kotlin not have checked exceptions?

Checked exceptions are subclasses of `Exception` that are not `RuntimeException`, such as `IOException` or `InterruptedException`. The Java compiler forces every caller to catch them or declare them with `throws`. Unchecked ones, `RuntimeException` and `Error` subclasses, have no such rule.

Kotlin dropped them because, in practice, they encourage empty catch blocks and wrap-and-rethrow boilerplate, do not compose with higher-order functions (a lambda passed to `map` cannot declare `throws`), and make API evolution painful (adding an exception breaks every caller). The check also exists only in `javac`: the JVM does not enforce it.

The trade-off is that failures are less visible in signatures. In Kotlin we compensate with explicit result types for expected failures (a sealed `Result` or domain error type) and reserve exceptions for programming errors and truly exceptional I/O. For Java callers, `@Throws` restores the declaration.

### Q4. What does try-with-resources do, and what are suppressed exceptions?

It declares one or more `AutoCloseable` resources in the `try` header and guarantees they are closed when the block exits, in reverse order of declaration, even when the body throws.

The subtle part is two failures. If the body throws and then `close()` also throws, a hand-written `finally` would let the close exception replace the original one, so you would log "stream closed" instead of the real parse error. try-with-resources keeps the body's exception as the primary one and attaches the close exception with `addSuppressed`, readable through `getSuppressed()`.

On Android, D8 desugars this for old API levels. In Kotlin the equivalent is `use {}`, which has the same suppressed-exception behaviour, and for several resources you nest `use` calls.

### Q5. Is Java pass-by-value or pass-by-reference?

Always pass-by-value. For primitives the value is copied. For objects the reference is copied: the callee gets its own copy of the pointer, pointing to the same object.

So the callee can mutate the shared object (`list.clear()` is visible to the caller), but assigning a new object to the parameter only changes its local copy. The classic test is a `swap(a, b)` method, which cannot work in Java. Kotlin behaves the same, and goes further by making parameters `val`, so you cannot even write the misleading reassignment.

### Q6. Why does `Integer a = 128, b = 128; a == b` return false while 127 returns true?

Autoboxing calls `Integer.valueOf`, which returns cached instances for -128 to 127. Two boxes of 127 are the same cached object, so `==` (identity) is true. Two boxes of 128 are distinct objects, so `==` is false even though the values are equal.

The fix is `equals`, `Objects.equals` for null safety, or comparing primitives. In Kotlin, `==` already calls `equals`, so the trap only appears with `===`, which the compiler warns about for boxed numbers. A related trap is unboxing a `null` `Integer`, which throws `NullPointerException`, for example `int n = map.get(key)` when the key is absent.

### Q7. Why is `String` immutable in Java, and what is the string pool?

Immutability gives three things. Thread safety without locks, since nothing can change after construction. Safe use as a hash key, with the hash cached after the first call. And security: a file path or URL validated by one piece of code cannot be changed before another uses it.

The pool is a table of canonical string instances. Literals and compile-time constant expressions are interned automatically, so identical literals across the app share one object. Strings created at run time are not pooled unless you call `intern()`, which is rarely worth it on Android because the pool is a global table and interning user data grows it.

The practical consequence is that `==` on Java strings compares identity: it is true for two literals and false for a literal and a string read from the network. Always use `equals`, or `"OK".equals(status)` to be null-safe.

### Q8. What are the methods of `java.lang.Object` and which ones should you override?

`equals`, `hashCode`, `toString`, `getClass`, `clone`, `finalize`, `wait`, `notify` and `notifyAll`.

You override `equals` and `hashCode` together for value types used in sets, as map keys or compared by DiffUtil, and `toString` for readable logs. You should not use `clone` (it is shallow, needs the `Cloneable` marker and has a broken design), and you should never rely on `finalize`: it runs at an unpredictable time or not at all, slows GC, and is deprecated for removal. Native resources should be closed explicitly, with `Cleaner` as a safety net (see **Garbage Collection & the Memory Model**). `wait` and `notify` are monitor operations used with `synchronized`; modern code uses higher-level concurrency utilities instead.

Kotlin's `Any` exposes only `equals`, `hashCode` and `toString`, and a `data class` generates them from the primary constructor properties.

### Q9. What is the difference between an interface with default methods and an abstract class?

An interface cannot hold instance state or constructors; it can have `default`, `static` and (since Java 9) `private` methods. A class can implement many interfaces. An abstract class can have fields, constructors, and any mix of abstract and concrete methods, but a class extends only one.

I use an interface for a contract and capabilities (a `Repository`, a callback) and an abstract class when subclasses share state or a fixed algorithm with hooks (a template method such as `RecyclerView.Adapter`). Default methods exist mainly for API evolution: adding a method to an interface without breaking every implementer.

Android specifics: default and static interface methods are native from API 24 and desugared by D8 below that. Kotlin interfaces can also have properties (abstract, or with getters), compile to Java default methods in current Kotlin, and `fun interface` marks a SAM interface for lambda conversion.

### Q10. What does "effectively final" mean and why do Java lambdas require it?

A local variable is effectively final if it is never reassigned after initialisation, even without the `final` keyword. Java lambdas and anonymous classes can only capture such variables.

The reason is that captured locals are copied into the lambda object. The local lives on the stack frame, which may be gone when the lambda runs on another thread. If reassignment were allowed, the copy and the original would silently disagree. Java chose to forbid it rather than share a mutable cell.

Kotlin chose the opposite: a lambda can modify a captured `var` because the compiler boxes it into a shared `Ref` object. That is convenient, but it means a "local variable" can be mutated from a background thread with no synchronisation, so it is worth flagging in reviews of concurrent code.

### Q11. How does a `switch` on a String work, and what is fall-through?

The compiler turns it into a `switch` on `hashCode()` followed by `equals` checks within each hash bucket, then a second `switch` on the matched index. A `null` string throws `NullPointerException` because `hashCode()` is called on it.

Fall-through means that, in a classic `switch` statement, execution continues into the next case unless there is a `break`. It is occasionally intentional (several cases sharing code) and often a bug. When converting to Kotlin, intentional fall-through becomes combined branches, `"a", "b" -> ...`, and `when` has no fall-through at all. Java 14 switch expressions with arrows also remove fall-through; those are covered in the modern Java topic.

### Q12. What is the initialisation order of a Java object, and what goes wrong when a constructor calls an overridable method?

Superclass constructor first, then the subclass's field initialisers and instance blocks in source order, then the rest of the subclass constructor. Static initialisation happens once, earlier, the first time the class is actively used.

If the superclass constructor calls a method the subclass overrides, that override runs before the subclass's fields are initialised, so it sees `null`, `0` and `false`, even for `final` fields (except compile-time constants, which `javac` inlines). The result is an NPE or wrong state that only appears in one subclass. The same applies to Kotlin: an `open` class calling an `open` member in `init` triggers an IDE warning ("Calling non-final function in constructor") for exactly this reason. Classic Android example: a custom View base class calling an overridable `setup()` from its constructor.

### Q13. What are the classic traps when converting Java to Kotlin?

I group them into five.

1. **Nullability**: the converter infers from annotations and usage, producing `!!`, platform types and `lateinit` that are wrong. Every converted signature needs a human decision.
2. **Java callers**: statics become companion members (Java must write `Session.Companion.foo()` unless `@JvmStatic`), overloaded constructors become default arguments (Java loses them unless `@JvmOverloads`), and checked exceptions disappear from signatures unless `@Throws`.
3. **Semantics**: `protected` no longer includes package access; `String.split` changes from regex to literal and keeps trailing empty strings; `Char + Int` returns a `Char`; Java listener interfaces become Kotlin interfaces without SAM conversion unless `fun interface`.
4. **Equality**: Kotlin `==` is `equals`. Java code that intentionally compared identity changes meaning.
5. **Mutability**: Java `List` becomes Kotlin `List` (read-only view) or `MutableList`, and Java callers can still mutate a Kotlin `List` you return.

The process I use: convert one file per change, fix nullability by reading callers, run the tests, keep the public Java API stable with JVM annotations until callers are migrated, then clean up.

### Q14. How does Kotlin's `object` compare to the Java singleton patterns?

A Kotlin `object` compiles to a final class with a private constructor and a `public static final INSTANCE` field assigned in the static initialiser. The JVM guarantees that class initialisation runs once and is thread-safe, so it is lazy (initialised on first access to the class) and needs no locks.

In bytecode that is Java's "eager" `static final` instance. It is lazy only because class initialisation is lazy, so the first use of any non-constant member creates it. In practice that is as good as Java's initialization-on-demand holder idiom, which matters when a class has other static members that would trigger initialisation early, and simpler than hand-written double-checked locking, which needs `volatile` to be correct (covered in the threads topic).

The trade-off is that any singleton is global state. In an app I prefer a class with a normal constructor scoped as a singleton by Hilt, so it can be replaced in tests.

### Q15. Why does Java's `'a' + 1` differ from Kotlin's, and what other numeric differences matter?

In Java, `char` is a numeric type, so `'a' + 1` promotes to `int` 98. In Kotlin, `Char` is not a number: `Char + Int` returns a `Char` (`'b'`), and you convert explicitly with `.code` and `Char(int)`.

Other numeric differences: Kotlin has no implicit widening, so an `Int` is not assignable to a `Long` without `toLong()`; bitwise operators are named functions (`shl`, `shr`, `ushr`, `and`, `or`, `xor`); and the ternary operator becomes an `if` expression. Overflow behaviour is the same: `Int` arithmetic wraps silently in both, so `24 * 60 * 60 * 1000 * 30` overflows before it is widened to `Long`. Write `30L * 24 * 60 * 60 * 1000`.

### Q16. Java arrays are covariant and generics are not. Why does it matter?

`String[]` is a subtype of `Object[]`, so you can assign it to an `Object[]` variable and write an `Integer` into it. The compiler allows it and the runtime throws `ArrayStoreException`: type safety was moved to run time. Generics were designed later to be invariant, so `List<String>` is not a `List<Object>`, which catches the same mistake at compile time.

Kotlin's `Array<T>` is invariant for the same reason. Java arrays arrive in Kotlin as `Array<(out) String>!`, meaning you can read but not safely write. In interop code this shows up with varargs and APIs such as `toArray`. The variance rules themselves are in the generics topic.

### Q17. You inherit a 200,000-line Java Android codebase. How do you decide what to migrate to Kotlin and in what order?

I do not migrate for its own sake. The rule is: new code in Kotlin from day one, and existing Java converted when we are about to change it substantially, so the conversion pays for itself with the feature.

Order of work:

1. Set up the build for mixed code (Kotlin in every module, KSP where annotation processors allow), and adopt nullability annotations on the Java APIs that Kotlin calls most, so Kotlin sees real types instead of platform types.
2. Convert leaves first: models, utilities and tests. They have few dependants and give the team practice.
3. Convert layers bottom-up, data then domain then UI, so Kotlin code rarely has to call back into Java with awkward signatures, and introduce coroutines and Flow at the repository boundary.
4. Keep Java callers working with `@JvmStatic`, `@JvmOverloads`, `@Throws` and `@JvmField` during the transition, and remove them when the last Java caller is gone.

Each conversion is its own reviewed change with no behaviour changes mixed in. We track the Java percentage per module as a health metric, not a target.

> [!SENIOR]
> A lead answer covers people and risk: pairing on the first conversions, a short internal guide of conversion traps, static analysis to ban new Java files, and a decision on what never to convert (a stable, untouched module may stay in Java indefinitely). It also notes that the risky part is not syntax but nullability and threading assumptions.

### Q18. In an interview you are shown a Java listener registry that leaks. How do you reason about it?

I look for three things. Who holds the listener (a static field, a singleton, a system service): that is the long-lived root. What the listener holds: an anonymous or inner class created in an Activity holds the Activity through `this$0` or a captured `this`. And whether there is a symmetric unregister call bound to the lifecycle.

The fix depends on ownership. If the screen owns the subscription, register in `onStart` and unregister in `onStop`, or wrap it in a `DisposableEffect` or `callbackFlow` with `awaitClose` so cleanup is automatic. If the registry must not depend on callers being disciplined, it can hold weak references, but that hides lifecycle bugs and can drop listeners that are only referenced by the registry, so I prefer explicit unregistration plus LeakCanary in debug builds.

## Problem solving

### Problem 1: What does this print?

```java
public class Puzzle {
    static int counter() {
        int x = 1;
        try {
            return x;
        } finally {
            x = 2;
        }
    }

    @SuppressWarnings("finally")
    static int override() {
        try {
            throw new IllegalStateException("lost");
        } finally {
            return 3;
        }
    }

    public static void main(String[] args) {
        Integer a = 100, b = 100, c = 1000, d = 1000;
        String s1 = "android";
        String s2 = "andr" + "oid";
        String part = "andr";
        String s3 = part + "oid";

        System.out.println(counter());
        System.out.println(override());
        System.out.println(a == b);
        System.out.println(c == d);
        System.out.println(s1 == s2);
        System.out.println(s1 == s3);
        System.out.println(s1 == s3.intern());
    }
}
```

#### Solution

```text
1
3
true
false
true
false
true
```

- `counter()` returns 1. The return value is evaluated and saved before `finally` runs. Changing the local `x` in `finally` does not change the saved value (it would only matter for a mutable object).
- `override()` returns 3 and the exception disappears: a `return` in `finally` replaces the pending throw. This is why the pattern is flagged.
- `a == b` is true because 100 is in the Integer cache. `c == d` is false: 1000 produces two distinct boxes.
- `s1 == s2` is true: `"andr" + "oid"` is a constant expression folded by the compiler and pooled.
- `s1 == s3` is false: `part` is not a constant, so the concatenation happens at run time and creates a new object. If `part` were declared `final String part = "andr";` it would become a constant and the result would be true.
- `s3.intern()` returns the pooled instance, so the last line is true.

In Kotlin the equivalent `==` comparisons are all true, because `==` means `equals`.

### Problem 2: Find and fix the leaks

```java
public class LocationActivity extends AppCompatActivity {

    private static LocationActivity instance;   // "for quick access from services"

    private final LocationListener listener = new LocationListener() {
        @Override
        public void onLocationChanged(@NonNull Location location) {
            showLocation(location);
        }
    };

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        instance = this;
        LocationManager lm = (LocationManager) getSystemService(LOCATION_SERVICE);
        lm.requestLocationUpdates(LocationManager.GPS_PROVIDER, 5_000, 10f, listener);

        new Thread(new Runnable() {
            @Override
            public void run() {
                Bitmap map = downloadMap();          // takes 30 seconds on a bad network
                runOnUiThread(() -> showMap(map));
            }
        }).start();
    }

    void showLocation(Location l) { }
    void showMap(Bitmap b) { }
    Bitmap downloadMap() { return null; }
}
```

#### Solution

There are three leaks.

1. `static LocationActivity instance` keeps the last created Activity alive for the life of the process. Remove it. Services should talk to a repository or a bound state holder, never to an Activity.
2. The anonymous `LocationListener` holds the Activity, and `LocationManager` (a system service with process lifetime) holds the listener until `removeUpdates` is called. Nothing ever unregisters it, so every rotation adds a leaked Activity and keeps GPS running, which also drains the battery.
3. The anonymous `Runnable` captures the Activity. The thread runs for up to 30 seconds after the user leaves, keeping the Activity alive, and then calls `runOnUiThread` on a destroyed screen.

A Kotlin version that ties everything to the lifecycle:

```kotlin
@AndroidEntryPoint
class LocationActivity : AppCompatActivity() {

    private val viewModel: LocationViewModel by viewModels()

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        lifecycleScope.launch {
            repeatOnLifecycle(Lifecycle.State.STARTED) {
                launch { viewModel.location.collect { it?.let(::showLocation) } }
                launch { viewModel.map.collect { it?.let(::showMap) } }
            }
        }
    }

    private fun showLocation(location: Location) { /* ... */ }
    private fun showMap(bitmap: Bitmap) { /* ... */ }
}

@HiltViewModel
class LocationViewModel @Inject constructor(
    private val locationSource: LocationSource,   // exposes a callbackFlow that unregisters in awaitClose
    private val mapRepository: MapRepository,
) : ViewModel() {

    // Updates are requested only while the UI is collecting (plus 5 s grace for rotation).
    val location: StateFlow<Location?> = locationSource.updates()
        .stateIn(viewModelScope, SharingStarted.WhileSubscribed(5_000), null)

    // The download survives rotation, and is cancelled when the user leaves the screen for good.
    val map: StateFlow<Bitmap?> = flow<Bitmap?> { emit(mapRepository.download()) }
        .catch { emit(null) }   // a failed download must not crash the app; real code shows an error state
        .stateIn(viewModelScope, SharingStarted.Lazily, null)
}
```

`callbackFlow` with `awaitClose { locationManager.removeUpdates(listener) }` makes unregistration impossible to forget (see **Callbacks, RxJava & Coroutine Interop**). The ViewModel outlives rotation but not the screen, so the download is neither repeated nor leaked.

### Problem 3: Convert a Java class without breaking its Java callers

You must convert this class to Kotlin. Forty Java files still call it and will be migrated over the next quarter.

```java
public final class PriceFormatter {
    public static final int DEFAULT_DECIMALS = 2;

    private PriceFormatter() {}

    public static String format(long cents) { return format(cents, "USD", DEFAULT_DECIMALS); }
    public static String format(long cents, String currency) { return format(cents, currency, DEFAULT_DECIMALS); }
    public static String format(long cents, String currency, int decimals) {
        if (currency == null) throw new IllegalArgumentException("currency");
        BigDecimal value = BigDecimal.valueOf(cents).movePointLeft(2).setScale(decimals, RoundingMode.HALF_EVEN);
        return currency + " " + value.toPlainString();
    }

    public static BigDecimal parse(String text) throws ParseException {
        try {
            return new BigDecimal(text.trim());
        } catch (NumberFormatException e) {
            throw new ParseException(text, 0);
        }
    }
}
```

#### Solution

```kotlin
@file:JvmName("PriceFormatter")   // Java keeps calling PriceFormatter.format(...)

package com.example.money

import java.math.BigDecimal
import java.math.RoundingMode
import java.text.ParseException

const val DEFAULT_DECIMALS = 2    // still a public static final int for Java

@JvmOverloads                     // regenerates the three Java overloads
fun format(cents: Long, currency: String = "USD", decimals: Int = DEFAULT_DECIMALS): String {
    // The Java null check is now a non-null parameter. Kotlin inserts a runtime check,
    // so a Java caller passing null gets a NullPointerException naming the parameter,
    // instead of the IllegalArgumentException it got before. Check callers that catch it.
    val value = BigDecimal.valueOf(cents).movePointLeft(2).setScale(decimals, RoundingMode.HALF_EVEN)
    return "$currency ${value.toPlainString()}"
}

@Throws(ParseException::class)    // Java callers' catch (ParseException e) still compiles
fun parse(text: String): BigDecimal =
    text.trim().toBigDecimalOrNull() ?: throw ParseException(text, 0)
```

Choices and trade-offs:

- Top-level functions in a file named with `@file:JvmName("PriceFormatter")` keep the exact Java call sites. An `object PriceFormatter` with `@JvmStatic` members would also work; top-level functions are more idiomatic Kotlin.
- `@JvmOverloads` replaces the three overloads with one function and default arguments. Without it, Java callers would have to pass all three arguments.
- `@Throws` is required because Java callers catch the checked `ParseException`. Without it, their catch blocks stop compiling.
- The behaviour change for `null` currency (NPE instead of `IllegalArgumentException`) must be called out in the review. If some Java caller depends on it, keep `currency: String?` with an explicit `requireNotNull`-style check that throws `IllegalArgumentException` until that caller is migrated.

Complexity is unchanged; the risk is entirely in the API surface, which is why the annotations matter more than the function bodies.

## Recap

- Java nested classes are inner (hold `this$0` to the outer instance) unless `static`; Kotlin nested classes are static unless `inner`. Long-lived inner and anonymous classes are the classic Android leak.
- A non-static Handler leaks through Looper, MessageQueue, Message, Handler, Activity. Remove callbacks with the lifecycle, or use `lifecycleScope` and `repeatOnLifecycle` instead.
- Java's `protected` includes package access, Java's default is package-private, Kotlin's default is public and `internal` is public in bytecode with a mangled name.
- Checked exceptions are a `javac` rule only. Kotlin has none; annotate Kotlin APIs with `@Throws` for Java callers. try-with-resources and Kotlin's `use` close in reverse order and keep suppressed exceptions.
- Never `return` from `finally`: it replaces the result and swallows exceptions.
- Strings are immutable; literals and constant expressions are pooled; Java `==` is identity, so always use `equals`. Kotlin `==` is `equals`.
- `Integer.valueOf` caches -128 to 127, so Java `==` on boxes works by accident for small values; unboxing `null` throws.
- Java is always pass-by-value, including references. Lambdas capture only effectively final locals in Java; Kotlin wraps captured `var`s in shared `Ref` objects.
- Converting Java to Kotlin is a nullability and API-surface exercise: watch `split`, `Char` arithmetic, `protected`, statics, overloads and SAM interfaces, and convert one file per reviewed change.
