---
title: Control what redraws
question: State changes. How does the framework know what to redraw, and how do you stop it redrawing too much?
summary: "SwiftUI and Compose track what each view reads, Flutter and React re-run a subtree. That difference decides where state should live."
from:
  ios:
    - swiftui/view-identity-lifetime-and-rendering: "When does a view's `body` run?"
    - swiftui/view-identity-lifetime-and-rendering: "Explain structural identity versus explicit identity."
    - swiftui/observation-framework: "What does `@Observable` do, in one minute?"
  android:
    - jetpack-compose/recomposition-stability-and-skipping: "What is recomposition, and what triggers it?"
    - jetpack-compose/recomposition-stability-and-skipping: "What is strong skipping mode, and what did it change?"
  flutter:
    - flutter-internals/widget-element-renderobject-trees: "How does Flutter decide whether to reuse an element when a parent rebuilds?"
    - performance/performance-optimization: "What techniques reduce rebuild scope?"
  react-native:
    - performance-debugging/rendering-performance-and-re-renders: "When does a React component re-render?"
    - react-fundamentals/memoization-and-the-react-compiler: "What is the React Compiler and what does it emit?"
checked: 2026-12-24
---

Two things happen after a state change, and I keep them apart. First the framework runs my UI functions again to get a new description. Then it compares that with the old one and updates only what differs on screen. The second step is the framework's job. My job is the first: keep the part that runs again small, and keep each run cheap.

## Side by side

| | iOS | Android | Flutter | React Native |
| --- | --- | --- | --- | --- |
| What runs again | The `body` of each view that read the changed value | The smallest restartable scope that read the state | The element you called `setState` on, then its subtree | The component whose state changed, then its children |
| How it knows | It records what `body` reads | It records what a composition reads | You call `setState`, or an inherited widget notifies | You call a state setter, or a context or store changes |
| When a child is skipped | Its new inputs equal the old ones | Its parameters are unchanged | It is the identical widget instance, as with `const` | It is memoized and every prop is the same |
| What keeps its state | Position in `body`, or an explicit `id` | Position in the composition, or a `key` | Same position, runtime type and key | Same position, component type and key |
| How to see it | SwiftUI instrument, `Self._printChanges()` in debug | Recomposition counts in Layout Inspector | "Track widget builds" in DevTools | Profiler and highlight updates in React DevTools |
| When you get it wrong | Long `body` updates, then hitches | Whole screens recompose, then dropped frames | One small value rebuilds a whole page | A busy JS thread, so taps answer late |

## iOS

SwiftUI records dependencies. A `body` runs again when state it read changes, or when its parent passes a different input. With `@Observable` the tracking is per property. An `ObservableObject` updates every view that observes it. In UIKit I update views myself, although since iOS 26 it also tracks observable reads in methods such as `layoutSubviews`.

```swift
struct ProductView: View {
    let prices: [Price]
    @State private var isFavourite = false

    var body: some View {
        VStack {
            Button(isFavourite ? "Saved" : "Save") {
                isFavourite.toggle()
            }
            PriceChart(prices: prices)   // same input, so its body is skipped
        }
    }
}
```

Identity decides whether state is kept: if the `id` changes, the state is gone. The trap is to split a large `body` into computed properties and call it an optimization. They are still part of the same `body`, so all of them run. Only a separate view type gives SwiftUI something to skip.

## Android

Compose records which scope reads which state. A write invalidates those scopes only, and each child they call can still skip. With strong skipping, the default since Kotlin 2.0.20, a stable parameter is compared with `equals` and an unstable one with `===`.

```kotlin
@Composable
fun ProductScreen(prices: List<Price>) {
    var isFavourite by remember { mutableStateOf(false) }
    Column {
        Button(onClick = { isFavourite = !isFavourite }) {
            // The state is read here, so only this content runs again.
            Text(if (isFavourite) "Saved" else "Save")
        }
        PriceChart(prices)
    }
}
```

`List` is unstable, so if the data layer creates a new but equal list each time, the chart recomposes each time. The trap is to put `@Immutable` on every class to fix that. It is a promise, not a check. If the object does change, the screen shows old data. I measure first, then fix the one type that matters.

## Flutter

Nothing is recorded for local state. `setState` marks one element as dirty, and the next frame rebuilds it and, by default, everything its `build` creates. So the main tool is where the state lives: I move it down into the smallest widget that needs it.

```dart
// ProductView is a StatelessWidget
Widget build(BuildContext context) => Column(
  children: [const FavouriteButton(), PriceChart(prices: prices)],
);

class _FavouriteButtonState extends State<FavouriteButton> {
  bool isFavourite = false;

  @override
  Widget build(BuildContext context) => TextButton(
    // Only this element is dirty. PriceChart is not below it.
    onPressed: () => setState(() => isFavourite = !isFavourite),
    child: Text(isFavourite ? 'Saved' : 'Save'),
  );
}
```

For shared state I use `select` or a `ValueListenableBuilder` with a `child`. The trap is to expect Flutter to compare fields. If the state sat in `ProductView`, `PriceChart(prices: prices)` would be a new instance and would rebuild, even with the same list. Only an identical instance is skipped.

## React Native

When state changes, React renders that component and, by default, all its children, whatever their props. A child is skipped if it is wrapped in `memo` and every prop is the same by `Object.is`. The React Compiler does this for me at build time by caching values and JSX.

```tsx
const PriceChart = memo(function PriceChart({ prices }: { prices: Price[] }) {
  return <Chart points={toPoints(prices)} />;
});

export function ProductScreen({ prices }: { prices: Price[] }) {
  const [isFavourite, setIsFavourite] = useState(false);
  const toggle = () => setIsFavourite((value) => !value);

  return (
    <View>
      <Button title={isFavourite ? 'Saved' : 'Save'} onPress={toggle} />
      <PriceChart prices={prices} />
    </View>
  );
}
```

With the compiler on, I drop the manual `memo`. A wasted render usually changes no native view, but it still costs time on the JS thread. The trap is to add `memo` and then pass an inline object or function. Without the compiler, that prop is new on every render, so nothing is skipped. Neither tool stops a component that reads a context from rendering when its value changes.

## Changing platform

- **From SwiftUI or Compose to Flutter or React Native:** reading local state isn't tracked. A small state high in the tree makes everything below it run, so where you put state matters much more.
- **From React Native to SwiftUI or Compose:** you don't write `memo` or dependency lists for views. Passing a model down costs nothing. Reading it is what creates the dependency.
- **From Flutter to Compose:** there is no `const` widget to write. Compose compares the parameters, so a call with the same values can be skipped.
- **From SwiftUI to Compose:** you can also delay a read. State read in the layout or draw phase, for example inside `Modifier.offset { }`, changes the screen without any recomposition.

## What a lead adds

I don't count recompositions or renders as a goal. A cheap function that runs too often is fine, and a team that memoizes everything pays for it in code nobody wants to read. I start from a slow frame in a release or profile build, find the function that filled it, and fix that one. As a team rule, I agree only on what is free: keep state low, pass small inputs, and do no heavy work inside a UI function.
