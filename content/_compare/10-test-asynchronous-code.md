---
title: Test asynchronous code
question: How do you test code that waits, without slow or flaky tests?
summary: "Never wait for real time in a test. An injected clock, runTest, fakeAsync and Jest fake timers all let the test decide when 300 ms have passed."
from:
  ios:
    - testing/mocking-dependency-injection-and-async-tests: "How do you make tests of debounce, timeouts and retries deterministic?"
    - concurrency/migrating-from-gcd-to-swift-concurrency: "How do you test concurrent code during the migration without flaky tests?"
  android:
    - testing/testing-coroutines-and-flow: "How do you test `debounce`?"
    - testing/testing-coroutines-and-flow: "What is the difference between `StandardTestDispatcher` and `UnconfinedTestDispatcher`?"
  flutter:
    - testing/testing-strategy-and-unit-tests: "How do you test code that uses timers, debounce or retries?"
    - problem-solving/flutter-live-coding-exercises: "How do you test code that uses timers, such as a debounce or countdown?"
  react-native:
    - testing/unit-testing-with-jest: "How do Jest fake timers work, and why do they interact badly with promises?"
    - testing/component-testing-with-react-native-testing-library: "How do fake timers interact with `userEvent` and `waitFor`?"
checked: 2026-12-24
---

I don't let a test wait for real time. A real wait is slow when it is long enough, and flaky when it isn't. So time becomes something the test controls: it types, moves the clock by 299 ms, checks that nothing happened, moves it by 1 ms more, and checks the result. The network is a fake that answers at once. The example is a search field that waits 300 ms after the last key.

## Side by side

| | iOS | Android | Flutter | React Native |
| --- | --- | --- | --- | --- |
| Who controls time | A test clock that you inject | The test scheduler behind `runTest` | The zone created by `fakeAsync` | Jest, which replaces the global timers |
| What the app code must do | Sleep on an injected `Clock` | Use injected dispatchers, never a fixed one | Nothing special for timers. Read dates through `package:clock` | Nothing special |
| Moving time | `await clock.advance(by:)` | `advanceTimeBy`, then `runCurrent` | `async.elapse` | `jest.advanceTimersByTimeAsync` inside `act` |
| In a UI test | Wait for an element, with a timeout | The Compose rule has its own test clock | `tester.pump(duration)` moves the same kind of fake time | The same fake timers, with React Native Testing Library |
| When you get it wrong | Sleeps in tests that fail on a busy CI machine | Real dispatchers run outside virtual time | Checks after an `await` never run | Checks run before the promise callbacks |

## iOS

Swift has a `Clock` protocol but no test clock in the standard library, so I use `TestClock` from the open-source swift-clocks package, or write a small one. The model takes `any Clock<Duration>` and calls `clock.sleep(for:)`. Production passes `ContinuousClock()`.

```swift
@MainActor @Test func searchesOnlyTheLastQuery() async {
    let clock = TestClock()
    let api = FakeSearchAPI()
    let model = SearchModel(api: api, clock: clock)

    model.queryChanged("co")
    await clock.advance(by: .milliseconds(299))
    model.queryChanged("coffee")
    await clock.advance(by: .milliseconds(299))
    #expect(api.queries.isEmpty)

    await clock.advance(by: .milliseconds(1))
    #expect(api.queries == ["coffee"])
}
```

`advance` is async because it yields, so that the model's task can reach its sleep. Swift doesn't give a test full control of task order, and I say so. When only the result matters, I `await` the work itself. The trap is `Task.sleep` in the test, "to let the task finish". That is a race with a delay added.

## Android

`runTest` gives the test a scheduler with virtual time, where a `delay` only moves a counter. The ViewModel runs on `Dispatchers.Main`, so a rule replaces it with a test dispatcher, and both share that scheduler.

```kotlin
@Test
fun `searches only the last query`() = runTest {
    val repo = FakeSearchRepository()
    val viewModel = SearchViewModel(repo)
    backgroundScope.launch { viewModel.results.collect {} }   // it needs a subscriber

    viewModel.onQueryChanged("co")
    advanceTimeBy(299)
    viewModel.onQueryChanged("coffee")
    advanceTimeBy(299)
    assertTrue(repo.queries.isEmpty())

    advanceTimeBy(1)
    runCurrent()                         // runs what is due at exactly 300 ms
    assertEquals(listOf("coffee"), repo.queries)
}
```

`advanceTimeBy` stops just before the final moment, which is why `runCurrent` follows it. The trap is a repository with `Dispatchers.IO` written inside. That work runs on a real thread, virtual time doesn't wait for it, and the test passes on some days only. I inject the dispatcher.

## Flutter

`fakeAsync` runs the test body in a zone where timers and microtasks belong to the test. The model can use a plain `Timer`, and I don't have to inject anything. Only `DateTime.now()` stays real, so for dates I use `package:clock`.

```dart
test('searches only the last query', () {
  fakeAsync((async) {
    final api = FakeSearchApi();
    final model = SearchModel(api);

    model.onQueryChanged('co');
    async.elapse(const Duration(milliseconds: 299));
    model.onQueryChanged('coffee');
    async.elapse(const Duration(milliseconds: 299));
    expect(api.queries, isEmpty);

    async.elapse(const Duration(milliseconds: 1));
    expect(api.queries, ['coffee']);
  });
});
```

`elapse` also runs the microtasks, so a fake API that returns a completed future is finished too. In a widget test, `tester.pump` with a duration does the same job. The trap is an `async` callback inside `fakeAsync`. Nothing moves time while it waits, so the lines after an `await` may never run, and the test still passes.

## React Native

`jest.useFakeTimers()` in `beforeEach` replaces `setTimeout` and `Date`, and `afterEach` restores them. Promises are not timers, so I use the async version, which lets promise callbacks run too. The timer changes React state, so the call goes inside `act`.

```tsx
const wait = (ms: number) => act(() => jest.advanceTimersByTimeAsync(ms));

test('searches only the last query', async () => {
  const search = jest.fn().mockResolvedValue([]);
  await render(<SearchScreen search={search} />);
  const input = screen.getByLabelText('Search');

  await fireEvent.changeText(input, 'co');
  await wait(299);
  await fireEvent.changeText(input, 'coffee');
  await wait(299);
  expect(search).not.toHaveBeenCalled();

  await wait(1);
  expect(search.mock.calls).toEqual([['coffee']]);
});
```

I use `fireEvent` here because I want one text change at an exact moment. `userEvent` types key by key and can move the fake time itself. For most other tests I prefer it, with `findBy` queries. The trap is `advanceTimersByTime` followed at once by a check. The timer has fired, but the code after `await` hasn't run yet, so the test sees the old state.

## Changing platform

- **From Android to iOS:** no scheduler comes with the test. If the model calls `Task.sleep` directly, you can't control it, so the clock has to be in the initialiser from the first day.
- **From iOS to Flutter or React Native:** you don't have to inject a clock to test a timer, because the test replaces timers from outside. Reading the current date in Dart still needs one.
- **From Flutter to Android:** `elapse` includes the final moment and `advanceTimeBy` doesn't. A test that moves exactly 300 ms fails until you add `runCurrent`.
- **From native to React Native:** the version matters. In React Native Testing Library 14, `render`, `fireEvent` and `act` are all async, and a missing `await` gives confusing failures.

## What a lead adds

Make it a rule that no unit test sleeps, and let a lint check enforce it. Put the helpers in one shared test module, so that nobody writes a second test clock or dispatcher rule. Then track two numbers in CI, the time of the suite and the share of tests that pass only on a retry, because a team that stops trusting its tests stops reading the failures.
