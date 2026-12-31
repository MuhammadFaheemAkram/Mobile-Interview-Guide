---
title: Keys
summary: Why keys exist, the stateful swap bug, LocalKey vs GlobalKey, PageStorageKey, and where a key must go to actually work.
level: core
tags: [flutter, keys, globalkey, elements, lists, state]
checked: 2026-12-23
---

## Overview

Omar, Maria and Lea book a flight, and Omar drops out. After that card is removed, the first card is titled "Maria", but its passport field still shows Omar's number.

```dart
Column(
  children: [
    for (final p in passengers) PassengerCard(passenger: p),
  ],
)
```

The title comes from the widget, and the typed number lives in the card's `State`. Flutter compared the new list with the old one by position: a `PassengerCard` was first and still is, so the first `State` stayed and now belongs to Maria. The one it threw away was the last, Lea's. One argument fixes it: `key: ValueKey(p.id)`.

A **key** is an identity hint for the element tree. When a parent rebuilds, Flutter matches each new widget against the existing elements. Without keys it matches by **type and position**. With keys it matches by **type and key**, so an element (and its `State`) can follow its widget when siblings are reordered, inserted or removed.

Most widgets never need a key. Interviewers ask about the cases that do: reorderable or dismissible lists of stateful items, `AnimatedSwitcher` children of the same type, forms you validate from outside, preserving scroll position across tabs, and moving a subtree to a new parent without losing state.

## How it works under the hood

### The matching rule

Reconciliation uses `Widget.canUpdate`:

```dart
// From the framework, simplified.
static bool canUpdate(Widget oldWidget, Widget newWidget) {
  return oldWidget.runtimeType == newWidget.runtimeType &&
      oldWidget.key == newWidget.key;
}
```

For a parent with a fixed child list (`Row`, `Column`, `Stack`; lazy lists work by index, see below), `updateChildren` compares the old and new child lists:

1. Walk from the **top** while `canUpdate` succeeds, updating in place.
2. Walk from the **bottom** while `canUpdate` succeeds, but only compare. These children are updated last, after the middle section.
3. For the remaining middle section, build a map from **key to old element** for the old keyed children. Old un-keyed children here are deactivated.
4. For each new widget in the middle, if it has a key found in the map, reuse that element (even if it moved). Un-keyed widgets in the middle always get a new element.
5. Deactivate any keyed old element that was not reused.

Two consequences follow directly:

- **Keys are compared only among siblings** of the same parent. A key on a grandchild does nothing for the matching at this level.
- **Without keys, matching is positional.** If you swap two children of the same type, each element simply receives the other's widget. The elements, and their `State`s, stay where they were.

Three rows of a game, first without keys and then with them:

```play
flutter-keys
```

### The classic swap bug

Two tiles, each a `StatefulWidget` that picks a random colour once and stores it in its `State`:

```dart
import 'dart:math';

import 'package:flutter/widgets.dart';

class ColorTile extends StatefulWidget {
  const ColorTile({super.key});

  @override
  State<ColorTile> createState() => _ColorTileState();
}

class _ColorTileState extends State<ColorTile> {
  // The colour lives in State, not in the widget.
  late final Color _color = Color(0xFF000000 | Random().nextInt(0xFFFFFF));

  @override
  Widget build(BuildContext context) {
    return SizedBox.square(dimension: 80, child: ColoredBox(color: _color));
  }
}

class SwapDemo extends StatefulWidget {
  const SwapDemo({super.key});

  @override
  State<SwapDemo> createState() => _SwapDemoState();
}

class _SwapDemoState extends State<SwapDemo> {
  // No keys: swapping does nothing visible.
  // Deliberately not const: two const ColorTile() calls would be one
  // canonical instance, which hides the mechanism we want to show.
  // ignore: prefer_const_constructors
  List<Widget> _tiles = [ColorTile(), ColorTile()];

  void _swap() => setState(() => _tiles = _tiles.reversed.toList());

  @override
  Widget build(BuildContext context) {
    return GestureDetector(
      onTap: _swap,
      child: Row(mainAxisSize: MainAxisSize.min, children: _tiles),
    );
  }
}
```

Tap and nothing changes. Why:

1. After the swap, the `Row` gets `[ColorTile#B, ColorTile#A]`.
2. At position 0 the old element (holding colour A) is compared with `ColorTile#B`: same type, both keys null, so `canUpdate` is true. The element is updated with the new widget, but its `State` keeps colour A.
3. Same at position 1.
4. The widgets moved, the elements and states did not. Visually, nothing changes.

```mermaid
flowchart LR
  subgraph BEFORE["Before swap"]
    E1["Element 1: State colour A"] --- W1["Widget A"]
    E2["Element 2: State colour B"] --- W2["Widget B"]
  end
  subgraph AFTER["After swap, no keys"]
    E1b["Element 1: State colour A"] --- W2b["Widget B"]
    E2b["Element 2: State colour B"] --- W1b["Widget A"]
  end
```

Add keys and it works:

```dart
List<Widget> _tiles = [
  ColorTile(key: UniqueKey()), // Created once, stored in State, stable across builds.
  ColorTile(key: UniqueKey()),
];
```

Now the keys differ at each position, the top and bottom scans stop immediately, the middle section uses the key map, and each element moves with its widget. Note that if the colour were a field of the *widget* (a stateless tile), the swap would work without keys, because the configuration itself moves. Keys matter when **state lives in the element**.

> [!TRAP]
> Putting the key on the wrong widget. If each tile is wrapped in `Padding(child: ColorTile(key: ...))`, the `Row`'s direct children are two un-keyed `Padding`s. They match positionally, and then inside each `Padding` the old and new tile keys differ, so both tiles are destroyed and recreated: instead of swapping, you get two brand new random colours. The key must go on the **top-most widget of the subtree being moved**, the direct child of the parent whose list changes: `Padding(key: ..., child: ColorTile())`.

### Kinds of keys

```mermaid
flowchart TD
  K["Key"] --> L["LocalKey: unique among siblings"]
  K --> G["GlobalKey: unique in the whole app"]
  L --> V["ValueKey of T: equality by value"]
  L --> O["ObjectKey: equality by object identity"]
  L --> U["UniqueKey: equal only to itself"]
  V --> PS["PageStorageKey: also used to store scroll state"]
  G --> LG["LabeledGlobalKey"]
  G --> GO["GlobalObjectKey"]
```

| Key | Equality | Scope | Use it for | Cost |
|---|---|---|---|---|
| `ValueKey<T>(value)` | `==` on the value | Siblings | Items with a stable id: `ValueKey(order.id)` | Negligible |
| `ObjectKey(object)` | `identical` on the object | Siblings | Items identified by an object without a good id or with value equality you do not want | Negligible |
| `UniqueKey()` | Only equal to itself | Siblings | Forcing a fresh element; items with no identity, created once | Negligible, unless recreated every build |
| `GlobalKey<T>()` | Identity | Whole app | Reparenting, reading `currentState`, `Form`, `Navigator` keys | Registered in a global map; reparenting work |
| `PageStorageKey<T>(value)` | Like `ValueKey` | Siblings, plus page storage | Preserving scroll offsets and expansion state across rebuilds and tabs | Negligible |

**ValueKey vs ObjectKey.** `ValueKey(user)` uses `User.==`. If two different users compare equal (for example a `==` that only checks name), you get duplicate keys. `ObjectKey(user)` compares identity, which is right when the same object instance is the identity. Prefer `ValueKey(user.id)` in practice: ids are stable across refetches, while object identity changes whenever you rebuild the list from a new API response.

**UniqueKey's cost.** A `UniqueKey` is never equal to any other key. Creating it inside `build` means every rebuild produces a key that matches nothing, so the old element is destroyed and a new one inflated: `dispose`, `initState`, new render objects, every single build. That is sometimes exactly what you want (force a reset), but done by accident it destroys state and performance. Create `UniqueKey`s once, in `State` fields or in the data model.

### GlobalKey

A **GlobalKey** must be unique across the entire app. The `BuildOwner` keeps a registry from global key to element. That enables three things local keys cannot do:

1. **Reparenting.** If a widget with a `GlobalKey` disappears from one place and appears in another place **in the same frame**, `inflateWidget` finds the element in the inactive list (`_retakeInactiveElement`), detaches it from its old parent and activates it at the new location. The `State` and the whole subtree, including render objects, survive.
2. **Access from outside.** `key.currentState`, `key.currentContext` and `key.currentWidget` let other code reach the element. `GlobalKey<FormState>` is the canonical example.
3. **Uniqueness enforcement.** Two widgets with the same global key in one frame throw "Multiple widgets used the same GlobalKey" in debug builds.

```mermaid
sequenceDiagram
  participant P1 as Old parent
  participant BO as BuildOwner
  participant P2 as New parent
  P1->>BO: deactivate element with GlobalKey, moved to inactive list
  P2->>BO: inflateWidget with same GlobalKey
  BO-->>P2: retake inactive element
  P2->>P2: activate element, State preserved
  BO->>BO: finalizeTree unmounts only elements still inactive
```

Costs and pitfalls:

- **Creating a `GlobalKey` in `build`** gives a new key every rebuild. The element is destroyed and recreated each time, and `currentState` points to a fresh state. Always store global keys in `State` fields or a long-lived object.
- **Reparenting is not free**: the subtree's render objects are detached and reattached, layout and paint rerun, and inherited dependencies are re-resolved (`didChangeDependencies` runs again if the element had any inherited dependencies, even if the values are the same).
- **Coupling**: reaching into another widget's state through `currentState` is an imperative escape hatch. It makes data flow implicit and hard to test. Prefer lifting state up or passing a controller.
- **Reparenting only works within one frame.** If the widget is absent for a frame, the element is unmounted and the state is gone.
- **Duplicates are an error.** A global key in a list item template, a reused screen pushed twice, or a key held in a global variable used by two instances all lead to the duplicate key error in debug. Release builds skip the check, and the subtree can simply go missing from one of the two places.

### PageStorageKey

`PageStorage` is a bucket where scrollables and `ExpansionTile`-like widgets save small pieces of UI state (for example the scroll offset) keyed by the `PageStorageKey`s on the widget and its ancestors. With no such key nothing is saved. The key gives the saved state a stable identifier, so when a tab's subtree is destroyed and rebuilt (as `TabBarView` does with offscreen tabs), the list restores its offset.

```dart
TabBarView(
  children: [
    ListView.builder(
      key: const PageStorageKey<String>('rides-list'), // Scroll offset survives tab switches.
      itemCount: rides.length,
      itemBuilder: (context, i) => RideTile(ride: rides[i]),
    ),
    ListView.builder(
      key: const PageStorageKey<String>('payments-list'),
      itemCount: payments.length,
      itemBuilder: (context, i) => PaymentTile(payment: payments[i]),
    ),
  ],
)
```

It preserves only what widgets write to page storage (mainly scroll offsets), not arbitrary `State`. For full state preservation use `AutomaticKeepAliveClientMixin`, `IndexedStack`, or `StatefulShellRoute` in `go_router`. For state that must survive process death use `RestorationMixin`.

### Keys in lists

In `ListView.builder` and slivers, keys matter when items can be **inserted, removed or reordered** while being stateful (text fields, checkboxes with local state, animations, video players). Without keys, removing item 3 makes item 4's widget land in item 3's element, so item 3's state appears to "jump" to the next item.

Lazy lists add one more mechanism: `findChildIndexCallback` on `SliverChildBuilderDelegate` (and `ListView.builder`/`SliverList.builder`) lets the list map a key back to its new index, so a keyed item that moved keeps its element instead of being rebuilt. Without it, the list only knows indexes: after a reorder it hands the element at the old index whatever widget is now at that index, the keys do not match, and the item is rebuilt from scratch with its state lost. The Flutter documentation calls out exactly this state loss.

```dart
ListView.builder(
  itemCount: tasks.length,
  itemBuilder: (context, index) {
    final task = tasks[index];
    return TaskTile(key: ValueKey(task.id), task: task);
  },
  // Lets the list find a keyed child's new index after reordering.
  findChildIndexCallback: (key) {
    final id = (key as ValueKey<String>).value;
    final index = tasks.indexWhere((t) => t.id == id);
    return index >= 0 ? index : null;
  },
)
```

`ReorderableListView` and `Dismissible` **require** keys: the list throws in debug if an item has none, and `Dismissible`'s `key` is a required constructor parameter.

> [!TRAP]
> Using the index as a key: `ValueKey(index)`. It is the same as no key for reorders and removals, because index 3 is always index 3. The key must identify the *item*, not the *slot*.

### Keys in AnimatedSwitcher

`AnimatedSwitcher` animates between an old and a new child. It decides whether the child "changed" with `Widget.canUpdate`. If you switch between two `Text` widgets with different strings, the type is the same and there is no key, so `AnimatedSwitcher` treats it as the same child and simply updates it: no animation.

```dart
AnimatedSwitcher(
  duration: const Duration(milliseconds: 250),
  transitionBuilder: (child, animation) => FadeTransition(opacity: animation, child: child),
  // The key changes with the value, so each count is a different child.
  child: Text('$count', key: ValueKey<int>(count)),
)
```

Same rule for `PageTransitionSwitcher` from the `animations` package and any widget that compares children by `canUpdate`.

> [!SENIOR]
> Explain keys as "identity for reconciliation" and you can answer any variant: the right key is the most stable identifier of the thing whose state you want to keep, placed on the top-most widget that moves, with the smallest scope that works. Local keys by default, `GlobalKey` only for reparenting or imperative access, and never a key that is recreated every build unless resetting state is the goal.

## Code examples

### Forcing a reset on purpose

Changing a key is the cleanest way to say "this is a different thing now, throw away the old state".

```dart
class UserProfilePage extends StatelessWidget {
  const UserProfilePage({super.key, required this.userId});

  final String userId;

  @override
  Widget build(BuildContext context) {
    // When userId changes, ProfileEditor gets a fresh State:
    // controllers, validation errors and scroll position all reset.
    return ProfileEditor(key: ValueKey(userId), userId: userId);
  }
}
```

The alternative, handling `didUpdateWidget` and manually resetting every field, is more code and easy to get wrong.

### A form validated through a GlobalKey

```dart
class LoginForm extends StatefulWidget {
  const LoginForm({super.key, required this.onSubmit});

  final void Function(String email) onSubmit;

  @override
  State<LoginForm> createState() => _LoginFormState();
}

class _LoginFormState extends State<LoginForm> {
  // Stored in State: created once, stable across rebuilds.
  final _formKey = GlobalKey<FormState>();
  final _email = TextEditingController();

  @override
  void dispose() {
    _email.dispose();
    super.dispose();
  }

  void _submit() {
    // currentState is the FormState of the Form element below.
    if (_formKey.currentState?.validate() ?? false) {
      widget.onSubmit(_email.text.trim());
    }
  }

  @override
  Widget build(BuildContext context) {
    return Form(
      key: _formKey,
      child: Column(
        children: [
          TextFormField(
            controller: _email,
            decoration: const InputDecoration(labelText: 'Email'),
            validator: (v) => (v == null || !v.contains('@')) ? 'Enter a valid email' : null,
          ),
          FilledButton(onPressed: _submit, child: const Text('Sign in')),
        ],
      ),
    );
  }
}
```

### Reparenting with a GlobalKey

Moving a video player between an inline slot and a full-width slot without restarting playback.

```dart
class PlayerHost extends StatefulWidget {
  const PlayerHost({super.key});

  @override
  State<PlayerHost> createState() => _PlayerHostState();
}

class _PlayerHostState extends State<PlayerHost> {
  final _playerKey = GlobalKey(); // One key, one player element.
  bool _expanded = false;

  @override
  Widget build(BuildContext context) {
    final player = VideoPlayerView(key: _playerKey);
    // The player moves between two different parents in one frame;
    // its element is retaken from the inactive list, State intact.
    return _expanded
        ? SizedBox(width: double.infinity, height: 300, child: player)
        : Row(children: [SizedBox(width: 160, height: 90, child: player), const Expanded(child: VideoInfo())]);
  }
}
```

## Pitfalls and interview traps

> [!TRAP]
> "Keys make lists faster." Keys are about correctness of identity, not speed. A good key can avoid needless rebuilds of moved items, but adding keys to a static list does nothing, and a `UniqueKey()` created in `build` makes it much slower.

> [!TRAP]
> "A GlobalKey keeps state alive." Only while the widget stays in the tree, or reappears in the same frame. If it is gone for one frame, the element is unmounted and the state is disposed.

> [!WARNING]
> Never create a `GlobalKey` inside `build`, and never share one across two widgets that can be on screen at the same time (for example the same screen pushed twice on the navigator).

## Interview questions

### Q1. Why do keys exist in Flutter?

To give the element tree an identity for each widget beyond its type and position. When a parent rebuilds, Flutter matches new widgets to existing elements with `Widget.canUpdate`: same runtime type and same key. Without keys, matching is positional, so state stored in elements stays in place when widgets move. Keys let elements, and their state, move with their widgets.

### Q2. Explain the bug where swapping two stateful tiles does nothing.

The tiles keep their colour in `State`. After the swap, each position gets a widget of the same type with a null key, so `canUpdate` succeeds and each element is updated in place with the other widget. The states, which hold the colours, never move, so nothing visible changes. Adding a key to each tile makes the matching use keys, so each element follows its widget.

### Q3. Would the swap work without keys if the tile were stateless?

Yes. If the colour is a constructor argument, the configuration moves with the widget. The element at position 0 is updated with the widget carrying colour B and rebuilds with B. Keys matter when state lives in the element rather than in the widget.

### Q4. Where should the key go?

On the top-most widget of the subtree being moved, which is the direct child of the parent whose child list changes. Keys are only compared among siblings. A key on a widget nested inside a `Padding` does not help the parent match the `Padding`s; the nested widget is just recreated when its key changes under the same `Padding`.

### Q5. What is the difference between ValueKey, ObjectKey and UniqueKey?

`ValueKey` compares its value with `==`, so use it with stable ids. `ObjectKey` compares with `identical`, so it identifies one object instance. `UniqueKey` equals only itself, so it identifies one widget instance and, if recreated, forces a new element. All three are `LocalKey`s, unique only among siblings.

### Q6. What happens if you create a UniqueKey inside build?

Every rebuild produces a key that matches nothing, so the element is deactivated and a new one is created every time: state disposed and re-initialized, render objects recreated. It is a common accidental performance and state bug. Use it intentionally only to force a reset, and store it in state otherwise.

### Q7. What can a GlobalKey do that a local key cannot?

Reparent: move a subtree to a different parent within the same frame while keeping its element, state and render objects. Give access to `currentState`, `currentContext` and `currentWidget` from anywhere. They must be unique app-wide and are tracked in the `BuildOwner`'s registry.

### Q8. What are the costs and pitfalls of GlobalKey?

Registration in a global map, reparenting work (detach, reattach, relayout, re-resolve inherited dependencies), coupling through imperative access to another widget's state, and duplicate key errors. Recreating one in `build` destroys state every rebuild. Use them for `Form` validation, navigator keys and genuine reparenting, and prefer lifting state up or controllers otherwise.

### Q9. How does a GlobalKey reparent a widget internally?

When the old location stops building the widget, its element is deactivated and placed on the `BuildOwner`'s inactive list. When the new location inflates a widget with the same global key in the same frame, `inflateWidget` finds the element through the global key registry, removes it from its old parent, and activates it under the new parent with the new slot. At the end of the frame `finalizeTree` unmounts only elements that are still inactive.

### Q10. What is PageStorageKey for?

To give a stable identifier to state saved in `PageStorage`, mainly scroll offsets. When a list's subtree is destroyed and recreated, as with offscreen tabs, the scrollable reads its saved offset back using that key. It does not preserve arbitrary `State`; use keep-alive, `IndexedStack` or a stateful shell route for that.

### Q11. Why does AnimatedSwitcher not animate when the text changes?

It uses `Widget.canUpdate` to decide whether the new child is a different child. Two `Text` widgets with no key are the same type and key, so it just updates the existing child. Give the child a key derived from the value, such as `ValueKey(count)`, so each value counts as a new child and the transition runs.

### Q12. Why is ValueKey(index) a bad key in a list?

It identifies the slot, not the item. After a removal or reorder, the item now at index 3 still gets key 3 and inherits the state of whatever used to be at index 3. Use a stable item id, like `ValueKey(task.id)`.

### Q13. In a reorderable lazy list, items lose state after a drag. What else besides keys might you need?

`findChildIndexCallback`. Lazy builders work by index, so after a reorder the list may not know where a keyed child went and rebuilds it rather than moving its element. Providing `findChildIndexCallback` lets the sliver map a key to its new index and keep the element. Also check that the key is on the outermost widget returned by `itemBuilder`, and that keep-alive is used if items scroll off screen and must keep state.

> [!SENIOR]
> In code review, a good rule of thumb: a key should come from the data model (an id) or be deliberately stored, never computed fresh in `build`, and a `GlobalKey` should come with a one-line reason. Reviewers on a large codebase catch more state bugs with that rule than with any lint.

## Recap

- Keys give identity to elements; matching is by `runtimeType` plus `key`.
- Without keys, matching among siblings is positional, so element state stays put when widgets move.
- Put the key on the top-most widget of the moving subtree, the direct child of the changing list.
- `ValueKey` for ids, `ObjectKey` for instance identity, `UniqueKey` for forced resets.
- Never create `UniqueKey` or `GlobalKey` inside `build` unless resetting is the goal.
- `GlobalKey`: app-wide unique, reparenting within one frame, `currentState`; costly and couples code.
- `PageStorageKey` preserves scroll offsets across subtree recreation.
- `ReorderableListView` and `Dismissible` require keys; never use the index as a key.
- `AnimatedSwitcher` needs a key that changes when the content changes.
