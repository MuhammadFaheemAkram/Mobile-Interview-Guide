---
title: Events, Hit Testing & the Responder Chain
summary: How a touch travels from the hardware to your view, how hit testing picks the target, how the responder chain routes actions, and how gesture recognizers, controls and menus fit in.
level: advanced
tags: [uikit, events, hit-testing, responder-chain, gestures, uicontrol, menus]
checked: 2026-12-23
---

## Overview

When a user touches the screen, two separate questions get answered:

1. **Which view was touched?** That is **hit testing**, done once when a touch begins, front to back through the view tree.
2. **Who handles this event or action?** That is the **responder chain**, a linked list of `UIResponder`s from the touched view (or the first responder) up to the application.

Gesture recognizers sit beside both: they see touches before views do, and they can cancel a view's touches once they recognise. Controls use target-action, which itself can travel the responder chain.

Interviewers like this topic because it produces concrete puzzles: "the button does not respond", "the tap goes through the overlay", "the swipe on the cell fights with the scroll view", "how do you make a 24 point icon tappable at 44 points". If you can describe the default `hitTest` implementation and the gesture recognizer state machine, you can answer all of them.

## How it works under the hood

### From glass to `UIEvent`

```mermaid
flowchart LR
  A["Touch controller and IOKit: IOHIDEvent"] --> B["backboardd: system event routing"]
  B --> C["Target app via Mach port"]
  C --> D["UIKit receives it off the main thread and signals the main run loop"]
  D --> E["UIKit builds UIEvent and UITouch objects"]
  E --> F["UIApplication.sendEvent"]
  F --> G["UIWindow.sendEvent"]
  G --> H["Gesture recognizers and the hit-test view"]
```

1. The touch hardware produces an `IOHIDEvent` through IOKit.
2. A system process (`backboardd`) receives HID events and decides which app and window context should get them.
3. The event reaches the app's process over a Mach port. A private UIKit event-fetch thread (in iOS 27 a private dispatch queue) receives it and signals a source on the **main run loop**, which wakes the main thread.
4. UIKit wraps the data in `UITouch` objects grouped in a `UIEvent`, then calls `UIApplication.shared.sendEvent(_:)`, which passes it to the right `UIWindow`'s `sendEvent(_:)`.
5. The window delivers each touch to the gesture recognizers attached to the touched view and its ancestors, and to the touched view's `touchesBegan`/`Moved`/`Ended`/`Cancelled`.

Steps 4 and 5 happen on the main thread, which is why a blocked main thread makes the app ignore touches, and why touches are queued and delivered in a burst once it unblocks.

### Hit testing

When a touch begins, the window calls `hitTest(_:with:)` on itself. The default implementation, in pseudo-code:

```swift
// What UIView.hitTest(_:with:) does by default, simplified.
func hitTest(_ point: CGPoint, with event: UIEvent?) -> UIView? {
    guard isUserInteractionEnabled, !isHidden, alpha > 0.01 else { return nil }
    guard self.point(inside: point, with: event) else { return nil }
    for subview in subviews.reversed() { // frontmost first
        let converted = subview.convert(point, from: self)
        if let hit = subview.hitTest(converted, with: event) { return hit }
    }
    return self
}
```

Rules that follow from it:

- A view is skipped, **along with all its subviews**, if `isUserInteractionEnabled == false`, `isHidden == true` or `alpha <= 0.01`. A `UIImageView` and a `UILabel` have interaction disabled by default, so a button added inside an image view never receives touches.
- `point(inside:with:)` defaults to `bounds.contains(point)`. If a subview sticks out of its parent's bounds, touches on the part outside are **rejected at the parent**, even if the subview is visible because `clipsToBounds` is `false`. Clipping is a drawing setting; it has nothing to do with hit testing.
- Subviews are checked frontmost first (`subviews.reversed()`), so the view on top wins.
- The deepest view that contains the point becomes the **hit-test view** and is stored in `touch.view`. That view keeps receiving that touch until it ends, even if the finger moves outside it.

Hit testing is done per touch, once, at the start. It is also how UIKit decides which gesture recognizers are interested: recognizers attached to the hit-test view and to all its ancestors.

### The responder chain

`UIResponder` is the base class of `UIView`, `UIViewController`, `UIWindow`, `UIScene` and `UIApplication`. Each responder has a `next` responder. The chain for a view usually looks like this:

```mermaid
flowchart TD
  A["Hit-test view or first responder"] --> B["superview"]
  B --> C["... up to the controller's root view"]
  C --> D["UIViewController"]
  D --> E["parent controller's view and controller, or the presenting controller"]
  E --> F["UIWindow"]
  F --> G["UIWindowScene"]
  G --> H["UIApplication"]
  H --> I["App delegate, if it is a UIResponder"]
```

| Responder | Its `next` |
|---|---|
| A view | Its controller if it is a controller's root view, otherwise its superview |
| A view controller | Its root view's superview; for a window's root controller, the window; for a presented controller, the presenting controller |
| A window | Its window scene (in scene-based apps), otherwise the application |
| A window scene | The application |
| The application | The app delegate, if it is a `UIResponder` subclass that is not a view, controller or the app itself |

The chain is used for:

- **Unhandled touches**: if a view does not override `touchesBegan` (or calls `super`), the touch goes to `next`.
- **Actions with a `nil` target**: UIKit walks the chain looking for an object that implements the selector.
- **Keyboard and press events**, `UIKeyCommand`s, edit menu actions (`copy(_:)`, `paste(_:)`), motion events and remote control events, starting from the **first responder**.
- **Validation**: `canPerformAction(_:withSender:)` and `validate(_:)` let responders enable or hide menu items and key commands.

### First responder

The first responder is the responder that receives non-touch events first: keyboard input, presses, key commands, edit menu actions, motion. A text field becomes first responder when tapped; you can make any responder first responder with `becomeFirstResponder()` if it returns `true` from `canBecomeFirstResponder` and is in a window. `resignFirstResponder()` gives it up; `view.endEditing(true)` makes any descendant resign, which is the standard "dismiss the keyboard" call. A custom view that wants key commands or a custom input view (`inputView`, `inputAccessoryView`) must become first responder.

### Target-action and `nil` targets

A `UIControl` stores pairs of target, action and control events. When an event fires, the control calls `sendAction(_:to:for:)`, which goes through `UIApplication.sendAction(_:to:from:for:)`.

- With a **non-nil target**, the action goes straight to that object.
- With a **nil target**, UIKit starts at the first responder (or, if there is none, at the sender) and walks the chain until a responder implements the method and agrees through `canPerformAction(_:withSender:)`.

`nil`-targeted actions decouple a button from its handler: a "Play" button deep in a cell can trigger a method on the screen's controller without delegates or closures. The cost is that the routing is implicit and changes if the first responder changes, so most teams use it for system-style actions (copy, paste, menu commands) and use closures (`UIAction`, iOS 14+) or explicit delegates for feature logic.

### Gesture recognizers

Gesture recognizers are attached to views and see touches **before** the hit-test view. The window sends each touch to every recognizer on the hit-test view and its ancestors; at the same time (unless delayed) it sends the touch to the view itself.

There are two kinds, with different state machines:

```mermaid
stateDiagram-v2
  [*] --> Possible
  Possible --> Recognized: discrete, tap or swipe
  Possible --> Failed
  Possible --> Began: continuous, pan, pinch or long press
  Began --> Changed
  Changed --> Changed
  Changed --> Ended
  Changed --> Cancelled
  Began --> Ended
  Began --> Cancelled
  Recognized --> [*]
  Ended --> [*]
  Failed --> [*]
  Cancelled --> [*]
```

- **Discrete** recognizers (tap, swipe) go from `.possible` straight to `.recognized` (same value as `.ended`) or `.failed`, and fire the action once.
- **Continuous** recognizers (pan, pinch, rotation, long press, hover) go `.began`, `.changed` repeatedly, then `.ended` or `.cancelled`, firing the action on each change.

Properties that control interaction with the view:

| Property | Default | Effect |
|---|---|---|
| `cancelsTouchesInView` | `true` | When the recognizer recognises, the view gets `touchesCancelled` for those touches. |
| `delaysTouchesBegan` | `false` | If `true`, the view does not get `touchesBegan` until the recognizer fails. |
| `delaysTouchesEnded` | `true` | The view's `touchesEnded` is held briefly so a recognizer (like a double tap) can still cancel it. |

Coordinating several recognizers:

- **One at a time by default**: once a recognizer recognises, others that would recognise the same touches are prevented.
- **Simultaneous**: return `true` from `gestureRecognizer(_:shouldRecognizeSimultaneouslyWith:)` (pinch and rotate together, a pan inside a scroll view that should also scroll).
- **Dependencies**: `single.require(toFail: double)` makes a single tap wait until the double tap fails. That adds latency to single taps, which is the trade-off. Delegate equivalents are `shouldRequireFailureOf` and `shouldBeRequiredToFailBy`, which work across view hierarchies.
- **Veto**: `gestureRecognizerShouldBegin(_:)` lets a recognizer refuse to start (for example a horizontal pan that only begins when velocity is mostly horizontal); `gestureRecognizer(_:shouldReceive:)` filters touches before the recognizer sees them (for example ignore touches on buttons).

`UIControl` and gesture recognizers: for common cases (a single-finger tap on a `UIButton`, a swipe on a `UISlider` thumb, a tap on a `UISwitch`), the control's default action wins over a gesture recognizer attached to an ancestor, so a tap recognizer on a cell does not swallow its buttons. A recognizer added to the control itself, or a custom control, does not get that protection.

### Touches versus gestures

Overriding `touchesBegan`, `touchesMoved`, `touchesEnded` and `touchesCancelled` gives raw access: every touch, its location, force, type and, for Apple Pencil, `coalescedTouches(for:)` (high-frequency samples between frames) and `predictedTouches(for:)` (estimated next points to hide latency). Use raw touches for drawing canvases and custom controls. Use recognizers for everything that is a gesture, because they handle conflicts, accessibility and cancellation correctly. If you override touch methods, always handle `touchesCancelled` (a recognizer, a system gesture or an incoming call can cancel your touches) and either handle a touch completely or call `super` so it continues up the chain.

### UIControl internals

`UIControl` turns touches into semantic events. It tracks one touch with `beginTracking(_:with:)`, `continueTracking(_:with:)` and `endTracking(_:with:)`, updates `isHighlighted`, and sends events: `.touchDown`, `.touchUpInside` (with a generous area outside the bounds that still counts as inside), `.valueChanged`, `.editingChanged`, and `.primaryActionTriggered`, which is the semantic "main action" event used by buttons and by tvOS and Catalyst. iOS 14 added `UIAction` handlers (`addAction(_:for:)`, or the button initialiser with `primaryAction`), which replace selector-based target-action in modern code. iOS 15 added `UIButton.Configuration` for styling and state-driven updates through `configurationUpdateHandler`.

### Menus in brief

- `UIMenu` (iOS 13+) describes a tree of `UIAction`s and submenus. `UIButton.menu` with `showsMenuAsPrimaryAction = true` (iOS 14+) shows it on tap; otherwise on long press. `UIDeferredMenuElement` loads items lazily.
- **Context menus** use `UIContextMenuInteraction` (iOS 13+): long press shows a preview and a menu. Collection views offer `collectionView(_:contextMenuConfigurationForItemsAt:point:)` (iOS 16+, multi-item).
- **Edit menus** (copy, paste, look up) use `UIEditMenuInteraction` (iOS 16+), which replaced `UIMenuController`. Their standard actions are validated through the responder chain with `canPerformAction(_:withSender:)`.
- App-wide menus and keyboard shortcuts on iPad are built with `UIMenuBuilder` in `buildMenu(with:)`, and their actions are routed through the responder chain to whatever is first responder.

## Code examples

### Expanding a small button's touch area

```swift
import UIKit

final class ExpandedHitButton: UIButton {
    /// Minimum tappable size, per Apple's guidance of 44 by 44 points.
    var minimumHitSize = CGSize(width: 44, height: 44)

    override func point(inside point: CGPoint, with event: UIEvent?) -> Bool {
        let dx = max(0, minimumHitSize.width - bounds.width) / 2
        let dy = max(0, minimumHitSize.height - bounds.height) / 2
        return bounds.insetBy(dx: -dx, dy: -dy).contains(point)
    }
}
```

This works only if the enlarged area is still inside the **superview's** bounds, because the superview's `point(inside:)` rejects the touch first. If the button sits at the edge of a small container, the container needs the override too, or you make the button itself bigger with content insets. Making the button genuinely 44 points with `UIButton.Configuration.contentInsets` is often the cleaner fix.

### A pass-through overlay

```swift
import UIKit

/// An overlay that only catches touches on its subviews (a tooltip, a floating button)
/// and lets everything else reach the views underneath.
final class PassThroughView: UIView {
    override func hitTest(_ point: CGPoint, with event: UIEvent?) -> UIView? {
        let hit = super.hitTest(point, with: event)
        return hit === self ? nil : hit // returning nil makes the window keep searching behind us
    }
}
```

Returning `nil` from an overlay's `hitTest` is what lets the window continue to the sibling views behind it. Setting `isUserInteractionEnabled = false` on the overlay would also pass touches through, but would disable its subviews too.

### A subview that sticks out of its parent

```swift
import UIKit

final class CardWithFloatingBadge: UIView {
    let closeButton = UIButton(type: .close) // positioned half outside the top-right corner

    override func point(inside point: CGPoint, with event: UIEvent?) -> Bool {
        if super.point(inside: point, with: event) { return true }
        // Accept points that fall on the close button even though they are outside our bounds.
        let local = closeButton.convert(point, from: self)
        return !closeButton.isHidden && closeButton.point(inside: local, with: event)
    }
}
```

### Using the responder chain for a nil-targeted action

```swift
import UIKit

@MainActor @objc protocol PlaybackActions {
    func playEpisode(_ sender: Any?)
}

final class EpisodeCell: UICollectionViewCell {
    let playButton = UIButton(configuration: .filled())

    override init(frame: CGRect) {
        super.init(frame: frame)
        // nil target: UIKit searches the responder chain for playEpisode(_:).
        playButton.addTarget(nil, action: #selector(PlaybackActions.playEpisode(_:)), for: .primaryActionTriggered)
        contentView.addSubview(playButton)
    }

    required init?(coder: NSCoder) { fatalError() }
}

final class EpisodesViewController: UICollectionViewController, PlaybackActions {
    @objc func playEpisode(_ sender: Any?) {
        guard let button = sender as? UIView,
              let indexPath = collectionView.indexPathForItem(at: button.convert(button.bounds.center, to: collectionView))
        else { return }
        print("play item at", indexPath)
    }
}

extension CGRect {
    var center: CGPoint { CGPoint(x: midX, y: midY) }
}
```

### Single tap versus double tap, and a pan that only begins vertically

```swift
import UIKit

final class PhotoViewController: UIViewController, UIGestureRecognizerDelegate {
    override func viewDidLoad() {
        super.viewDidLoad()
        let double = UITapGestureRecognizer(target: self, action: #selector(zoom))
        double.numberOfTapsRequired = 2
        let single = UITapGestureRecognizer(target: self, action: #selector(toggleChrome))
        single.require(toFail: double) // single waits until double fails: adds about 0.3 s latency
        let swipeToDismiss = UIPanGestureRecognizer(target: self, action: #selector(pan(_:)))
        swipeToDismiss.delegate = self
        [double, single, swipeToDismiss].forEach(view.addGestureRecognizer)
    }

    func gestureRecognizerShouldBegin(_ recognizer: UIGestureRecognizer) -> Bool {
        guard let pan = recognizer as? UIPanGestureRecognizer else { return true }
        let v = pan.velocity(in: view)
        return abs(v.y) > abs(v.x) // only vertical drags dismiss; horizontal ones are left to the pager
    }

    @objc private func zoom() {}
    @objc private func toggleChrome() {}
    @objc private func pan(_ recognizer: UIPanGestureRecognizer) {
        switch recognizer.state {
        case .began, .changed:
            view.transform = CGAffineTransform(translationX: 0, y: recognizer.translation(in: view).y)
        case .ended, .cancelled, .failed:
            // Snap back. A real screen would dismiss here when the drag is long or fast enough.
            UIView.animate(withDuration: 0.25) { self.view.transform = .identity }
        default: break
        }
    }
}
```

## Pitfalls and interview traps

> [!TRAP]
> "My button inside an image view does not respond." `UIImageView` (and `UILabel`) have `isUserInteractionEnabled = false` by default, and hit testing skips the whole subtree. Enable interaction on the container or move the button out.

> [!TRAP]
> "`clipsToBounds = false` makes the overflowing part tappable." Clipping affects drawing only. The parent's `point(inside:)` still rejects points outside its bounds, so the overflow is visible but dead. Override `point(inside:)` or `hitTest` on the parent.

> [!TRAP]
> "Hidden or transparent views block touches." Views that are hidden or have `alpha <= 0.01` are skipped by hit testing. A view with `alpha = 0.02` is effectively invisible and still catches every touch.

> [!WARNING]
> Overriding `touchesBegan` without overriding `touchesCancelled` leaves custom controls stuck in a highlighted state when a gesture recognizer, a system gesture or an alert cancels the touch.

> [!TRAP]
> "The gesture recognizer's `require(toFail:)` is free." The dependent recognizer waits until the other fails, which for a double tap means the single tap fires roughly 300 ms late. Use it only where the user expects both gestures on the same target.

> [!WARNING]
> A `nil`-targeted action routes from the first responder. If a text field somewhere else is first responder, the action travels that text field's chain and may never reach the controller you expected.

## Interview questions

### Q1. What is the difference between hit testing and the responder chain?

Hit testing answers "which view did this touch land on?". It runs once when a touch begins, from the window down to the deepest view containing the point, checking front to back, and the result becomes `touch.view` for the rest of that touch. The responder chain answers "who handles this event or action?". It is a linked list of responders through `next`, from a starting responder (the hit-test view for touches, the first responder for keyboard, menu and nil-targeted actions) up to the application and app delegate. Hit testing picks the start point; the responder chain is where unhandled events go from there.

### Q2. Describe the default implementation of `hitTest(_:with:)`.

It returns `nil` if the view has user interaction disabled, is hidden, or has alpha at or below 0.01. Then it calls `point(inside:with:)`, which by default checks `bounds.contains(point)`, and returns `nil` if the point is outside. Otherwise it asks its subviews in reverse order (frontmost first), converting the point into each subview's coordinate space, and returns the first non-nil result. If no subview claims the point, it returns itself. That simple recursion explains every common bug: disabled containers, overflowing subviews, and invisible views that still block touches.

### Q3. A button is partly outside its superview. Taps on the outside part do nothing. Why, and how do you fix it?

The superview's `point(inside:)` returns `false` for points outside its bounds, so `hitTest` returns `nil` before it ever asks the button. Turning off `clipsToBounds` only makes it visible. Fixes: override the superview's `point(inside:with:)` (or `hitTest`) to also accept points that convert into the button's bounds; or restructure so the button is a subview of a larger ancestor that contains it fully, which is usually cleaner. Remember the rule applies at every level: every ancestor must accept the point.

### Q4. How do you make a 24 by 24 point icon button tappable over 44 by 44 points?

Options in order of preference: make the button itself 44 by 44 with content insets in its `UIButton.Configuration` and keep the icon at 24, which also fixes accessibility frames and pointer effects; or override `point(inside:with:)` in a button subclass to accept an expanded rectangle around `bounds`. The override only works when the expanded area is inside the superview's bounds, since the parent rejects points outside itself first. Apple's Human Interface Guidelines recommend at least 44 by 44 points for touch targets.

### Q5. Walk through the responder chain from a button in a table view cell to the app delegate.

Button, the cell's `contentView`, the cell, the table view, then up through superviews to the controller's root view, then the view controller, then, if the controller is inside a navigation controller, the navigation controller's view hierarchy and the navigation controller, then the window, the window scene in a scene-based app, `UIApplication`, and finally the app delegate if it subclasses `UIResponder`. A presented controller's next responder is the presenting controller. You can print it with a loop over `next` starting from any responder, which is a good debugging habit.

### Q6. What is the first responder, and how do you dismiss the keyboard?

The first responder is the responder that receives non-touch events first: keyboard input, presses, key commands, edit menu actions, motion and remote control events. A text field becomes first responder when it starts editing, which shows the keyboard. To dismiss it, call `resignFirstResponder()` on the field, or `view.endEditing(true)` to make any descendant resign. Scroll views can dismiss on drag with `keyboardDismissMode = .onDrag` or `.interactive`. Text inputs already allow it; a custom view can only become first responder if it overrides `canBecomeFirstResponder` to return `true` and is in a window.

### Q7. How does a nil-targeted action find its handler, and when would you use it?

`UIApplication.sendAction(_:to:from:for:)` with a `nil` target starts at the first responder (or the sender if there is no first responder) and walks `next` until it finds a responder that implements the selector and returns `true` from `canPerformAction(_:withSender:)`. You can ask in advance with `target(forAction:withSender:)`. It is ideal for actions whose handler depends on context: standard edit actions, menu bar commands on iPad and Mac Catalyst, or a deep button that should reach whatever screen contains it. The downside is implicit routing that changes with the first responder and is invisible in code review, so for feature logic prefer closures or explicit delegates.

### Q8. Explain the gesture recognizer state machine.

All recognizers start in `.possible`. Discrete recognizers like tap and swipe move once to `.recognized` (which equals `.ended`) and fire the action, or to `.failed`. Continuous recognizers like pan, pinch, rotation and long press go to `.began`, then `.changed` repeatedly while the gesture continues, then `.ended`, or `.cancelled` if the system or another recognizer interrupts. Your action method switches on `state`. After `.ended`, `.cancelled` or `.failed`, the recognizer resets to `.possible` for the next gesture. Writing a custom recognizer means subclassing `UIGestureRecognizer`, overriding the touch methods and setting `state` yourself.

### Q9. What do `cancelsTouchesInView`, `delaysTouchesBegan` and `delaysTouchesEnded` do?

They control how a recognizer interacts with the hit-test view's own touch handling. `cancelsTouchesInView` (default `true`) sends `touchesCancelled` to the view when the recognizer recognises, so a custom control does not also act on the gesture. `delaysTouchesBegan` (default `false`) holds back `touchesBegan` from the view until the recognizer fails, useful when the view must never see touches that belong to the gesture, at the cost of latency. `delaysTouchesEnded` (default `true`) holds `touchesEnded` briefly so a recognizer that needs more time, such as a double tap, can still cancel. Setting `cancelsTouchesInView = false` on a tap recognizer is the usual fix when a background tap recognizer stops table view selection.

### Q10. How do you make two gesture recognizers work together, or make one wait for the other?

By default only one recognizer can recognise a given set of touches. To let two run together (pinch and rotate on a photo, a custom pan inside a scroll view), implement the delegate's `gestureRecognizer(_:shouldRecognizeSimultaneouslyWith:)` and return `true` for that pair. To make one wait, call `single.require(toFail: double)` or implement `shouldRequireFailureOf` / `shouldBeRequiredToFailBy`, which also work across views you do not own, such as a scroll view's built-in `panGestureRecognizer`. To stop one from starting based on direction or position, use `gestureRecognizerShouldBegin(_:)`; to filter touches, use `gestureRecognizer(_:shouldReceive:)`.

### Q11. A tap gesture on a table view's background breaks cell selection. Why and how do you fix it?

The tap recognizer is attached to an ancestor of the cells, so it sees every touch. When it recognises, `cancelsTouchesInView = true` cancels the touches the table uses for selection, so `didSelectRowAt` never fires. Fix by setting `cancelsTouchesInView = false` so both the tap and the selection happen, or by implementing `gestureRecognizer(_:shouldReceive:)` to ignore touches whose view is inside a cell. If the tap is only for dismissing the keyboard, prefer `tableView.keyboardDismissMode = .onDrag` and avoid the recognizer altogether.

### Q12. When would you override the touch methods instead of using a gesture recognizer?

When you need raw, continuous touch data that does not fit a gesture: a drawing canvas, a signature pad, a custom multi-touch control, or Apple Pencil input that needs `coalescedTouches(for:)` for every sample and `predictedTouches(for:)` to hide latency. Everything else is better as a recognizer, because recognizers handle conflicts with scroll views and system gestures, can be coordinated, and integrate with accessibility. If you override, handle all four methods including `touchesCancelled`, set `isMultipleTouchEnabled` if you need several fingers, and avoid calling `super` for touches you fully handle so they do not also travel up the responder chain.

### Q13. How do `UIMenu`, context menus and edit menus relate?

`UIMenu` is the model: a tree of `UIAction`s, submenus and deferred elements. It is presented in several ways: on a `UIButton` or bar button item (`menu`, optionally `showsMenuAsPrimaryAction`), through a `UIContextMenuInteraction` for long-press previews (with collection view delegate methods for items), through `UIEditMenuInteraction` (iOS 16+) for copy, paste and selection menus, which replaced `UIMenuController`, and in the iPad and Mac main menu built with `UIMenuBuilder`. Standard and main-menu actions are routed and validated through the responder chain, which is why a screen can add or disable menu items simply by implementing the action and `canPerformAction(_:withSender:)`.

### Q14. Users report that taps sometimes do nothing for a second, then several actions fire at once. What is happening?

The main thread is blocked. Touch events are delivered by the main run loop; while the main thread is busy (synchronous network or disk work, a large JSON decode, a heavy layout pass, a lock wait), events queue up, and when the thread frees, UIKit delivers them in a burst, so several taps register together. Confirm with the Hangs instrument or MetricKit hang diagnostics (`MXHangDiagnostic`), and Xcode's hang reporting in the Organizer. Fix by moving the work off the main actor, and guard important buttons against double execution (disable while a request runs, or make the action idempotent).

### Q15. You are designing a map screen with a draggable bottom sheet, a map underneath that must stay interactive, and a scrollable list inside the sheet. How do you handle the touch routing?

Hit testing first: the sheet's container is an overlay above the map, so its `hitTest` must return `nil` outside the sheet's visible frame (the pass-through pattern), otherwise the map is dead. Inside the sheet, a pan recognizer moves the sheet between detents and the list's scroll view also wants vertical pans. Coordinate them: allow simultaneous recognition between the sheet pan and the scroll view's `panGestureRecognizer`, and in the handler decide who moves. When the sheet is not fully expanded, the sheet moves and the scroll view's offset is pinned at the top; when it is expanded and the list is not at the top, the list scrolls; when the list is at the top and the user drags down, hand over to the sheet. Also make the grabber an accessibility element with adjustable actions so VoiceOver users can change the detent. If system sheets with custom detents cover the need, prefer them, because they implement exactly this hand-over already.

## Problem solving

### Problem 1: Print the responder chain

Write a debugging helper that prints the responder chain from any responder, and a second helper that finds the nearest view controller for a view.

#### Solution

```swift
import UIKit

extension UIResponder {
    func responderChainDescription() -> String {
        sequence(first: self, next: { $0.next })
            .map { String(describing: type(of: $0)) }
            .joined(separator: " -> ")
    }

    func nearest<T>(_ type: T.Type) -> T? {
        sequence(first: self, next: { $0.next }).lazy.compactMap { $0 as? T }.first
    }
}

// Usage inside a cell:
// print(playButton.responderChainDescription())
// Roughly this (UIKit inserts some private container classes):
// UIButton -> UIView -> EpisodeCell -> UICollectionView -> UIView -> EpisodesViewController
//   -> UINavigationController's view chain ... -> UIWindow -> UIWindowScene -> UIApplication -> AppDelegate
// let controller = playButton.nearest(UIViewController.self)
```

`sequence(first:next:)` walks `next` lazily until it returns `nil`. Finding the controller this way is fine for debugging and analytics, but in production code passing an explicit delegate or closure is easier to test.

### Problem 2: A tooltip overlay that does not block the screen

Show a tooltip bubble pointing at a toolbar button. The tooltip should dismiss when tapped, while every touch outside the bubble reaches the views underneath normally (and also dismisses the tooltip).

#### Solution

```swift
import UIKit

final class TooltipOverlay: UIView {
    let bubble = UILabel()
    var onDismiss: (() -> Void)?

    override init(frame: CGRect) {
        super.init(frame: frame)
        bubble.isUserInteractionEnabled = true // labels ignore touches by default
        bubble.addGestureRecognizer(UITapGestureRecognizer(target: self, action: #selector(dismiss)))
        addSubview(bubble)
    }

    required init?(coder: NSCoder) { fatalError() }

    override func hitTest(_ point: CGPoint, with event: UIEvent?) -> UIView? {
        let hit = super.hitTest(point, with: event)
        if hit === self {
            // Touch outside the bubble: let it through, but dismiss after this run loop turn.
            if event?.type == .touches { DispatchQueue.main.async { [weak self] in self?.dismiss() } }
            return nil
        }
        return hit
    }

    @objc private func dismiss() {
        guard superview != nil else { return } // hitTest can run twice for one touch
        onDismiss?()
        removeFromSuperview()
    }
}
```

Returning `nil` lets the window keep searching for the real target behind the overlay, so the underlying button still gets its tap. `hitTest` can be called more than once for one touch and for non-touch reasons, so the dismissal is deferred, guarded by the event type and safe to run twice; removing views synchronously from inside `hitTest` is fragile.

### Problem 3: Swipe-to-reveal inside a horizontally scrolling carousel

A carousel scrolls horizontally. Each card has a vertical swipe-up action. Make the card's swipe work without breaking horizontal scrolling, and keep the card's buttons tappable.

#### Solution

```swift
import UIKit

final class CardCell: UICollectionViewCell, UIGestureRecognizerDelegate {
    private lazy var swipeUp: UIPanGestureRecognizer = {
        let pan = UIPanGestureRecognizer(target: self, action: #selector(handlePan(_:)))
        pan.delegate = self
        return pan
    }()
    var onSwipeUp: (() -> Void)?

    override init(frame: CGRect) {
        super.init(frame: frame)
        contentView.addGestureRecognizer(swipeUp)
    }

    required init?(coder: NSCoder) { fatalError() }

    // Begin only for mostly-vertical, upward drags; horizontal drags fail fast and the scroll view takes them.
    override func gestureRecognizerShouldBegin(_ recognizer: UIGestureRecognizer) -> Bool {
        guard recognizer === swipeUp else { return super.gestureRecognizerShouldBegin(recognizer) }
        let velocity = swipeUp.velocity(in: contentView)
        return velocity.y < 0 && abs(velocity.y) > abs(velocity.x) * 1.5
    }

    // Do not start on buttons, so their taps and highlights behave normally.
    func gestureRecognizer(_ recognizer: UIGestureRecognizer, shouldReceive touch: UITouch) -> Bool {
        !(touch.view is UIControl)
    }

    @objc private func handlePan(_ pan: UIPanGestureRecognizer) {
        let dy = min(0, pan.translation(in: contentView).y)
        switch pan.state {
        case .changed:
            contentView.transform = CGAffineTransform(translationX: 0, y: dy)
        case .ended:
            let commit = dy < -80 || pan.velocity(in: contentView).y < -800
            UIView.animate(withDuration: 0.25) { self.contentView.transform = .identity }
            if commit { onSwipeUp?() }
        case .cancelled, .failed:
            UIView.animate(withDuration: 0.25) { self.contentView.transform = .identity }
        default:
            break
        }
    }
}
```

`gestureRecognizerShouldBegin` decides early from velocity, so horizontal drags make the card's recognizer fail immediately and the scroll view's pan wins. `UIView` already declares `gestureRecognizerShouldBegin(_:)` with the same selector as the delegate method, so a view subclass acting as the delegate implements it with `override`; it runs here because the cell is the recognizer's delegate. Filtering touches on controls keeps buttons working, and the `.cancelled` branch resets the card if the system interrupts the gesture.

## Recap

- Touches travel IOKit, `backboardd`, Mach port, main run loop, `UIApplication.sendEvent`, `UIWindow.sendEvent`, then recognizers and views.
- Hit testing skips views that are disabled, hidden or at alpha 0.01 or below, checks `point(inside:)`, then subviews front to back.
- Overflowing subviews are not hittable unless an ancestor's `point(inside:)` or `hitTest` allows it; clipping is irrelevant.
- The hit-test view owns a touch until it ends.
- Responder chain: view, superviews, controller, containers or presenting controller, window, scene, application, app delegate.
- The first responder gets keyboard, press, menu and nil-targeted actions first.
- Recognizers see touches first; discrete ones go possible to recognized, continuous ones go began, changed, ended or cancelled.
- `cancelsTouchesInView`, `require(toFail:)`, simultaneous recognition and `gestureRecognizerShouldBegin` solve most conflicts.
- Use `UIAction` and `UIButton.Configuration` for controls; `UIMenu`, context menus and `UIEditMenuInteraction` for menus.
