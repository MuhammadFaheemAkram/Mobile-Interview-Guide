---
title: Keep work off the main thread
question: How do you keep work off the main thread?
summary: "Swift concurrency, coroutines, isolates and the JS thread answer the same question: who may touch the UI, and where does the slow part go?"
from:
  ios:
    - concurrency/async-await-and-tasks: "Where does a nonisolated async function run? How did Swift 6.2 change the answer?"
    - concurrency/actors-and-isolation: "What is the difference between `MainActor.run`, a `@MainActor` closure and annotating the function `@MainActor`?"
  android:
    - concurrency/dispatchers-and-thread-switching: "What is main-safety, and who owns the dispatcher switch?"
    - concurrency/threads-looper-handler-and-the-main-thread: "Why does blocking the main thread cause jank, and when does it become an ANR?"
  flutter:
    - async-concurrency/isolates: "`Isolate.run`, `compute` or `Isolate.spawn`: which do you choose?"
    - async-concurrency/isolates: "When should you NOT use an isolate?"
  react-native:
    - architecture/how-react-native-works: "What happens to the app when the JS thread is blocked for two seconds?"
    - concurrency-threading/offloading-work-worklets-and-background-tasks: "What is a worklet, and what are the runtimes it can run on?"
checked: 2026-12-24
---

One thread owns the screen, and it has about 8 ms per frame at 120 Hz for everything. So I split the work in two. Waiting, such as network and disk, is asynchronous already and needs no thread of mine. Computing, such as parsing a large file, has to run somewhere else, and only the finished result comes back to the UI.

## Side by side

| | iOS | Android | Flutter | React Native |
| --- | --- | --- | --- | --- |
| Who owns the UI | The main actor, on the main thread | The main thread and its Looper | The root isolate, on the platform's main thread | React on the JS thread, native views on the main thread |
| Waiting for the network | `await` suspends, the thread stays free | A suspend call suspends, the thread stays free | `await` returns to the event loop | `await` returns to the event loop |
| Heavy computing | An actor or a `@concurrent` function | `Dispatchers.Default` | `Isolate.run` or `compute` | A native module or a worklet runtime |
| Sharing data with it | Shared memory, checked through `Sendable` | Shared memory, you add the locks | Messages, copied unless immutable. No shared objects | Copied values, no shared memory by default |
| When you get it wrong | A hang, or a watchdog kill at launch | Jank, then an ANR after 5 seconds without a response to input | Jank, and native UI stalls too | Taps and updates freeze while native scrolling goes on |

## iOS

UI types are `@MainActor`, so my view model is too, and anything that only waits stays there with `await`. For heavy work I call a `@concurrent` function, which runs on the cooperative pool and hands back a `Sendable` result.

```swift
@MainActor @Observable
final class FeedModel {
    private(set) var items: [Item] = []

    func load() async throws {
        let (data, _) = try await URLSession.shared.data(from: feedURL)
        items = try await decodeFeed(data)   // back on the main actor here
    }
}

@concurrent
nonisolated func decodeFeed(_ data: Data) async throws -> [Item] {
    try JSONDecoder().decode([Item].self, from: data)
}
```

The trap is to say that `async` means background. It only means the function can suspend. Since Swift 6.2, with approachable concurrency on, a nonisolated async function runs on its caller's actor, so called from the UI it still blocks the main thread.

## Android

The rule is main-safety: any suspend function can be called from the main thread, and the class that does the heavy work switches dispatcher inside. The ViewModel never names a dispatcher.

```kotlin
class FeedRepository(
    private val api: FeedApi,
    private val default: CoroutineDispatcher = Dispatchers.Default,
) {
    suspend fun load(): List<Item> {
        val raw = api.feed()                 // Retrofit is main-safe already
        return withContext(default) { raw.toItems() }
    }
}
```

`Default` is for computing and runs about one task per core. `IO` is for calls that block, with up to 64 at once. The trap is to wrap Retrofit or Room suspend calls in `withContext(Dispatchers.IO)`. They never block the caller, so the wrap only adds work and hides where the real cost is.

## Flutter

Dart runs my code on one isolate with one event loop. `async` and `await` keep it free while it waits, but they don't move any computing. For that I start another isolate, which has its own memory.

```dart
Future<List<Item>> loadFeed(http.Client client) async {
  final response = await client.get(feedUri);
  final body = response.body;
  return Isolate.run(() {
    final json = jsonDecode(body) as List<dynamic>;
    return [for (final e in json) Item.fromJson(e as Map<String, dynamic>)];
  });
}
```

A string is immutable, so it goes in without a copy, and `Isolate.run` hands the result back without one. That is why I also build the model objects inside. Other objects the closure captures are copied. The trap is using an isolate for everything: for a 5 KB response, starting it costs more than parsing. I measure first, and move work that takes more than a few milliseconds on a mid-range phone.

## React Native

There are two threads to protect. All my JavaScript, including React rendering, runs on the JS thread. Views, touches and native scrolling run on the main thread. JavaScript in React Native has no built-in way to start another thread, so heavy work goes to native code or to a second runtime.

```typescript
import { createWorkletRuntime, runOnRuntimeAsync } from 'react-native-worklets';

const worker = createWorkletRuntime({ name: 'feed' });

function parseFeed(body: string): Row[] {
  'worklet';
  const items: ApiItem[] = JSON.parse(body);
  return items.map(({ id, title }) => ({ id, title }));   // only what the screen shows
}

export async function loadFeed(): Promise<Row[]> {
  const response = await fetch(FEED_URL);
  return runOnRuntimeAsync(worker, parseFeed, await response.text());
}
```

Values are copied into the worker and back, and the JS thread pays for that. So I return only what the screen needs, and very large data stays in native code or a database. The trap is to believe that a promise makes slow code harmless. The promise callback still runs on the JS thread and blocks taps for as long as it takes.

## Changing platform

- **From iOS or Android to Flutter:** you lose shared memory. There are no locks and no data races inside an isolate. In exchange, any mutable object you send to another isolate is copied.
- **From Flutter to iOS or Android:** two threads can now change the same object. Actors, `Sendable` and `Mutex` exist for that, and you need them.
- **From Flutter to React Native:** the JS thread is your root isolate. The difference is that a frozen JS thread leaves native scrolling and native animations running, so a user may see blank rows, not a frozen screen.
- **From native to React Native:** the UI thread can look perfect in a profiler while the app feels dead. Measure the JS thread separately.

## What a lead adds

Decide who switches, once, for the whole team: the layer that does the heavy work, never the screen. Then measure the result in production, with hang rate on iOS, ANR rate and slow frames on Android, and long tasks on the JS thread in React Native, so that a regression shows up before the reviews do.
