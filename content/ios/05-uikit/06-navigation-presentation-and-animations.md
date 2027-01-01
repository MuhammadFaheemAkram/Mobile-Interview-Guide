---
title: Navigation, Presentation & Animations
summary: Navigation stacks, modal styles and sheets with detents, custom and interactive transitions, presentation controllers, iOS 18 zoom transitions, UIView and property animators, Core Animation basics, keyboard-synced motion, and programmatic UI versus storyboards.
level: advanced
tags: [uikit, navigation, presentation, transitions, animations, uiviewpropertyanimator, core-animation]
checked: 2026-12-23
---

## Overview

Navigation and animation are where an app's quality is most visible. Interviewers ask about them to see whether you know the system pieces well enough to avoid rebuilding them, and whether you can build the custom piece correctly when the design asks for it.

The areas that come up most:

- How `UINavigationController` manages its stack and bars, and what breaks the swipe-back gesture.
- Modal presentation styles, why the default changed in iOS 13, and sheets with detents.
- The custom transition API: transitioning delegates, animators, context objects, interactive transitions, presentation controllers.
- iOS 18 zoom transitions, which replace a lot of hand-written hero animations.
- `UIView.animate`, springs, and `UIViewPropertyAnimator` for interruptible, scrubbable animations.
- Core Animation for what UIView animations cannot express.
- How teams choose between programmatic UI, storyboards and SwiftUI.

## How it works under the hood

### The navigation stack

`UINavigationController` is a container that owns an array of child controllers, `viewControllers`, and shows the last one. `pushViewController(_:animated:)` appends, `popViewController(animated:)` removes the top, `popToRootViewController` and `popToViewController` remove several, and `setViewControllers(_:animated:)` replaces the whole stack in one transition, which is how you implement deep links ("open order 42 with the orders list underneath").

Each child controller describes its own bar through `navigationItem` (title, `largeTitleDisplayMode`, bar button items, search controller, back button title and menu). The navigation controller reads the top controller's item during transitions and animates the bar between the two items. Bar styling uses `UINavigationBarAppearance` (iOS 13+) with separate `standardAppearance`, `compactAppearance` and `scrollEdgeAppearance`, and per-controller overrides on `navigationItem`.

```mermaid
flowchart LR
  N["UINavigationController"] --> S["viewControllers: root, list, detail"]
  N --> B["UINavigationBar reads topViewController.navigationItem"]
  N --> G["interactivePopGestureRecognizer: edge swipe to pop"]
  N --> D["delegate: custom animator and interaction controller"]
```

The swipe-back gesture from the screen edge is `interactivePopGestureRecognizer`; iOS 26 added `interactiveContentPopGestureRecognizer`, which pops from a swipe anywhere in the content. Swipe-back is commonly broken by hiding the navigation bar or replacing the back button with a custom `leftBarButtonItem`; the fix is to keep the system back button and customise it (`backButtonTitle`, `backButtonDisplayMode`, `backAction` on iOS 16+) rather than replacing it, or to restore the gesture's delegate carefully. Pushing while a push is still animating used to be another source of corrupted stacks. On iOS 26 and 27 both screens arrive, so a double tap shows the same screen twice: guard against double taps.

### Modal presentation

`present(_:animated:completion:)` creates a presentation relationship: `presentedViewController` and `presentingViewController`. A controller can present only one controller at a time ("Attempt to present X on Y which is already presenting" means it is already presenting). `dismiss(animated:)` called on the presenter dismisses what it presented; called on the presented controller, UIKit forwards it to the presenter.

| Style | Look | Presenter view removed | Notes |
|---|---|---|---|
| `.automatic` (default since iOS 13) | Usually page sheet | No | System chooses; some controllers resolve differently |
| `.pageSheet` | Card over a dimmed, scaled-down presenter | No | Swipe down to dismiss; supports detents |
| `.formSheet` | Centred card on regular width, sheet on compact | No | Supports detents |
| `.fullScreen` | Covers everything | Yes | No swipe dismissal; presenter gets disappear callbacks |
| `.overFullScreen` | Covers everything, presenter stays visible behind | No | For transparent overlays |
| `.currentContext`, `.overCurrentContext` | Covers the nearest ancestor with `definesPresentationContext = true` | Depends | For presenting inside a tab or a split view column |
| `.popover` | Popover on regular width | No | Adapts to a sheet on compact width |
| `.custom` | Defined by your `UIPresentationController` | If `shouldRemovePresentersView` | Full control |

`isModalInPresentation = true` stops swipe dismissal (for unsaved changes) and makes the presentation controller's delegate receive `presentationControllerDidAttemptToDismiss`, where you show "Discard changes?".

### Sheets with detents

Since iOS 15, page and form sheets are managed by `UISheetPresentationController`, available as `sheetPresentationController` on the presented controller.

| Property | Effect |
|---|---|
| `detents` | Heights the sheet can rest at: `.medium()`, `.large()`, and from iOS 16 `.custom(identifier:resolver:)` |
| `selectedDetentIdentifier` | Current detent; change inside `animateChanges { }` to animate |
| `largestUndimmedDetentIdentifier` | Up to this detent the content behind stays undimmed and interactive (maps under a half sheet) |
| `prefersGrabberVisible` | Shows the grabber handle |
| `prefersScrollingExpandsWhenScrolledToEdge` | Whether scrolling inside expands the sheet before scrolling content |
| `prefersEdgeAttachedInCompactHeight` | Sheet attaches to the bottom edge in landscape |
| `preferredCornerRadius` | Corner radius of the sheet |

A custom detent's resolver gets a context with `maximumDetentValue`, so `.custom { $0.maximumDetentValue * 0.3 }` is 30 percent of the available height. The delegate's `sheetPresentationControllerDidChangeSelectedDetentIdentifier` reports user-driven changes. A popover can specify how it adapts to a sheet on iPhone through `popoverPresentationController?.adaptiveSheetPresentationController`.

### Custom transitions

UIKit's custom transition API is a set of small protocols. The same animator works for pushes, pops, presents and dismisses.

```mermaid
sequenceDiagram
  participant App as Your code
  participant UIKit as UIKit
  participant TD as Transitioning or navigation delegate
  participant A as Animator
  participant C as Transition context
  App->>UIKit: present or push
  UIKit->>TD: ask for an animator and an interaction controller
  TD-->>UIKit: animator, optional interaction controller
  UIKit->>A: animateTransition with context
  A->>C: containerView, views, final frames
  A->>A: add the incoming view and animate
  A->>C: completeTransition with not cancelled
  C-->>UIKit: update hierarchy and fire lifecycle callbacks
```

- **Who provides the animator**: for presentations, the presented controller's `transitioningDelegate` (`UIViewControllerTransitioningDelegate`) returns it from `animationController(forPresented:presenting:source:)` and `animationController(forDismissed:)`. For navigation, the navigation controller's `delegate` returns it from `navigationController(_:animationControllerFor:from:to:)`.
- **The animator** (`UIViewControllerAnimatedTransitioning`) implements `transitionDuration(using:)` and `animateTransition(using:)`, and optionally `interruptibleAnimator(using:)` and `animationEnded(_:)`.
- **The context** (`UIViewControllerContextTransitioning`) gives you the `containerView`, the from and to controllers and views (`view(forKey: .to)`), their `initialFrame` and `finalFrame`, and `transitionWasCancelled`. You must add the incoming view to the container, and you **must** call `completeTransition(!transitionContext.transitionWasCancelled)` exactly once at the end, otherwise UIKit stays in "transitioning" and the app stops responding to touches.
- **Interactive transitions** add an interaction controller (`UIViewControllerInteractiveTransitioning`), usually `UIPercentDrivenInteractiveTransition`. A gesture calls `update(_:)` with a percentage, then `finish()` or `cancel()`. Since iOS 10, returning a `UIViewPropertyAnimator` from `interruptibleAnimator(using:)` lets the system drive and interrupt the animation, and lets the user grab a transition mid-flight.
- **Presentation controllers** (`UIPresentationController`, used with `.custom` style) own the *chrome* and *final layout* of a presentation, independent of the animation: dimming views, `frameOfPresentedViewInContainerView`, adapting to size class changes in `containerViewWillLayoutSubviews`, and whether the presenter's view is removed (`shouldRemovePresentersView`). Separate them: the presentation controller decides where the presented view lives; the animator decides how it gets there.

### Zoom transitions (iOS 18)

iOS 18 added a system zoom transition for both pushes and presentations. You set it on the destination controller:

```swift
detail.preferredTransition = .zoom { context in
    // Return the view to zoom from. Called on present and again on dismiss.
    self.cell(for: itemID)?.thumbnailView
}
```

The system animates from the source view into the destination, supports interactive dismissal by dragging or pinching, is interruptible, and handles the hierarchy correctly. Two details matter in interviews. First, the source view provider is called again when dismissing, and the list may have scrolled or the detail may now show a different item (paging), so the provider must look up the *current* item's cell instead of capturing a view. Second, `UIViewController.Transition.ZoomOptions` lets you refine it, for example `interactiveDismissShouldBegin` to block the dismiss gesture while the user is zoomed into a photo.

### UIView animations

`UIView.animate(withDuration:delay:options:animations:completion:)` captures changes to animatable view properties (`frame`, `bounds`, `center`, `transform`, `alpha`, `backgroundColor`, and since iOS 11 the layer's `cornerRadius`) and creates Core Animation animations for them. Important behaviour:

- Model values change immediately; the render server animates. Completion runs on the main thread when the animation ends or is interrupted (`finished` is `false` if interrupted).
- Since iOS 8 animations are **additive**: starting a new animation on a property that is already animating blends from the current visual state instead of jumping, so `.beginFromCurrentState` is rarely needed.
- `.allowUserInteraction` keeps the animating view tappable; by default interaction is disabled during animation.
- `UIView.animateKeyframes` sequences several steps with relative start times and durations.
- `UIView.transition(with:duration:options:animations:)` animates content changes inside a view (cross-dissolve a label's text, flip a card).
- **Springs**: the older `usingSpringWithDamping:initialSpringVelocity:` API, and since iOS 17 `UIView.animate(springDuration:bounce:initialSpringVelocity:delay:options:animations:completion:)`, which uses the same duration and bounce model as SwiftUI springs. Springs feel natural for gesture-driven motion because they can start with the gesture's velocity.

### UIViewPropertyAnimator

`UIViewPropertyAnimator` (iOS 10+) is an animation object you keep, instead of a fire-and-forget call. Its state machine:

```mermaid
stateDiagram-v2
  [*] --> Inactive
  Inactive --> Active: startAnimation or pauseAnimation or set fractionComplete
  Active --> Inactive: animation finishes
  Active --> Stopped: stopAnimation false
  Active --> Inactive: stopAnimation true
  Stopped --> Inactive: finishAnimation at end, start or current
```

What it adds:

- **Pause and scrub**: `pauseAnimation()` then set `fractionComplete` from a gesture. `scrubsLinearly` controls whether scrubbing ignores the timing curve.
- **Reverse**: `isReversed = true` runs the animation back to the start from where it is.
- **Continue with new timing**: `continueAnimation(withTimingParameters:durationFactor:)`, typically a `UISpringTimingParameters` with the gesture's release velocity.
- **Add animations and completions later**: `addAnimations(_:delayFactor:)`, `addCompletion { position in }`, where `position` is `.end`, `.start` or `.current`.
- **Stop at any point**: `stopAnimation(false)` freezes it in the stopped state, then `finishAnimation(at:)` decides the final state.
- `pausesOnCompletion = true` keeps it alive at the end so you can reverse it later without recreating it.

This is the tool for interactive and interruptible UI: drawers, cards that expand and collapse when tapped repeatedly, and interactive transitions. `UISpringTimingParameters(dampingRatio:initialVelocity:)` takes the initial velocity as a vector **relative to the remaining distance**, so you divide the gesture velocity by the distance left.

### Core Animation basics

When UIView animations cannot express something (stroke drawing, a path, shape morphing, gradient changes, 3D transforms, precise timing), use Core Animation directly:

| Class | Use |
|---|---|
| `CABasicAnimation` | One property from a value to a value (`strokeEnd`, `path`, `colors`) |
| `CAKeyframeAnimation` | Several values with `keyTimes`, or movement along a `path` |
| `CASpringAnimation` | Physically based spring on a layer property |
| `CAAnimationGroup` | Run several animations with shared timing |
| `CATransition` | Push, fade or reveal transitions of a layer's content |

Rules: set the **model value** to the final value and add the animation with an explicit `fromValue`, instead of the `fillMode = .forwards` plus `isRemovedOnCompletion = false` hack, which leaves the model and presentation layers disagreeing. Use `CACurrentMediaTime()` for `beginTime`. Pause a layer by setting `speed = 0` and `timeOffset` to the current local time. Core Animation removes animations when the app goes to the background, so long-running visual state must be restorable from the model.

### Moving with the keyboard

The keyboard posts `keyboardWillShowNotification`, `keyboardWillHideNotification` and `keyboardWillChangeFrameNotification` with the end frame, the duration and the animation curve. The curve value (often 7) is not a public `UIView.AnimationCurve` case, so you convert it with `UIView.AnimationOptions(rawValue: UInt(curve) << 16)` to match the keyboard's motion exactly. Since iOS 15 `keyboardLayoutGuide` does all of this for constraint-based layouts, including undocked and floating keyboards on iPad if you set `followsUndockedKeyboard`, so prefer it and keep notifications for non-constraint work, such as adjusting a scroll view's insets or moving a layer.

### Programmatic UI versus storyboards

| | Programmatic UIKit | Storyboards and nibs | SwiftUI |
|---|---|---|---|
| Merge conflicts | Normal code diffs | XML diffs, frequent conflicts in shared storyboards | Normal code diffs |
| Review | Easy | Hard to review visually in a pull request | Easy |
| Compile-time safety | Full | Segue identifiers and outlets fail at runtime | Full |
| Dependency injection | Initialiser injection | `instantiateViewController(identifier:creator:)` (iOS 13+) or property injection | Initialiser injection |
| Previews | `#Preview` supports UIKit views and controllers (Xcode 15+) | Interface Builder canvas | `#Preview` |
| Reuse and theming | Functions, subclasses, factories | Limited | Modifiers and styles |
| Onboarding juniors | More code to learn | Visual and approachable | Approachable |

Most large teams use programmatic UIKit (often with one small storyboard only for the launch screen, or an Info.plist launch screen) plus SwiftUI for new screens, because conflicts and runtime crashes from storyboards cost more at scale than the visual editor saves. Teams that keep nibs often limit them to one per view, never one storyboard per flow.

> [!SENIOR]
> Navigation in large apps should not be owned by view controllers pushing each other. A coordinator or router layer that owns the `UINavigationController` and maps typed routes (including deep links and push notifications) to controllers keeps features decoupled and makes flows testable. That is the same idea as SwiftUI's `NavigationStack` with a path of typed values, and it makes a gradual migration between the two much easier.

## Code examples

### Sheet with medium, large and a custom detent

```swift
import UIKit

extension UISheetPresentationController.Detent.Identifier {
    static let peek = UISheetPresentationController.Detent.Identifier("peek")
}

final class MapViewController: UIViewController, UISheetPresentationControllerDelegate {
    func showPlaceSheet() {
        let place = PlaceViewController()
        place.isModalInPresentation = true // the sheet stays; the user cannot swipe it away
        if let sheet = place.sheetPresentationController {
            sheet.detents = [
                .custom(identifier: .peek) { context in context.maximumDetentValue * 0.2 },
                .medium(),
                .large(),
            ]
            sheet.selectedDetentIdentifier = .peek
            sheet.largestUndimmedDetentIdentifier = .medium // the map stays interactive up to medium
            sheet.prefersGrabberVisible = true
            sheet.prefersScrollingExpandsWhenScrolledToEdge = false
            sheet.delegate = self
        }
        present(place, animated: true)
    }

    func expandSheet(_ sheet: UISheetPresentationController) {
        sheet.animateChanges { sheet.selectedDetentIdentifier = .large }
    }

    func sheetPresentationControllerDidChangeSelectedDetentIdentifier(_ sheet: UISheetPresentationController) {
        print("detent is now", sheet.selectedDetentIdentifier?.rawValue ?? "none")
    }
}

final class PlaceViewController: UIViewController {}
```

### A custom presentation: presentation controller plus animator

```swift
import UIKit

final class CardPresentationController: UIPresentationController {
    private let dimming = UIView()

    override var frameOfPresentedViewInContainerView: CGRect {
        guard let container = containerView else { return .zero }
        let width = min(container.bounds.width - 32, 420)
        let height: CGFloat = 320
        return CGRect(x: (container.bounds.width - width) / 2,
                      y: (container.bounds.height - height) / 2,
                      width: width, height: height)
    }

    override func presentationTransitionWillBegin() {
        guard let container = containerView else { return }
        dimming.backgroundColor = UIColor.black.withAlphaComponent(0.4)
        dimming.alpha = 0
        dimming.frame = container.bounds
        dimming.autoresizingMask = [.flexibleWidth, .flexibleHeight]
        dimming.addGestureRecognizer(UITapGestureRecognizer(target: self, action: #selector(dimmingTapped)))
        container.insertSubview(dimming, at: 0)
        presentedViewController.transitionCoordinator?.animate(alongsideTransition: { _ in self.dimming.alpha = 1 })
    }

    override func dismissalTransitionWillBegin() {
        presentedViewController.transitionCoordinator?.animate(alongsideTransition: { _ in self.dimming.alpha = 0 })
    }

    override func containerViewWillLayoutSubviews() {
        super.containerViewWillLayoutSubviews()
        presentedView?.frame = frameOfPresentedViewInContainerView // rotation and size changes
        presentedView?.layer.cornerRadius = 20
        presentedView?.clipsToBounds = true
    }

    @objc private func dimmingTapped() { presentedViewController.dismiss(animated: true) }
}

final class CardAnimator: NSObject, UIViewControllerAnimatedTransitioning {
    let isPresenting: Bool
    private var animator: UIViewPropertyAnimator?
    init(isPresenting: Bool) { self.isPresenting = isPresenting }

    func transitionDuration(using context: UIViewControllerContextTransitioning?) -> TimeInterval { 0.35 }

    func animateTransition(using context: UIViewControllerContextTransitioning) {
        interruptibleAnimator(using: context).startAnimation()
    }

    // Lets an interaction controller scrub, finish or reverse the animation. UIKit can ask
    // more than once, so return the same object for the whole transition.
    func interruptibleAnimator(using context: UIViewControllerContextTransitioning) -> UIViewImplicitlyAnimating {
        if let animator { return animator }
        let isPresenting = isPresenting
        let view = context.view(forKey: isPresenting ? .to : .from)
        if isPresenting, let view, let presented = context.viewController(forKey: .to) {
            context.containerView.addSubview(view)
            view.frame = context.finalFrame(for: presented)
            view.transform = CGAffineTransform(scaleX: 0.9, y: 0.9)
            view.alpha = 0
        }
        let animator = UIViewPropertyAnimator(duration: transitionDuration(using: context), dampingRatio: 0.85) {
            view?.transform = isPresenting ? .identity : CGAffineTransform(scaleX: 0.9, y: 0.9)
            view?.alpha = isPresenting ? 1 : 0
        }
        animator.addCompletion { _ in
            context.completeTransition(!context.transitionWasCancelled) // always, exactly once
        }
        self.animator = animator
        return animator
    }

    func animationEnded(_ transitionCompleted: Bool) { animator = nil }
}

final class CardTransitioningDelegate: NSObject, UIViewControllerTransitioningDelegate {
    func presentationController(forPresented presented: UIViewController, presenting: UIViewController?,
                                source: UIViewController) -> UIPresentationController? {
        CardPresentationController(presentedViewController: presented, presenting: presenting)
    }
    func animationController(forPresented presented: UIViewController, presenting: UIViewController,
                             source: UIViewController) -> UIViewControllerAnimatedTransitioning? {
        CardAnimator(isPresenting: true)
    }
    func animationController(forDismissed dismissed: UIViewController) -> UIViewControllerAnimatedTransitioning? {
        CardAnimator(isPresenting: false)
    }
}

// Usage: the delegate is held weakly by UIKit, so keep a strong reference.
// let transition = CardTransitioningDelegate() // a stored property, not a local
// alert.modalPresentationStyle = .custom
// alert.transitioningDelegate = transition
// present(alert, animated: true)
```

### Zoom transition from a grid (iOS 18+)

```swift
import UIKit

final class GalleryViewController: UICollectionViewController {
    private var dataSource: UICollectionViewDiffableDataSource<Int, Photo.ID>!

    override func collectionView(_ collectionView: UICollectionView, didSelectItemAt indexPath: IndexPath) {
        guard let id = dataSource.itemIdentifier(for: indexPath) else { return }
        let detail = PhotoPagerViewController(initialID: id)
        detail.preferredTransition = .zoom { [weak self, weak detail] _ in
            // Look up the item the detail shows *now*: the user may have paged to another photo.
            guard let self, let currentID = detail?.currentID,
                  let path = self.dataSource.indexPath(for: currentID) else { return nil }
            if !self.collectionView.indexPathsForVisibleItems.contains(path) {
                self.collectionView.scrollToItem(at: path, at: .centeredVertically, animated: false)
                self.collectionView.layoutIfNeeded()
            }
            return self.collectionView.cellForItem(at: path)
        }
        navigationController?.pushViewController(detail, animated: true)
    }
}

struct Photo: Identifiable { let id: String }

final class PhotoPagerViewController: UIViewController {
    private(set) var currentID: Photo.ID
    init(initialID: Photo.ID) { currentID = initialID; super.init(nibName: nil, bundle: nil) }
    required init?(coder: NSCoder) { fatalError() }
}
```

### An interruptible expand and collapse

```swift
import UIKit

final class PlayerDrawer: UIView {
    private var animator: UIViewPropertyAnimator?
    private(set) var isExpanded = false
    var collapsedHeight: CGFloat = 80
    var expandedHeight: CGFloat = 600
    var heightConstraint: NSLayoutConstraint!

    func toggle() {
        // Tapping mid-animation reverses it instead of restarting from an end state.
        if let animator, animator.isRunning {
            animator.isReversed.toggle()
            isExpanded.toggle()
            return
        }
        isExpanded.toggle()
        let target = isExpanded ? expandedHeight : collapsedHeight
        let animator = UIViewPropertyAnimator(duration: 0.45, dampingRatio: 0.9) {
            self.heightConstraint.constant = target
            self.superview?.layoutIfNeeded()
        }
        animator.addCompletion { [weak self] _ in
            guard let self else { return }
            // The constant was set when the block ran, and reversing does not undo it,
            // so make it match the state we actually ended in (isExpanded flips on every reversal).
            self.heightConstraint.constant = self.isExpanded ? self.expandedHeight : self.collapsedHeight
            self.superview?.layoutIfNeeded()
            self.animator = nil
        }
        animator.startAnimation()
        self.animator = animator
    }
}
```

### Matching the keyboard's animation without the layout guide

```swift
import UIKit

func keyboardAnimation(from note: Notification) -> (duration: TimeInterval, options: UIView.AnimationOptions, endFrame: CGRect)? {
    guard let info = note.userInfo,
          let duration = info[UIResponder.keyboardAnimationDurationUserInfoKey] as? TimeInterval,
          let curve = info[UIResponder.keyboardAnimationCurveUserInfoKey] as? UInt,
          let end = info[UIResponder.keyboardFrameEndUserInfoKey] as? CGRect
    else { return nil }
    // The curve is often 7, a private value; shifting it into the options bits keeps the exact motion.
    return (duration, UIView.AnimationOptions(rawValue: curve << 16), end)
}
```

## Pitfalls and interview traps

> [!TRAP]
> "My custom transition froze the app." The animator never called `completeTransition(_:)`, or called it with the wrong value after a cancelled interactive transition. UIKit waits for it before re-enabling interaction. Call it exactly once with `!transitionContext.transitionWasCancelled`, including in early-exit paths.

> [!TRAP]
> "I set `transitioningDelegate` and nothing happens." UIKit holds the transitioning delegate **weakly**. If you create it inline, it is released immediately. Keep a strong reference on the presenting or presented controller. Also set `modalPresentationStyle = .custom` if you return a presentation controller.

> [!WARNING]
> Replacing the back button with a custom `leftBarButtonItem`, or hiding the navigation bar, disables the interactive swipe-back for that screen. Customise the system back button instead (`backButtonTitle`, `backButtonDisplayMode`, `backAction`).

> [!TRAP]
> "Use `fillMode = .forwards` and `isRemovedOnCompletion = false` to keep the end state." It keeps the *presentation* at the end value while the *model* still has the old one; hit testing, later animations and layout use the wrong value, and the animation object stays on the layer. Set the model value and animate from the old value.

> [!WARNING]
> Presenting from a controller that is already presenting fails with a console warning and nothing appears. Present from the top-most presented controller. While a dismissal is still animating, iOS 26 and 27 present the new screen all the same, but older versions could drop it, so present in the completion of the dismissal.

> [!TRAP]
> "The zoom transition source view can be captured when the detail is pushed." It is asked for again on dismiss, after the user may have scrolled the grid or paged the detail. Capture the item ID and look up the current cell each time.

## Interview questions

### Q1. How does `UINavigationController` manage its stack and its bar?

It is a container whose children are the `viewControllers` array; the last one is on screen. Push and pop add or remove at the end, `popTo...` removes several, and `setViewControllers(_:animated:)` replaces the stack in one transition, which is how you build deep links with a sensible back stack. Each child configures the bar through its own `navigationItem` (title, large title mode, buttons, search controller, back button settings), and the navigation controller reads the top item during transitions and animates between items. Appearance comes from `UINavigationBarAppearance` with standard, compact and scroll edge variants. The edge swipe is `interactivePopGestureRecognizer`, driven by the same transition machinery as custom interactive transitions.

### Q2. Why did the default modal style change in iOS 13, and what are the consequences?

The default became `.automatic`, which resolves to a card-like page sheet for most controllers, because it shows context behind the modal and gives a consistent swipe-to-dismiss gesture. Consequences: the presenter stays in the window, so it does not get `viewWillDisappear` or `viewWillAppear` around the modal; users can dismiss with a swipe at any time, so unsaved changes need `isModalInPresentation` and `presentationControllerDidAttemptToDismiss`; and screens that must cover everything (camera, onboarding, video playback) need an explicit `.fullScreen`. A lot of "refresh in viewWillAppear" logic silently broke at that time, which is why data flow should not depend on presentation callbacks.

### Q3. What do sheet detents give you, and how do you build a map with a half-height sheet that keeps the map usable?

Detents are the heights a sheet rests at: `.medium()` and `.large()` since iOS 15, plus custom detents with a resolver since iOS 16. For a map, present the place sheet with detents such as a small custom peek, medium and large, set `largestUndimmedDetentIdentifier = .medium` so the map behind is not dimmed and stays interactive up to medium, show the grabber, and set `isModalInPresentation = true` if the sheet should not be dismissed by swiping. Change detents with `animateChanges`, and listen to the delegate for user-driven changes. If the design needs behaviour detents cannot express, such as a sheet that is part of the screen rather than modal, build a container instead.

### Q4. Describe the pieces of a custom view controller transition.

A delegate supplies objects: the presented controller's `transitioningDelegate` for present and dismiss, or the navigation controller's `delegate` for push and pop. It returns an animator conforming to `UIViewControllerAnimatedTransitioning`, optionally an interaction controller for gesture-driven transitions, and for `.custom` presentations a `UIPresentationController`. UIKit calls the animator's `animateTransition(using:)` with a context object that gives the container view, the from and to controllers and views, and their frames. The animator adds the incoming view, animates, and calls `completeTransition(!transitionWasCancelled)`. UIKit then fixes the hierarchy and sends lifecycle callbacks. The same animator class can serve both presentation and navigation.

### Q5. What is the difference between a presentation controller and an animator?

The presentation controller owns the presentation for its whole life: chrome such as a dimming view, where the presented view sits (`frameOfPresentedViewInContainerView`), how it adapts to rotation and size class changes (`containerViewWillLayoutSubviews`, adaptive styles) and whether the presenter's view is removed. The animator only owns the motion between states, for the duration of a transition. Keeping them separate lets you reuse one presentation controller with different animators (fade in, slide up) and keeps layout correct after the transition, for example when the device rotates while a custom alert is visible.

### Q6. How do interactive transitions work?

You return an interaction controller along with the animator, usually `UIPercentDrivenInteractiveTransition`. A gesture recognizer starts the transition (pop or dismiss), then calls `update(_:)` with the completion percentage as the finger moves, and on release calls `finish()` or `cancel()` based on position and velocity. UIKit pauses the animator's animation and scrubs it. If the animator implements `interruptibleAnimator(using:)` and returns a `UIViewPropertyAnimator`, UIKit uses that object, so the transition can be interrupted mid-flight and continue with spring timing from the release velocity. Your animator must handle cancellation by restoring state and calling `completeTransition(false)`.

### Q7. What do iOS 18 zoom transitions do, and what is the main pitfall?

Setting `preferredTransition = .zoom { context in sourceView }` on a destination controller makes a push or presentation zoom from the source view into the new screen, with interactive dismissal by drag or pinch, interruptibility and correct lifecycle, all handled by the system. That replaces a lot of custom hero-animation code. The pitfall is the source view provider: it runs on present and again on dismiss, and by then the grid may have scrolled or the detail may show a different item, so capturing a cell at push time zooms back to the wrong place or to a reused cell. Capture the item identifier, read the detail's current item, scroll the grid if needed, and return the current cell. Use the zoom options to block interactive dismissal when the detail has its own pinch gesture in progress.

### Q8. What does `UIViewPropertyAnimator` add over `UIView.animate`?

It is an object you keep, so the animation can be paused, scrubbed through `fractionComplete`, reversed with `isReversed`, continued with new timing (for example a spring with the gesture's release velocity), stopped at the current state and finished at the start, end or current position. You can add animations and completions while it runs, and the completion tells you the final position. That makes it the right tool for interactive and interruptible motion: drawers, expanding cards that can be tapped again mid-animation, and interactive transitions via `interruptibleAnimator(using:)`. For simple one-shot animations, `UIView.animate` is still fine.

### Q9. How do you start a spring animation with the velocity of a pan gesture?

Read the pan's velocity in points per second, compute the remaining distance to the target, and pass the velocity divided by that distance as the initial velocity, because spring timing APIs expect velocity relative to the total animation distance. With `UIViewPropertyAnimator`: create `UISpringTimingParameters(dampingRatio: 0.85, initialVelocity: CGVector(dx: 0, dy: velocity / distance))`, then either create the animator with those parameters or call `continueAnimation(withTimingParameters:durationFactor:)` on a paused one. With the iOS 17 API, `UIView.animate(springDuration:bounce:initialSpringVelocity:...)` takes the same relative value. Getting this wrong makes the view jump or feel sticky when the finger lifts.

### Q10. What does this code print, and why?

```swift
// In a view controller that is on screen:
let box = UIView(frame: CGRect(x: 0, y: 0, width: 50, height: 50))
view.addSubview(box)
UIView.animate(withDuration: 1, animations: {
    box.alpha = 0
}, completion: { finished in
    print("completion", finished, box.alpha)
})
print("after call", box.alpha)
```

It prints `after call 0.0` first, then later `completion true 0.0`. The model value changes immediately when the block runs; only the on-screen value animates. The completion is delivered later on the main thread when the animation ends, and `finished` is `false` only if the animation was cut short, for example when the layer's animations are removed. A common bug follows from this: code after the `animate` call that reads `alpha` and assumes the view is still visible.

### Q11. When would you use Core Animation directly instead of UIView animations?

When the property is not a view property or the motion is not a simple tween: animating `strokeEnd` or `path` on a `CAShapeLayer`, gradient `colors` and `locations`, moving along a curved path with `CAKeyframeAnimation`, 3D perspective transforms, precise timing with `beginTime` and `CACurrentMediaTime()`, replicated or emitter effects, or pausing and resuming a layer's animations with `speed` and `timeOffset`. Always set the model value to the final state and animate from the previous value, rather than relying on `fillMode` and `isRemovedOnCompletion = false`.

### Q12. How do you keep a view perfectly in sync with the keyboard?

Prefer `keyboardLayoutGuide` (iOS 15+): constrain the view's bottom to the guide's top and UIKit animates it with the keyboard, including floating and undocked keyboards when `followsUndockedKeyboard` is set. Without it, observe `keyboardWillChangeFrameNotification`, convert the end frame into your view's coordinate space (it is in screen coordinates), compute the overlap, update a constraint, and animate with the notification's duration and its curve converted with `UIView.AnimationOptions(rawValue: curve << 16)`, because the keyboard uses a private curve value. For scroll views also update `contentInset` and `verticalScrollIndicatorInsets`, and consider `keyboardDismissMode = .interactive` with an input accessory view for chat screens.

### Q13. A custom presentation works, but after rotating the device the presented card is in the wrong place. Why?

The animator set the presented view's frame once during the transition, and nothing updates it afterwards. Layout after the transition is the presentation controller's job: override `containerViewWillLayoutSubviews()` (or `viewWillTransition(to:with:)` on the presentation controller) to reapply `frameOfPresentedViewInContainerView`, and make that property compute the frame from the current container bounds and traits. The same fix covers iPad multitasking resizes, which change the container size without rotation.

### Q14. Programmatic UI or storyboards for a team of twenty iOS engineers? Justify it.

Programmatic UIKit for existing screens and SwiftUI for new ones, with at most nibs for isolated views and an Info.plist or minimal storyboard launch screen. The reasons are team-scale: shared storyboards cause merge conflicts that are hard to resolve, their XML is unreviewable in pull requests, segue identifiers and outlets fail at runtime rather than compile time, and dependency injection is clumsy (though `instantiateViewController(identifier:creator:)` helps). Programmatic UI makes components reusable, themable and testable, and `#Preview` now supports UIKit views and controllers, which removes the main argument for Interface Builder. The cost is a steeper start for juniors, so pair it with a small set of layout helpers and a style guide rather than letting every engineer invent their own.

### Q15. How would you design navigation for a large modular app that mixes UIKit and SwiftUI and supports deep links?

Introduce a router per flow (coordinator pattern) that owns a `UINavigationController` and exposes typed routes, for example `enum ShopRoute { case product(ID), cart, checkout }`. Feature modules depend only on a route protocol, never on other features' controllers, and the app target wires routes to concrete screens. Deep links and push notifications parse into a list of routes and are applied with `setViewControllers` so the back stack is sensible, waiting for login or onboarding when needed. SwiftUI screens are wrapped in `UIHostingController` and receive a navigation closure instead of using their own `NavigationStack`, so one system owns the stack; a future migration to SwiftUI navigation maps the same typed routes to a `NavigationPath`. Presentations go through the router too, so it can enforce rules like "never present over an active payment sheet". This makes flows unit-testable by asserting the routes produced, not view controller types on screen.

## Problem solving

### Problem 1: Interactive swipe-down dismissal for a custom presentation

Extend the custom card presentation so the user can drag the card down to dismiss it, cancelling if the drag is short and slow.

#### Solution

```swift
import UIKit

final class SwipeDismissInteraction: UIPercentDrivenInteractiveTransition {
    private weak var presented: UIViewController?
    private(set) var isInteracting = false

    init(presented: UIViewController) {
        self.presented = presented
        super.init()
        let pan = UIPanGestureRecognizer(target: self, action: #selector(handle(_:)))
        presented.view.addGestureRecognizer(pan)
    }

    @objc private func handle(_ pan: UIPanGestureRecognizer) {
        guard let view = pan.view else { return }
        let dy = pan.translation(in: view).y
        let progress = max(0, min(1, dy / max(view.bounds.height, 1)))
        switch pan.state {
        case .began:
            isInteracting = true
            presented?.dismiss(animated: true) // starts the transition; UIKit asks for the interaction controller
        case .changed:
            update(progress)
        case .ended:
            isInteracting = false
            let velocity = pan.velocity(in: view).y
            if progress > 0.35 || velocity > 900 { finish() } else { cancel() }
        case .cancelled, .failed:
            isInteracting = false
            cancel()
        default:
            break
        }
    }
}

// In the transitioning delegate:
// var swipe: SwipeDismissInteraction?
// func interactionControllerForDismissal(using animator: UIViewControllerAnimatedTransitioning)
//     -> UIViewControllerInteractiveTransitioning? {
//     swipe?.isInteracting == true ? swipe : nil // only interactive when a drag started it
// }
```

Returning the interaction controller only while a drag is in progress is essential: if it were returned for a button-triggered dismissal, UIKit would wait for `update` calls that never come and the transition would hang. The animator from the earlier example returns a property animator from `interruptibleAnimator(using:)`, so on cancel UIKit can reverse it back to the start, which restores the card, and its completion calls `completeTransition(!transitionWasCancelled)`.

### Problem 2: Push a detail screen without double pushes

Users who double tap a row sometimes get two identical detail screens, and occasionally the navigation bar shows the wrong title. Fix it generally.

#### Solution

```swift
import UIKit

final class SafeNavigationController: UINavigationController, UINavigationControllerDelegate {
    private var isTransitioning = false

    override func viewDidLoad() {
        super.viewDidLoad()
        delegate = self
    }

    override func pushViewController(_ viewController: UIViewController, animated: Bool) {
        guard !isTransitioning else { return } // drop pushes during an animation
        isTransitioning = animated
        super.pushViewController(viewController, animated: animated)
        // If there is no coordinator (no animation actually ran), clear immediately.
        if transitionCoordinator == nil { isTransitioning = false }
    }

    func navigationController(_ nav: UINavigationController, didShow vc: UIViewController, animated: Bool) {
        isTransitioning = false
    }
}
```

The root cause is a second push while the first transition is running. On iOS 26 and 27 UIKit accepts it: both screens arrive and the bar matches the stack. Older versions could also leave the bar and the stack out of sync. Dropping pushes until `didShow` fixes it for the whole app, but it also drops pushes you want, such as the second screen of a deep link, and Apple's advice since iOS 18 is to push whether a transition is running or not. So prefer to handle it at the source: the row's action can ignore taps while a request for the detail is loading. Only pushes set the flag, so a cancelled swipe-back, which ends without a `didShow` for a new controller, cannot leave it stuck.

### Problem 3: A pull-to-expand card with a scrubbable animation

A compact player card at the bottom expands to full screen. The user can drag it up or down at any time, including mid-animation, and on release it settles with a spring that matches the finger speed.

#### Solution

```swift
import UIKit

@MainActor
final class ExpandableCardController {
    private let card: UIView
    private let container: UIView
    private var animator: UIViewPropertyAnimator?
    private var progressAtStart: CGFloat = 0
    private(set) var isExpanded = false
    private let collapsedFrame: () -> CGRect
    private let expandedFrame: () -> CGRect

    init(card: UIView, container: UIView, collapsed: @escaping () -> CGRect, expanded: @escaping () -> CGRect) {
        self.card = card
        self.container = container
        self.collapsedFrame = collapsed
        self.expandedFrame = expanded
        card.addGestureRecognizer(UIPanGestureRecognizer(target: self, action: #selector(pan(_:))))
    }

    private func makeAnimator(expanding: Bool) -> UIViewPropertyAnimator {
        let target = expanding ? expandedFrame() : collapsedFrame()
        let animator = UIViewPropertyAnimator(duration: 0.5, dampingRatio: 1) {
            self.card.frame = target
            self.card.layer.cornerRadius = expanding ? 0 : 16
        }
        animator.addCompletion { [weak self] position in
            guard let self else { return }
            if position == .end { self.isExpanded = expanding }
            self.animator = nil
        }
        return animator
    }

    @objc private func pan(_ gesture: UIPanGestureRecognizer) {
        let distance = expandedFrame().height - collapsedFrame().height
        switch gesture.state {
        case .began:
            if animator == nil { animator = makeAnimator(expanding: !isExpanded) }
            animator?.pauseAnimation() // grab it, even mid-flight
            progressAtStart = animator?.fractionComplete ?? 0
        case .changed:
            guard let animator else { return }
            var delta = -gesture.translation(in: container).y / distance
            if isExpanded { delta = -delta } // dragging down collapses
            if animator.isReversed { delta = -delta }
            animator.fractionComplete = max(0, min(1, progressAtStart + delta))
        case .ended, .cancelled:
            guard let animator else { return }
            let velocity = gesture.velocity(in: container).y
            let towardsExpanded = velocity < 0
            animator.isReversed = towardsExpanded == isExpanded // release direction decides the end state
            let remaining = max(1, distance * (1 - animator.fractionComplete))
            let spring = UISpringTimingParameters(dampingRatio: 0.85,
                                                  initialVelocity: CGVector(dx: 0, dy: abs(velocity) / remaining))
            animator.continueAnimation(withTimingParameters: spring, durationFactor: 0)
        default:
            break
        }
    }
}
```

The animator is created once per direction and kept, so a new drag pauses and scrubs the same object instead of starting a competing animation, which is what makes it interruptible. `isReversed` chooses the end state from the release direction, and the spring's initial velocity is the finger velocity divided by the remaining distance, so the hand-off from finger to animation has no visible jump. Accessibility still needs a button or an accessibility action to expand and collapse, since a drag is not the only way users interact.

## Recap

- `UINavigationController` owns `viewControllers`; children describe their bar through `navigationItem`; use `setViewControllers` for deep links.
- Custom back buttons or hidden bars disable swipe-back; customise the system back button instead.
- Since iOS 13 the default modal style is a sheet; the presenter stays and gets no appear or disappear callbacks.
- `UISheetPresentationController` detents: medium, large, custom (iOS 16); `largestUndimmedDetentIdentifier` keeps content behind interactive.
- Custom transitions: delegate, animator, context, `completeTransition(!wasCancelled)` exactly once; presentation controllers own chrome and layout.
- Interactive transitions: `UIPercentDrivenInteractiveTransition` or an interruptible `UIViewPropertyAnimator`; only return the interaction controller during a gesture.
- iOS 18 zoom transitions: set `preferredTransition = .zoom`; resolve the source view freshly on dismiss.
- `UIViewPropertyAnimator` pauses, scrubs, reverses and continues with spring timing; velocity is relative to remaining distance.
- In Core Animation set the model value and animate from the old value; avoid `fillMode` hacks.
- Teams at scale favour programmatic UIKit plus SwiftUI, with a router or coordinator owning navigation.
