---
title: Animations
summary: Implicit vs explicit animations, AnimationController and tickers, staggered and physics-based motion, Hero flights in the Overlay, page transitions and animation performance.
level: advanced
tags: [flutter, animation, ticker, hero, physics, performance]
checked: 2026-12-23
---

## Overview

Flutter animations are just values that change every frame and widgets that rebuild or repaint from them. The framework gives you two levels:

- **Implicit animations**: you change a target value and the widget animates to it by itself (`AnimatedContainer`, `TweenAnimationBuilder`). No controller, no lifecycle code.
- **Explicit animations**: you own an `AnimationController` driven by a `Ticker`, and compose it with tweens and curves. You control start, stop, reverse, repeat and physics.

Interviewers ask about animations to check lifecycle discipline (disposing controllers, `vsync`), performance thinking (what rebuilds every frame), and knowledge of the frame pipeline (what a ticker actually is). Senior interviews add design-system motion, accessibility (reduced motion) and how Hero works across routes.

## How it works under the hood

### Ticker: the heartbeat

A **Ticker** calls a callback once per frame with the elapsed time. Internally it registers a transient frame callback with `SchedulerBinding.scheduleFrameCallback`; the engine's vsync signal triggers `handleBeginFrame`, which runs those callbacks before the build, layout and paint phases of the same frame. After each tick the ticker schedules itself again while it is active.

A ticker can be **muted**. `TickerMode(enabled: false)` mutes every ticker created by providers below it: time still passes, but the callback is not called, so no frames are scheduled for it. Flutter wraps offstage overlay entries, such as routes fully covered by an opaque route, in a disabled `TickerMode`, which is why an animation on a hidden route stops consuming frames.

### vsync and TickerProvider

`AnimationController` needs a **TickerProvider** (`vsync`) to create its ticker. In a `State` you mix in:

| Mixin | Allows | Use when |
| --- | --- | --- |
| `SingleTickerProviderStateMixin` | Exactly one ticker | One controller in this State |
| `TickerProviderStateMixin` | Any number of tickers | Several controllers, or controllers recreated over time |

Both mixins listen to the ambient `TickerMode` and mute their tickers when it is disabled. The single variant is slightly cheaper and asserts if you create a second ticker. Both assert in `dispose` if a ticker is still active, which is how you find leaked controllers.

### AnimationController, Tween and CurvedAnimation

An **AnimationController** is an `Animation<double>` that moves from `lowerBound` (0.0) to `upperBound` (1.0) over `duration`. It exposes `forward`, `reverse`, `repeat`, `animateTo`, `stop`, `fling` and `animateWith(Simulation)`, and reports `AnimationStatus` (`dismissed`, `forward`, `reverse`, `completed`).

A **Tween** maps 0.0 to 1.0 onto a range of any type: `Tween<double>`, `ColorTween`, `Tween<Offset>`, `RectTween`, `AlignmentTween`. `tween.animate(parent)` returns an `Animation<T>`. A **CurvedAnimation** remaps time through a `Curve` (with an optional `reverseCurve`). An **Interval** is a curve that is flat outside `[begin, end]`, which is the building block for staggered animations: several tweens driven by one controller, each active in its own slice of the timeline.

```mermaid
flowchart LR
  A["Ticker: frame callback"] --> B["AnimationController: 0.0 to 1.0"]
  B --> C["CurvedAnimation or Interval"]
  C --> D["Tween.animate: typed value"]
  D --> E["AnimatedBuilder or Transition widget"]
  E --> F["rebuild or repaint"]
```

### How implicit animations work

Implicitly animated widgets extend `ImplicitlyAnimatedWidget`. Their `State` owns a hidden controller. On each `didUpdateWidget`, they compare the new target values with the current animated values; when one differs, they create a tween from the current value to the new target and restart the controller. That is why changing the target mid-animation smoothly redirects from wherever the value currently is.

`TweenAnimationBuilder<T>` generalises this for any value: give it a `tween` and a `builder`. On first build it animates from `begin` to `end`; afterwards, changing `end` animates from the current value to the new end.

`AnimatedSwitcher` animates between different children. It detects a change by comparing the child's runtime type and key, keeps the old child alive while it transitions out, and runs `transitionBuilder` (a fade by default) on both. If you swap `Text('1')` for `Text('2')` without keys, it sees the same type and no key, so it treats it as an update and nothing animates.

### AnimatedBuilder and the child optimisation

`AnimatedBuilder` (a subclass of `ListenableBuilder`) rebuilds its builder on every tick. The optional `child` parameter is built once by the parent and passed into the builder each frame, so an expensive static subtree is not rebuilt 60 or 120 times a second.

Built-in **transitions** (`FadeTransition`, `ScaleTransition`, `RotationTransition`, `SlideTransition`, `SizeTransition`, `AlignTransition`, `PositionedTransition`, `DecoratedBoxTransition`) keep the per-frame work small. Some pass the animation straight to their render object: `FadeTransition` updates the opacity of its layer without rebuilding any widget. Others rebuild only one small widget per tick, never your subtree.

### Physics-based animation

A **Simulation** describes position and velocity over time and when it is done. `controller.animateWith(simulation)` drives the controller from it instead of a duration.

- `SpringSimulation(SpringDescription(mass: 1, stiffness: 500, damping: 30), start, end, velocity)`: natural spring, ideal for drag-and-release, where the user's release velocity becomes the initial velocity.
- `SpringDescription.withDampingRatio` lets you specify bounce as a ratio (1.0 is critically damped, below 1.0 bounces).
- `FrictionSimulation`: decelerates to rest, used by iOS-style scroll flings (Android-style ones use `ClampingScrollSimulation`).
- `controller.fling(velocity: v)` is a shortcut that runs a critically damped spring to the upper or lower bound.

For values outside 0.0 to 1.0 (pixels), use `AnimationController.unbounded`.

### Hero animations

When a route is pushed, the `HeroController` (a `NavigatorObserver` that `MaterialApp` and `CupertinoApp` install) finds `Hero` widgets with the same `tag` in the outgoing and incoming routes. Once the new route has laid out, it:

1. Measures the source and destination hero rects in global coordinates.
2. Hides both heroes (each keeps a placeholder of its size so layout does not jump).
3. Inserts an **OverlayEntry** above both routes containing a "flight shuttle", by default the destination hero's child.
4. Animates the shuttle's rect from source to destination using the route's animation and a rect tween (`MaterialRectArcTween` in Material apps, so the path is an arc).
5. Removes the overlay entry and shows the destination hero when the flight finishes.

Because the shuttle lives in the Overlay, it is outside both routes, so it is not clipped by either page and it inherits from the Overlay's context, not the page's. That is why text inside a hero can flash an unstyled yellow underline during flight unless it is wrapped in `Material` or a `DefaultTextStyle`. Customise with `flightShuttleBuilder`, `createRectTween` and `placeholderBuilder`. Hero tags must be unique within a route.

### Page route transitions

A `PageRoute` exposes `animation` (this route coming in) and `secondaryAnimation` (this route being covered). `buildTransitions` wraps the page in transition widgets driven by both. You customise:

- Per route: `PageRouteBuilder(pageBuilder: ..., transitionsBuilder: ...)`, or `CustomTransitionPage` in go_router.
- App-wide: `ThemeData.pageTransitionsTheme` with a builder per `TargetPlatform`, such as `CupertinoPageTransitionsBuilder`, `ZoomPageTransitionsBuilder`, `FadeForwardsPageTransitionsBuilder` or `PredictiveBackPageTransitionsBuilder` for Android predictive back.
- Material motion patterns (container transform, shared axis, fade through) from the `animations` package.

### Rive and Lottie

For designer-authored motion, **Lottie** plays After Effects animations exported as JSON through the `lottie` package; it is simple but every frame is interpreted from vector data and complex files can be heavy. **Rive** uses its own runtime and editor with **state machines**, so an animation can react to inputs (hover, press, progress) at runtime, and files are usually smaller. Both should be treated as assets with budgets: file size, frame cost on low-end devices, and a static fallback.

### Performance and accessibility

- Rebuild as little as possible per frame: `child` parameter, built-in transitions, `const` subtrees.
- Avoid animating the `Opacity` widget's value with `setState`; use `FadeTransition` or `AnimatedOpacity`.
- Animate transforms and opacity rather than layout properties when possible. Animating `width` or `padding` relayouts the subtree each frame.
- Put a `RepaintBoundary` around a continuously animating region if profiling shows it repaints static neighbours.
- Respect **reduced motion**: `MediaQuery.disableAnimationsOf(context)` reflects Android's "Remove animations", and `MediaQuery.reduceMotionOf(context)` reflects iOS "Reduce Motion", which does not set the first flag. Check both, and shorten or skip non-essential motion.
- Use `timeDilation` from `package:flutter/scheduler.dart` to slow all animations while debugging.

## Code examples

### Implicit: an animated selection chip

```dart
class RideOptionCard extends StatelessWidget {
  const RideOptionCard({super.key, required this.selected, required this.child});

  final bool selected;
  final Widget child;

  @override
  Widget build(BuildContext context) {
    final colors = Theme.of(context).colorScheme;
    final reduceMotion = MediaQuery.disableAnimationsOf(context) || // Android
        MediaQuery.reduceMotionOf(context); // iOS
    return AnimatedContainer(
      // Respect the OS reduce-motion setting.
      duration: reduceMotion ? Duration.zero : const Duration(milliseconds: 200),
      curve: Curves.easeOut,
      padding: const EdgeInsets.all(12),
      decoration: BoxDecoration(
        color: selected ? colors.primaryContainer : colors.surface,
        border: Border.all(
          color: selected ? colors.primary : colors.outlineVariant,
          width: selected ? 2 : 1,
        ),
        borderRadius: BorderRadius.circular(16),
      ),
      child: child,
    );
  }
}
```

### AnimatedSwitcher with keys

```dart
AnimatedSwitcher(
  duration: const Duration(milliseconds: 250),
  transitionBuilder: (child, animation) => ScaleTransition(
    scale: animation,
    child: FadeTransition(opacity: animation, child: child),
  ),
  // The key makes each count a different child, so the switch animates.
  child: Text('$count', key: ValueKey(count)),
)
```

### Explicit: a staggered entrance with one controller

```dart
class StaggeredReceipt extends StatefulWidget {
  const StaggeredReceipt({super.key, required this.lines});

  final List<Widget> lines;

  @override
  State<StaggeredReceipt> createState() => _StaggeredReceiptState();
}

class _StaggeredReceiptState extends State<StaggeredReceipt>
    with SingleTickerProviderStateMixin {
  late final AnimationController _controller = AnimationController(
    vsync: this, // ticker muted automatically when TickerMode is disabled
    duration: const Duration(milliseconds: 900),
  )..forward();

  @override
  void dispose() {
    _controller.dispose(); // forgetting this leaks the ticker and asserts
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final n = widget.lines.length;
    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        for (var i = 0; i < n; i++)
          _StaggeredLine(
            // Each line animates in its own slice of the timeline.
            animation: _controller.drive(
              CurveTween(
                curve: Interval(
                  i / (n + 1),
                  (i + 2) / (n + 1),
                  curve: Curves.easeOutCubic,
                ),
              ),
            ),
            child: widget.lines[i],
          ),
      ],
    );
  }
}

class _StaggeredLine extends StatelessWidget {
  const _StaggeredLine({required this.animation, required this.child});

  final Animation<double> animation;
  final Widget child;

  @override
  Widget build(BuildContext context) {
    // Per frame, only the small transition widgets update, never the child.
    return FadeTransition(
      opacity: animation,
      child: SlideTransition(
        position: Tween(begin: const Offset(0, 0.3), end: Offset.zero)
            .animate(animation),
        child: child,
      ),
    );
  }
}
```

`drive` with a `CurveTween` is safe to create in `build`, because it registers nothing until something listens. A `CurvedAnimation` adds a status listener to the controller as soon as it is created, so create those once (for example in `initState`) and dispose them.

### AnimatedBuilder with the child optimisation

```dart
AnimatedBuilder(
  animation: _pulse,
  // Built once; passed back into the builder on every frame.
  child: const CircleAvatar(radius: 24, child: Icon(Icons.local_taxi)),
  builder: (context, child) {
    return Transform.scale(scale: 1 + 0.1 * _pulse.value, child: child);
  },
)
```

### Physics: a draggable bottom card that springs back

```dart
class SpringCard extends StatefulWidget {
  const SpringCard({super.key, required this.child});
  final Widget child;

  @override
  State<SpringCard> createState() => _SpringCardState();
}

class _SpringCardState extends State<SpringCard>
    with SingleTickerProviderStateMixin {
  // Unbounded: the value is an offset in pixels, not 0.0 to 1.0.
  late final AnimationController _controller =
      AnimationController.unbounded(vsync: this);

  static const _spring = SpringDescription(mass: 1, stiffness: 400, damping: 22);

  void _onDragUpdate(DragUpdateDetails d) {
    _controller.value += d.delta.dy; // follow the finger directly
  }

  void _onDragEnd(DragEndDetails d) {
    // Hand the release velocity to the spring for a natural settle.
    final simulation = SpringSimulation(
      _spring,
      _controller.value,
      0, // rest position
      d.velocity.pixelsPerSecond.dy,
    );
    _controller.animateWith(simulation);
  }

  @override
  void dispose() {
    _controller.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    return GestureDetector(
      onVerticalDragUpdate: _onDragUpdate,
      onVerticalDragEnd: _onDragEnd,
      child: AnimatedBuilder(
        animation: _controller,
        child: widget.child,
        builder: (context, child) => Transform.translate(
          offset: Offset(0, _controller.value),
          child: child,
        ),
      ),
    );
  }
}
```

`SpringSimulation` and `SpringDescription` come from `package:flutter/physics.dart`.

### Hero with a styled flight

```dart
// List screen
Hero(
  tag: 'driver-${driver.id}', // unique per route
  child: CircleAvatar(backgroundImage: NetworkImage(driver.photoUrl)),
)

// Detail screen
Hero(
  tag: 'driver-${driver.id}',
  // The shuttle lives in the Overlay, so give text a Material ancestor.
  flightShuttleBuilder: (context, animation, direction, fromCtx, toCtx) {
    return Material(
      type: MaterialType.transparency,
      child: (toCtx.widget as Hero).child, // the child, not a second Hero
    );
  },
  child: CircleAvatar(radius: 48, backgroundImage: NetworkImage(driver.photoUrl)),
)
```

### A custom page transition

```dart
Route<T> fadeScaleRoute<T>(Widget page) {
  return PageRouteBuilder<T>(
    transitionDuration: const Duration(milliseconds: 300),
    pageBuilder: (context, animation, secondaryAnimation) => page,
    transitionsBuilder: (context, animation, secondaryAnimation, child) {
      // This builder runs on every frame of the transition. A CurvedAnimation
      // created here would add another listener each time; drive does not.
      final curved = animation.drive(CurveTween(curve: Curves.easeOut));
      return FadeTransition(
        opacity: curved,
        child: ScaleTransition(
          scale: curved.drive(Tween(begin: 0.96, end: 1.0)),
          child: child,
        ),
      );
    },
  );
}
```

## Pitfalls and interview traps

> [!TRAP]
> "I created the `AnimationController` in `build`." Every rebuild creates a new controller and ticker, the animation restarts, and the old ones leak. Create controllers in `initState` or as `late final` fields, and dispose them in `dispose`.

> [!TRAP]
> Using `SingleTickerProviderStateMixin` and then creating a second controller, or recreating the controller in `didUpdateWidget`. It asserts "multiple tickers were created". Use `TickerProviderStateMixin` when there is more than one controller over the State's lifetime.

> [!TRAP]
> `AnimatedSwitcher` does nothing when the child changes. It compares runtime type and key; two `Text` widgets without keys look like the same child being updated. Add a `ValueKey` derived from the content.

> [!WARNING]
> Driving animation with `setState` at page level in a listener rebuilds the whole page per frame. Scope rebuilds with `AnimatedBuilder` and its `child`, or use transition widgets.

> [!WARNING]
> Starting `controller.forward()` after an `await` without checking `mounted`. If the widget was disposed meanwhile, using the disposed controller throws. Check `if (!mounted) return;` after async gaps.

> [!TRAP]
> "Heroes are animated inside the page." They fly in the Overlay above both routes, which is why they escape clipping and why they lose inherited styles. Two heroes with the same tag in one route assert.

## Interview questions

### Q1. Implicit vs explicit animations: when do you use each?

Implicit animations are for "animate to this new value when state changes": a card's colour on selection, padding on expand. The widget owns the controller and you write no lifecycle code. Explicit animations are for anything you need to control: repeating or looping, sequencing and staggering, reversing on demand, syncing several properties to one timeline, driving from a gesture, or listening for completion. The rule of thumb is to start implicit and move to explicit when you need control over time, not just over the target.

### Q2. What is vsync, and why does AnimationController need a TickerProvider?

`vsync` is the `TickerProvider` that creates the controller's `Ticker`. The ticker is what calls the controller once per frame, aligned with the display's vsync signal through the scheduler. Passing a provider rather than creating tickers freely lets the framework mute them: the State mixins tie tickers to `TickerMode`, so animations in offstage routes or disabled subtrees stop scheduling frames and stop burning battery.

### Q3. SingleTickerProviderStateMixin vs TickerProviderStateMixin?

The single version supports exactly one ticker for the State's lifetime and is marginally cheaper; it asserts if a second ticker is created. The general version tracks a set of tickers, so it supports several controllers or replacing a controller. Both mute tickers according to `TickerMode` and assert in `dispose` if a ticker is still running, which catches undisposed controllers.

### Q4. What happens inside a Ticker each frame, and what does "muted" mean?

When active, the ticker registers a transient frame callback with the scheduler. On the next frame, `handleBeginFrame` calls it with the frame timestamp; the ticker computes elapsed time and calls its `onTick`, which for an `AnimationController` updates `value` and notifies listeners. Then it schedules the next callback. A muted ticker keeps its elapsed time but does not invoke `onTick` and does not request frames. When unmuted, it resumes with the elapsed time, so the animation jumps to where it would be, rather than continuing from where it paused.

### Q5. How do you build a staggered animation?

One controller for the whole sequence, and several `CurvedAnimation`s with `Interval(begin, end, curve: ...)` curves, each mapping a slice of the controller's 0 to 1 timeline to its own 0 to 1. Feed each into a tween and a transition widget. Because one controller drives everything, the sequence can be reversed, repeated or scrubbed as one unit, and there is only one ticker. The alternative of chaining controllers with status listeners is harder to reverse and to keep in sync.

### Q6. What does the child parameter of AnimatedBuilder do?

It lets you pass a subtree that does not depend on the animation. The parent builds it once, and `AnimatedBuilder` hands the same widget instance to the builder every frame. Because the instance is identical, Flutter's element update skips rebuilding it entirely. Without it, an expensive subtree inside the builder is rebuilt 60 or 120 times a second.

### Q7. Why prefer FadeTransition over animating an Opacity widget with setState?

`FadeTransition` passes the animation to its render object, which updates the opacity on its layer each frame without rebuilding any widgets. Animating `Opacity` through `setState` rebuilds the subtree every frame and can also force the content to be re-recorded. `AnimatedOpacity` is the implicit equivalent and also uses the efficient path. For a single image or colour, painting with an alpha colour is cheaper still.

### Q8. How do physics-based animations differ from duration-based ones?

A duration animation has a fixed length and a curve. A physics animation runs a `Simulation` that computes position and velocity over time until it settles, so its length depends on the starting conditions. The key benefit is continuity with gestures: when the user releases a drag, you pass the release velocity into a `SpringSimulation`, and the motion continues naturally rather than restarting at zero speed. Use `controller.animateWith(simulation)`, and `AnimationController.unbounded` when the value is in pixels.

### Q9. Explain how a Hero animation works.

The `HeroController`, a navigator observer installed by the app widget, intercepts push and pop. It matches heroes by tag between the two routes, waits for the new route's layout, measures both rects, hides both heroes behind same-size placeholders, and inserts an overlay entry with a flight shuttle (the destination child by default). The route's animation drives a rect tween that moves and resizes the shuttle, an arc in Material apps. At the end the entry is removed and the destination hero is shown. On pop the same happens in reverse. With `transitionOnUserGestures: true`, the flight also follows an interactive iOS back swipe.

### Q10. A Hero shows a red text with a yellow underline during the flight. Why?

During the flight the shuttle is in the Overlay, outside the page's `Scaffold` and `Material`, so `Text` has no `DefaultTextStyle` from a Material ancestor and falls back to the debug style. Wrap the hero child, or the shuttle via `flightShuttleBuilder`, in `Material(type: MaterialType.transparency)` or provide a `DefaultTextStyle`. The same context change explains why theme or inherited data from the page is not visible in flight.

### Q11. How do you customise page transitions across an app?

App-wide, set `ThemeData.pageTransitionsTheme` with a `PageTransitionsBuilder` per platform, for example Cupertino slides on iOS and a predictive-back-aware builder on Android. Per route, use `PageRouteBuilder` with a `transitionsBuilder`, or `CustomTransitionPage` in go_router. Use both `animation` and `secondaryAnimation` so the outgoing page also moves, which is what makes a transition feel native. For Material container transforms and shared axis motion, use the `animations` package rather than hand-rolling.

### Q12. How do you make animations accessible?

Read `MediaQuery.disableAnimationsOf(context)` (Android's "Remove animations") and `MediaQuery.reduceMotionOf(context)` (iOS "Reduce Motion", which does not set the first flag), and shorten or skip non-essential motion when either is true. `AnimationController` already shortens itself for the first flag, but not for the second. Never convey information only through motion. Avoid large parallax or flashing effects. Keep durations short for frequently repeated transitions. In a design system, centralise durations and curves as motion tokens so reduced motion can be applied in one place.

### Q13. A Lottie animation on the home screen drops frames on low-end Android. What do you do?

Profile it in profile mode on the device to confirm the cost is in the animation's build or raster. Then look at the asset: many layers, masks and effects make Lottie expensive; ask design to simplify, or switch to Rive if interactivity is needed and its runtime is lighter for this case. Wrap it in a `RepaintBoundary` so it does not repaint the rest of the screen, pause it when offscreen (`TickerMode` or visibility detection) and when the app is backgrounded, and show a static frame on low-end devices or with reduced motion. Make the decision measurable with a frame budget in a performance test.

> [!SENIOR]
> In a large app, motion consistency is a design-system concern: define duration and easing tokens (short, medium, long; standard, emphasised), expose them through a `ThemeExtension`, and use them everywhere instead of magic numbers. This lets you tune motion globally, honour reduced motion centrally, and review motion changes in one place. It also makes golden and widget tests deterministic by pumping fixed durations.

### Q14. How would you test an animation?

In a widget test, the clock is fake. Pump the initial state, trigger the change, call `tester.pump()` once so the ticker gets its first frame (time zero), then `tester.pump(const Duration(milliseconds: 100))` to step to a specific time and assert intermediate values, and `pumpAndSettle()` to finish. Avoid `pumpAndSettle` with repeating animations, which never settle and time out; pump a fixed duration instead. Golden tests at the start and end states catch visual regressions. Assert that controllers are disposed by letting the test unmount the widget: an undisposed active ticker fails the test.

## Problem solving

### Problem 1: Shake a field on invalid input

Build a widget that shakes its child horizontally three times in 400 ms when `shake()` is called on its state, for example when a promo code is invalid.

#### Solution

```dart
class Shaker extends StatefulWidget {
  const Shaker({super.key, required this.child});
  final Widget child;

  @override
  ShakerState createState() => ShakerState();
}

class ShakerState extends State<Shaker> with SingleTickerProviderStateMixin {
  late final AnimationController _controller = AnimationController(
    vsync: this,
    duration: const Duration(milliseconds: 400),
  );

  void shake() => _controller.forward(from: 0);

  @override
  void dispose() {
    _controller.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    return AnimatedBuilder(
      animation: _controller,
      child: widget.child,
      builder: (context, child) {
        // sin gives three full oscillations; (1 - t) damps them to zero.
        final t = _controller.value;
        final dx = math.sin(t * math.pi * 6) * 12 * (1 - t);
        return Transform.translate(offset: Offset(dx, 0), child: child);
      },
    );
  }
}

// Usage: final key = GlobalKey<ShakerState>(); ... key.currentState?.shake();
```

Using `Transform.translate` keeps layout stable, so neighbours do not move. Requires `import 'dart:math' as math;`.

## Recap

- Implicit animations animate to new targets automatically; explicit animations give you a controller and full control.
- A `Ticker` is a per-frame scheduler callback; `TickerMode` mutes tickers in offstage subtrees.
- Use `SingleTickerProviderStateMixin` for one controller, `TickerProviderStateMixin` for more; always dispose.
- Compose with `Tween`, `CurvedAnimation` and `Interval`; one controller can drive a whole staggered sequence.
- Use `AnimatedBuilder`'s `child` and built-in transitions to avoid per-frame rebuilds.
- Physics: `SpringSimulation` with the gesture's release velocity, `animateWith`, `AnimationController.unbounded`.
- Hero shuttles fly in the Overlay; wrap text in `Material` and keep tags unique per route.
- Page transitions: `pageTransitionsTheme` app-wide, `PageRouteBuilder` or `CustomTransitionPage` per route.
- Respect `MediaQuery.disableAnimationsOf` and `reduceMotionOf`, and centralise motion tokens.
