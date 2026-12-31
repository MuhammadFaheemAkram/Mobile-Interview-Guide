---
title: Views, Layers & the Render Loop
summary: UIView versus CALayer, model and presentation layers, how a frame travels from your code to the display, the layout and display cycle, offscreen rendering, and hitches at 60 and 120 Hz.
level: advanced
tags: [uikit, core-animation, calayer, rendering, performance, hitches, promotion]
checked: 2026-12-23
---

## Overview

Every pixel a UIKit app shows is drawn by Core Animation, and most of the work does not happen in your process. Your app builds and edits a tree of layers, commits it, and a separate render server turns it into pixels with the GPU. Understanding that split explains most rendering questions: why some animations keep running smoothly while the main thread is blocked, why a shadow without a path costs so much, why `frame` lies during an animation, and why a scroll hitch can be the main thread's fault or the GPU's.

Interviewers ask this topic to separate people who can name APIs from people who can debug a janky scroll on a 120 Hz device. Expect questions on:

- What a `UIView` adds on top of a `CALayer`.
- The model, presentation and render trees.
- The render loop phases and the frame budget.
- `setNeedsLayout` versus `layoutIfNeeded`, `setNeedsDisplay` and `draw(_:)`.
- Offscreen rendering, rasterisation and blending, and how to fix each.
- `frame`, `bounds`, `center`, `anchorPoint` and `transform`.

## How it works under the hood

### UIView and CALayer

Every `UIView` owns exactly one backing layer, created from the class property `layerClass` (default `CALayer`). The view is the layer's **delegate**. The split of duties:

| Concern | `UIView` | `CALayer` |
|---|---|---|
| Content and geometry | Forwards to its layer | Owns `bounds`, `position`, `transform`, `contents`, `cornerRadius`, `shadow*`, `opacity` |
| Event handling | Yes, a `UIResponder`: touches, gestures, first responder | No |
| Auto Layout, safe area, margins, traits | Yes | No |
| Accessibility | Yes | No |
| Implicit animation | Off by default, on inside `UIView.animate` | On by default for standalone layers |
| Drawing hook | `draw(_:)` | `draw(in:)`, `display()`, or set `contents` |

The split exists because Core Animation is shared across Apple platforms, whose event and view systems differ: on the Mac, layers are optional for views. On iOS they are always there, so a `UIView` is essentially a responder and layout object wrapped around a layer.

Use a standalone `CALayer` (or `CAShapeLayer`, `CAGradientLayer`, `CAReplicatorLayer`, `CAEmitterLayer`) when you need drawing without events or layout: a progress ring, a gradient, hundreds of particles. Use a view when you need touches, accessibility or Auto Layout. A neat middle ground is overriding `layerClass` so a view's own backing layer is a shape or gradient layer.

### Three layer trees

```mermaid
flowchart LR
  subgraph APP["Your process"]
    M["Model tree: the values you set"]
    P["Presentation tree: current on-screen values during animations"]
  end
  subgraph RS["Render server process"]
    R["Render tree: what is actually drawn"]
  end
  M -->|"commit"| R
  M -.->|"interpolated on request by presentation()"| P
```

- **Model layer tree**: the layers you touch. When you set `layer.position`, the model value changes immediately, even if an animation will take 0.3 seconds to get there.
- **Presentation tree**: `layer.presentation()` returns a copy with the values currently on screen, interpolated for in-flight animations. It is read-only and approximate.
- **Render tree**: lives in the render server, a separate system process. It performs the actual animation interpolation and compositing.

This is why Core Animation animations keep running while your main thread is busy: after the commit, the render server owns the interpolation. It is also why UIKit hit testing uses model frames: a view animating from left to right is tappable at its destination, not where it appears. To make moving views tappable, hit test against `layer.presentation()?.frame`.

### The render loop

At 60 Hz the display refreshes every 16.67 ms; at 120 Hz (ProMotion) every 8.33 ms. Each frame passes through these phases, pipelined across frames:

```mermaid
flowchart LR
  A["Event: touch, timer, network callback on the main thread"] --> B["Commit: layout, display, prepare, commit in your app"]
  B --> C["Render prepare: render server builds the draw plan"]
  C --> D["Render execute: GPU draws the layers"]
  D --> E["Display: the frame is swapped on screen at VSYNC"]
```

1. **Event**: your code runs on the main thread in response to something, and changes views and layers.
2. **Commit**, still in your app, on the main thread, at the end of the run loop turn:
   - **Layout**: `updateConstraints`, then `layoutSubviews` for every view that needs layout.
   - **Display**: `draw(_:)` for every view that needs display, producing bitmaps.
   - **Prepare**: image decoding and format conversion for images that are not yet decoded.
   - **Commit**: the changed layer tree is packaged and sent to the render server over IPC.
3. **Render prepare**: the render server compiles the layer tree into GPU work.
4. **Render execute**: the GPU draws. Offscreen passes happen here.
5. **Display**: the finished frame buffer is shown at the next vertical sync.

A **hitch** is a frame that is shown late. Apple splits them in two:

| Hitch type | Where time went | Typical causes |
|---|---|---|
| **Commit hitch** | Your main thread missed the deadline to commit | Heavy layout, expensive `draw(_:)`, synchronous image decoding, JSON parsing or Core Data fetches on main, too many views |
| **Render hitch** | Render server or GPU missed its deadline | Offscreen passes, large blurs, many blended layers, huge layers, shadows without paths |

Apple measures smoothness as the **hitch time ratio**: milliseconds of hitch per second of scrolling or animation. Under 5 ms/s is good, 5 to 10 is noticeable, over 10 is a problem. You can measure it with the Animation Hitches instrument, `XCTOSSignpostMetric.scrollingAndDecelerationMetric` in performance tests, and in the field with MetricKit's `MXAnimationMetric`.

> [!SENIOR]
> When a scroll stutters on device, first decide which kind of hitch it is. If the main thread is busy (Time Profiler shows long `layoutSubviews`, `draw`, or decode stacks) it is a commit hitch and you optimise your code. If the main thread is idle and frames still drop, it is a render hitch and you look at layer properties: offscreen passes, blending and layer sizes. Teams that skip this step often "optimise" the wrong side for weeks.

### Transactions and implicit animations

Every change to a layer happens inside a `CATransaction`. If you do not open one, Core Animation creates an **implicit transaction** on the current thread, and UIKit commits it from a run loop observer just before the main run loop goes to sleep. That is why many changes in one run loop turn appear together in one frame, and why a loop that changes a view 100 times only shows the last value.

For a **standalone** layer, changing an animatable property such as `opacity` or `position` triggers an **implicit animation** of 0.25 seconds: the layer asks its delegate and then its `actions` dictionary for a `CAAction` for that key. For a view's **backing** layer, the view is the delegate and returns `NSNull` from `action(for:forKey:)` outside an animation block, which means "no animation". Inside `UIView.animate`, it returns an animation. That is the whole mechanism behind UIView animations.

```swift
CATransaction.begin()
CATransaction.setCompletionBlock { print("done") } // set it first: it covers animations added after it
CATransaction.setDisableActions(true)   // no implicit animation for standalone layers
progressLayer.strokeEnd = 0.75
CATransaction.commit()
```

### The layout, display and draw cycle

UIKit never lays out or draws immediately when you change something. It marks the view dirty and does the work once in the commit phase. That coalescing is what makes many changes cheap.

| Method | What it does | When it runs |
|---|---|---|
| `setNeedsUpdateConstraints()` | Marks constraints dirty | `updateConstraints()` in the next update pass |
| `setNeedsLayout()` | Marks layout dirty, returns immediately | `layoutSubviews()` in the next layout pass |
| `layoutIfNeeded()` | If this view or its descendants are dirty, lays them out **now**, synchronously | Immediately |
| `setNeedsDisplay()` | Marks content dirty | `draw(_:)` in the next display pass |
| `setNeedsUpdateProperties()` (iOS 26) | Marks properties dirty | `updateProperties()` before layout |

`layoutIfNeeded()` is what you call inside an animation block to animate a constraint change: you change the constraint (which marks layout dirty), then force layout inside the block so the new frames are captured as animation targets.

`draw(_:)` is expensive in a specific way. Overriding it makes UIKit allocate a **backing store**: a bitmap of `width x height x scale x scale x 4` bytes. A full screen view on a 3x device is around 1179 x 2556 pixels, about 12 MB. Draw code runs on the main thread on the CPU. Only override `draw(_:)` when you truly draw; an empty override still costs the bitmap. For dynamic shapes, prefer `CAShapeLayer`, which the render server draws from the path without a bitmap in your process.

`contentMode` decides what happens to existing content when bounds change. The default `.scaleToFill` stretches the old bitmap; `.redraw` calls `setNeedsDisplay` on every bounds change.

### Offscreen rendering

Normally the GPU draws each layer straight into the frame buffer, back to front. Some effects cannot be done that way: the GPU must first render a subtree into a separate **offscreen buffer**, then use it (for example as a mask or to compute a shadow shape), then composite. Each offscreen pass means extra memory and a context switch on the GPU. One or two are fine; dozens per frame in a scrolling list cause render hitches.

| Trigger | Why it needs an offscreen pass | Fix |
|---|---|---|
| `layer.shadow*` without `shadowPath` | The render server must render the layer's content to find its alpha shape | Set `shadowPath` (update it in `layoutSubviews`) |
| `layer.mask` | The mask must be rendered, then the content multiplied by it | Avoid masks for simple shapes; use `cornerRadius` or prerendered images |
| `cornerRadius` plus `masksToBounds` when the layer has sublayers or image contents | Children must be clipped to a rounded shape | Use `cornerRadius` on a background only, round the image itself, or clip only one container |
| Group opacity (`allowsGroupOpacity`, the default) with `alpha < 1` on a view with subviews | The subtree must be flattened before alpha is applied | Apply alpha to leaf views, or accept it for short animations |
| `UIVisualEffectView` blurs | Content behind must be rendered and blurred | Keep blurred regions small; avoid many blur views in cells |
| `shouldRasterize = true` | Renders once offscreen and caches | Only for static, expensive subtrees |

You can see offscreen layers in the Simulator's Debug menu (Color Off-screen Rendered) and blended layers with Color Blended Layers.

> [!TIP]
> The standard "card with rounded corners and a shadow" needs two layers: an outer view with the shadow and a `shadowPath`, and an inner content view with `cornerRadius` and `masksToBounds`. One layer cannot both clip its contents and draw a shadow outside its bounds.

### Rasterisation and blending

`shouldRasterize` tells Core Animation to render the layer subtree into a cached bitmap and reuse it. It helps when a complex but static subtree is animated as a whole (moved, faded). It hurts when the content changes every frame (the cache is rebuilt every frame, worse than no cache), and the cache is limited in size and dropped when unused for a short time. Always set `rasterizationScale = traitCollection.displayScale` (or the screen scale), otherwise the content is blurry on Retina displays.

**Blending** happens whenever a pixel is covered by more than one non-opaque layer: the GPU must read the pixel behind and mix. Opaque views with an opaque `backgroundColor` and `isOpaque = true` let the GPU skip the layers behind. In a scrolling list, giving labels and cells an opaque background colour that matches the cell removes a lot of blending.

### frame, bounds, center, anchorPoint, transform

```mermaid
flowchart TD
  B["bounds: size and origin of the view's own coordinate space"] --> F["frame: derived rectangle in the superview's coordinates"]
  C["center, which maps to layer.position"] --> F
  AP["layer.anchorPoint: which point of bounds sits at position"] --> F
  T["transform"] --> F
```

- `bounds` is the view's own coordinate space. `bounds.size` is its size; `bounds.origin` shifts what is drawn inside. A scroll view's `contentOffset` is literally its `bounds.origin`.
- `center` is the position of the view in its superview, and maps to `layer.position`. It sits where `anchorPoint` (default `0.5, 0.5`) is.
- `transform` (and `layer.transform` in 3D) is applied around the anchor point.
- `frame` is **computed** from the others. When `transform` is not identity, `frame` is in practice the bounding box of the transformed view, but UIKit documents the value as undefined: do not rely on it and do not set it. Animate scale and rotation with `transform` and size with `bounds`, never `frame`.

### ProMotion and frame rates

ProMotion displays vary between low rates and 120 Hz. System animations and scrolling use high rates automatically. On iPhone, custom `CADisplayLink` and Core Animation animations are capped at 60 Hz unless the app sets the `CADisableMinimumFrameDurationOnPhone` Info.plist key to `true`. With iOS 15+ you request a rate range with `preferredFrameRateRange` on `CADisplayLink` or `CAAnimation`, so the system can trade smoothness for battery. At 120 Hz your commit budget halves, and code that was "fine at 60" starts hitching.

## Code examples

### A view backed by a shape layer, animated with Core Animation

```swift
import UIKit

final class ProgressRingView: UIView {
    override class var layerClass: AnyClass { CAShapeLayer.self }
    private var ring: CAShapeLayer { layer as! CAShapeLayer }

    var progress: CGFloat = 0 {
        didSet { setProgress(progress, animated: true) }
    }

    override init(frame: CGRect) {
        super.init(frame: frame)
        ring.fillColor = UIColor.clear.cgColor
        ring.strokeColor = tintColor.cgColor // a CGColor is static: refreshed in tintColorDidChange
        ring.lineWidth = 6
        ring.lineCap = .round
        ring.strokeEnd = 0
    }

    required init?(coder: NSCoder) { fatalError() }

    override func tintColorDidChange() {
        super.tintColorDidChange()
        ring.strokeColor = tintColor.cgColor
    }

    override func layoutSubviews() {
        super.layoutSubviews()
        let inset = ring.lineWidth / 2
        ring.path = UIBezierPath(ovalIn: bounds.insetBy(dx: inset, dy: inset)).cgPath
    }

    private func setProgress(_ value: CGFloat, animated: Bool) {
        let from = ring.presentation()?.strokeEnd ?? ring.strokeEnd // start from what is on screen
        ring.strokeEnd = value // model value first, so it stays after the animation
        guard animated else { return }
        let animation = CABasicAnimation(keyPath: "strokeEnd")
        animation.fromValue = from
        animation.toValue = value
        animation.duration = 0.3
        animation.timingFunction = CAMediaTimingFunction(name: .easeOut)
        ring.add(animation, forKey: "progress")
    }
}
```

Two points to say out loud: the model value is set before adding the animation, so the layer does not snap back when the animation is removed, and the `from` value comes from the presentation layer so a new animation starts where the old one visually was.

### A shadowed, rounded card without the shadow's offscreen pass

```swift
import UIKit

final class CardView: UIView {
    let contentView = UIView()

    override init(frame: CGRect) {
        super.init(frame: frame)
        // Outer layer: shadow only, no clipping.
        layer.shadowColor = UIColor.black.cgColor
        layer.shadowOpacity = 0.15
        layer.shadowRadius = 12
        layer.shadowOffset = CGSize(width: 0, height: 4)

        // Inner layer: rounded clipping for content.
        contentView.layer.cornerRadius = 16
        contentView.layer.cornerCurve = .continuous
        contentView.layer.masksToBounds = true
        contentView.backgroundColor = .secondarySystemBackground
        contentView.frame = bounds
        contentView.autoresizingMask = [.flexibleWidth, .flexibleHeight]
        addSubview(contentView)
    }

    required init?(coder: NSCoder) { fatalError() }

    override func layoutSubviews() {
        super.layoutSubviews()
        // The path tells the render server the shadow shape, so it does not render content offscreen.
        layer.shadowPath = UIBezierPath(roundedRect: bounds, cornerRadius: 16).cgPath
    }
}
```

### Tapping a view while it animates

```swift
import UIKit

final class FloatingTargetContainer: UIView {
    weak var target: UIView? // a direct subview, so its frame is in our coordinates

    override func hitTest(_ point: CGPoint, with event: UIEvent?) -> UIView? {
        if let target, let shown = target.layer.presentation()?.frame,
           shown.contains(point) {
            return target // hit where the user sees it, not where the model says it is
        }
        return super.hitTest(point, with: event)
    }
}
```

The target view also needs `UIView.AnimationOptions.allowUserInteraction` on its animation, because UIKit disables interaction on views during animations by default.

### Decoding images off the main thread

```swift
import UIKit

@MainActor
func show(_ data: Data, in imageView: UIImageView) async {
    // UIImage(data:) is lazy: decoding would otherwise happen in the commit "prepare" phase on main.
    // byPreparingForDisplay (iOS 15+) decodes on a system queue and resumes us on the main actor.
    let decoded = await UIImage(data: data)?.byPreparingForDisplay()
    imageView.image = decoded
}
```

For thumbnails, downsample with `CGImageSourceCreateThumbnailAtIndex` instead of decoding a 12 megapixel photo into a 48 MB bitmap and letting the image view scale it.

## Pitfalls and interview traps

> [!TRAP]
> "Setting `frame` on a rotated view resizes it." With a non-identity transform, `frame` is a bounding box and setting it is undefined. Change `bounds` and `center` instead.

> [!TRAP]
> "The animation is running, so `view.frame` tells me where the view is." `frame` returns the model value, the destination. Use `layer.presentation()` for what is on screen, and remember the presentation layer is `nil` before the first commit.

> [!TRAP]
> "`layoutIfNeeded()` schedules a layout." That is `setNeedsLayout()`. `layoutIfNeeded()` lays out synchronously, and only if something is already marked dirty. Calling it without a pending invalidation does nothing.

> [!WARNING]
> An empty `override func draw(_ rect: CGRect) {}` still makes UIKit allocate a backing bitmap the size of the view. Remove it rather than leaving it empty.

> [!WARNING]
> Turning on `shouldRasterize` for a cell whose content changes (a timer label, an animated progress bar) re-rasterises every frame and makes scrolling worse. Rasterise only static subtrees and set `rasterizationScale`.

> [!TRAP]
> "Core Animation animations run on a background thread in my app." They run in the render server, another process. Your app only commits the animation description once. That is why they survive a blocked main thread, and why `UIView.animate` completion handlers still need the main thread to run.

## Interview questions

### Q1. What is the difference between a `UIView` and a `CALayer`?

A `CALayer` holds visual state: geometry, contents bitmap, background colour, border, corner radius, shadow, opacity and transform, and it is what Core Animation animates and composites. A `UIView` wraps exactly one backing layer and adds what layers do not have: it is a `UIResponder` (touches, gestures, first responder, key commands), it takes part in Auto Layout, safe area, layout margins and trait collections, and it exposes accessibility. The view is the layer's delegate, and most geometric view properties forward to the layer. Use plain layers for lightweight drawing with no interaction, such as gradients, shape rings or particle effects; use views when you need events, layout or accessibility.

### Q2. Explain model, presentation and render layer trees.

The model tree holds the values you set. When you set `position`, the model value changes immediately. The render tree lives in the render server process and is what is actually drawn; it interpolates animations each frame. The presentation tree is a snapshot of the current on-screen values that you can read with `layer.presentation()`. Practical consequences: `view.frame` during an animation reports the destination, hit testing uses model values unless you override it, and to start a new animation smoothly from the current visual state you read the presentation layer.

### Q3. Walk through the render loop. Where can a frame be late?

An event (touch, timer, network callback) runs your code on the main thread. At the end of that run loop turn, the commit phase runs on main: layout (`updateConstraints`, `layoutSubviews`), display (`draw(_:)`), prepare (image decoding and conversion), and commit (the layer tree is serialised and sent to the render server). The render server then prepares the draw plan, the GPU executes it, and the frame is displayed at the next vertical sync. A frame is late either because the commit was late (a commit hitch, the app's main thread fault) or because rendering took too long (a render hitch, caused by expensive layer trees like offscreen passes or large blurs). At 120 Hz each phase has about 8 ms.

### Q4. What is the difference between `setNeedsLayout` and `layoutIfNeeded`?

`setNeedsLayout()` marks the view as needing layout and returns immediately. Layout happens once in the next commit, no matter how many times you call it, which keeps repeated changes cheap. `layoutIfNeeded()` runs layout right now, synchronously, for the view and its subtree, but only if something is already marked dirty. The common pattern is animating constraints: change the constraint constant (which calls `setNeedsLayout` internally), then call `layoutIfNeeded()` on the common superview inside `UIView.animate`, so new frames are computed inside the animation block and become animation targets. Calling `layoutIfNeeded()` in loops or from `layoutSubviews` causes extra passes and can cause layout loops. On iOS 26, making the change inside a `.flushUpdates` animation block does this for you.

### Q5. When is `draw(_:)` called and what does it cost?

It is called during the display phase of the commit after `setNeedsDisplay()`, or the first time the view is displayed, or on bounds change when `contentMode` is `.redraw`. It runs on the main thread, on the CPU, into a backing bitmap that UIKit allocates for the view: width times height times scale squared times 4 bytes, so a full screen view on a 3x display is around 12 MB. It must be fast and must not call `setNeedsDisplay` itself. Prefer composing views and layers (`CAShapeLayer`, `CAGradientLayer`) which the render server draws without a bitmap in your process, and use `draw(_:)` for content that is genuinely custom and changes rarely, such as a chart that redraws when data changes.

### Q6. Why does a layer shadow without `shadowPath` hurt scrolling?

To draw a shadow, the render server needs the shape of the layer, which is the alpha of everything it contains including subviews. Without `shadowPath` it must render the layer's content into an offscreen buffer every frame to compute that shape, then blur it, then composite. With many cells this causes render hitches even when the main thread is idle. Setting `shadowPath` to a `UIBezierPath` describing the shape removes the offscreen pass. Update it in `layoutSubviews` because the size changes, and if you animate the size, animate `shadowPath` too, since it is not tied to bounds.

### Q7. What triggers offscreen rendering, and how do you find it?

Anything the GPU cannot draw directly into the frame buffer in one pass: masks (`layer.mask`), shadows without a path, rounded corners with `masksToBounds` on layers that have sublayers or image contents to clip, group opacity on a subtree with `alpha < 1`, visual effect blurs, and `shouldRasterize`. Find it with the Simulator's Color Off-screen Rendered option (offscreen layers turn yellow), the Core Animation and Animation Hitches instruments to confirm render hitches, and Xcode's view debugger to inspect layer properties. Fix by giving shadows paths, splitting shadow and clip into two layers, prerendering rounded images, and removing masks used for simple shapes.

### Q8. When does `shouldRasterize` help and when does it hurt?

It helps when a subtree is expensive to render (many layers, shadows, blending) but its content does not change while it is moved, scaled or faded, for example a complex badge flying across the screen. Core Animation renders it once offscreen and reuses the bitmap. It hurts when the content changes often, because every change forces a new offscreen render plus caching overhead, and when the layer is large, because the cache has a size limit and drops bitmaps that are not reused quickly. Always set `rasterizationScale` to the display scale or the result is blurry. Verify on a device with Color Hits Green and Misses Red (Xcode's Debug > View Debugging > Rendering menu): red on every frame means the cache is useless.

### Q9. What is blending and how do you reduce it?

Blending is when the GPU must combine a pixel from a non-opaque layer with the pixels behind it, reading and writing more memory per pixel. Every transparent background, alpha below 1, and image with an alpha channel causes it. In scrolling lists, many blended layers stack up into render cost. Reduce it by giving views opaque background colours that match what is behind them, setting `isOpaque = true` where correct, flattening images without alpha, and avoiding `alpha` on containers. The Simulator's Color Blended Layers option shows blended areas in red.

### Q10. Explain `frame`, `bounds` and `center`. What happens to `frame` when a view is rotated?

`bounds` describes the view in its own coordinate space: its size, and an origin that shifts the content (scroll views implement `contentOffset` as `bounds.origin`). `center` is where the view's anchor point sits in the superview's coordinate space, and maps to `layer.position`. `frame` is a computed rectangle in the superview's space derived from `center`, `bounds.size`, `anchorPoint` and `transform`. When a view is rotated, `frame` in practice becomes the axis-aligned bounding box of the rotated view, larger than the view, but the documentation calls the value undefined and says to ignore it, and you must not set it. So with transforms you always change `bounds` and `center`, and you animate scale or rotation through `transform`.

### Q11. What does this print?

```swift
let v = UIView(frame: CGRect(x: 0, y: 0, width: 100, height: 100))
UIView.animate(withDuration: 1) {
    v.center = CGPoint(x: 300, y: 300)
}
print(v.center, v.layer.position)
```

It prints `(300.0, 300.0) (300.0, 300.0)`. The model values change immediately when you set them inside the animation block; the animation only affects what the render server shows over the next second. If you read `v.layer.presentation()?.position` a moment later from a timer, you would get an intermediate value. This is the most common source of "the view is not where the code says it is" bugs.

### Q12. Why do Core Animation animations keep running when the main thread is blocked, but my `UIView.animate` completion is late?

After the commit, the animation description lives in the render server, which interpolates it every frame in its own process, so a blocked main thread does not stop it. Anything that needs your process, though, waits: the completion handler is delivered on the main thread, new touches are not processed, and any frame-by-frame work you drive yourself (a `CADisplayLink` callback, layout changes) stops. This is also why property-driven animations are preferred over updating frames from a timer: the timer version stutters whenever main is busy, the Core Animation version does not.

### Q13. How do implicit animations work, and why do views not animate when you set `alpha` outside an animation block?

When an animatable property of a layer changes, the layer looks for an action: it asks its delegate with `action(for:forKey:)`, then checks its `actions` dictionary and style, then falls back to a default 0.25 second animation. A standalone layer has no delegate, so it animates implicitly. A view's backing layer has the view as delegate, and `UIView` returns `NSNull` (meaning no action) unless it is inside an animation block, where it returns an animation configured with the block's duration and curve. To turn off implicit animations for standalone layers, use `CATransaction.setDisableActions(true)` or set specific keys in `actions` to `NSNull()`.

### Q14. What changes when your app runs on a 120 Hz ProMotion display?

The frame budget halves to about 8.33 ms, so commit and render work that fit at 60 Hz may hitch. System scrolling and UIKit animations run at high rates automatically. On iPhone, custom `CADisplayLink` callbacks and Core Animation animations are limited to 60 Hz unless you add `CADisableMinimumFrameDurationOnPhone` to Info.plist. From iOS 15 you set `preferredFrameRateRange` on display links and animations so the system can pick a lower rate when smoothness is not critical, saving battery. Practical consequences: measure hitch time ratio on a ProMotion device, move decoding and heavy layout off the scroll path, and do not assume a display link fires at 60 Hz; use `targetTimestamp` and the actual duration for frame-independent animation.

### Q15. A feed scrolls smoothly on a test device but users on newer phones report stutter. How would you investigate and fix it, as the lead?

First get data: MetricKit `MXAnimationMetric` scroll hitch ratios split by device and OS, plus an XCTest performance test with `XCTOSSignpostMetric.scrollingAndDecelerationMetric` so you can reproduce in CI. Then profile on a ProMotion device with the Animation Hitches instrument to classify commit versus render hitches. For commit hitches, look at Time Profiler during scrolling: synchronous image decoding (fix with `byPreparingForDisplay` or downsampling off main), cell configuration doing date formatting or attributed string building (cache view models), layout churn from constraint changes in cells. For render hitches: shadows without paths, masks, blurs and blending in cells. Then lock it in: a performance test with a baseline in CI, and a team checklist for cell code. Senior signal: you fix the measurement pipeline first, so the regression cannot come back silently.

## Problem solving

### Problem 1: A rounded avatar with a border and a shadow

Build a reusable `AvatarView` that shows a circular image with a 2 point white border and a soft shadow, scrolls in a list of 500 rows without an offscreen pass for the shadow, and stays correct when resized.

#### Solution

```swift
import UIKit

final class AvatarView: UIView {
    private let imageView = UIImageView()

    var image: UIImage? {
        get { imageView.image }
        set { imageView.image = newValue }
    }

    override init(frame: CGRect) {
        super.init(frame: frame)
        backgroundColor = .clear
        layer.shadowColor = UIColor.black.cgColor
        layer.shadowOpacity = 0.2
        layer.shadowRadius = 4
        layer.shadowOffset = CGSize(width: 0, height: 2)

        imageView.contentMode = .scaleAspectFill
        imageView.clipsToBounds = true
        imageView.layer.borderColor = UIColor.white.cgColor
        imageView.layer.borderWidth = 2
        imageView.backgroundColor = .systemGray5 // opaque: no blending while loading
        addSubview(imageView)
    }

    required init?(coder: NSCoder) { fatalError() }

    override func layoutSubviews() {
        super.layoutSubviews()
        imageView.frame = bounds
        let radius = min(bounds.width, bounds.height) / 2
        imageView.layer.cornerRadius = radius
        layer.shadowPath = UIBezierPath(ovalIn: bounds).cgPath
    }
}
```

The shadow lives on the outer layer with an explicit path, so no offscreen pass is needed to find its shape. Clipping lives on the inner image view only. That clip can still need its own small offscreen pass, because the layer combines a background, an image and a border. If profiling shows it as costly in a dense list, prerender the circular image once with `UIGraphicsImageRenderer` off the main thread and drop `clipsToBounds`.

### Problem 2: Animate a constraint change correctly

A panel's height constraint should animate from 80 to 300 points when tapped. This code jumps instead of animating. Fix it and explain.

```swift
UIView.animate(withDuration: 0.3) {
    self.heightConstraint.constant = 300
}
```

#### Solution

Changing a constraint does not move anything inside the block; it only marks layout as needed. The layout pass runs later, outside the animation, so the change is not animated. Force layout inside the block on a view that contains everything that moves:

```swift
heightConstraint.constant = 300
UIView.animate(withDuration: 0.3, delay: 0, options: [.curveEaseInOut]) {
    self.view.layoutIfNeeded() // frames computed here become the animation targets
}

// iOS 26+: the same effect without the explicit call.
UIView.animate(withDuration: 0.3, delay: 0, options: [.flushUpdates]) {
    self.heightConstraint.constant = 300
}
```

With `.flushUpdates`, make the change **inside** the block: UIKit flushes pending updates before the block, without animation, and again at its end, animated. A constant changed before the call would jump.

Call `layoutIfNeeded()` on the common ancestor (usually the controller's root view), not on the panel, so siblings that are pushed by the panel also animate. Some teams call `view.layoutIfNeeded()` once before changing the constant, to flush unrelated pending layout so it does not get animated too.

### Problem 3: A smooth countdown that survives a busy main thread

A checkout screen shows a circular countdown for 60 seconds. The current version updates a path every 16 ms with a `Timer` and stutters when the screen loads data. Rewrite it.

#### Solution

```swift
import UIKit

final class CountdownRing: UIView {
    override class var layerClass: AnyClass { CAShapeLayer.self }
    private var ring: CAShapeLayer { layer as! CAShapeLayer }

    override init(frame: CGRect) {
        super.init(frame: frame)
        ring.fillColor = nil
        ring.strokeColor = UIColor.systemOrange.cgColor
        ring.lineWidth = 4
    }

    required init?(coder: NSCoder) { fatalError() }

    override func layoutSubviews() {
        super.layoutSubviews()
        let rect = bounds.insetBy(dx: 2, dy: 2)
        ring.path = UIBezierPath(arcCenter: CGPoint(x: rect.midX, y: rect.midY),
                                 radius: min(rect.width, rect.height) / 2, startAngle: -.pi / 2,
                                 endAngle: 1.5 * .pi, clockwise: true).cgPath
    }

    func start(duration: TimeInterval, completion: @escaping @MainActor @Sendable () -> Void) {
        ring.removeAnimation(forKey: "countdown")
        ring.strokeEnd = 0 // final model value
        CATransaction.begin()
        CATransaction.setCompletionBlock { MainActor.assumeIsolated { completion() } }
        let animation = CABasicAnimation(keyPath: "strokeEnd")
        animation.fromValue = 1
        animation.toValue = 0
        animation.duration = duration
        ring.add(animation, forKey: "countdown")
        CATransaction.commit()
    }
}
```

One animation is committed once, and the render server interpolates it every frame in its own process, so main thread work cannot make it stutter. For correctness, the business deadline should come from a `Date` stored in the model, not from the animation; if the app goes to the background, Core Animation removes or pauses animations, so on return you recompute the remaining time and restart from the correct fraction. The completion block also runs when the animation is removed early (background, or a second `start`), so check the deadline in it before you expire the checkout.

## Recap

- A `UIView` is a responder, layout and accessibility object around one backing `CALayer`; the view is the layer's delegate.
- Model values change immediately; `presentation()` shows what is on screen; the render server animates.
- Render loop: event, commit (layout, display, prepare, commit), render prepare, render execute, display.
- Commit hitches are your main thread; render hitches are layer cost. Measure hitch time ratio in ms per second.
- `setNeedsLayout` schedules, `layoutIfNeeded` runs now if dirty; `setNeedsDisplay` leads to `draw(_:)` and a CPU bitmap.
- Offscreen triggers: masks, shadows without paths, clipped rounded corners with content, group opacity, blurs, rasterisation.
- Shadow and clip need two layers; always set `shadowPath`.
- `frame` is derived, and undefined under a transform; use `bounds`, `center` and `transform`.
- 120 Hz halves the budget; opt in with `CADisableMinimumFrameDurationOnPhone` and `preferredFrameRateRange`.
