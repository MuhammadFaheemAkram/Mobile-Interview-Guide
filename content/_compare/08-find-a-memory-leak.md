---
title: Find a memory leak
question: Memory keeps growing as the user moves between screens. How do you find the leak and fix it?
summary: "ARC leaks through cycles, garbage collectors leak through references nobody removed. The method is the same: repeat, count, follow the path, fix the owner."
from:
  ios:
    - memory-management/retain-cycles-and-leak-debugging: "What is a retain cycle and why doesn't ARC clean it up?"
    - performance/memory-app-size-and-energy: "What is the difference between a leak and abandoned memory, and how do you find each?"
  android:
    - runtime-and-memory/memory-leaks-and-leakcanary: "How can coroutines cause leaks?"
    - runtime-and-memory/memory-leaks-and-leakcanary: "How does LeakCanary detect that an object leaked?"
  flutter:
    - performance/memory-and-app-size: "How do you find a leak with DevTools?"
    - performance/memory-and-app-size: "What is `leak_tracker` and how do you use it?"
  react-native:
    - performance-debugging/startup-time-bundle-size-and-memory: "How do you find a memory leak in the JavaScript heap?"
    - performance-debugging/debugging-and-profiling-tools: "How do you find a native memory leak in a React Native app?"
checked: 2026-12-24
---

First I prove that it is a leak. I open and close one screen ten times and count how many copies of it are still alive. Memory that rises and then settles is usually a cache. One more copy per visit is a leak. Then I follow the references that keep a copy alive, and the last link is almost always something long-lived that was never told to stop.

## Side by side

| | iOS | Android | Flutter | React Native |
| --- | --- | --- | --- | --- |
| What frees an object | ARC, when its last strong reference goes | Garbage collection, when nothing live can reach it | Garbage collection, when nothing live can reach it | Garbage collection in JavaScript, native rules for native objects |
| Do cycles leak | Yes, one side must be weak | No, the collector handles cycles | No, the collector handles cycles | Not in JavaScript. Yes in Swift modules |
| Usual cause | A stored closure or task that holds `self` | A coroutine or listener that outlives the screen | A timer or subscription not cancelled in `dispose` | An effect with no cleanup function |
| First tool | Memory Graph Debugger, then Allocations generations | LeakCanary, then a heap dump | DevTools Memory view, Diff Snapshots | Memory panel in React Native DevTools, compared snapshots |
| Automatic check | A test that expects a weak reference to be `nil` | LeakCanary's rule in instrumented tests | `leak_tracker` in widget tests | None built in. Measure memory in end-to-end tests |
| When you get it wrong | The system kills the app, with no crash report | Slower collections, then `OutOfMemoryError` or a kill | Dead screens keep working, then the system kills the app | JavaScript slows down, then the system kills the app |

## iOS

I open the Memory Graph Debugger after closing the screen and search for its view model. If it is there, the graph shows who holds it. The Leaks instrument finds cycles that nothing else can reach. For objects that are still reachable, I mark generations in Allocations.

```swift
@MainActor @Observable
final class PriceModel {
    // price and refresh() as usual
    @ObservationIgnored private var polling: Task<Void, Never>?

    func start() {
        polling?.cancel()
        polling = Task { [weak self] in   // was a strong self: model, task, model
            while !Task.isCancelled {
                await self?.refresh()
                try? await Task.sleep(for: .seconds(30))
            }
        }
    }
    deinit { polling?.cancel() }
}
```

In SwiftUI I prefer `.task`, which cancels the loop when the view disappears. The trap is to cancel in `deinit` and capture `self` strongly. The task keeps the model alive, so `deinit` never runs. A `guard let self` before the loop has the same effect.

## Android

LeakCanary runs in debug builds. It watches destroyed activities and fragments and cleared ViewModels. If one is still in memory five seconds later, after a garbage collection, it counts as retained, and the leak trace shows the path from a root to it.

```kotlin
class PriceViewModel(private val repo: PriceRepository) : ViewModel() {
    // was GlobalScope.launch { while (true) ... }, which nothing ever cancelled
    val price: StateFlow<Price?> = flow<Price?> {
        while (true) {
            emit(repo.latestPrice())
            delay(30.seconds)
        }
    }.stateIn(viewModelScope, SharingStarted.WhileSubscribed(5_000), null)
}

@Composable
fun PriceScreen(viewModel: PriceViewModel) {
    val price by viewModel.price.collectAsStateWithLifecycle()
    PriceText(price)
}
```

`viewModelScope` ends the loop when the ViewModel is cleared, and `WhileSubscribed` stops it earlier, when nobody is looking. The trap is to say that a garbage collector prevents leaks. It only frees what cannot be reached, and a running coroutine is reachable with everything it captured.

## Flutter

In DevTools I take a heap snapshot, open and close the screen ten times, take another and compare them. Ten extra `_PriceScreenState` objects are the proof, and the retaining path of one of them names the timer, stream or singleton that holds it.

```dart
class _PriceScreenState extends State<PriceScreen> {
  Timer? _polling;

  @override
  void initState() {
    super.initState();
    _polling = Timer.periodic(const Duration(seconds: 30), (_) => _refresh());
  }

  @override
  void dispose() {
    _polling?.cancel(); // was missing: the timer kept this State alive
    super.dispose();
  }
  // _refresh() and build() as usual
}
```

`leak_tracker` then fails a widget test when a controller or another tracked object is not disposed. It doesn't track a plain `Timer`, but the widget test itself fails if a timer is still pending at the end. The trap is `if (mounted)` in the callback. It stops the `setState` error and hides the leak: the timer still fires, and the `State` stays in memory.

## React Native

There are two heaps to check. For JavaScript I compare heap snapshots in the Memory panel, and the Retainers view shows what holds the extra objects. If the JavaScript heap is stable and the process still grows, the leak is native, and I use Xcode's memory graph, LeakCanary or Android Studio's profiler.

```tsx
export function PriceScreen() {
  const [price, setPrice] = useState<Price | null>(null);

  useEffect(() => {
    const refresh = () => {
      fetchPrice().then(setPrice).catch(reportError);
    };
    refresh();
    const timer = setInterval(refresh, 30_000);
    return () => clearInterval(timer); // was missing: one more timer per visit
  }, []);

  return <PriceText price={price} />;
}
```

The trap is to expect React to clean up on unmount. React runs the cleanup function I return and nothing else. It doesn't know about my timer, so the timer keeps the closure, and the closure keeps the props and state of that render.

## Changing platform

- **From iOS to the others:** you can stop writing `[weak self]`. A cycle is harmless there. What leaks is a registration on something long-lived, so look for the missing cancel, not for the missing `weak`.
- **From Android or Flutter to iOS:** two objects that hold each other strongly are never freed. No collector will find them later.
- **From Android to Flutter:** there is no LeakCanary that watches while you use the app. You compare snapshots yourself, or let widget tests check.
- **From native to React Native:** a flat JavaScript heap doesn't clear the app. A Swift or Kotlin module can hold a view or a callback that DevTools cannot see.

## What a lead adds

Fix the ownership rule, not only the leak: whatever a screen starts must be stopped by the lifecycle that owns the screen, and code review looks for that pair. Then put the automatic check in CI for the most visited screens, and watch memory kills per release in production. Before all of that, check that the screens are really closed, because a back stack that grows without limit looks exactly like a leak.
