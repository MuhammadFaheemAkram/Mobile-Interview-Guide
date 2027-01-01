---
title: Forms, Input and Gestures
summary: Form and FormField validation, controller and focus lifecycles, keyboard handling and input formatters; GestureDetector vs InkWell vs Listener, the gesture arena, hit test behaviour and custom recognizers.
level: advanced
tags: [flutter, forms, focus, keyboard, gestures, gesture-arena, hit-testing]
checked: 2026-12-23
---

## Overview

Forms and gestures are where users actually touch your app, so bugs here are visible immediately: validation that fires too early, a keyboard that covers the submit button, a tap that does nothing because a parent swallowed it, a swipe that fights with a scroll. Interviewers use this area to test two things: lifecycle discipline (controllers and focus nodes are resources) and understanding of the input pipeline (hit testing, then the gesture arena).

A senior answer explains why `onTap` is delayed when `onDoubleTap` is also set, why a tap inside a horizontally scrollable card sometimes registers and sometimes scrolls, how `HitTestBehavior` decides who receives a pointer, and how to design form validation that is pleasant and testable.

## How it works under the hood

### Form and FormField

`Form` is a `StatefulWidget` whose `FormState` keeps a registry of descendant `FormFieldState`s. Each `FormField<T>` registers itself when built and unregisters when it leaves the tree. `FormState` offers:

- `validate()`: calls every field's `validator`, shows error text, and returns `true` if all pass.
- `save()`: calls every field's `onSaved`.
- `reset()`: restores every field to its `initialValue`.

You reach the `FormState` with a `GlobalKey<FormState>` or `Form.of(context)` from a descendant. `TextFormField` is a `FormField<String>` that builds a `TextField` and wires its value and error text.

`autovalidateMode` controls when errors appear: `disabled` (only on `validate()`), `always`, `onUserInteraction` (after the field has changed), `onUnfocus` (when the field loses focus) and `onUserInteractionIfError` (re-validates on each change only while the field already shows an error). The scope matters: set on the `Form`, `onUserInteraction` validates every field as soon as any one changes; set on a single field, it validates only that field. A good default is to validate everything on submit, then switch to `onUserInteraction` so errors clear as the user fixes them.

`FormField<T>` is generic, so non-text inputs (a date, a vehicle type, a terms checkbox) can participate in the same validation by building any UI from the `FormFieldState<T>` and calling `didChange`.

### TextEditingController and its lifecycle

A **TextEditingController** is a `ValueNotifier<TextEditingValue>`: the text, the selection and the composing range (for input methods that compose characters, such as Chinese or Japanese). It is a resource with listeners, so:

- Create it in `initState` (or as a `late final` field), never in `build`, where a new controller would be created on every rebuild and the text and cursor would reset.
- Dispose it in `dispose`.
- Setting `controller.text` moves the cursor to the end and clears composing state. To keep the cursor, set `controller.value` with an explicit selection.

### FocusNode, FocusScope and the keyboard

Focus is a tree of **FocusNode**s parallel to the widget tree. **FocusScope** nodes group nodes and remember which child was last focused. The `FocusManager` tracks the `primaryFocus` and routes key events to it and up its ancestors.

- `FocusNode`s you create must be disposed.
- `focusNode.requestFocus()` focuses a field and, for text fields, opens the keyboard.
- `FocusManager.instance.primaryFocus?.unfocus()` (or `FocusScope.of(context).unfocus()`) closes it.
- `textInputAction: TextInputAction.next` already moves the focus to the next field, using the current `FocusTraversalPolicy`. `FocusScope.of(context).nextFocus()` does the same from your own code; calling it in `onFieldSubmitted` as well skips a field. `FocusTraversalGroup` and `FocusTraversalOrder` customise the order.
- `TextField.onTapOutside` (backed by `TapRegion`) is called when the user taps elsewhere; unfocus there to close the keyboard, because by default a touch outside does not unfocus on Android and iOS.
- `AutofillGroup` plus `autofillHints` lets the platform's password managers and address autofill fill fields.
- `Shortcuts`, `Actions` and `Intent`s (or `CallbackShortcuts`) handle hardware keyboard shortcuts on tablets and desktop.

`Scaffold` resizes its body for the keyboard when `resizeToAvoidBottomInset` is true, and an `EditableText` scrolls itself into view when focused inside a scrollable. Custom layouts read `MediaQuery.viewInsetsOf(context).bottom`.

### Input formatters

A **TextInputFormatter** sits between the platform's edit and the controller. `formatEditUpdate(oldValue, newValue)` returns the value to apply, which can filter, transform or reject the edit. Built-ins include `FilteringTextInputFormatter.digitsOnly`, `FilteringTextInputFormatter.allow(RegExp(...))` and `LengthLimitingTextInputFormatter`. Formatters run in order, and a custom formatter must return a sensible selection, or the cursor jumps.

Formatters shape input; they do not replace validation. A formatter cannot tell the user why their input is invalid, and a pasted value can still be semantically wrong.

### From pointer to gesture

```mermaid
sequenceDiagram
  participant E as "Engine"
  participant G as "GestureBinding"
  participant H as "Hit test path"
  participant A as "Gesture arena"
  E->>G: "PointerDownEvent"
  G->>H: "hitTest from root at position"
  H-->>G: "list of targets, deepest first"
  G->>H: "dispatch down event to each target"
  H->>A: "recognizers addPointer and join arena"
  G->>A: "close arena for this pointer"
  E->>G: "PointerMove and PointerUp events"
  G->>H: "dispatch to same targets"
  A-->>H: "one recognizer accepted, others rejected"
```

1. **Hit testing**: on pointer down, `GestureBinding` hit tests the render tree from the root. Each render object that is hit adds an entry; the result is a path from the deepest target up to the root. All later events for that pointer go to the same path, even if the finger moves outside.
2. **Dispatch**: every target receives the raw event. `Listener` widgets react here directly.
3. **Arena**: `GestureDetector`s on the path add their recognizers to the **gesture arena** for that pointer. After the down event is dispatched, the arena is closed: no new members.
4. **Resolution**: recognizers watch events and declare victory (`accept`) or defeat (`reject`). One winner gets the gesture; all others are rejected and reset.

### How the arena resolves

- If a member accepts, it wins immediately and all others are rejected.
- If all members but one reject, the last one wins.
- If a member accepts before the arena closes, it is the **eager winner** and wins when the arena closes.
- On pointer up, the arena is **swept**: if still unresolved, the **first member** wins, which is the recognizer added first. Because dispatch goes deepest first, that is usually the innermost detector. This is why a child's `onTap` beats its parent's `onTap`.
- A member can **hold** the arena to prevent sweeping. The double-tap recognizer does this after the first tap, which is why `onTap` on a detector that also has `onDoubleTap` fires only after the double-tap timeout passes.

Typical competitors: a tap recognizer rejects when the pointer moves more than the touch slop; a drag recognizer accepts when movement passes the slop along its axis. A vertical drag in a `ListView` and a horizontal drag in a `PageView` coexist because each only accepts movement on its own axis.

### GestureDetector, InkWell and Listener

| Widget | Level | Arena | Visual feedback | Notes |
| --- | --- | --- | --- | --- |
| `Listener` | Raw pointer events | No | None | Sees every down, move, up, cancel and signal on its hit path, even when another widget wins the gesture |
| `GestureDetector` | Recognized gestures | Yes | None | Creates recognizers only for the callbacks you pass; adds semantics actions for tap, long press and drags, but no focus, hover or keyboard activation |
| `InkWell` / `InkResponse` | Recognized gestures | Yes | Material ink splash and highlight | Needs a `Material` ancestor; adds hover, focus, mouse cursor and semantics handling |
| `RawGestureDetector` | Custom recognizers | Yes | None | Takes a map of recognizer factories; how you plug in custom recognizers |

### HitTestBehavior

`GestureDetector` and `Listener` take a `behavior` that decides how their render object (`RenderPointerListener`) answers hit tests:

| Behavior | Hit when | Effect on targets behind |
| --- | --- | --- |
| `deferToChild` | A child is hit | Behind only if the child area did not block it |
| `opaque` | Anywhere in its bounds | Blocks targets visually behind it, such as lower siblings in a `Stack` |
| `translucent` | Anywhere in its bounds | Also lets targets behind it receive the event |

`GestureDetector` defaults to `deferToChild` when it has a child, which is why padding or transparent areas inside it are not tappable until you set `opaque`.

### AbsorbPointer vs IgnorePointer

| | `AbsorbPointer` | `IgnorePointer` |
| --- | --- | --- |
| Children receive events | No | No |
| The widget itself is a hit target | Yes, it absorbs the hit | No, invisible to hit testing |
| Widgets behind it receive events | No | Yes |
| Typical use | Block interaction with a form while submitting | Let touches pass through a decorative overlay |

### Drag, scale and Dismissible

Pan callbacks (`onPanStart`, `onPanUpdate`, `onPanEnd`) give positions and deltas in both axes. Scale callbacks give `focalPoint`, `scale` and `rotation` for pinch and rotate, and also report single-finger movement, so a detector with both pan and scale asserts: scale is a superset of pan. `InteractiveViewer` implements pan and pinch zoom with boundaries and inertia.

`Dismissible` wraps a list item with a horizontal or vertical drag, animates it out and calls `onDismissed`. `confirmDismiss` returns a `Future<bool?>` to cancel (for an undo prompt or confirmation). It requires a `key`, and you must remove the item from the data in `onDismissed`, or Flutter asserts that a dismissed `Dismissible` is still in the tree.

### Custom gesture recognizers

When built-ins do not fit, subclass a recognizer and register it through `RawGestureDetector` with a `GestureRecognizerFactoryWithHandlers`. You can either change arena behaviour (for example, accept a tap even when a competitor wins) or implement new gestures by extending `OneSequenceGestureRecognizer` and tracking pointer events yourself, calling `resolve(GestureDisposition.accepted)` or `rejected`.

## Code examples

### A sign-up form with validation, focus and autofill

```dart
class SignUpForm extends StatefulWidget {
  const SignUpForm({super.key, required this.onSubmit});

  final Future<void> Function(String email, String phone) onSubmit;

  @override
  State<SignUpForm> createState() => _SignUpFormState();
}

class _SignUpFormState extends State<SignUpForm> {
  final _formKey = GlobalKey<FormState>();
  // Controllers and focus nodes are resources: create once, dispose once.
  late final _email = TextEditingController();
  late final _phone = TextEditingController();
  late final _phoneFocus = FocusNode();

  AutovalidateMode _mode = AutovalidateMode.disabled;
  bool _submitting = false;

  @override
  void dispose() {
    _email.dispose();
    _phone.dispose();
    _phoneFocus.dispose();
    super.dispose();
  }

  Future<void> _submit() async {
    if (_submitting) return; // also covers the keyboard's done action
    if (!_formKey.currentState!.validate()) {
      // After the first failed submit, re-validate as the user types.
      setState(() => _mode = AutovalidateMode.onUserInteraction);
      return;
    }
    FocusManager.instance.primaryFocus?.unfocus(); // close the keyboard
    setState(() => _submitting = true);
    try {
      await widget.onSubmit(_email.text.trim(), _phone.text);
    } on Exception {
      if (!mounted) return;
      ScaffoldMessenger.of(context).showSnackBar(
        const SnackBar(content: Text('Could not create the account')),
      );
    } finally {
      if (mounted) setState(() => _submitting = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    return Form(
      key: _formKey,
      autovalidateMode: _mode,
      // Blocks taps while busy, not keyboard input: _submit has its own guard.
      child: AbsorbPointer(
        absorbing: _submitting,
        child: AutofillGroup(
          child: Column(
            spacing: 16,
            children: [
              TextFormField(
                controller: _email,
                keyboardType: TextInputType.emailAddress,
                textInputAction: TextInputAction.next,
                autofillHints: const [AutofillHints.email],
                decoration: const InputDecoration(labelText: 'Email'),
                validator: (v) {
                  final value = v?.trim() ?? '';
                  if (value.isEmpty) return 'Enter your email';
                  if (!value.contains('@')) return 'Enter a valid email';
                  return null; // valid
                },
                // Names the target; by itself, `next` goes to the following field.
                onFieldSubmitted: (_) => _phoneFocus.requestFocus(),
                onTapOutside: (_) => FocusManager.instance.primaryFocus?.unfocus(),
              ),
              TextFormField(
                controller: _phone,
                focusNode: _phoneFocus,
                keyboardType: TextInputType.phone,
                textInputAction: TextInputAction.done,
                autofillHints: const [AutofillHints.telephoneNumber],
                inputFormatters: [
                  FilteringTextInputFormatter.allow(RegExp(r'[0-9+ ]')),
                  LengthLimitingTextInputFormatter(16),
                ],
                decoration: const InputDecoration(labelText: 'Phone'),
                validator: (v) =>
                    (v == null || v.replaceAll(' ', '').length < 8)
                        ? 'Enter a valid phone number'
                        : null,
                onFieldSubmitted: (_) => _submit(),
              ),
              FilledButton(
                onPressed: _submitting ? null : _submit,
                child: _submitting
                    ? const SizedBox.square(
                        dimension: 20,
                        child: CircularProgressIndicator(strokeWidth: 2),
                      )
                    : const Text('Create account'),
              ),
            ],
          ),
        ),
      ),
    );
  }
}
```

`FilteringTextInputFormatter` and `LengthLimitingTextInputFormatter` come from `package:flutter/services.dart`. In a real app, the validators would come from a shared, unit-tested validation module, and server-side errors would be mapped back onto fields.

### A custom FormField for a non-text value

```dart
class VehicleTypeField extends FormField<VehicleType> {
  VehicleTypeField({
    super.key,
    super.onSaved,
    super.initialValue,
  }) : super(
          validator: (v) => v == null ? 'Choose a vehicle type' : null,
          builder: (field) {
            final colors = Theme.of(field.context).colorScheme;
            return Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                SegmentedButton<VehicleType>(
                  segments: [
                    for (final t in VehicleType.values)
                      ButtonSegment(value: t, label: Text(t.label)),
                  ],
                  selected: {?field.value}, // Dart 3.8 null-aware element
                  emptySelectionAllowed: true,
                  onSelectionChanged: (s) => field.didChange(s.firstOrNull),
                ),
                if (field.hasError)
                  Padding(
                    padding: const EdgeInsets.only(top: 8),
                    child: Text(
                      field.errorText!,
                      style: TextStyle(color: colors.error),
                    ),
                  ),
              ],
            );
          },
        );
}
```

### A custom input formatter that groups digits and keeps the cursor sane

```dart
/// Formats an amount as the user types: 1234567 -> 1 234 567.
class DigitGroupingFormatter extends TextInputFormatter {
  @override
  TextEditingValue formatEditUpdate(
    TextEditingValue oldValue,
    TextEditingValue newValue,
  ) {
    final digits = newValue.text.replaceAll(RegExp(r'\D'), '');
    if (digits.isEmpty) return const TextEditingValue();

    final buffer = StringBuffer();
    for (var i = 0; i < digits.length; i++) {
      final fromEnd = digits.length - i;
      buffer.write(digits[i]);
      if (fromEnd > 1 && fromEnd % 3 == 1) buffer.write(' ');
    }
    final text = buffer.toString();

    // Keep the cursor after the same number of digits as before formatting.
    final digitsBeforeCursor = newValue.text
        .substring(0, newValue.selection.end.clamp(0, newValue.text.length))
        .replaceAll(RegExp(r'\D'), '')
        .length;
    var offset = 0;
    var seen = 0;
    while (offset < text.length && seen < digitsBeforeCursor) {
      if (text[offset] != ' ') seen++;
      offset++;
    }
    return TextEditingValue(
      text: text,
      selection: TextSelection.collapsed(offset: offset),
    );
  }
}
```

### Hit test behaviour in practice

```dart
// Without opaque, only the Icon and Text boxes are tappable,
// not the padding or the empty space between them.
GestureDetector(
  behavior: HitTestBehavior.opaque,
  onTap: onTap,
  child: const Padding(
    padding: EdgeInsets.all(16),
    child: Row(
      children: [Icon(Icons.place), SizedBox(width: 8), Text('Set pickup')],
    ),
  ),
)

// A map overlay that must not block the map below it.
IgnorePointer(
  child: CustomPaint(painter: RouteGlowPainter(route)),
)
```

### Swipe to delete with confirmation and undo

```dart
ListView.builder(
  itemCount: places.length,
  itemBuilder: (context, i) {
    final place = places[i];
    return Dismissible(
      key: ValueKey(place.id), // required and must be stable
      direction: DismissDirection.endToStart,
      background: ColoredBox(
        color: Theme.of(context).colorScheme.errorContainer,
        child: const Align(
          alignment: AlignmentDirectional.centerEnd,
          child: Padding(
            padding: EdgeInsets.symmetric(horizontal: 24),
            child: Icon(Icons.delete_outline),
          ),
        ),
      ),
      confirmDismiss: (_) async => !place.isHome, // home cannot be deleted
      onDismissed: (_) {
        // Must remove from the data source in the same frame.
        controller.remove(place);
        ScaffoldMessenger.of(context).showSnackBar(
          SnackBar(
            content: Text('${place.name} removed'),
            persist: false, // with an action, the default is to stay on screen
            action: SnackBarAction(
              label: 'Undo',
              onPressed: () => controller.insert(i, place),
            ),
          ),
        );
      },
      child: PlaceTile(place: place),
    );
  },
)
```

### A custom recognizer that lets parent and child both get a tap

```dart
/// A tap recognizer that still fires when it loses the arena.
class _AlwaysTapRecognizer extends TapGestureRecognizer {
  @override
  void rejectGesture(int pointer) {
    // Treat a loss as a win, so onTap still fires for analytics.
    acceptGesture(pointer);
  }
}

class TapLogger extends StatelessWidget {
  const TapLogger({super.key, required this.onAnyTap, required this.child});

  final VoidCallback onAnyTap;
  final Widget child;

  @override
  Widget build(BuildContext context) {
    return RawGestureDetector(
      behavior: HitTestBehavior.translucent,
      gestures: {
        _AlwaysTapRecognizer:
            GestureRecognizerFactoryWithHandlers<_AlwaysTapRecognizer>(
          _AlwaysTapRecognizer.new,
          (instance) => instance.onTap = onAnyTap,
        ),
      },
      child: child,
    );
  }
}
```

This is a well-known trick, but it bypasses the arena's contract. For "observe all taps" a `Listener` that watches pointer down and up is usually cleaner, because it never joins the arena.

## Pitfalls and interview traps

> [!TRAP]
> "I create the `TextEditingController` in `build`." Every rebuild creates a new controller, so the text and cursor reset and the old controller leaks. Create it in `initState` or as a `late final` field and dispose it.

> [!TRAP]
> "Why does `onTap` fire late?" Because the same detector also has `onDoubleTap`. The double-tap recognizer holds the arena until the double-tap timeout passes, so the tap can only win afterwards. Remove `onDoubleTap` or accept the delay.

> [!TRAP]
> A `GestureDetector` around a `Row` with padding only reacts on the icon and text. Its default behaviour with a child is `deferToChild`, and padding and empty space hit nothing. Set `behavior: HitTestBehavior.opaque`.

> [!WARNING]
> `InkWell` with no visible ripple: an opaque `Container` with a colour sits between the `Material` and the `InkWell`, or inside the `InkWell`, painting over the ink. (With no `Material` ancestor at all, debug builds throw "No Material widget found".) Put the colour on the `Material` (or `Ink`) and the `InkWell` inside it.

> [!WARNING]
> Setting `controller.text = formatted` inside a listener to reformat input moves the cursor to the end and can loop. Use a `TextInputFormatter`, or set `controller.value` with an explicit selection.

> [!TRAP]
> `IgnorePointer` and `AbsorbPointer` are interchangeable. They are not: `AbsorbPointer` is itself a hit target and blocks everything behind it, while `IgnorePointer` is invisible to hit testing and lets touches reach widgets behind it.

## Interview questions

### Q1. How do Form, FormField and FormState work together?

`FormField`s register with the nearest `Form` when built. `FormState` keeps that set and exposes `validate`, `save` and `reset`, which call the matching method on every registered field. Each field holds its own value and error text in its `FormFieldState`, and rebuilds itself when validated. You access the `FormState` through a `GlobalKey<FormState>` or `Form.of(context)`. Because `FormField` is generic, any input, not only text, can join form validation.

### Q2. What are the AutovalidateMode options and which would you choose?

`disabled` validates only when you call `validate()`; `always` validates on every build, showing errors before the user has typed; `onUserInteraction` validates a field after it changes (set on the `Form`, a change in one field validates all of them); `onUnfocus` validates when focus leaves the field; `onUserInteractionIfError` re-checks on each change only while an error is showing. For most forms I validate on submit first, so users are not shouted at while typing, then switch the form to `onUserInteraction` so errors disappear as they are fixed. For long forms, `onUnfocus` per field gives earlier feedback without being noisy.

### Q3. What is the lifecycle of a TextEditingController and a FocusNode?

Both are long-lived resources with listeners. Create them once per `State` (in `initState` or `late final` fields), pass them to fields, and dispose them in `dispose`. Never create them in `build`. If a widget receives an external controller through its constructor, it should not dispose it, and it must handle the controller being swapped in `didUpdateWidget`. State management libraries and hooks (`useTextEditingController`) can own them, but the lifecycle rule stays the same.

### Q4. How do you manage focus and the keyboard across a multi-field form?

Give fields `textInputAction: next`, and the keyboard button moves the focus to the next field. Use `onFieldSubmitted` only to send it to a specific `FocusNode`; an extra `nextFocus()` there skips a field. Use `FocusTraversalGroup` to control order when layout order is not the logical order. The last field uses `done` and submits. Unfocus on submit and on outside taps with `onTapOutside`. Make sure the focused field and the submit button stay visible above the keyboard: `Scaffold` resizes for `viewInsets` and focused text fields scroll into view inside scroll views. Wrap fields in `AutofillGroup` with `autofillHints` so password managers work.

### Q5. What is a TextInputFormatter and what are its limits?

It intercepts each edit and returns the value to apply, so it can block characters, enforce length, change case or add separators as the user types. Formatters run in sequence. Limits: they must handle selection correctly or the cursor jumps; they operate on every keystroke, including paste and input method composition, so they must be robust; and they cannot explain errors to the user. Use them to shape input and validators to judge it.

### Q6. GestureDetector vs InkWell vs Listener: when do you use each?

`Listener` for raw pointer events without competing in the arena: drawing, analytics, or reacting to a pointer down regardless of who wins. `GestureDetector` for recognized gestures with no visual feedback, such as drags, custom controls and anything not Material-styled. `InkWell` for tappable Material surfaces, because it adds the ripple, hover and focus highlights, mouse cursor and semantics. Underneath, `GestureDetector` and `InkWell` both use recognizers in the arena; `Listener` only receives events from hit testing.

### Q7. Explain the gesture arena.

For each pointer, all recognizers from detectors on the hit test path join an arena. After the down event, the arena closes. Recognizers then accept or reject based on the events they see. The first to accept wins and the others are rejected; if all but one reject, the last wins. If still undecided at pointer up, the arena is swept and the first member wins, which is normally the innermost detector because events are dispatched deepest first. Recognizers can hold the arena to delay the sweep, which the double-tap recognizer does. This is how a tap and a drag on the same widget, or a child and parent detector, are disambiguated without any manual coordination.

### Q8. Why does a child's onTap win over its parent's onTap?

Both join the arena for the pointer, neither accepts eagerly, and when the pointer goes up the arena is swept and the first member wins. Hit test results list the deepest render object first, so the child's recognizer was added first. If you need the parent to react too, use a `Listener` on the parent, or a recognizer that does not compete, rather than nested `onTap`s.

### Q9. What do the HitTestBehavior values mean?

`deferToChild` means the detector is hit only where a child is hit, so transparent gaps are not tappable. `opaque` means the detector is hit anywhere inside its bounds and blocks targets visually behind it, like lower siblings in a `Stack`. `translucent` means it is hit anywhere inside its bounds but still lets targets behind it be hit as well. The default for `GestureDetector` with a child is `deferToChild`, which surprises people when padding does not respond.

### Q10. AbsorbPointer vs IgnorePointer?

Both stop their children from receiving pointer events. `AbsorbPointer` is still a hit target: it consumes the hit, so widgets behind it also receive nothing. `IgnorePointer` removes itself and its children from hit testing entirely, so the pointer continues to whatever is behind. Use `AbsorbPointer` to freeze a form while it submits, and `IgnorePointer` for decorative overlays that must not block the map or list beneath.

### Q11. A horizontal carousel inside a vertical list: why does it sometimes not scroll, and how do you fix conflicts?

The vertical list's drag recognizer and the carousel's horizontal one both join the arena; each accepts only when movement exceeds the slop along its own axis, so a mostly horizontal swipe should go to the carousel. Problems appear when a child uses a pan recognizer (both axes) or a custom recognizer that accepts too early. Pan needs twice the slop (36 logical pixels against 18 on iOS; on Android Flutter takes the system value, usually 16 against 8), so it loses straight drags to a scrollable on that axis but can still take some diagonal ones, which feels random; an eager recognizer steals every drag. Fix by using axis-specific drag callbacks, letting the scrollables handle their own axes, and not wrapping scrollables in pan detectors. For true nested same-axis scrolling, use `NestedScrollView` or coordinate with `ScrollController`s rather than fighting the arena.

### Q12. How does Dismissible work and what are its common mistakes?

It runs a drag recognizer in the configured direction, slides the child with the finger, and when released past the threshold animates it out, then animates the space closed and calls `onDismissed`. `confirmDismiss` can veto. Mistakes: using an index or non-stable key, so the wrong item is dismissed after reordering; not removing the item from the data in `onDismissed`, which triggers an assertion; and placing it inside another horizontal drag (a `PageView`), which competes in the arena.

### Q13. When would you write a custom gesture recognizer?

When a gesture is not expressible with the built-ins: a long press followed by a drag with custom thresholds, a two-finger swipe, or a gesture that must coexist with a scroll in a specific way. You extend `OneSequenceGestureRecognizer` (or `MultiDragGestureRecognizer` for multi-pointer drags), track pointers in `handleEvent`, and call `resolve(accepted)` or `resolve(rejected)` at the right moment, registering it through `RawGestureDetector`. Smaller variations, like still firing after losing the arena, can override `rejectGesture` on an existing recognizer, but they should be used carefully because they break the expectation that one gesture has one owner.

> [!SENIOR]
> In a production app, forms are a product of the architecture, not only of widgets. Validation rules belong in plain, unit-tested Dart shared by UI and domain; server-side errors map back to fields by key; field state lives in a view model so it can outlive the widget and is testable without it; and analytics on form abandonment tells you which field is hurting conversion. For gestures, the senior concern is consistency and accessibility: every custom gesture needs a non-gesture alternative (a button or a semantics action), because screen reader users cannot perform swipes the way sighted users do.

### Q14. A checkout screen sometimes submits twice and users are charged twice. How do you prevent it on the client?

Make submission idempotent and single-flight. Disable the button while a request is in flight (`onPressed: null`), and have the submit method itself return early while one is running. `AbsorbPointer` stops taps, but not the keyboard's done action or a hardware Enter key. Keep the in-flight state in the view model, not only in the button, so any trigger checks it. Generate an idempotency key per checkout attempt, save it before the first send and reuse the same key on every retry, so the backend does not charge twice. After a timeout the outcome is unknown: show "checking your payment" and ask the server for the status, never "failed, try again" with a new key. Show a clear loading state and handle the result once, checking `mounted` before navigating.

## Problem solving

### Problem 1: The tappable card that does not respond

A card is built as `GestureDetector(onTap: open, child: Container(padding: const EdgeInsets.all(16), child: Row(children: [title, const Spacer(), chevron])))`. Taps on the empty space between the title and the chevron do nothing, and a designer also wants a ripple. Explain and fix.

#### Solution

`GestureDetector` with a child uses `HitTestBehavior.deferToChild`. The `Container` without a colour and the `Spacer` paint nothing and have no hit-testable content, so pointers in the gap hit nothing inside the detector. Setting `behavior: HitTestBehavior.opaque` fixes the hit area. Since the designer wants Material feedback, the better fix is `InkWell`, which hit tests its whole bounds and draws the ripple:

```dart
Material(
  color: Theme.of(context).colorScheme.surfaceContainerLow,
  borderRadius: BorderRadius.circular(12),
  clipBehavior: Clip.antiAlias, // clip the ripple to the rounded shape
  child: InkWell(
    onTap: open,
    child: Padding(
      padding: const EdgeInsets.all(16),
      child: Row(children: [title, const Spacer(), const Icon(Icons.chevron_right)]),
    ),
  ),
)
```

The background colour is on the `Material`, not on a child `Container`, so it does not paint over the ink.

## Recap

- `Form` tracks `FormField`s; `validate`, `save`, `reset` fan out to each field; `FormField<T>` works for any value type.
- Validate on submit, then switch to `onUserInteraction`; use `onUnfocus` for long forms.
- Controllers and focus nodes are resources: create once, dispose in `dispose`, never in `build`.
- Set `controller.value` with a selection to keep the cursor; use formatters to shape input, validators to judge it.
- Pointer events: hit test once on down, dispatch to the same path, recognizers compete in the per-pointer arena.
- Arena rules: first accept wins, last standing wins, sweep on up gives it to the first member; double tap holds the arena.
- `deferToChild`, `opaque`, `translucent` decide who is hit; `AbsorbPointer` blocks, `IgnorePointer` passes through.
- `Listener` sees raw events without competing; `InkWell` needs a `Material` ancestor.
- `Dismissible` needs a stable key and must remove the item in `onDismissed`.
- Custom recognizers go through `RawGestureDetector`; always offer a non-gesture alternative for accessibility.
