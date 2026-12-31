---
title: Channels, Select & Producers
summary: Channels as suspending queues between coroutines, capacity types and overflow, close versus cancel, produce, fan-out, fan-in and pipelines, the select expression, channels versus flows, consumeAsFlow versus receiveAsFlow, and the actor pattern.
level: advanced
tags: [android, kotlin, coroutines, channels, select, produce, actor, concurrency]
checked: 2026-12-23
---

## Overview

A `Channel` is a queue between coroutines in which `send` and `receive` **suspend** instead of blocking. It is the coroutine version of a `BlockingQueue`: one side produces items, the other consumes them, and the channel handles hand-off and backpressure.

Most Android code never touches a channel directly, because `Flow` covers streams and `StateFlow` covers state. Channels still sit underneath many things you use: `channelFlow`, `callbackFlow`, `flowOn`, `buffer` and `produceIn` are all built on them. And you reach for them directly in a few specific situations: one-off UI effects delivered to exactly one consumer, a work queue processed by a pool of workers, a pipeline of stages, and the actor pattern, where one coroutine owns some mutable state and others send it messages.

Interviewers ask about channels to see whether you understand **communication between concurrent coroutines**: what each capacity does, what happens to items when a channel is closed or cancelled, why `consumeAsFlow` can only be collected once, how `select` chooses between clauses, and when a channel is the wrong tool and a flow is right.

## How it works under the hood

### Two interfaces

```kotlin
interface SendChannel<in E> {
    suspend fun send(element: E)
    fun trySend(element: E): ChannelResult<Unit>
    fun close(cause: Throwable? = null): Boolean
    val isClosedForSend: Boolean
    fun invokeOnClose(handler: (cause: Throwable?) -> Unit)
}

interface ReceiveChannel<out E> {
    suspend fun receive(): E
    suspend fun receiveCatching(): ChannelResult<E>
    fun tryReceive(): ChannelResult<E>
    fun cancel(cause: CancellationException? = null)
    val isClosedForReceive: Boolean
    operator fun iterator(): ChannelIterator<E>
}

interface Channel<E> : SendChannel<E>, ReceiveChannel<E>
```

Splitting the two sides lets you hand a producer only a `SendChannel` and a consumer only a `ReceiveChannel`, which is how `produce` and `ProducerScope` expose them.

Each element is delivered to **exactly one** receiver. That is the fundamental difference from `SharedFlow`, which delivers every value to every collector.

### Capacity types

`Channel<E>(capacity, onBufferOverflow, onUndeliveredElement)` creates one of these:

| Capacity | Buffer | `send` suspends when | Typical use |
| --- | --- | --- | --- |
| `RENDEZVOUS` (0, the default) | None | No receiver is waiting: sender and receiver must meet | Hand-off where producer and consumer should run in lockstep |
| `BUFFERED` | 64 by default (system property `kotlinx.coroutines.channels.defaultBuffer`) | The buffer is full | General work queues, UI effects |
| Fixed `n` | `n` elements | `n` elements are waiting | Bounded queues with explicit backpressure |
| `CONFLATED` | One slot, newest wins | Never | "Latest value" signals |
| `UNLIMITED` | Unbounded linked list | Never | Rare: when a sender must never suspend and memory is bounded elsewhere |

`onBufferOverflow` (`SUSPEND`, `DROP_OLDEST`, `DROP_LATEST`) changes what happens when the buffer is full. `CONFLATED` is shorthand for capacity 1 with `DROP_OLDEST`.

```mermaid
sequenceDiagram
    participant P as Producer
    participant CH as Rendezvous channel
    participant C as Consumer
    P->>CH: send A
    Note over P: suspended, no receiver yet
    C->>CH: receive
    CH->>C: A
    Note over P: resumed
    C->>CH: receive
    Note over C: suspended, no sender yet
    P->>CH: send B
    CH->>C: B
```

### Implementation in brief

Since kotlinx.coroutines 1.7, all channel types share one implementation, `BufferedChannel`, based on a lock-free algorithm described by the library authors (Koval, Alistarh and Elizarov, "Fast and Scalable Channels in Kotlin Coroutines", PPoPP 2023). It keeps a linked list of fixed-size segments of cells and two atomic counters, one for senders and one for receivers. A `send` takes the next sender index and works on that cell: either it finds a waiting receiver and hands the element over, or it stores the element (if buffer space allows) or parks itself in the cell. A `receive` does the mirror image.

The practical points: channels are fast and do not use locks on the hot path; suspended senders and receivers are resumed in FIFO order, so a channel is fair; and the `UNLIMITED` channel allocates segments as it grows, so a stalled consumer means unbounded memory.

### `trySend`, `tryReceive` and `trySendBlocking`

The `try` variants never suspend. They return a `ChannelResult` that is a success, a failure (the buffer is full or empty) or closed. `trySend` is what you call from non-suspending code, such as a listener inside `callbackFlow`. `trySendBlocking` (not available on JS and Wasm) blocks the calling thread until the element is accepted: useful to bridge a callback that arrives on a background thread you own and where you want backpressure, never on the main thread.

### Close versus cancel

These are different operations with different effects on buffered items:

| Operation | Called by | Effect on buffered items | Effect on receivers |
| --- | --- | --- | --- |
| `close()` | Usually the producer | Kept: receivers drain them first | After draining, `receive` throws `ClosedReceiveChannelException`; `for` loops end normally |
| `close(cause)` | Producer, after a failure | Kept | After draining, `receive` throws `cause` |
| `cancel()` | Usually the consumer | Discarded (passed to `onUndeliveredElement`) | Pending and future `receive` calls throw `CancellationException`; senders fail too |

`close` is a special token placed at the end of the queue, so everything sent before it is still delivered. That is why a `for (item in channel)` loop processes all items and then exits cleanly. After `close`, `isClosedForSend` is `true` at once, and `isClosedForReceive` becomes `true` once the buffer is empty.

```mermaid
stateDiagram-v2
    state "Open" as Open
    state "Closed for send, draining" as Draining
    state "Closed for receive" as Done
    state "Cancelled, buffer discarded" as Cancelled
    Open --> Draining: close
    Draining --> Done: buffer empty
    Open --> Done: close with empty buffer
    Open --> Cancelled: cancel
    Draining --> Cancelled: cancel
```

### `onUndeliveredElement`: not leaking resources

If elements are resources (open files, bitmaps, database cursors), an element can be lost in three ways: the channel is cancelled with items in the buffer, a `send` fails before its element gets in (its coroutine is cancelled, or the channel is closed or cancelled), or a `receive` resumed with an element but the receiving coroutine was cancelled before it got to run (coroutines guarantee prompt cancellation, so a cancelled receiver does not return the element). `onUndeliveredElement` is called in each of those cases so you can close the resource. It must be fast and must not throw, because it can run inside internal operations.

### `produce`: a coroutine plus a channel

```kotlin
@OptIn(ExperimentalCoroutinesApi::class)
fun CoroutineScope.numbers(): ReceiveChannel<Int> = produce(capacity = Channel.BUFFERED) {
    var n = 0
    while (true) send(n++)      // `this` is a ProducerScope: a CoroutineScope and a SendChannel
}
```

`produce` launches a coroutine that owns a channel and returns the `ReceiveChannel` side. When the coroutine completes, the channel is closed; if it fails, the channel is closed with that exception, so consumers see the failure. If a consumer cancels the channel, the producer coroutine is cancelled. Because `produce` is a child of the scope, it follows structured concurrency: cancelling the scope stops it.

`produce` is still marked `@ExperimentalCoroutinesApi`. In app code, a `channelFlow` or `flow` is usually the better public type; `produce` shines inside a function for pipelines and worker pools.

### Fan-out, fan-in and pipelines

```mermaid
flowchart LR
  P["producer: page IDs"] --> CH["channel: work queue"]
  CH --> W1["worker 1"]
  CH --> W2["worker 2"]
  CH --> W3["worker 3"]
  W1 --> R["results channel"]
  W2 --> R
  W3 --> R
  R --> A["aggregator"]
```

- **Fan-out**: several coroutines receive from one channel. Each element goes to one worker, so work is distributed. Use `for (x in channel)` in workers (safe with several consumers), not `consumeEach` (which cancels the channel when one consumer finishes or fails).
- **Fan-in**: several coroutines send to one channel. The consumer sees an interleaving of all producers.
- **Pipeline**: a chain of stages, each a coroutine that receives from one channel and sends to the next. Each stage runs concurrently with the others, and bounded channels between stages give backpressure.

The number of workers is your concurrency limit, which makes fan-out the classic answer to "process N items with at most K in parallel".

### The `select` expression

`select` waits on several suspending operations at once and runs the clause of whichever completes first:

```kotlin
val result = select<String> {
    responses.onReceive { "response: $it" }
    errors.onReceiveCatching { r -> "error channel: ${r.getOrNull()}" }
    deferredFallback.onAwait { "fallback: $it" }
    onTimeout(2_000) { "timed out" }        // @ExperimentalCoroutinesApi
}
```

Clauses: `onReceive`, `onReceiveCatching`, `onSend` (for `SendChannel`), `onAwait` (for `Deferred`), `onJoin` (for `Job`), and `onTimeout`. Each clause registers interest; the first to become available wins, and the others are unregistered. Only one clause is ever selected, so in `onSend` only the chosen element is actually sent.

`select` is **biased**: if several clauses are ready at the same moment, the first one in source order wins. In a loop that can starve later clauses. `selectUnbiased` randomises the order of clauses to avoid that. `select` itself is stable; `onTimeout` and the looping helper `whileSelect` are experimental.

`onReceive` throws if the channel is closed, which fails the whole `select`. Use `onReceiveCatching` when a channel may close and you want to handle it, for example by removing it from future selects.

### Channels versus flows

| | `Channel` | `Flow` |
| --- | --- | --- |
| Hot or cold | Hot: exists and buffers independently of receivers | Cold (plain `Flow`) |
| Delivery | Each element to exactly one receiver | Each value to the collector of that run |
| Lifecycle | Must be closed or cancelled explicitly, or by its producer coroutine | Ends when the producer finishes or the collector cancels |
| Concurrency | Designed for communication between coroutines | Sequential by default |
| Public API suitability | Risky: easy to leak a producer or receive twice | Preferred return type |

The rule of thumb: **flows for streams of data, channels for communication between coroutines**. Expose `Flow` from APIs; use channels inside implementations.

### `consumeAsFlow` versus `receiveAsFlow`

Both wrap a `ReceiveChannel` as a `Flow`, and both are hot (the values come from the channel, not from re-running a producer).

- `consumeAsFlow()` can be collected **once**. Collecting it a second time throws `IllegalStateException`. When the collector finishes or is cancelled, the channel is **cancelled**.
- `receiveAsFlow()` can be collected **many times, even concurrently**. Concurrent collectors split the elements between them (fan-out), and a collector finishing does not cancel the channel.

`receiveAsFlow()` is the one for ViewModel effects: the UI collector stops and restarts with the lifecycle, and the channel must survive that. `consumeAsFlow()` suits a one-shot pipeline where the flow owns the channel. The reverse direction, `produceIn(scope)`, turns a flow into a `ReceiveChannel` by collecting it in a new coroutine, which is how you use a flow inside `select`.

### The actor pattern

An actor is a coroutine that owns mutable state and processes messages from a channel one at a time. Because only that coroutine touches the state, there is no lock and no data race, and the channel serialises access.

```mermaid
flowchart LR
  A["caller 1: send Increment"] --> M["mailbox channel"]
  B["caller 2: send Get with reply"] --> M
  C["caller 3: send Increment"] --> M
  M --> X["actor coroutine owns count"]
  X -->|"complete reply"| B
```

The library's `actor {}` builder is marked `@ObsoleteCoroutinesApi` (JVM only), and the replacement with a more complex API never shipped, so production code writes actors by hand: a `Channel` as the mailbox, a `launch` that loops over it, and request messages that carry a `CompletableDeferred` for replies. The same holds for `ticker`, also obsolete: use a `flow` with `delay` or a loop with `delay` instead.

Compared with alternatives: a `Mutex` protects a block of code and is easier for simple invariants; `StateFlow.update` is ideal for a single value with pure transformations; an actor wins when the state machine is complex, involves suspending work per message, or needs strict ordering of operations.

### Where channels hide in everyday Android code

- `callbackFlow` and `channelFlow` give you a `ProducerScope`; `trySend` from a listener puts the value in a buffered channel (64 by default) that the collector drains.
- `flowOn` and `buffer` insert a channel between two coroutines.
- `Channel(BUFFERED).receiveAsFlow()` is the standard one-off effect pattern in ViewModels.
- `BroadcastChannel` and `ConflatedBroadcastChannel` were replaced by `SharedFlow` and `StateFlow`; their deprecation level was raised in 1.9. If you see them in an old codebase, migrating is a safe early refactor.

## Code examples

### Rendezvous hand-off and a clean shutdown

```kotlin
fun main() = runBlocking {
    val channel = Channel<String>()                   // RENDEZVOUS

    launch {
        for (word in listOf("alpha", "beta", "gamma")) {
            println("sending $word")
            channel.send(word)                        // suspends until received
            println("sent $word")
        }
        channel.close()                               // a token at the end of the queue
    }

    for (word in channel) {                           // ends normally after close
        println("received $word")
        delay(100)
    }
    println("done")
}
```

On `runBlocking`'s single thread this prints:

```text
sending alpha
sent alpha
sending beta
received alpha
received beta
sent beta
sending gamma
received gamma
sent gamma
done
```

The receiver is already waiting when `alpha` is sent, so that first `send` completes at once. Every later `send` suspends until the receiver comes back from its `delay`, so the producer is never more than one element ahead. Replace `Channel<String>()` with `Channel<String>(Channel.BUFFERED)` and all three `sending`/`sent` pairs print before `received alpha`, because the producer fills the buffer, closes the channel and finishes before the consumer runs again.

### A bounded worker pool with fan-out

```kotlin
/** Uploads [files] with at most [workers] concurrent uploads, returning one result per file. */
suspend fun uploadAll(
    files: List<File>,
    workers: Int = 4,
    upload: suspend (File) -> UploadResult,
): List<UploadResult> = coroutineScope {
    val queue = Channel<IndexedValue<File>>(capacity = workers)     // small: backpressure on the feeder
    val results = Channel<IndexedValue<UploadResult>>(Channel.UNLIMITED) // bounded by files.size

    launch {                                                          // feeder
        files.withIndex().forEach { queue.send(it) }
        queue.close()                                                 // workers exit their loops
    }

    val pool = List(workers) {
        launch {
            for ((index, file) in queue) {                            // fan-out: each file to one worker
                val result = try {
                    upload(file)
                } catch (e: Exception) {
                    ensureActive()                // rethrows if we are cancelled; a timeout in upload is a failed file
                    UploadResult.Failed(file, e)
                }
                results.send(IndexedValue(index, result))
            }
        }
    }

    launch { pool.joinAll(); results.close() }                        // close results when all workers end

    val ordered = arrayOfNulls<UploadResult>(files.size)
    for ((index, result) in results) ordered[index] = result          // fan-in
    ordered.map { it!! }
}
```

The worker count is the concurrency limit, the small queue keeps the feeder from racing ahead, and indices restore the input order. Everything lives in `coroutineScope`, so cancelling the caller cancels the feeder and every worker. In app code, `flatMapMerge(concurrency = 4)` or a semaphore around `async` can do the same; the channel version gives you explicit control over queueing and worker state, which matters when workers hold a connection or a session.

### A pipeline of stages with `produce`

```kotlin
@OptIn(ExperimentalCoroutinesApi::class)
fun CoroutineScope.readLines(file: File): ReceiveChannel<String> = produce(Dispatchers.IO, capacity = 64) {
    file.bufferedReader().useLines { lines -> lines.forEach { send(it) } }
}

@OptIn(ExperimentalCoroutinesApi::class)
fun CoroutineScope.parse(lines: ReceiveChannel<String>): ReceiveChannel<LogEntry> = produce(Dispatchers.Default) {
    for (line in lines) LogEntry.parseOrNull(line)?.let { send(it) }
}

suspend fun countErrors(file: File): Int = coroutineScope {
    val entries = parse(readLines(file))
    var errors = 0
    for (entry in entries) if (entry.level == Level.ERROR) errors++
    errors
}
```

Reading on IO, parsing on Default and counting in the caller run concurrently; the 64-line buffer smooths out speed differences. If parsing throws, its `produce` fails, the `coroutineScope` cancels the reader, and the exception surfaces from `countErrors`. For a pipeline like this, a `Flow` with `flowOn` would be equally good and simpler; channels earn their place when a stage needs several parallel workers.

### `select` for a first-response race with timeout

```kotlin
@OptIn(ExperimentalCoroutinesApi::class)
suspend fun fastestConfig(primary: ConfigApi, mirror: ConfigApi): Config? = coroutineScope {
    val a = async { primary.fetch() }
    val b = async { mirror.fetch() }
    val winner = select<Config?> {
        a.onAwait { it }
        b.onAwait { it }
        onTimeout(3_000) { null }
    }
    coroutineContext.cancelChildren()      // stop the loser (and the other request)
    winner
}
```

If either `fetch` throws before the other finishes, `onAwait` rethrows and `coroutineScope` fails. To make it "first success wins", turn each call's failure into a value (still rethrowing cancellation) and loop until one succeeds (the concurrency patterns topic covers the full version).

### A hand-written actor that serialises a cache

```kotlin
class TokenStore(
    scope: CoroutineScope,                               // application lifetime: callers wait on this actor
    private val refresh: suspend (old: Token?) -> Token,
) {
    private sealed interface Msg {
        class Get(val reply: CompletableDeferred<Token>) : Msg
        class Invalidate(val token: Token) : Msg
    }

    private val mailbox = Channel<Msg>(Channel.UNLIMITED)

    init {
        scope.launch {
            var current: Token? = null                   // owned by this coroutine only
            var valid = false                            // kept apart, so refresh still gets the old token
            for (msg in mailbox) {
                when (msg) {
                    is Msg.Get -> {
                        val token = current?.takeIf { valid && !it.isExpired() }
                            ?: runCatching { refresh(current) }
                                .onFailure { ensureActive() }        // only our own cancellation ends the actor
                                .getOrElse { e -> msg.reply.completeExceptionally(e); continue }
                                .also { current = it; valid = true }
                        msg.reply.complete(token)
                    }
                    is Msg.Invalidate -> if (current == msg.token) valid = false  // ignore stale invalidations
                }
            }
        }
    }

    suspend fun token(): Token {
        val reply = CompletableDeferred<Token>()
        mailbox.send(Msg.Get(reply))
        return reply.await()
    }

    fun invalidate(token: Token) {
        mailbox.trySend(Msg.Invalidate(token))           // UNLIMITED: always succeeds while open
    }
}
```

Ten concurrent requests that get a 401 all call `invalidate` and then `token()`. The actor processes messages in order: the first `Get` refreshes, the following ones find a fresh token, and stale invalidations for an old token are ignored. That is the "only one refresh at a time" requirement of an OkHttp `Authenticator`, solved without a lock. The trade-off is that every request waits behind a refresh in progress, which is exactly what you want here. If the refresh fails, each queued `Get` tries again in turn, so in production remember a rejected refresh token and fail those callers at once.

### Batching by size or time with `select`

```kotlin
/** Collects events and emits a batch when it reaches [maxSize] or [maxWaitMs] after its first item. */
@OptIn(ExperimentalCoroutinesApi::class)
fun CoroutineScope.batcher(
    input: ReceiveChannel<Event>,
    maxSize: Int,
    maxWaitMs: Long,
): ReceiveChannel<List<Event>> = produce {
    val batch = ArrayList<Event>(maxSize)
    var deadline = 0L
    while (true) {
        val closed = if (batch.isEmpty()) {
            val result = input.receiveCatching()         // nothing pending: wait without a timer
            result.getOrNull()?.let { batch += it; deadline = currentTimeMs() + maxWaitMs }
            result.isClosed
        } else {
            val remaining = deadline - currentTimeMs()
            select<Boolean> {
                input.onReceiveCatching { r ->
                    r.getOrNull()?.let { batch += it }
                    r.isClosed
                }
                onTimeout(remaining.coerceAtLeast(0)) { false }
            }
        }
        if (batch.size >= maxSize || (batch.isNotEmpty() && currentTimeMs() >= deadline) || closed) {
            if (batch.isNotEmpty()) { send(batch.toList()); batch.clear() }
        }
        if (closed) break
    }
}

private fun currentTimeMs() = System.nanoTime() / 1_000_000
```

This is the shape of an analytics uploader: send when 50 events are queued or 10 seconds after the first unsent event, whichever comes first, and flush what remains when the input closes. With virtual time in tests, use the test scheduler's time instead of `nanoTime` (inject the clock).

### Bridging a blocking callback with backpressure

```kotlin
// A legacy SDK delivers frames on its own background thread and can be slowed down by blocking.
fun cameraFrames(sdk: LegacyCameraSdk): Flow<Frame> = callbackFlow {
    val listener = LegacyCameraSdk.FrameListener { frame ->
        // Blocks the SDK's thread while the buffer is full, instead of dropping or growing memory.
        trySendBlocking(frame).onFailure { frame.release() }
    }
    sdk.start(listener)
    awaitClose { sdk.stop() }
}.buffer(capacity = 2)                                 // fused into the callbackFlow channel
```

`trySendBlocking` is the right choice only on a thread you are allowed to block. On the main thread, use `trySend` with a drop strategy (`buffer(1, BufferOverflow.DROP_OLDEST)`) instead. Frames still in the buffer when the collector is cancelled, or dropped by such a strategy, are not released: `callbackFlow` has no `onUndeliveredElement`, so use your own `Channel` if they must be.

## Pitfalls and interview traps

> [!TRAP]
> **"A channel delivers each item to every receiver."** Each element goes to exactly one receiver. Several receivers split the work (fan-out). For broadcast to all subscribers, use `SharedFlow`.

> [!TRAP]
> **"`close()` and `cancel()` do the same thing."** `close` is called by the sender, keeps buffered items and lets receivers drain them before the channel reports closed. `cancel` is called by the receiver side, discards buffered items (calling `onUndeliveredElement`) and fails pending operations with `CancellationException`.

> [!TRAP]
> **"`consumeEach` is just a `for` loop."** `consumeEach` cancels the channel when it finishes, including when it throws. With several consumers, one failing consumer cancels the channel for all of them. Use `for (x in channel)` for fan-out workers.

> [!TRAP]
> **"I can collect `consumeAsFlow()` again after rotation."** It can be collected once; the second collection throws `IllegalStateException`, and the first collector's cancellation cancels the channel. Use `receiveAsFlow()` for anything collected by lifecycle-aware UI.

> [!WARNING]
> A channel that nobody closes keeps its receivers waiting forever, and one that nobody reads or cancels keeps its producer suspended forever once the buffer is full. With `produce` the channel closes automatically when the coroutine ends, which is a good reason to prefer it over a bare `Channel` plus `launch`. With a bare channel, always `close()` in a `finally`.

> [!WARNING]
> `Channel.UNLIMITED` turns a slow consumer into an out-of-memory crash. Use it only when the number of elements is bounded elsewhere (as in the results channel of a worker pool sized to the input), and prefer a bounded buffer with explicit overflow handling.

> [!TRAP]
> **"`select` picks a clause at random."** `select` is biased: when several clauses are ready, the first in source order wins. In a loop that drains a busy channel first, other channels can starve. Use `selectUnbiased` when fairness matters.

> [!TRAP]
> **"`onReceive` in `select` handles a closed channel."** It throws `ClosedReceiveChannelException`, failing the whole `select`. Use `onReceiveCatching` and check `isClosed`.

> [!WARNING]
> Elements that are resources (bitmaps, file handles, cursors) can be lost when a channel is cancelled or a receiver is cancelled right after receiving. Pass `onUndeliveredElement = { it.close() }` to the `Channel` factory so nothing leaks.

## Interview questions

### Q1. What is a channel and how does it differ from a `BlockingQueue`?

A channel is a queue for passing elements between coroutines. `send` adds an element and `receive` takes one, and both suspend when they cannot proceed: `send` when the buffer is full, `receive` when it is empty. A `BlockingQueue` blocks the thread in the same situations.

Suspension is the key difference. A suspended coroutine releases its thread, so thousands of coroutines can wait on channels on a handful of threads, and waiting is cancellable. Channels also have a notion of closing, which lets consumers iterate with `for` until the producer is done, and they integrate with structured concurrency through `produce`.

Like a `BlockingQueue`, each element is received by exactly one consumer, and suspended senders and receivers are served in FIFO order.

### Q2. Describe the channel capacity types and when you would use each.

`RENDEZVOUS` (the default, capacity 0): no buffer, the sender suspends until a receiver takes the element. Use it for hand-offs where producer and consumer should stay in lockstep.

`BUFFERED`: a buffer of 64 by default. The sender suspends only when it is full. The usual choice for work queues and UI effect channels.

A fixed capacity `n`: an explicit bound for backpressure, for example the number of workers.

`CONFLATED`: one slot, newer elements replace older ones, and `send` never suspends. Use it for "latest value" signals such as "the data changed, refresh".

`UNLIMITED`: never suspends senders, grows without bound. Use it only when the total number of elements is bounded by design, because a stalled consumer otherwise means unbounded memory.

`onBufferOverflow` adds `DROP_OLDEST` and `DROP_LATEST` for bounded buffers that should never suspend the sender.

### Q3. What happens when a channel is closed, and how is that different from cancelling it?

`close()` marks the channel closed for sending: further `send` calls throw `ClosedSendChannelException`. Elements already in the buffer are still delivered, because close is like a token at the end of the queue. Once they are drained, `receive` throws `ClosedReceiveChannelException` (or the cause passed to `close`), `receiveCatching` returns a closed result, and `for` loops end normally (or throw the cause, if there was one).

`cancel()` is the consumer's way to say "I am not interested any more". It closes the channel and **discards** buffered elements, calling `onUndeliveredElement` for each, and pending sends and receives fail with `CancellationException`.

The convention: producers close when they are done; consumers cancel when they stop early. `produce` closes the channel when its coroutine completes, and closes it with the exception when it fails, so consumers learn about producer failures.

### Q4. What is `produce`, and why prefer it to `Channel()` plus `launch`?

`produce` is a coroutine builder that creates a channel, launches a coroutine whose receiver is a `ProducerScope` (a `CoroutineScope` that is also a `SendChannel`), and returns the `ReceiveChannel`.

It ties the channel's lifetime to the coroutine. When the block finishes, the channel is closed; if the block throws, the channel is closed with that exception and the consumer sees it; if the consumer cancels the channel, the producer coroutine is cancelled. It is also a child of the scope, so cancelling the scope cancels the producer.

With a bare `Channel` plus `launch` you must remember to close it in a `finally`, propagate failures yourself, and stop the producer when the consumer leaves. `produce` is still marked experimental, and for public APIs a `Flow` is preferred to a `ReceiveChannel` anyway.

### Q5. Explain fan-out and fan-in with channels.

Fan-out is several consumers receiving from one channel. Because each element goes to exactly one receiver, the work is distributed among them, and the number of consumers caps the parallelism. It is the channel version of a thread pool reading from a queue.

Fan-in is several producers sending into one channel. The consumer sees their elements interleaved, which is a simple way to merge work from several sources into one sequential processor.

The classic combination is a worker pool: a feeder sends work items into a bounded channel, K workers loop over it with `for`, and each sends results into a results channel that a single aggregator reads. Close the work channel when the feeder is done, and close the results channel when all workers have joined, so the aggregator's loop ends.

### Q6. How does `select` work, and is it fair?

`select` registers several clauses (`onReceive`, `onReceiveCatching`, `onSend`, `onAwait`, `onJoin`, `onTimeout`) and suspends until the first of them can complete. It then runs that clause's block and unregisters the rest. Exactly one clause is selected, so an `onSend` that loses does not send.

It is biased: when more than one clause is ready at the moment `select` checks, the first in source order wins. That is predictable, and it lets you express priority (check the urgent channel first), but in a loop it can starve later clauses if the first is always ready. `selectUnbiased` shuffles the clauses on each call to avoid that.

Typical uses: waiting for whichever of two channels has data, racing a request against a timeout, and multiplexing commands and data in an actor.

### Q7. What is the difference between `consumeAsFlow` and `receiveAsFlow`?

Both turn a `ReceiveChannel` into a `Flow` that reads elements from the channel.

`consumeAsFlow()` can be collected only once. A second collection throws `IllegalStateException`, and when the collection ends or is cancelled, the channel is cancelled. It means "this flow owns the channel".

`receiveAsFlow()` can be collected any number of times, including concurrently, in which case the collectors split the elements. A collection ending does not cancel the channel.

For ViewModel effects collected with `repeatOnLifecycle`, the collector is cancelled at every `onStop` and restarted at `onStart`, so it must be `receiveAsFlow()`. With `consumeAsFlow()`, the first `onStop` would cancel the channel and the app would stop receiving effects.

### Q8. Channels or flows: how do you decide?

Flows for streams of data, channels for communication between coroutines.

A flow is a cold, declarative description of a stream; it does nothing until collected, it has a clear end, and cancellation and errors follow structured concurrency automatically. That makes it the right public type for repositories, DAOs and use cases.

A channel is a hot, imperative queue. It is the right tool when two or more concurrent coroutines need to hand work to each other: worker pools, pipelines with parallel stages, actors, one-off effects that must reach exactly one consumer. Even then, it is usually hidden behind a `Flow` (`receiveAsFlow`, `channelFlow`) at the API boundary.

If you see a `ReceiveChannel` in a public API, ask who closes it and what happens if two callers receive from it; the answers are usually reasons to return a `Flow`.

### Q9. What is the actor pattern, and how do you implement it today?

An actor is a coroutine that owns some state and a mailbox. Other coroutines send messages to the mailbox; the actor processes them one at a time, in order. Because only the actor touches its state, no lock is needed and there are no data races. Requests that need an answer carry a `CompletableDeferred` that the actor completes.

The `actor {}` builder in kotlinx.coroutines is marked obsolete and its replacement never shipped, so today you write it by hand: a `Channel` (often `UNLIMITED` or a generous buffer) as the mailbox and a `launch` that loops `for (msg in mailbox)` with a `when` over a sealed message type.

I use it when the state machine is complex and its operations suspend, for example a token refresher that must perform only one refresh at a time and queue everyone else behind it, or a download manager with pause, resume and priority. For a single value with pure updates, `MutableStateFlow.update` is simpler; for a short critical section, a `Mutex` is simpler.

> [!SENIOR]
> The senior trade-off is throughput versus simplicity: an actor serialises everything, so one slow message delays all the others. Keep message handling fast, do long work outside and post the result back as a message, and monitor mailbox size if it is unbounded.

### Q10. What is `onUndeliveredElement` for?

It is a callback you pass to the `Channel` factory, called for every element that was sent but will never be delivered. That happens when the channel is cancelled with elements still in the buffer, when a `send` fails before the element gets in (cancelled, or the channel was closed or cancelled), and when a `receive` had an element ready but the receiving coroutine was cancelled before it resumed (prompt cancellation means it throws instead of returning the element).

It matters when elements are resources: open streams, `Bitmap`s you recycle, database cursors, pooled buffers. Without it, those leak silently under cancellation, which is common on Android because screens cancel work all the time.

The callback must be quick and must not throw, since it can run inside channel internals on any thread.

### Q11. How do `callbackFlow` and `channelFlow` use channels?

Both build a cold `Flow` whose producer block runs in a `ProducerScope`. When collected, the flow creates a channel (64 elements by default, adjustable with `buffer`), runs the block in a new coroutine, and the collector receives from the channel.

That is what allows things a plain `flow {}` forbids: sending from several child coroutines, calling `withContext`, and calling `trySend` from a callback on any thread. `callbackFlow` additionally requires `awaitClose { }` at the end of the block, which suspends until the collector cancels or the channel closes and then runs your unregister code. Forgetting it throws, which prevents silently leaking a listener.

Because they are buffered, a fast callback source can fill the buffer; `trySend` then fails and the value is dropped unless you choose `buffer(onBufferOverflow = DROP_OLDEST)`, `conflate()`, or `trySendBlocking` on a thread you own.

### Q12. What happened to `BroadcastChannel` and `ConflatedBroadcastChannel`?

They were the original hot broadcast primitives: a channel where every subscriber receives every element. They had awkward semantics (subscriptions were channels that had to be cancelled), and `StateFlow` (1.3.6) and `SharedFlow` (1.4) replaced them with a cleaner model. `ConflatedBroadcastChannel` maps to `StateFlow`, and `BroadcastChannel` maps to `SharedFlow` with an appropriate buffer.

They have been deprecated for a long time, and 1.9 raised the deprecation level of the `BroadcastChannel` APIs further. In an old codebase, they are a straightforward migration target: replace `offer` and `send` with setting `value` or `emit`, and `openSubscription()` with `collect`.

### Q13. How would you implement "process these 1,000 items with at most 5 in parallel" with channels, and what are the alternatives?

With channels: a bounded work channel, a feeder coroutine that sends the items and closes the channel, five worker coroutines that loop over the channel, and a results channel that an aggregator reads, all inside `coroutineScope` so cancellation and failures propagate.

Alternatives with less code:

| Approach | Strength | Weakness |
| --- | --- | --- |
| `items.asFlow().flatMapMerge(5) { flow { emit(work(it)) } }` | Declarative, cancellation built in | Order not preserved, experimental API |
| `Semaphore(5)` with `withPermit` inside `async` for each item | Simple, keeps order through `awaitAll` | Creates 1,000 coroutines at once (cheap, but all exist) |
| `Dispatchers.IO.limitedParallelism(5)` | Caps threads | Caps threads, not concurrent suspended operations: network calls that suspend still overlap beyond 5 |
| Channel worker pool | Explicit control over queue size and per-worker state | Most code |

I choose the semaphore or `flatMapMerge` for simple cases and the worker pool when workers hold state, such as a connection or a rate-limited session, or when I need to add, pause or reprioritise work at runtime.

### Q14. Can an element be lost in a buffered channel used for UI effects?

Rarely, yes. The sequence is: the UI collector's coroutine is suspended in `receive`, an element arrives and the coroutine is resumed with it, but before it actually runs (it is waiting to be dispatched on the main thread), the lifecycle stops and the coroutine is cancelled. Because coroutines guarantee prompt cancellation, the cancelled `receive` throws instead of returning the element, and the element is gone (handed to `onUndeliveredElement` if set).

Two mitigations. Collect on `Dispatchers.Main.immediate`, which is what `lifecycleScope` uses: when the sender is also on the main thread, the receiver resumes immediately, without a dispatch gap. And for events that truly must not be lost, model them as state that the UI acknowledges, which is Google's recommended approach anyway.

> [!SENIOR]
> Being able to explain exactly where the loss window is, and why `Main.immediate` closes most of it, is what distinguishes a senior answer from "channels are fine" or "channels lose events". Pair it with the product judgement: losing a snackbar is acceptable; losing a navigation to a payment confirmation is not, so that one is state.

### Q15. How would you use channels to implement a WebSocket client's send and receive sides?

The socket library (OkHttp's `WebSocket`) calls a listener on its own thread for incoming messages and offers a non-suspending `send`. I wrap it so the rest of the app only sees flows and suspend functions.

Incoming: a `callbackFlow` that opens the socket, `trySend`s each message in `onMessage` (or `trySendBlocking`, on OkHttp's reader thread, if none may be dropped), closes the channel with the error in `onFailure`, and calls `webSocket.close` in `awaitClose`. It is shared with `shareIn(appScope, WhileSubscribed(5_000))`, so several features read the same connection.

Outgoing: an outbox `Channel<Outgoing>(capacity = 256)` consumed by one coroutine that writes to the socket when connected and holds messages while reconnecting. Callers `send` and suspend if the outbox is full, which is real backpressure rather than unbounded memory. For chat, the outbox is a database table instead: a message leaves it only when the server acknowledges its client ID, and messages of one conversation go in order, because an accepted `WebSocket.send` only means "queued".

Reconnection is a `retryWhen` with backoff on the incoming flow, before `shareIn`; the outbox survives reconnects because it is not tied to one socket instance.

### Q16. What does `select` with `onSend` give you that a plain `send` does not?

It lets a coroutine send to whichever of several channels has room first, or do something else if none does. For example, a dispatcher can push work to a high-priority queue if it has space and otherwise to a low-priority one, or a producer can try to send while also listening for a stop command:

```kotlin
select<Unit> {
    commands.onReceive { cmd -> handle(cmd) }       // checked first: commands have priority
    output.onSend(nextItem) { advance() }           // only runs if the item was actually sent
}
```

Only the selected clause takes effect: if the command arrives first, the item is not sent. That atomicity is the point; doing the same with `trySend` and `tryReceive` in a loop either busy-waits or races.

## Problem solving

### Problem 1: Request coalescing with an actor

Several screens request the same user profile at the same time. Write a `ProfileLoader` that makes at most one network call per user ID at a time: concurrent callers for the same ID share the in-flight result, and a failure is delivered to all of them. Use the actor pattern.

#### Solution

```kotlin
class ProfileLoader(
    private val scope: CoroutineScope,                 // e.g. an injected app scope
    private val api: suspend (String) -> Profile,
) {
    private sealed interface Msg {
        class Load(val id: String, val reply: CompletableDeferred<Profile>) : Msg
        class Done(val id: String, val result: Result<Profile>) : Msg
    }

    private val mailbox = Channel<Msg>(Channel.UNLIMITED)

    init {
        scope.launch {
            val waiting = HashMap<String, MutableList<CompletableDeferred<Profile>>>()
            for (msg in mailbox) {
                when (msg) {
                    is Msg.Load -> {
                        val list = waiting[msg.id]
                        if (list != null) {
                            list += msg.reply                       // join the in-flight request
                        } else {
                            waiting[msg.id] = mutableListOf(msg.reply)
                            scope.launch {                          // long work outside the actor
                                val result = runCatching { api(msg.id) }
                                    .onFailure { ensureActive() }   // a timeout inside api must still reach Done
                                mailbox.send(Msg.Done(msg.id, result))
                            }
                        }
                    }
                    is Msg.Done -> waiting.remove(msg.id).orEmpty().forEach { reply ->
                        msg.result.fold(reply::complete, reply::completeExceptionally)
                    }
                }
            }
        }
    }

    suspend fun load(id: String): Profile {
        val reply = CompletableDeferred<Profile>()
        mailbox.send(Msg.Load(id, reply))
        return reply.await()
    }
}
```

The actor's map of waiters is touched only by the actor coroutine, so no lock is needed. The network call runs outside the actor and reports back with a `Done` message, so one slow user ID does not block requests for others. N concurrent `load("42")` calls produce one API call.

Trade-offs and gaps to mention: a caller that is cancelled while awaiting leaves its deferred in the list, which is harmless (completing a deferred nobody awaits does nothing). If every caller cancels, the request still finishes; to cancel it, track the job per ID and cancel when the waiter count drops to zero. The same behaviour can be written with a `Mutex` and a `Map<String, Deferred<Profile>>`; the actor makes the ordering explicit and is easy to extend with caching or eviction messages.

### Problem 2: Merge two sorted channels

Two producers send strictly increasing timestamps on two channels and close them when done. Write a function that returns a channel of all timestamps in increasing order, handling either channel closing first.

#### Solution

```kotlin
@OptIn(ExperimentalCoroutinesApi::class)
fun CoroutineScope.mergeSorted(a: ReceiveChannel<Long>, b: ReceiveChannel<Long>): ReceiveChannel<Long> =
    produce {
        var headA = a.receiveCatching().getOrNull()     // null means closed
        var headB = b.receiveCatching().getOrNull()
        while (headA != null || headB != null) {
            if (headB == null || (headA != null && headA <= headB)) {
                send(headA!!)
                headA = a.receiveCatching().getOrNull()
            } else {
                send(headB)
                headB = b.receiveCatching().getOrNull()
            }
        }
    }
```

This is the merge step of merge sort, with one buffered head per input. `receiveCatching` turns "closed" into `null` instead of an exception, which makes "one input finished, drain the other" fall out of the loop condition. `select` is not needed here, because order depends on values, not on arrival time: we must wait for both heads before deciding.

Each element is received and sent once, so time is O(n + m) and extra space is O(1) beyond channel buffers. If an input is closed with an exception, `getOrNull` hides it; in production use `receiveCatching()` and rethrow `exceptionOrNull()` so a failed producer fails the merge instead of looking like a normal end.

### Problem 3: Rate-limited sender

Analytics events arrive at random times. The server accepts at most 5 requests per second. Implement a consumer that sends each event individually, never exceeds the limit, preserves order, and drops the oldest queued events if more than 500 are waiting.

#### Solution

```kotlin
class RateLimitedUploader(
    scope: CoroutineScope,
    private val upload: suspend (Event) -> Unit,
    private val perSecond: Int = 5,
    private val now: () -> Long = { SystemClock.elapsedRealtime() },
) {
    private val queue = Channel<Event>(capacity = 500, onBufferOverflow = BufferOverflow.DROP_OLDEST)

    fun submit(event: Event) {
        queue.trySend(event)                          // never fails with DROP_OLDEST while open
    }

    init {
        scope.launch {
            val window = ArrayDeque<Long>()           // send times in the last second
            for (event in queue) {
                while (window.size >= perSecond) {
                    val wait = window.first() + 1_000 - now()
                    if (wait > 0) delay(wait) else window.removeFirst()
                }
                window.addLast(now())
                try {
                    upload(event)
                } catch (e: Exception) {
                    ensureActive()                        // rethrows only if this consumer is cancelled
                    // log; a production version would requeue with backoff or persist to disk
                }
            }
        }
    }
}
```

The bounded channel with `DROP_OLDEST` implements "at most 500 waiting, drop oldest" without any locking, and `trySend` lets non-suspending callers submit. A single consumer preserves order. The sliding window of send timestamps starts no more than `perSecond` sends in any one-second window (leave a margin for network jitter at the server), and `delay` suspends rather than blocking.

Complexity is O(1) amortised per event. Production notes: events in memory are lost on process death, so a real analytics pipeline persists them (Room) and uploads in batches with WorkManager; and the server's limit is better enforced with batching, sending 50 events in one request, than with per-event calls. The pattern is still the standard interview answer for "rate limit a stream of work".

## Recap

- A channel is a suspending queue between coroutines; each element reaches exactly one receiver, and waiting senders and receivers are served in FIFO order.
- Capacities: rendezvous (default, hand-off), buffered (64), fixed, conflated (latest wins), unlimited (beware memory); `onBufferOverflow` adds drop strategies.
- `close` keeps buffered items for draining and ends `for` loops cleanly; `cancel` discards them. Use `onUndeliveredElement` for resource elements.
- `produce` ties a channel to a coroutine: closed on completion, closed with the exception on failure, producer cancelled when the consumer cancels.
- Fan-out distributes work (use `for`, not `consumeEach`); fan-in merges producers; pipelines chain stages with bounded buffers for backpressure.
- `select` waits on several clauses and is biased to the first ready one; `selectUnbiased` for fairness; `onReceiveCatching` for channels that may close; `onTimeout` is experimental.
- Flows for data streams and public APIs, channels for communication between coroutines inside implementations.
- `consumeAsFlow` is single-use and cancels the channel; `receiveAsFlow` survives repeated, lifecycle-driven collection.
- Actors (hand-written, since `actor {}` and `ticker` are obsolete) serialise access to complex state without locks; keep message handling fast.
- `BroadcastChannel` is replaced by `SharedFlow` and `StateFlow`; 1.11 added `ReceiveChannel.consumeTo` for draining into a collection.
