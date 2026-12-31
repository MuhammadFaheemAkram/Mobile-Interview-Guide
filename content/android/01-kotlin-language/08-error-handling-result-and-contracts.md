---
title: Error Handling, Result & Contracts
summary: Kotlin's unchecked exception model, try as an expression, Result and the runCatching cancellation trap, sealed error types vs Arrow Either, require/check/error, contracts, @Throws, and an error strategy for layered Android apps.
level: advanced
tags: [android, kotlin, exceptions, result, sealed-classes, arrow, contracts, error-handling]
checked: 2026-12-23
---

## Overview

Kotlin has exceptions but no checked exceptions. It also has `Result`, sealed hierarchies and, through Arrow, typed error DSLs. That gives a team a lot of ways to handle failure and very little guidance on which to pick, which is exactly why interviewers ask.

The questions come in three layers:

1. **Language mechanics.** `try` as an expression, `Nothing`, `finally`, `require` vs `check`, what `runCatching` actually catches.
2. **Coroutine safety.** `runCatching` and broad `catch` blocks swallow `CancellationException`, which breaks structured concurrency in ways that only show up in production.
3. **Design.** Which failures should crash, which should become values, how errors travel from a Retrofit call to a snackbar, and how to keep that consistent across a large codebase.

Contracts belong here too: they are how `require`, `check` and `isNullOrEmpty` teach the compiler about smart casts, and you can write your own.

> [!NOTE]
> Exception propagation through coroutine scopes, `CoroutineExceptionHandler` and supervision live in Concurrency & Coroutines. API error contracts (HTTP status mapping, retries, idempotency) live in Networking & Data. This page covers the Kotlin language side and the overall strategy.

## How it works under the hood

### The exception hierarchy on the JVM

Kotlin reuses the JVM's `Throwable` hierarchy (on other platforms the standard library provides the same names).

```mermaid
flowchart TD
  T["Throwable"] --> E["Error: OutOfMemoryError, StackOverflowError, NotImplementedError"]
  T --> X["Exception"]
  X --> IO["IOException and other checked exceptions in Java"]
  X --> R["RuntimeException"]
  R --> ISE["IllegalStateException"]
  R --> IAE["IllegalArgumentException"]
  R --> NPE["NullPointerException"]
  ISE --> CE["CancellationException"]
```

Two facts from this tree cause real bugs:

- `kotlinx.coroutines.CancellationException` is a type alias for `java.util.concurrent.CancellationException`, which **extends `IllegalStateException`**. A `catch (e: IllegalStateException)` around a suspend call also catches cancellation.
- `TODO()` throws `NotImplementedError`, which is an `Error`, not an `Exception`. `catch (e: Exception)` does not catch it; `runCatching` does.

### No checked exceptions

Kotlin does not force you to declare or catch anything. A Kotlin function can throw `IOException` without a `throws` clause, and a Kotlin caller does not need to catch it. At the bytecode level a `throw` is just `athrow`; the JVM itself has never enforced checked exceptions, only `javac` does.

The language designers chose this because checked exceptions in large Java codebases tend to produce `catch (Exception e) {}` blocks, wrapping exceptions, and signatures that leak implementation details. The cost is that the type system no longer tells you what can fail. Kotlin's answer is to model *expected* failures as values (nullable types, sealed classes, `Result`) and keep exceptions for the unexpected.

Interop consequence: Java callers cannot write `catch (IOException e)` around a Kotlin call unless the Kotlin function declares `@Throws(IOException::class)`, because `javac` rejects catching a checked exception that the signature never throws.

### `try` and `throw` are expressions

`try` returns the value of the last expression in the `try` block or in the matching `catch`. The `finally` block runs for side effects only; its value is ignored.

`throw` is an expression of type `Nothing`, the bottom type, a subtype of every type. That is why `val name = user?.name ?: throw MissingUser()` compiles: the elvis branch has type `Nothing`, so the whole expression is `String`. After a `Nothing` expression the compiler knows the code is unreachable and smart casts the variable.

```kotlin
val port: Int = try {
    config.getValue("port").toInt()
} catch (e: NumberFormatException) {
    8080
} finally {
    println("parsed") // runs, but does not change the value
}
```

### Preconditions: `require`, `check`, `error`

| Function | Throws | Meaning |
| --- | --- | --- |
| `require(cond) { msg }` | `IllegalArgumentException` | The **caller** passed bad input |
| `requireNotNull(x) { msg }` | `IllegalArgumentException` | Argument must not be null; returns it non-null |
| `check(cond) { msg }` | `IllegalStateException` | The **object** is in the wrong state for this call |
| `checkNotNull(x) { msg }` | `IllegalStateException` | State must not be null; returns it non-null |
| `error(msg)` | `IllegalStateException` | Unconditional failure, returns `Nothing` |
| `TODO(reason)` | `NotImplementedError` | Not written yet |

The message lambdas are only evaluated on failure, so string building costs nothing on the happy path. The `require` and `check` functions carry contracts, so after `requireNotNull(token)` the compiler treats `token` as non-null.

Kotlin's `assert()` is not available in common code, and on Android it depends on the build type: since AGP 4.1, D8 switches assertions on in debug builds, but in release builds they do nothing. Do not use it for checks that matter.

### `Result<T>`

`Result<out T>` is an inline value class from the standard library. It wraps either a value or a `Throwable`:

- Internally it holds a single `Any?` field. A success stores the value directly; a failure stores an internal `Result.Failure(exception)` object.
- Because it is a value class, a `Result` returned from a non-generic function is usually not boxed. Stored in a generic position (a `List<Result<T>>`, a `Flow<Result<T>>`) it is boxed like any value class.
- Its failure type is always `Throwable`. There is no typed error channel.

| API | Behaviour |
| --- | --- |
| `runCatching { }` | Catches **any** `Throwable` thrown by the block |
| `getOrNull()`, `exceptionOrNull()` | Extract one side |
| `getOrThrow()` | Rethrows the stored exception |
| `getOrElse { e -> }`, `getOrDefault(v)` | Fallbacks |
| `map { }` | Transforms success; **an exception thrown by the transform propagates** |
| `mapCatching { }` | Transforms success; a thrown exception becomes a failure |
| `recover { }` / `recoverCatching { }` | Turn a failure into a success (same split) |
| `fold(onSuccess, onFailure)` | Collapse both sides into one value |
| `onSuccess { }`, `onFailure { }` | Side effects, return the same `Result` |

### The `runCatching` cancellation trap

Cancellation in coroutines is cooperative and travels as an exception: when a `Job` is cancelled, the next suspension point throws `CancellationException`, which unwinds the coroutine. `runCatching` catches `Throwable`, so it catches that exception and turns it into `Result.failure`. The coroutine keeps running after it was cancelled.

```mermaid
sequenceDiagram
  participant UI as Screen
  participant VM as ViewModel
  participant Repo as Repository
  UI->>VM: user leaves, viewModelScope cancelled
  VM->>Repo: suspended in runCatching around api.load
  Repo-->>VM: CancellationException thrown at suspension
  Note over VM: runCatching wraps it as Result.failure
  VM->>VM: continues: logs an error, updates state, maybe retries
  Note over VM: work runs after cancellation, structure is broken
```

Typical symptoms: an "Operation failed" error logged to crash reporting every time a user leaves a screen, a retry loop that keeps spinning after the ViewModel is cleared, or a cache write after logout. Any code that catches `Throwable`, `Exception` or `IllegalStateException` around a suspend call has the same problem.

The fix is to rethrow `CancellationException` (shown in the code examples), or to catch only the specific exceptions you expect (`IOException`, `HttpException`).

### Sealed result types and Arrow `Either`

When failure is part of the domain, a sealed hierarchy makes the error type visible and the `when` exhaustive:

```kotlin
sealed interface LoginResult {
    data class Success(val session: Session) : LoginResult
    data object InvalidCredentials : LoginResult
    data class Locked(val untilEpochMillis: Long) : LoginResult
    data object Offline : LoginResult
}
```

A generic version, `sealed interface Outcome<out T, out E>`, plus `map` and `flatMap` extensions, gives you a reusable typed result.

Arrow (`arrow-core`) provides `Either<E, A>` and the `Raise<E>` DSL. `either { }` runs a block in which `raise(error)` short-circuits with a typed error, `bind()` unwraps another `Either`, and `ensure` / `ensureNotNull` express preconditions as typed errors. It also offers error accumulation (`zipOrAccumulate`, `mapOrAccumulate`) for validation, which plain exceptions and `Result` cannot do.

| | Exceptions | `Result<T>` | Sealed type | Arrow `Either` / `Raise` |
| --- | --- | --- | --- | --- |
| Error type in signature | No | `Throwable` only | Yes, exhaustive | Yes |
| Composition | Implicit propagation | `map`, `fold` | Hand-written helpers | Rich DSL, accumulation |
| Cost to adopt | None | None | Per domain | Dependency and team learning |
| Best for | Bugs, invariants, truly unexpected | Wrapping throwing APIs at a boundary | Domain outcomes the UI must handle | Teams already fluent in functional style |

Kotlin itself is exploring a language-level answer: a "Rich Errors" proposal for error union types is in KEEP discussion as of Kotlin 2.5 and has not shipped.

### Contracts

A contract is a statement a function makes to the compiler about its behaviour, which the compiler uses for smart casts and definite initialisation. The standard library uses them widely; declaring your own still needs `@OptIn(ExperimentalContracts::class)`.

| Effect | Example | What the compiler learns |
| --- | --- | --- |
| `returns() implies cond` | `require`, `check` | If the call returns normally, `cond` is true |
| `returns(true) implies cond` (or `false`) | `isNullOrEmpty()` returning `false` implies non-null | Smart cast depends on the Boolean result |
| `returnsNotNull()` | Kotlin 2.2.20, experimental | Return value is non-null under a condition |
| `callsInPlace(block, kind)` | `run`, `let`, `apply` | Lambda is invoked in place, `EXACTLY_ONCE`, `AT_LEAST_ONCE` or `AT_MOST_ONCE` |
| `condition holdsIn block` | Kotlin 2.2.20, experimental | `condition` is true inside the lambda |
| `returnsResultOf(block)` | Kotlin 2.4, experimental | Helps the unused return value checker for `let`-like functions |

Rules worth knowing:

- The `contract { }` call must be the first statement of the function body.
- The compiler **does not verify** a contract. It trusts it (K2 warns about some wrong `callsInPlace` declarations, but not about a wrong `returns` one). A wrong contract produces unsound smart casts and a `NullPointerException` or `ClassCastException` at runtime where the compiler promised none.
- Since K2 (Kotlin 2.0), inline functions get an implicit `callsInPlace` for smart cast analysis, but initialising a `val` inside a lambda still needs an explicit `EXACTLY_ONCE` contract.
- Kotlin 2.2.20 extended contracts to property accessors and some operator functions and allowed generic type assertions, each behind compiler flags.

### `@Throws` for Java and Swift callers

`@Throws(IOException::class)` adds a `throws` clause to the JVM signature, so Java callers can catch the checked exception. In Kotlin Multiplatform it matters much more:

- A non-suspend Kotlin function called from Swift or Objective-C that throws an exception **not** listed in `@Throws` terminates the iOS app.
- With `@Throws`, listed exceptions (and subclasses) become `NSError` and the Swift function is `throws`.
- Suspend functions without `@Throws` propagate only `CancellationException` as `NSError`; anything else is fatal. When you do add `@Throws` to a suspend function, list `CancellationException` too (the compiler requires it).

### Error flow in a layered Android app

```mermaid
flowchart LR
  DS["Data source: Retrofit, Room, DataStore"] -->|"throws IOException, HttpException, SQLiteException"| RP["Repository"]
  RP -->|"maps to DomainError, rethrows CancellationException and bugs"| UC["Use case"]
  UC -->|"Outcome of T and DomainError"| VM["ViewModel"]
  VM -->|"UiState with error message resource"| UI["Compose or View UI"]
  RP -.->|"non-fatal log"| CR["Crash reporting"]
```

The principle: **exceptions stay inside the data layer.** The repository is the boundary that catches what it expects from I/O, converts it into domain errors, and lets everything else (bugs, cancellation) propagate. The ViewModel turns domain errors into UI state (a message resource, a retry action) and never sees `HttpException`.

## Code examples

### A cancellation-safe `runCatching`

```kotlin
import kotlin.coroutines.cancellation.CancellationException
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.ensureActive

/**
 * Like runCatching, but never swallows cancellation.
 * Inline, so the block can call suspend functions when used inside a coroutine.
 */
inline fun <T> runCatchingCancellable(block: () -> T): Result<T> =
    try {
        Result.success(block())
    } catch (e: CancellationException) {
        throw e                       // let cancellation unwind the coroutine
    } catch (e: Throwable) {
        Result.failure(e)
    }

/**
 * Stricter variant: a CancellationException can also come from awaiting a
 * Deferred that someone ELSE cancelled. Rethrow only if OUR coroutine is cancelled;
 * otherwise treat it as an ordinary failure.
 */
suspend inline fun <T> suspendRunCatching(block: () -> T): Result<T> =
    try {
        Result.success(block())
    } catch (e: CancellationException) {
        currentCoroutineContext().ensureActive() // throws if this coroutine is cancelled
        Result.failure(e)
    } catch (e: Throwable) {
        Result.failure(e)
    }
```

Usage in a ViewModel:

```kotlin
fun refresh() {
    viewModelScope.launch {
        _state.update { it.copy(isLoading = true) }
        runCatchingCancellable { repository.fetchFeed() }
            .onSuccess { feed -> _state.update { it.copy(isLoading = false, feed = feed) } }
            .onFailure { e -> _state.update { it.copy(isLoading = false, error = e.toUiMessage()) } }
    }
}
```

### `map` vs `mapCatching`

```kotlin
fun parseAge(raw: String): Result<Int> = runCatching { raw.trim().toInt() }

fun demo() {
    val ok = parseAge("42")

    // map: an exception inside the transform is NOT caught, it propagates to the caller.
    val a: Result<Int>? = try {
        ok.map { age -> require(age < 30) { "too old" }; age }   // throws IAE here
    } catch (e: IllegalArgumentException) {
        null
    }

    // mapCatching: an exception inside the transform becomes Result.failure.
    val b: Result<Int> = ok.mapCatching { age -> require(age < 30) { "too old" }; age }
    println(b.exceptionOrNull()?.message) // too old

    // fold: collapse to one type at the edge.
    val label: String = parseAge("x").fold(
        onSuccess = { "Age $it" },
        onFailure = { "Invalid age" },
    )
    println("$a $label") // null Invalid age
}
```

### Typed domain errors with a sealed hierarchy

```kotlin
import java.io.IOException
import kotlin.coroutines.cancellation.CancellationException
import retrofit2.HttpException

sealed interface Outcome<out T, out E> {
    data class Success<T>(val value: T) : Outcome<T, Nothing>
    data class Failure<E>(val error: E) : Outcome<Nothing, E>
}

inline fun <T, E, R> Outcome<T, E>.map(transform: (T) -> R): Outcome<R, E> = when (this) {
    is Outcome.Success -> Outcome.Success(transform(value))
    is Outcome.Failure -> this
}

inline fun <T, E, R> Outcome<T, E>.flatMap(transform: (T) -> Outcome<R, E>): Outcome<R, E> = when (this) {
    is Outcome.Success -> transform(value)
    is Outcome.Failure -> this
}

sealed interface ProfileError {
    data object Offline : ProfileError
    data object NotFound : ProfileError
    data object SessionExpired : ProfileError
    data class Server(val code: Int) : ProfileError
}

class ProfileRepository(private val api: ProfileApi) {

    suspend fun profile(userId: String): Outcome<Profile, ProfileError> =
        try {
            Outcome.Success(api.profile(userId).toDomain())
        } catch (e: CancellationException) {
            throw e
        } catch (e: IOException) {
            Outcome.Failure(ProfileError.Offline)
        } catch (e: HttpException) {
            Outcome.Failure(
                when (e.code()) {
                    // The auth layer already tried a refresh. It must fail with IOException, not
                    // let this 401 through, when the refresh failed for network or 5xx reasons.
                    401 -> ProfileError.SessionExpired
                    404 -> ProfileError.NotFound
                    else -> ProfileError.Server(e.code())
                },
            )
        }
        // Anything else (a NullPointerException from a mapper bug, an IllegalStateException)
        // is NOT caught: it is a bug, and it should crash in debug and reach crash reporting.
        // Malformed JSON (SerializationException) needs its own catch if the server is not trusted.
}
```

The ViewModel then handles each case exhaustively:

```kotlin
fun ProfileError.toMessage(): Int = when (this) {
    ProfileError.Offline -> R.string.error_offline
    ProfileError.NotFound -> R.string.error_profile_missing
    ProfileError.SessionExpired -> R.string.error_session_expired
    is ProfileError.Server -> R.string.error_generic
}
```

Adding a new `ProfileError` subtype is now a compile error everywhere it is not handled, which is the main argument for sealed errors over `Result`.

### Arrow `Either` and the `Raise` DSL

```kotlin
import arrow.core.Either
import arrow.core.raise.Raise
import arrow.core.raise.either
import arrow.core.raise.ensure
import arrow.core.raise.ensureNotNull

sealed interface TransferError {
    data object SameAccount : TransferError
    data class InsufficientFunds(val missingCents: Long) : TransferError
    data object UnknownAccount : TransferError
}

// A function with Raise<E> as receiver can fail with a typed error, without returning a wrapper.
fun Raise<TransferError>.validateTransfer(
    from: Account?,
    to: Account?,
    amountCents: Long,
): Pair<Account, Account> {
    val source = ensureNotNull(from) { TransferError.UnknownAccount }
    val target = ensureNotNull(to) { TransferError.UnknownAccount }
    ensure(source.id != target.id) { TransferError.SameAccount }
    ensure(source.balanceCents >= amountCents) {
        TransferError.InsufficientFunds(amountCents - source.balanceCents)
    }
    return source to target
}

fun prepareTransfer(from: Account?, to: Account?, amountCents: Long): Either<TransferError, Pair<Account, Account>> =
    either { validateTransfer(from, to, amountCents) }

data class Account(val id: String, val balanceCents: Long)
```

`raise` (used inside `ensure`) short-circuits the `either { }` block, like a typed `throw` that cannot escape the block. The happy path reads like plain code.

### Contracts you can write yourself

```kotlin
import kotlin.contracts.ExperimentalContracts
import kotlin.contracts.InvocationKind
import kotlin.contracts.contract

data class Session(val token: String, val expiresAtMillis: Long)

@OptIn(ExperimentalContracts::class)
fun Session?.isValid(nowMillis: Long): Boolean {
    contract {
        // If this returns true, the receiver is not null.
        returns(true) implies (this@isValid != null)
    }
    return this != null && expiresAtMillis > nowMillis
}

@OptIn(ExperimentalContracts::class)
inline fun <T> traced(name: String, block: () -> T): T {
    contract {
        // The lambda runs exactly once, here, before traced returns.
        callsInPlace(block, InvocationKind.EXACTLY_ONCE)
    }
    val start = System.nanoTime()
    try {
        return block()
    } finally {
        println("$name took ${(System.nanoTime() - start) / 1_000_000} ms")
    }
}

fun use(session: Session?) {
    if (session.isValid(System.currentTimeMillis())) {
        println(session.token)          // smart cast to Session thanks to the contract
    }

    val config: String                  // a val assigned inside a lambda
    traced("load config") { config = "loaded" }
    println(config)                     // allowed only because of EXACTLY_ONCE
}
```

### `@Throws` at the boundaries

```kotlin
import java.io.IOException
import kotlin.coroutines.cancellation.CancellationException
// @Throws resolves to kotlin.Throws, which is available in common code and maps to kotlin.jvm.Throws on the JVM.

class ExportService {
    // Java callers can now write catch (IOException e).
    @Throws(IOException::class)
    fun exportToFile(path: String) {
        if (path.isBlank()) throw IOException("No path")
        // ...
    }
}

// In KMP shared code (commonMain, with kotlinx.io.IOException because java.io is JVM-only):
// becomes `async throws` or a completion handler with an error in Swift. Without @Throws, an IOException reaching Swift terminates the app.
class SyncService {
    @Throws(IOException::class, CancellationException::class)
    suspend fun sync() {
        // ...
    }
}
```

## Pitfalls and interview traps

> [!TRAP]
> **"`runCatching` is the idiomatic way to call a suspend function safely."** It catches `Throwable`, including `CancellationException`, so the coroutine keeps running after cancellation and logs bogus errors. Rethrow `CancellationException` (a `runCatchingCancellable` helper) or catch the specific exceptions you expect.

> [!TRAP]
> **`catch (e: IllegalStateException)` around a suspend call.** `CancellationException` extends `IllegalStateException` on the JVM, so this also swallows cancellation. The same applies to `catch (e: Exception)` and `catch (e: Throwable)`.

> [!TRAP]
> **`Result.map` catches exceptions in the transform.** It does not. `map` rethrows anything the lambda throws; only `mapCatching` and `recoverCatching` convert it into a failure.

> [!TRAP]
> **"Contracts are checked by the compiler."** They are trusted, not verified. A function that declares `returns() implies (x != null)` but can return with `x == null` makes the compiler insert no check, and the code crashes later with an NPE that looks impossible.

> [!TRAP]
> **`return` inside `finally`.** A `return` (or `throw`) in `finally` replaces whatever the `try` block was doing, including discarding an exception in flight. Never return from `finally`; use it for cleanup only.

> [!TRAP]
> **`catch (e: Exception)` does not catch `TODO()`.** `NotImplementedError` and `StackOverflowError` are `Error`s. That is usually what you want, but a placeholder `TODO()` in a code path tested with a broad `Exception` catch will crash, not fail gracefully.

> [!WARNING]
> **Swallowing exceptions to "avoid crashes".** Catching `Throwable` at the top of every ViewModel call turns a crash with a stack trace into a blank screen with no signal. Catch what you expect, report the rest as non-fatal where a fallback exists, and let real bugs crash in debug builds so they are fixed.

> [!WARNING]
> **Unlisted exceptions crash iOS in KMP.** A shared Kotlin function that throws an exception not listed in `@Throws` terminates the iOS process, even if the Android side handles it fine. Prefer returning sealed results from the shared API, and add `@Throws` where exceptions must cross.

## Interview questions

### Q1. Kotlin has no checked exceptions. What does that mean in practice, and what replaced them?

It means the compiler never forces you to declare or catch an exception. A Kotlin function can throw `IOException` without a `throws` clause and callers can ignore it. The JVM never enforced checked exceptions anyway; only `javac` does.

The reasoning is that checked exceptions in large codebases produce empty catch blocks, exception wrapping and signatures that expose implementation details, so they rarely deliver the safety they promise. The trade-off is that the type system no longer documents failure.

What replaces them is a convention: model **expected** failures as values (nullable returns, sealed result types, `Result`, Arrow `Either`) so they appear in the signature and the `when` must handle them, and keep exceptions for **unexpected** failures: bugs, broken invariants and programmer errors. At interop boundaries `@Throws` restores the checked signature for Java and Swift callers.

### Q2. `try` is an expression. What value does it produce and what does `finally` do?

The value is the last expression of the `try` block if it completes normally, or the last expression of the `catch` block that handled the exception. `finally` always runs, for cleanup, and its value is ignored:

```kotlin
val count = try { input.toInt() } catch (e: NumberFormatException) { 0 } finally { log("done") }
```

If no catch matches, the exception propagates after `finally` runs. `throw` is also an expression of type `Nothing`, which lets you write `val user = cache[id] ?: throw MissingUser(id)` and have the compiler smart cast after it. One trap: a `return` or `throw` inside `finally` overrides the result of the `try`, including silently discarding an in-flight exception.

### Q3. When do you use `require`, `check`, `error` and `assert`?

- `require` for arguments: it throws `IllegalArgumentException`, meaning the caller made a mistake. `require(pageSize in 1..100) { "pageSize was $pageSize" }`.
- `check` for object state: it throws `IllegalStateException`, meaning this object is not ready for the call. `check(isConnected) { "send() before connect()" }`.
- `requireNotNull` and `checkNotNull` return the value as non-null thanks to their contracts.
- `error("msg")` for unconditional failure where a branch should be impossible, typed `Nothing`.
- `assert` is active only when assertions are enabled. On Android that means debug builds (D8 switches them on since AGP 4.1), so the check vanishes in release. I don't rely on it.

The message lambdas are lazy, so detailed messages are free on the happy path. These checks are for programmer errors, which should crash loudly, not for expected failures like a wrong password.

### Q4. What is `Result<T>` and how is it implemented?

`Result<T>` is a standard library inline value class that holds either a success value or a `Throwable`. It has a single `Any?` field: the value itself for success, or an internal `Failure` wrapper holding the exception.

Because it is a value class, returning it from a function usually avoids allocating a wrapper for successes; it is boxed when used generically, for example inside `Flow<Result<T>>` or a `List`. Its API covers creation (`runCatching`, `Result.success`, `Result.failure`), extraction (`getOrNull`, `getOrElse`, `getOrThrow`, `exceptionOrNull`), transformation (`map`, `mapCatching`, `recover`, `fold`) and side effects (`onSuccess`, `onFailure`).

Its limitation is the error type: always `Throwable`. It cannot tell the UI "invalid credentials" vs "account locked" without `is` checks on exception classes, and the compiler cannot enforce exhaustive handling. I use it at boundaries that wrap throwing APIs, and sealed types for domain outcomes.

### Q5. What is the problem with `runCatching` inside coroutines?

`runCatching` catches every `Throwable`, and coroutine cancellation is delivered as a `CancellationException` thrown at the next suspension point. So `runCatching { api.load() }` in a cancelled coroutine returns `Result.failure(CancellationException)` instead of letting the coroutine unwind.

The coroutine's `Job` is still cancelled, so the next suspending call usually throws again, but all the non-suspending code in between runs: error states are pushed to a screen that no longer exists, non-fatal reports flood crash reporting with "Job was cancelled", and a `while (true)` retry loop whose suspending calls are all inside `runCatching` never exits: every call fails at once and the loop spins.

The fix:

```kotlin
inline fun <T> runCatchingCancellable(block: () -> T): Result<T> =
    try { Result.success(block()) }
    catch (e: CancellationException) { throw e }
    catch (e: Throwable) { Result.failure(e) }
```

> [!SENIOR]
> Add two refinements. First, a `CancellationException` can come from somewhere other than your own cancellation, such as awaiting a `Deferred` another coroutine cancelled; calling `currentCoroutineContext().ensureActive()` in the catch rethrows only when *this* coroutine is cancelled. Second, at team scale you enforce it: a detekt rule or a lint check that flags `runCatching` and broad catches in suspend functions, plus a shared helper, beats code review comments.

### Q6. Why can `catch (e: IllegalStateException)` break coroutine cancellation?

Because on the JVM `kotlinx.coroutines.CancellationException` is `java.util.concurrent.CancellationException`, which extends `IllegalStateException`. A handler written for "state" errors also matches cancellation, swallowing it exactly like `runCatching`.

This is easy to miss in code review because the catch looks narrow. The fix is the same: add a `catch (e: CancellationException) { throw e }` before it, or catch the specific exception type you expect. `TimeoutCancellationException` from `withTimeout` is also a `CancellationException`, which is another reason to prefer `withTimeoutOrNull` when you want a timeout to be a normal result.

### Q7. `Result`, a sealed result type, or Arrow `Either`: how do you choose?

| Need | Choice |
| --- | --- |
| Wrap a throwing third-party API at a boundary | `Result` or a plain try/catch |
| Domain outcome the UI must handle case by case | Sealed type, exhaustive `when` |
| Validation that must report every error, not just the first | Arrow `zipOrAccumulate`, or a hand-written accumulator |
| Team already fluent in functional style, many composed steps | Arrow `Either` and `Raise` |
| Programmer errors, broken invariants | Exceptions (`require`, `check`) |

My default in an Android codebase: exceptions inside the data layer, converted at the repository into a sealed domain error, and `Result` only where the specific error does not matter to anyone. Arrow is a good tool, but it is a team decision: it changes how everyone writes code and adds a dependency to every module that touches domain logic.

### Q8. How do you model errors across layers in an Android app?

The rule I use: **exceptions stay inside the data layer, and each layer speaks its own error language.**

1. **Data sources** (Retrofit, Room, DataStore) throw: `IOException`, `HttpException`, `SQLiteException`, serialization exceptions.
2. **Repositories** catch exactly those, map them to a domain error (`Offline`, `NotFound`, `SessionExpired`, `Server(code)`), rethrow `CancellationException`, and let anything else (bugs) propagate to crash reporting.
3. **Use cases and ViewModels** work with sealed outcomes. The ViewModel maps domain errors to UI state: a string resource, whether to show a retry button, whether to route to login.
4. **UI** renders state. It never sees an exception.

Cross-cutting concerns live in one place: `SessionExpired`, raised only when the refresh token was really rejected (never on a timeout, 5xx or offline refresh), triggers a logout flow from a single observer, not from every screen; non-fatal logging happens in the repository's mapping function so it is consistent.

> [!SENIOR]
> At lead level, describe how you keep this consistent: a shared `DomainError` base for cross-cutting cases, a mapping function per data source that is unit tested with fake exceptions, a lint or detekt rule against broad catches, and a convention for which errors are reported as non-fatal. Also say what you do *not* do: wrap every exception in a generic `UnknownError`, which hides bugs.

### Q9. When should code throw instead of returning an error value?

Throw when the failure means the program is wrong: a violated precondition, an impossible state, a missing DI binding, a bug in a mapper. These should crash in development and be reported in production, because no caller can meaningfully recover. `require`, `check` and `error` exist for this.

Return a value when the failure is an expected outcome the caller must handle: wrong password, network down, item sold out, validation error. Making these values forces the caller to handle them and keeps the happy path free of try/catch.

A useful test: "Would a product manager write a requirement for what the user sees in this case?" If yes, it is a domain outcome and should be a value. If the only response is "fix the code", it is an exception.

### Q10. What are Kotlin contracts and how does the standard library use them?

A contract is a declaration, at the start of a function body, that tells the compiler something about the function's behaviour it cannot infer itself. Two families:

- **Returns contracts**: `returns() implies (x != null)` (used by `requireNotNull`, `checkNotNull`), `returns(false) implies (this@isNullOrEmpty != null)` (used by `isNullOrEmpty`). After the call, the compiler smart casts.
- **CallsInPlace contracts**: `callsInPlace(block, InvocationKind.EXACTLY_ONCE)` (used by `run`, `let`, `apply`, `also`, `with`). The compiler knows the lambda runs right here, a fixed number of times, so you can initialise a `val` inside it and the compiler can reason about captured variables.

Declaring your own needs `@OptIn(ExperimentalContracts::class)`, the `contract { }` call must be the first statement, and the function must be one the compiler can rely on (top-level or final). Kotlin 2.2.20 added experimental `returnsNotNull()`, `holdsIn` and contracts in property accessors, and Kotlin 2.4 added an experimental `returnsResultOf()` for the unused return value checker.

### Q11. What happens if a contract is wrong?

The compiler believes it. A `returns` contract is not verified against the function body, so a contract that claims `returns(true) implies (x != null)` when the function can return `true` with `x == null` lets the caller smart cast `x` to non-null. No runtime check is inserted, so the caller later fails with a `NullPointerException` (or a `ClassCastException` for type contracts) on a line the compiler said was safe.

That is why contracts are still opt-in to declare, and why I keep them to tiny, obviously correct helpers with unit tests. A `callsInPlace(EXACTLY_ONCE)` on a function that sometimes skips the lambda is even worse: a `val` could be read before it is initialised (K2 warns only when it can see the mismatch).

### Q12. What does `@Throws` do, and why does it matter more in Kotlin Multiplatform?

On the JVM, `@Throws(IOException::class)` adds a `throws` clause to the generated method so Java callers can catch the checked exception; without it, `javac` refuses `catch (IOException e)` around the call.

In KMP it decides whether the iOS app survives. Kotlin exceptions that reach Swift or Objective-C are fatal unless the function declares them with `@Throws`. Declared ones become `NSError` and the Swift signature becomes `throws`. Suspend functions without `@Throws` propagate only `CancellationException`; when you add `@Throws` to a suspend function you must include `CancellationException`.

So in shared code I avoid exceptions in the public API entirely and return sealed results, which Swift sees as ordinary objects. Where an exception must cross, it is listed in `@Throws` and there is a test calling it from Swift.

### Q13. How would you validate a form and report every error, not just the first?

Exceptions and `Result` stop at the first failure, so they are wrong for this. Collect errors instead:

```kotlin
sealed interface FieldError {
    data object EmailInvalid : FieldError
    data object PasswordTooShort : FieldError
    data object TermsNotAccepted : FieldError
}

data class SignUpForm(val email: String, val password: String, val acceptedTerms: Boolean)

fun validate(form: SignUpForm): List<FieldError> = buildList {
    if (!form.email.contains('@')) add(FieldError.EmailInvalid)
    if (form.password.length < 12) add(FieldError.PasswordTooShort)
    if (!form.acceptedTerms) add(FieldError.TermsNotAccepted)
}
```

The UI then shows each error next to its field. With Arrow, `zipOrAccumulate` does the same while also building the validated object when everything passes, returning `Either<NonEmptyList<FieldError>, ValidSignUp>`. Either way, the key is that validation errors are data for the UI, not exceptions.

### Q14. What happens if the initialiser of `by lazy` throws?

The exception propagates to the caller and the value is **not** cached. The next access runs the initialiser again. With the default `SYNCHRONIZED` mode the retry is still guarded by the lock, so only one thread runs it at a time.

That is usually what you want for transient failures (a file not yet available), but it surprises people who expect "lazy" to mean "run at most once". If the initialiser is expensive and deterministic, a failure that retries on every access can turn into a performance problem; in that case catch inside the initialiser and store a fallback or a failed state explicitly.

### Q15. How do you combine Flow and error handling for UI state?

A common pattern is to map a data `Flow<T>` into a flow of UI-ready states that includes loading and error, so the ViewModel never collects with a try/catch:

```kotlin
sealed interface Load<out T> {
    data object Loading : Load<Nothing>
    data class Ready<T>(val data: T) : Load<T>
    data class Failed(val error: Throwable) : Load<Nothing>
}

fun <T> Flow<T>.asLoad(): Flow<Load<T>> =
    map<T, Load<T>> { Load.Ready(it) }
        .onStart { emit(Load.Loading) }
        .catch { e -> emit(Load.Failed(e)) }   // catch does not intercept downstream or cancellation
```

`catch` only handles upstream exceptions and does not catch cancellation of the collector, so it is safe in a way `runCatching` is not. After `catch` emits, the flow completes; if the screen needs to keep observing, put a `retry` or `retryWhen` before it for transient errors. The Flow topic in the Concurrency section covers exception transparency in detail.

### Q16. What should crash the app and what should not?

Crash (in debug always, in release through the normal uncaught handler):

- Broken invariants and programmer errors: failed `require` and `check`, impossible `when` branches, DI misconfiguration, a mapper that receives data it was never designed for.

Do not crash, handle as a value:

- Network failures, timeouts, server errors, offline mode, expired sessions, validation errors, permission denials.

Somewhere in between, report as non-fatal and degrade:

- Optional features failing (a recommendation widget whose data is malformed), analytics failures, a corrupt cache that can be cleared and refetched.

The goal is a crash-free rate that reflects real user pain, not one inflated by swallowed bugs. Google Play's Android vitals treats a user-perceived crash rate above 1.09% as bad behaviour, so a strategy that hides crashes behind blank screens may look good on that metric while users still fail.

### Q17. You join a team where every repository function is wrapped in `runCatching` and returns `Result<T>`, and the UI shows "Something went wrong" for everything. How do you improve it?

I would treat it as a migration, not a rewrite:

1. **Fix correctness first.** Replace `runCatching` with a cancellation-safe helper across the codebase (a mechanical change), and add a lint or detekt rule so it does not come back.
2. **Find the errors users actually hit.** Crash reporting non-fatals and support tickets show the top few: offline, session expired, maybe a specific 409 conflict.
3. **Introduce sealed domain errors per feature**, starting with the highest-traffic screens. Repositories map the specific exceptions to them; the rest still propagate.
4. **Give each error a UI**: offline banner with retry, re-login for session expiry, inline messages for validation.
5. **Stop catching bugs.** Remove the catch-all for `NullPointerException` and friends so they reach crash reporting and get fixed.

> [!SENIOR]
> The lead-level answer includes how to measure success (fewer generic-error screens, fewer support tickets, crash-free rate that now reflects reality and then improves) and how to bring the team along: a short design doc with the error taxonomy, a reference implementation in one feature, and a review checklist.

### Q18. How do Kotlin's error handling tools fit together with modern Kotlin features?

Several newer features make error handling cleaner:

- **Sealed hierarchies with `data object`** and **guard conditions in `when`** (stable since Kotlin 2.2) make exhaustive handling concise: `is ProfileError.Server if error.code >= 500 -> ...`.
- **Context parameters** (stable in Kotlin 2.4) let a `Raise<E>`-style error context or a logger be passed implicitly instead of threading it through every call.
- **The unused return value checker** (experimental in 2.3 and 2.4, stable and on by default in `check` mode in Kotlin 2.5) flags a dropped `Result` or `Outcome`, which catches the classic bug of calling a function that returns an error value and ignoring it.
- **Rich Errors**, a proposal for error union types in the language, is under KEEP discussion and not available yet.

The point for an interview: the language is moving toward errors as typed values, so code written with sealed outcomes today will fit that direction.

## Problem solving

### Problem 1: Spot the bugs

This repository function is called from `viewModelScope`. Find every problem.

```kotlin
suspend fun loadOrders(): List<Order> {
    return try {
        val result = runCatching { api.orders() }
        result.map { dto -> dto.map { it.toDomain() } }.getOrThrow()
    } catch (e: Exception) {
        Log.e("Orders", "failed", e)
        emptyList()
    } finally {
        return cache.orders()
    }
}
```

#### Solution

1. **`runCatching` swallows cancellation** into a `Result`. Then `getOrThrow()` rethrows it, only for the outer `catch (e: Exception)` to catch it again (it is an `IllegalStateException`), log it as an error and return an empty list. Cancellation never unwinds.
2. **`map` does not catch** exceptions from `toDomain()`, so a mapper bug escapes `Result` and is then hidden by the broad catch, logged as a network failure.
3. **`return` in `finally`** overrides everything: the function always returns `cache.orders()`, discarding both the API result and any exception. The API call is effectively dead code.
4. **Empty list on failure** makes "no orders" indistinguishable from "could not load", so the UI shows an empty state instead of an error.

A corrected version:

```kotlin
sealed interface OrdersError {
    data object Offline : OrdersError
    data class Server(val code: Int) : OrdersError
}

suspend fun loadOrders(): Outcome<List<Order>, OrdersError> =
    try {
        val orders = api.orders().map { it.toDomain() }   // mapper bugs propagate as crashes
        cache.save(orders)
        Outcome.Success(orders)
    } catch (e: CancellationException) {
        throw e
    } catch (e: IOException) {
        cache.orders().takeIf { it.isNotEmpty() }
            ?.let { Outcome.Success(it) }                   // offline: serve cached data
            ?: Outcome.Failure(OrdersError.Offline)
    } catch (e: HttpException) {
        Outcome.Failure(OrdersError.Server(e.code()))
    }
```

### Problem 2: Retry transient errors with typed results

Write `retryTransient` that runs a suspend block returning `Outcome<T, E>`, retries up to `maxAttempts` times with exponential backoff only when a predicate says the error is transient, and never retries after cancellation.

#### Solution

```kotlin
import kotlinx.coroutines.delay

suspend fun <T, E> retryTransient(
    maxAttempts: Int = 3,
    initialDelayMs: Long = 500,
    maxDelayMs: Long = 8_000,
    isTransient: (E) -> Boolean,
    block: suspend () -> Outcome<T, E>,
): Outcome<T, E> {
    require(maxAttempts >= 1) { "maxAttempts must be at least 1, was $maxAttempts" }
    var delayMs = initialDelayMs
    repeat(maxAttempts - 1) {
        when (val outcome = block()) {
            is Outcome.Success -> return outcome
            is Outcome.Failure -> {
                if (!isTransient(outcome.error)) return outcome
                delay(delayMs)                  // suspension point: throws if cancelled
                delayMs = (delayMs * 2).coerceAtMost(maxDelayMs)
            }
        }
    }
    return block()                              // last attempt, returned as is
}

// Usage
suspend fun profileWithRetry(repo: ProfileRepository, id: String) =
    retryTransient(
        isTransient = { e: ProfileError -> e is ProfileError.Offline || (e is ProfileError.Server && e.code >= 500) },
    ) { repo.profile(id) }
```

Why it is correct: errors are values, so there is no try/catch to swallow cancellation; `delay` throws `CancellationException` if the scope is cancelled, which propagates normally; non-transient errors (`NotFound`, `SessionExpired`) return immediately. In production add jitter to the delay so many clients do not retry in lock-step, and respect a server `Retry-After` when present. Complexity is O(maxAttempts) calls; worst-case extra latency is the sum of the delays.

### Problem 3: A safe `requireAll` with a contract

Write a function `requireAllNotNull(a, b)` that throws `IllegalArgumentException` if either argument is null and lets the compiler smart cast both afterwards. Explain why the contract is safe.

#### Solution

```kotlin
import kotlin.contracts.ExperimentalContracts
import kotlin.contracts.contract

@OptIn(ExperimentalContracts::class)
fun <A : Any, B : Any> requireAllNotNull(a: A?, b: B?, name: String = "arguments") {
    contract {
        returns() implies (a != null && b != null)
    }
    if (a == null || b == null) {
        // Say which one is null, never the values: a token would end up in crash reports.
        throw IllegalArgumentException("$name must not be null: first=${a == null}, second=${b == null}")
    }
}

fun startCall(token: String?, roomId: String?) {
    requireAllNotNull(token, roomId, "token and roomId")
    connect(token, roomId)   // both smart cast to String
}

fun connect(token: String, roomId: String) = println("connect $roomId with ${token.take(4)}")
```

The contract says: if this function returns normally, both are non-null. The body only returns normally when the `if` is false, which is exactly when both are non-null; every other path throws. Because the compiler does not verify this, the safety rests on the body being this simple, so it gets a unit test covering both null cases. A `returns() implies` contract on a function with several return paths is where mistakes creep in.

## Recap

- Kotlin has no checked exceptions: model expected failures as values (nullable, sealed, `Result`, `Either`) and keep exceptions for bugs and invariants.
- `try` and `throw` are expressions; `throw` has type `Nothing`; never `return` from `finally`.
- `require` is for arguments (IAE), `check` for state (ISE), `error` for impossible branches; `assert` runs only in debug builds on Android.
- `Result` is a value class with an untyped `Throwable` error; `map` rethrows from the transform, `mapCatching` captures.
- `runCatching` and broad catches (`Throwable`, `Exception`, `IllegalStateException`) swallow `CancellationException`; use a cancellation-safe helper or catch specific exceptions.
- Use sealed domain errors for outcomes the UI must handle exhaustively; Arrow `Either` and `Raise` add typed short-circuiting and error accumulation at the cost of a team-wide dependency.
- Exceptions stay in the data layer; repositories map them to domain errors; ViewModels map domain errors to UI state; bugs propagate to crash reporting.
- Contracts (`returns implies`, `callsInPlace`) power smart casts and `val` initialisation in lambdas; they are trusted, not verified, and still opt-in to declare.
- `@Throws` restores checked signatures for Java and is essential in KMP: undeclared exceptions crash iOS; suspend functions need `CancellationException` listed.
