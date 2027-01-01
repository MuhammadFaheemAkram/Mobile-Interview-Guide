---
title: Fabric Native Components
summary: Building native UI components for the New Architecture with Codegen in React Native 0.89, covering props, events, commands, view recycling and measuring, with a SwiftUI view on iOS and a Jetpack Compose view on Android behind one typed React component.
level: advanced
tags: [react-native, fabric, native-components, codegen, swiftui, jetpack-compose, view-manager, new-architecture]
checked: 2026-12-23
---

## Overview

A **Fabric Native Component** is a native view (a `UIView` on iOS, an Android `View`) that React can render like any built-in component: `<RatingView value={4} onRatingChange={...} />`. You describe its props, events and commands in a typed TypeScript spec, Codegen generates the C++ props, shadow node, component descriptor and event emitter plus the platform glue, and you write the native view.

You need one when a screen needs something the core components cannot express: a map, a video player, a chart backed by Metal, a camera preview, a platform control such as a native date picker, or a SwiftUI or Compose view your native team already built. Since React Native 0.82 Fabric is the only renderer, so these are simply "native components" now. Legacy view managers that use `requireNativeComponent` still render through the interop layer, but they lose type safety and some Fabric features.

Interviewers ask about this topic to see whether you understand the renderer, not just the syntax. Expect questions on how a prop gets from a React render to `updateProps`, why events are direct or bubbling, when a command is the right tool and when it is a smell, what view recycling does to your view, how layout works when Yoga cannot see inside your native view, and how you would wrap a SwiftUI or Compose view without breaking either framework's lifecycle. The renderer internals (shadow tree, commit, mount, view flattening) are in the Fabric renderer and Yoga topic; here we build a component.

> [!NOTE]
> **Coming from Flutter or iOS:** a Fabric Native Component is closest to SwiftUI's `UIViewRepresentable`. `createViewInstance` / `initWithFrame` is `makeUIView`, `updateProps` is `updateUIView` (called with new props, you apply the diff), the event emitter is the `Coordinator` calling back into SwiftUI state, and commands are the imperative escape hatch you would get from holding a reference to the view. Compared with a Flutter **PlatformView**, there is no composition penalty: every React Native view is already a real native view in the same hierarchy, so a native component does not need hybrid composition, texture layers or extra threads.

## How it works under the hood

### From spec to pixels

```mermaid
flowchart LR
  A["Spec: RatingViewNativeComponent.ts"] --> B["Codegen"]
  B --> C["C++ Props, ShadowNode, EventEmitter"]
  B --> D["iOS: RCTComponentViewHelpers and view protocol"]
  B --> E["Android: ManagerInterface and ManagerDelegate"]
  C --> F["Fabric shadow tree and Yoga layout"]
  F --> G["Mount on main thread"]
  G --> H["iOS: RCTViewComponentView subclass"]
  G --> I["Android: ViewManager and View"]
```

When JavaScript renders `<RatingView value={4} />`:

1. **Render** (JS thread): React produces an element; Fabric creates a C++ shadow node holding typed `RatingViewProps` parsed from the JavaScript props.
2. **Commit** (JS thread or background): Yoga computes layout for the new tree. Fabric then diffs it against the previous one to produce mount instructions (create, update props, update layout, insert, delete): on Android still on this thread, on iOS on the main thread as the first part of the mount.
3. **Mount** (main thread): on iOS the component view's `updateProps:oldProps:`, `updateLayoutMetrics:` and friends are called; on Android the `ViewManagerDelegate` calls the typed setters on your `ViewManager` (`setValue`, `setTintColor`) and then lays the view out with the frame Yoga computed.

Props are therefore **typed in C++** on both platforms. If JavaScript still passes a wrong type at run time, iOS logs an error and uses the default value; on Android the generated delegate casts the value before calling your setter, so a wrong type throws there. TypeScript is the real guard.

### What Codegen generates

| Generated artefact | Platform | What you do with it |
| --- | --- | --- |
| `RatingViewProps` (C++) | Both | Read typed fields in `updateProps` on iOS |
| `RatingViewShadowNode`, `RatingViewComponentDescriptor` | Both | Return the descriptor from `componentDescriptorProvider` on iOS; nothing on Android |
| `RatingViewEventEmitter` with `onRatingChange(...)` | Both (C++) | Call from iOS; on Android you dispatch an `Event` that reaches it |
| `RCTRatingViewViewProtocol`, `RCTRatingViewHandleCommand` | iOS | Conform to the protocol, forward commands |
| `RatingViewManagerInterface<T>`, `RatingViewManagerDelegate` | Android | Implement the interface in your `ViewManager`, return the delegate |

The spec file name must end in `NativeComponent` (for example `RatingViewNativeComponent.ts`) so Codegen picks it up, and the string passed to `codegenNativeComponent('RatingView')` is the name both platforms must match.

### Props, events and commands: three channels

| Channel | Direction | Use for | Avoid for |
| --- | --- | --- | --- |
| **Props** | JS to native, declarative | Anything that describes state: value, colour, mode, data | Fire-and-forget actions |
| **Events** | Native to JS | User interaction, load completion, errors, size changes | High-frequency streams the UI thread can handle itself |
| **Commands** | JS to native, imperative | Actions with no natural state: `focus()`, `scrollTo()`, `reload()`, `play()` | Anything you could express as a prop |

**Events** come in two kinds. A `DirectEventHandler` is delivered only to the component that emitted it. A `BubblingEventHandler` participates in capture and bubble phases through its ancestors; since 0.88 React Native's event dispatching follows the W3C model (`EventTarget`, capture and bubble) by default, so bubbling events behave like DOM events. Most custom component events should be direct.

**Commands** are declared with `codegenNativeCommands`. In JavaScript you call `Commands.reset(ref.current)`; Fabric dispatches the command to the mounted view on the main thread. Commands are not batched with renders and have no return value, so a command that must report a result does it through an event.

> [!SENIOR]
> A command is an imperative hole in a declarative system. Each one is a place where native state can drift from React state. Before adding one, ask "could this be a prop?" (`scrollTo(y)` usually cannot, `setSelected(true)` always can) and "who owns the state after this call?". A component with ten commands is usually a component whose props were designed badly.

### Controlled versus uncontrolled native components

This is where many custom components go wrong. Suppose the user taps the third star:

- **Uncontrolled:** native updates its own visual state immediately and emits `onRatingChange(3)`. JavaScript observes. Feels instant, but if JavaScript wants to reject the change it has to push a value that differs from what it last rendered, and Fabric only applies props that **changed**. If JS still holds `2`, it re-renders with `value={2}`, the props diff says nothing changed, and native keeps showing `3`.
- **Controlled:** native does **not** change what it shows; it emits the intent, JavaScript sets state, re-renders with `value={3}`, and the prop update redraws. One source of truth, but every tap costs a round trip through the JS thread, which is noticeable if JS is busy.

Core components solve this with extra bookkeeping (`TextInput` tracks an event counter so it can tell stale props from new ones). For your own components, pick one model explicitly and document it. The example below is controlled, because a rating is cheap to re-render and correctness matters more than a few milliseconds.

```mermaid
sequenceDiagram
  participant U as User
  participant N as Native view
  participant E as EventEmitter
  participant JS as JS thread
  participant F as Fabric mount
  U->>N: tap third star
  N->>E: onRatingChange value 3
  E->>JS: dispatch event
  JS->>JS: setRating 3 and re-render
  JS->>F: commit with value 3
  F->>N: updateProps old 2 new 3
  N->>N: redraw three stars
```

### Layout: Yoga sizes your view, not the other way round

Yoga computes every frame from styles. A Codegen component's shadow node is a plain Yoga leaf with **no measure function**, so Yoga does not know your native view's intrinsic size: if you render `<RatingView />` without a width and height (or flex), it can collapse to zero. Options, from simplest to hardest:

1. **Give it a size from JavaScript** (`style={{height: 32, width: 160}}`, or `flex`/`alignSelf: 'stretch'`). Right for most components.
2. **Measure natively and report it**: emit an `onContentSizeChange` event and let JavaScript set the height. Simple, but costs an extra render and can flash.
3. **Custom C++ shadow node with a measure function**: set `interfaceOnly: true` in the `codegenNativeComponent` options so Codegen generates props and events but lets you write your own `ShadowNode` and `ComponentDescriptor`, give the node the measurable Yoga traits and implement `measureContent`. This is how `Text`, `Switch` and similar core components size themselves synchronously during layout. For values only native knows (an image's natural size), C++ **state** lets native push data into the shadow node so the next layout uses it.

On Android, `ViewManager` also has a `measure(...)` hook that the C++ side can call for this purpose. Option 3 is real work in C++ on both platforms; reach for it for reusable library components, not one-off screens.

### View recycling

On iOS, Fabric **recycles component views**: when a `RatingView` unmounts, its `RCTRatingView` instance goes into a pool and may be reused for the next `RatingView` that mounts, anywhere in the app. Before reuse, `prepareForRecycle` is called. Two consequences:

- Any state your view holds (a playing animation, a pending timer, a scroll offset, a delegate) must be reset in `prepareForRecycle`, or it leaks into an unrelated screen.
- `_props` survives recycling, so the next `updateProps` diffs against the **previous** component's props. Leave everything that came from props as it is: the view and `_props` still agree, so the diff is right. If you reset your native view to defaults in `prepareForRecycle`, a prop that happens to equal the old value is skipped and the view shows the default. Setting `_props` back to the default props as well only moves the bug: React Native's base class diffs against `_props` too, so the previous component's background colour, transform or accessibility label stays on the view.

If correct recycling is hard (heavy views, third-party SDK views that cannot be reset), opt out with `+ (BOOL)shouldBeRecycled { return NO; }`. On Android, view recycling exists behind a feature flag and view managers opt in explicitly; by default views are dropped, and `onDropViewInstance` is your cleanup hook.

### Where your code runs

All view creation, prop setters, command handlers and layout happen on the **main thread** on both platforms. Events emitted from native are dispatched to the JS thread by Fabric, so you can emit from the main thread without thinking about it. Expensive work inside a setter (decoding an image, parsing JSON) blocks the UI; move it to a background queue and update the view when it is ready.

> [!NOTE]
> **Coming from Flutter or iOS:** in Flutter, a widget property change reaches a `RenderObject` through `updateRenderObject`; in Fabric, a prop change reaches your view through `updateProps` (iOS) or a typed setter (Android). The difference is that Fabric diffs **props**, not widgets, and calls you only for props whose values changed, and only on the main thread after layout has been computed in C++.

## Code examples

The example is a star rating control. The iOS implementation is a SwiftUI view hosted inside the Fabric component view; the Android implementation is a Jetpack Compose view. JavaScript sees one typed component. The component is **controlled**.

### 1. The spec

```typescript
// specs/RatingViewNativeComponent.ts
// The file name must end in "NativeComponent" for Codegen.
import type * as React from 'react';
import type {CodegenTypes, ColorValue, HostComponent, ViewProps} from 'react-native';
import {codegenNativeCommands, codegenNativeComponent} from 'react-native';

type RatingChangeEvent = Readonly<{
  value: CodegenTypes.Float;
}>;

export interface NativeProps extends ViewProps {
  value?: CodegenTypes.Float;
  maxStars?: CodegenTypes.WithDefault<CodegenTypes.Int32, 5>;
  tintColor?: ColorValue;
  readOnly?: CodegenTypes.WithDefault<boolean, false>;
  // Direct: delivered only to this component, no bubbling.
  onRatingChange?: CodegenTypes.DirectEventHandler<RatingChangeEvent> | null;
}

interface NativeCommands {
  // Codegen requires the first parameter to be typed as React.ElementRef or React.ComponentRef.
  flash: (
    viewRef: React.ElementRef<HostComponent<NativeProps>>,
    durationMs: CodegenTypes.Int32,
  ) => void;
}

export const Commands: NativeCommands = codegenNativeCommands<NativeCommands>({
  supportedCommands: ['flash'],
});

export default codegenNativeComponent<NativeProps>('RatingView') as HostComponent<NativeProps>;
```

```json
{
  "codegenConfig": {
    "name": "RatingViewSpec",
    "type": "components",
    "jsSrcsDir": "specs",
    "android": {
      "javaPackageName": "com.rides.rating"
    },
    "ios": {
      "components": {
        "RatingView": {
          "className": "RCTRatingView"
        }
      }
    }
  }
}
```

`ios.components` tells the iOS app which Objective-C++ class implements the JavaScript name, so you do not register it by hand (the older `componentProvider` map still works). (If a project uses `"type": "all"`, one config covers modules and components.)

### 2. The React wrapper

```tsx
// src/components/Rating.tsx
import {useRef, useImperativeHandle, type ComponentRef, type Ref} from 'react';
import {StyleSheet, type ColorValue} from 'react-native';
import NativeRatingView, {Commands} from '../../specs/RatingViewNativeComponent';

export type RatingHandle = {flash: (durationMs?: number) => void};

type Props = {
  value: number;
  onChange: (value: number) => void;
  maxStars?: number;
  tintColor?: ColorValue;
  readOnly?: boolean;
  ref?: Ref<RatingHandle>; // React 19: ref is a normal prop, no forwardRef
};

export function Rating({value, onChange, maxStars = 5, tintColor, readOnly, ref}: Props) {
  const nativeRef = useRef<ComponentRef<typeof NativeRatingView>>(null);

  // Expose a small, intention-revealing API instead of the raw native ref.
  useImperativeHandle(ref, () => ({
    flash: (durationMs = 400) => {
      if (nativeRef.current) {
        Commands.flash(nativeRef.current, durationMs);
      }
    },
  }));

  return (
    <NativeRatingView
      ref={nativeRef}
      style={[styles.base, {width: maxStars * 32}]}  // Yoga cannot measure us: give a size
      value={value}
      maxStars={maxStars}
      tintColor={tintColor}
      readOnly={readOnly}
      onRatingChange={e => onChange(e.nativeEvent.value)}
      accessible
      accessibilityRole="adjustable"
      accessibilityValue={{min: 0, max: maxStars, now: value}}
      accessibilityActions={[{name: 'increment'}, {name: 'decrement'}]}
      onAccessibilityAction={e => {
        // Screen reader users swipe up or down instead of tapping a star.
        if (readOnly) return;
        const step = e.nativeEvent.actionName === 'increment' ? 1 : -1;
        onChange(Math.min(maxStars, Math.max(0, value + step)));
      }}
    />
  );
}

const styles = StyleSheet.create({
  base: {height: 32},
});
```

> [!TIP]
> Keep the codegen component private to its wrapper file. The wrapper is where you translate `e.nativeEvent`, apply default sizing, add accessibility and hide commands behind a typed handle. Screens should never import a spec.

### 3. iOS: the SwiftUI view and its UIKit host

```swift
// ios/Rating/RatingHostView.swift
import SwiftUI
import UIKit

/// Observable model the Fabric view writes into; SwiftUI re-renders on change.
final class RatingModel: ObservableObject {
  @Published var value: Double = 0
  @Published var maxStars: Int = 5      // must match the spec defaults
  @Published var tint: Color = .yellow
  @Published var readOnly = false
  @Published var highlighted = false
}

struct RatingContent: View {
  @ObservedObject var model: RatingModel
  let onSelect: (Double) -> Void

  var body: some View {
    HStack(spacing: 4) {
      ForEach(1...max(model.maxStars, 1), id: \.self) { index in
        Image(systemName: Double(index) <= model.value ? "star.fill" : "star")
          .font(.system(size: 24))
          .foregroundStyle(model.tint)
          .scaleEffect(model.highlighted ? 1.15 : 1)
          .onTapGesture {
            // Controlled: report intent, do not change model.value here.
            guard !model.readOnly else { return }
            onSelect(Double(index))
          }
      }
    }
    .animation(.easeInOut(duration: 0.2), value: model.highlighted)
    .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .leading)
  }
}

/// A plain UIView that the Objective-C++ component view can own.
@objcMembers
public final class RatingHostView: UIView {
  public var onSelect: ((Double) -> Void)?

  private let model = RatingModel()
  private var hosting: UIHostingController<RatingContent>!
  private var flashWork: DispatchWorkItem?

  public override init(frame: CGRect) {
    super.init(frame: frame)
    hosting = UIHostingController(rootView: RatingContent(model: model) { [weak self] value in
      self?.onSelect?(value)
    })
    hosting.view.backgroundColor = .clear
    if #available(iOS 16.4, *) {
      hosting.safeAreaRegions = []  // Yoga already placed us; ignore safe-area insets
    }
    hosting.view.frame = bounds
    hosting.view.autoresizingMask = [.flexibleWidth, .flexibleHeight]
    addSubview(hosting.view)
  }

  required init?(coder: NSCoder) { fatalError("init(coder:) is not supported") }

  public func updateRating(_ value: Double) { model.value = value }
  public func updateMaxStars(_ value: Int) { model.maxStars = value }
  public func updateTint(_ color: UIColor?) { model.tint = color.map(Color.init(uiColor:)) ?? .yellow }
  public func updateReadOnly(_ value: Bool) { model.readOnly = value }

  public func flash(durationMs: Int) {
    flashWork?.cancel()
    model.highlighted = true
    let work = DispatchWorkItem { [weak self] in self?.model.highlighted = false }
    flashWork = work
    DispatchQueue.main.asyncAfter(deadline: .now() + .milliseconds(durationMs), execute: work)
  }

  /// Ends a running flash; called when Fabric recycles the view.
  public func cancelFlash() {
    flashWork?.cancel()
    model.highlighted = false
  }
}
```

> [!WARNING]
> Adding a `UIHostingController`'s view as a subview without adding the controller as a child view controller works for simple content: trait changes (since iOS 17) and appearance callbacks still arrive. Rotation callbacks and the `@Environment(\.dismiss)` of the surrounding screen do not, and UIKit logs that presenting from a detached view controller is not supported. For content that presents sheets or relies on `@Environment(\.dismiss)`, find the nearest view controller when the view moves to a window and use proper containment (`addChild`, `didMove(toParent:)`).

### 4. iOS: the Fabric component view (Objective-C++)

```objectivec
// ios/Rating/RCTRatingView.h
#import <React/RCTViewComponentView.h>
#import <UIKit/UIKit.h>

NS_ASSUME_NONNULL_BEGIN

@interface RCTRatingView : RCTViewComponentView
@end

NS_ASSUME_NONNULL_END
```

```objectivec
// ios/Rating/RCTRatingView.mm
#import "RCTRatingView.h"

#import <React/RCTConversions.h>
#import <react/renderer/components/RatingViewSpec/ComponentDescriptors.h>
#import <react/renderer/components/RatingViewSpec/EventEmitters.h>
#import <react/renderer/components/RatingViewSpec/Props.h>
#import <react/renderer/components/RatingViewSpec/RCTComponentViewHelpers.h>

#import <React_RCTAppDelegate/RCTDefaultReactNativeFactoryDelegate.h>  // superclass of the app's SceneDelegate, which the next header lists
#import "RidesApp-Swift.h"  // generated header exposing RatingHostView

using namespace facebook::react;

@interface RCTRatingView () <RCTRatingViewViewProtocol>
@end

@implementation RCTRatingView {
  RatingHostView *_host;
}

+ (ComponentDescriptorProvider)componentDescriptorProvider
{
  return concreteComponentDescriptorProvider<RatingViewComponentDescriptor>();
}

static const std::shared_ptr<const RatingViewProps> &defaultRatingProps()
{
  static const auto props = std::make_shared<const RatingViewProps>();
  return props;
}

- (instancetype)initWithFrame:(CGRect)frame
{
  if (self = [super initWithFrame:frame]) {
    _props = defaultRatingProps();  // native defaults must equal spec defaults
    _host = [[RatingHostView alloc] initWithFrame:self.bounds];
    __weak RCTRatingView *weakSelf = self;
    _host.onSelect = ^(double value) {
      [weakSelf emitRatingChange:value];
    };
    self.contentView = _host;  // RCTViewComponentView sizes contentView to our bounds
  }
  return self;
}

// Called on the main thread with the old and new typed props. Apply only the diff.
- (void)updateProps:(const Props::Shared &)props oldProps:(const Props::Shared &)oldProps
{
  const auto &oldViewProps = *std::static_pointer_cast<const RatingViewProps>(_props);
  const auto &newViewProps = *std::static_pointer_cast<const RatingViewProps>(props);

  if (oldViewProps.value != newViewProps.value) {
    [_host updateRating:newViewProps.value];
  }
  if (oldViewProps.maxStars != newViewProps.maxStars) {
    [_host updateMaxStars:newViewProps.maxStars];
  }
  if (oldViewProps.tintColor != newViewProps.tintColor) {
    [_host updateTint:RCTUIColorFromSharedColor(newViewProps.tintColor)];
  }
  if (oldViewProps.readOnly != newViewProps.readOnly) {
    [_host updateReadOnly:newViewProps.readOnly];
  }

  // We set contentView, so React Native asks that view whether we are an accessibility element.
  _host.isAccessibilityElement = newViewProps.accessible;

  [super updateProps:props oldProps:oldProps];  // handles style, a11y, etc. and stores _props
}

- (void)emitRatingChange:(double)value
{
  if (!_eventEmitter) {
    return;  // not mounted yet, or already unmounted
  }
  std::static_pointer_cast<const RatingViewEventEmitter>(_eventEmitter)
      ->onRatingChange(RatingViewEventEmitter::OnRatingChange{.value = static_cast<Float>(value)});
}

// Commands arrive here; the generated helper validates names and argument types.
- (void)handleCommand:(const NSString *)commandName args:(const NSArray *)args
{
  RCTRatingViewHandleCommand(self, commandName, args);
}

- (void)flash:(NSInteger)durationMs
{
  [_host flashWithDurationMs:durationMs];
}

// The instance may be reused for a different RatingView elsewhere in the app.
- (void)prepareForRecycle
{
  [super prepareForRecycle];
  [_host cancelFlash];  // local state only: _props still describes what the host shows
}

@end
```

### 5. Android: the Compose view

```kotlin
// android/app/src/main/java/com/rides/rating/RatingView.kt
package com.rides.rating

import android.content.Context
import android.widget.FrameLayout
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Row
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.scale
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.ComposeView
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.facebook.react.bridge.Arguments
import com.facebook.react.bridge.ReactContext
import com.facebook.react.bridge.WritableMap
import com.facebook.react.uimanager.UIManagerHelper
import com.facebook.react.uimanager.events.Event

// React Native can measure a view before it is attached to a window, and a ComposeView
// measured there crashes ("Cannot locate windowRecomposer"). So a FrameLayout is the
// React Native view, and the ComposeView is added once we are attached.
class RatingView(context: Context) : FrameLayout(context) {
  // Compose snapshot state: setters from the ViewManager trigger recomposition.
  var rating by mutableFloatStateOf(0f)
  var maxStars by mutableIntStateOf(5)
  var tint by mutableStateOf(DEFAULT_TINT)
  var readOnly by mutableStateOf(false)
  private var highlighted by mutableStateOf(false)

  private var composeView: ComposeView? = null
  private val endFlash = Runnable { highlighted = false }
  private val measureAndLayout = Runnable {
    measure(
      MeasureSpec.makeMeasureSpec(width, MeasureSpec.EXACTLY),
      MeasureSpec.makeMeasureSpec(height, MeasureSpec.EXACTLY),
    )
    layout(left, top, right, bottom)
  }

  override fun onAttachedToWindow() {
    super.onAttachedToWindow()
    if (composeView == null) {
      composeView = ComposeView(context).also { view ->
        view.setContent { Stars() }
        addView(view, LayoutParams(LayoutParams.MATCH_PARENT, LayoutParams.MATCH_PARENT))
      }
    }
    // Fabric may have laid us out already, so size the new child ourselves (see section 8).
    post(measureAndLayout)
  }

  @Composable
  private fun Stars() {
    val scale by animateFloatAsState(if (highlighted) 1.15f else 1f, label = "flash")
    Row(horizontalArrangement = Arrangement.spacedBy(4.dp)) {
      for (index in 1..maxStars.coerceAtLeast(1)) {
        val filled = index <= rating
        Text(
          text = "\u2605",
          fontSize = 24.sp,
          color = if (filled) tint else tint.copy(alpha = 0.3f),
          modifier = Modifier
            .scale(scale)
            .semantics { contentDescription = "$index stars" }
            .clickable(enabled = !readOnly) {
              // Controlled: report intent only; JS sends the new value back as a prop.
              emitRatingChange(index.toFloat())
            },
        )
      }
    }
  }

  fun flash(durationMs: Int) {
    highlighted = true
    removeCallbacks(endFlash)  // a second flash restarts the timer
    postDelayed(endFlash, durationMs.toLong())
  }

  private fun emitRatingChange(value: Float) {
    val reactContext = context as ReactContext
    val surfaceId = UIManagerHelper.getSurfaceId(reactContext)
    UIManagerHelper.getEventDispatcher(reactContext)
      ?.dispatchEvent(RatingChangeEvent(surfaceId, id, value))
  }

  companion object {
    val DEFAULT_TINT = Color(0xFFFFC107)
  }
}

class RatingChangeEvent(surfaceId: Int, viewId: Int, private val value: Float) :
  Event<RatingChangeEvent>(surfaceId, viewId) {
  override fun getEventName() = EVENT_NAME
  override fun getEventData(): WritableMap =
    Arguments.createMap().apply { putDouble("value", value.toDouble()) }

  companion object {
    const val EVENT_NAME = "topRatingChange"
  }
}
```

### 6. Android: the view manager and package

```kotlin
// android/app/src/main/java/com/rides/rating/RatingViewManager.kt
package com.rides.rating

import androidx.compose.ui.graphics.Color
import com.facebook.react.module.annotations.ReactModule
import com.facebook.react.uimanager.SimpleViewManager
import com.facebook.react.uimanager.ThemedReactContext
import com.facebook.react.uimanager.ViewManagerDelegate
import com.facebook.react.viewmanagers.RatingViewManagerDelegate
import com.facebook.react.viewmanagers.RatingViewManagerInterface

@ReactModule(name = RatingViewManager.NAME)
class RatingViewManager : SimpleViewManager<RatingView>(), RatingViewManagerInterface<RatingView> {

  // The generated delegate maps prop names and commands to the typed methods below.
  private val delegate = RatingViewManagerDelegate(this)

  override fun getDelegate(): ViewManagerDelegate<RatingView> = delegate

  override fun getName() = NAME

  override fun createViewInstance(context: ThemedReactContext) = RatingView(context)

  // Typed setters generated from the spec. All run on the main thread.
  override fun setValue(view: RatingView, value: Float) {
    view.rating = value
  }

  override fun setMaxStars(view: RatingView, value: Int) {
    view.maxStars = value
  }

  override fun setTintColor(view: RatingView, value: Int?) {
    view.tint = value?.let { Color(it) } ?: RatingView.DEFAULT_TINT
  }

  override fun setReadOnly(view: RatingView, value: Boolean) {
    view.readOnly = value
  }

  // Command from codegenNativeCommands.
  override fun flash(view: RatingView, durationMs: Int) {
    view.flash(durationMs)
  }

  // Maps the native event name to the React prop name.
  override fun getExportedCustomDirectEventTypeConstants(): Map<String, Any> =
    // Keep the base events (accessibility actions and so on) and add ours.
    (super.getExportedCustomDirectEventTypeConstants() ?: emptyMap<String, Any>()) +
      mapOf(RatingChangeEvent.EVENT_NAME to mapOf("registrationName" to "onRatingChange"))

  companion object {
    const val NAME = "RatingView"
  }
}
```

```kotlin
// android/app/src/main/java/com/rides/rating/RatingPackage.kt
package com.rides.rating

import com.facebook.react.BaseReactPackage
import com.facebook.react.bridge.NativeModule
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.module.model.ReactModuleInfoProvider
import com.facebook.react.uimanager.ViewManager

class RatingPackage : BaseReactPackage() {
  override fun createViewManagers(reactContext: ReactApplicationContext): List<ViewManager<*, *>> =
    listOf(RatingViewManager())

  // No Turbo Native Modules in this package.
  override fun getModule(name: String, reactContext: ReactApplicationContext): NativeModule? = null

  override fun getReactModuleInfoProvider() = ReactModuleInfoProvider { emptyMap() }
}
```

Add `RatingPackage()` to `PackageList(this).packages` in `MainApplication` for app code; library packages are autolinked.

### 7. Using it from a screen

```tsx
// src/screens/RateTripScreen.tsx
import {useRef, useState} from 'react';
import {Button, View} from 'react-native';
import {Rating, type RatingHandle} from '../components/Rating';

export function RateTripScreen({onSubmit}: {onSubmit: (stars: number) => void}) {
  const [stars, setStars] = useState(0);
  const ratingRef = useRef<RatingHandle>(null);

  return (
    <View style={{padding: 24, gap: 16}}>
      <Rating
        ref={ratingRef}
        value={stars}
        onChange={setStars}  // controlled: native shows the new value after this render
        tintColor="#F5A623"
      />
      <Button
        title="Submit"
        onPress={() => {
          if (stars === 0) {
            ratingRef.current?.flash();  // imperative nudge, no state involved
            return;
          }
          onSubmit(stars);
        }}
      />
    </View>
  );
}
```

### 8. A classic Android View that relies on `requestLayout`

Some Android views change their own children after a data update and call `requestLayout()`, expecting a layout pass. Inside React Native the parent hierarchy is laid out by Fabric from Yoga, so that request can be ignored and the view never re-lays out its children. The long-standing workaround:

```kotlin
class LegacyChartView(context: Context) : FrameLayout(context) {
  private val measureAndLayout = Runnable {
    measure(
      MeasureSpec.makeMeasureSpec(width, MeasureSpec.EXACTLY),
      MeasureSpec.makeMeasureSpec(height, MeasureSpec.EXACTLY),
    )
    layout(left, top, right, bottom)
  }

  override fun requestLayout() {
    super.requestLayout()
    // Fabric owns our frame; re-run measure and layout ourselves within it.
    post(measureAndLayout)
  }
}
```

## Pitfalls and interview traps

> [!TRAP]
> "The native view will size itself." It will not. A Codegen component is a Yoga leaf without a measure function, so without a style size or flex it can render at zero size. Size it from JavaScript, report a content size through an event, or write a custom shadow node with `measureContent` (with `interfaceOnly: true`).

> [!TRAP]
> Building an uncontrolled component and then expecting JavaScript to override it. Fabric applies only props whose values changed. If native changed its own state and JavaScript re-renders the same value it rendered before, nothing reaches native. Choose controlled or uncontrolled deliberately, and if native owns the state, give JavaScript a command or a "revision" prop to force a reset.

> [!TRAP]
> Forgetting that iOS recycles component views. A video that keeps playing in a different cell, a tint colour from a previous screen, a gesture recogniser added twice: all recycling bugs. Reset transient state in `prepareForRecycle` (and call `super`), keep `_props` consistent with what the view shows, or return `NO` from `shouldBeRecycled`.

> [!TRAP]
> Native defaults that differ from spec defaults. On first mount, `updateProps` is diffed against the default props. If the spec says `maxStars` defaults to 5 but the native view starts at 10, and JavaScript does not pass `maxStars`, the diff sees no change on iOS and the view shows 10 stars.

> [!WARNING]
> Doing heavy work in a prop setter. Setters run on the main thread during mount. Decoding a large image, parsing GeoJSON for a map or building a chart's path synchronously there drops frames. Kick the work to a background queue and apply the result on main.

> [!TRAP]
> Using a bubbling event when a direct event is meant. Since 0.88 bubbling follows the W3C capture and bubble model, so an `onChange` declared as bubbling can reach ancestor handlers with the same name. Custom component events should almost always be `DirectEventHandler`.

> [!TRAP]
> Mismatched names. The string in `codegenNativeComponent('RatingView')`, the `codegenConfig.ios.components` key, the Android `ViewManager` name and the `@ReactModule` name must all agree, and Android `@ReactProp` names (if you add any by hand) must match spec prop names exactly, including capitalisation (`sourceURL` is not `sourceUrl`). With a wrong component name, iOS renders an "Unimplemented component" placeholder and Android throws "Can't find ViewManager"; a wrong prop name is silently ignored.

> [!WARNING]
> Holding the event emitter or the view in a long-lived closure. A closure that captures the component view strongly (a timer, a notification observer, an SDK callback) keeps it alive after unmount and, with recycling, makes it emit events on behalf of a different component. Capture weakly and cancel in `prepareForRecycle` or `onDropViewInstance`.

## Interview questions

### Q1. What is a Fabric Native Component and how is it built?

It is a native view that React renders as a component, with typed props, events and commands. I write a spec file ending in `NativeComponent` that declares `NativeProps extends ViewProps`, events with `DirectEventHandler` or `BubblingEventHandler`, and optional commands with `codegenNativeCommands`, then export `codegenNativeComponent<NativeProps>('Name')`. `codegenConfig` in `package.json` declares `type: "components"`, the Android package and, for iOS, an `ios.components` entry mapping the name to my class.

Codegen generates the C++ props, shadow node, component descriptor and event emitter, plus an iOS view protocol and command helper and an Android manager interface and delegate. On iOS I subclass `RCTViewComponentView`, return the component descriptor, apply props in `updateProps` and emit events through the typed emitter. On Android I write the `View`, a `SimpleViewManager` that implements the generated interface and returns the generated delegate, and register it through a package.

### Q2. Trace a prop change from `setState` to the native view.

`setState` schedules a React render on the JS thread. React produces new elements; Fabric clones the affected shadow nodes with new typed C++ props, which is where JavaScript values are parsed and validated. On commit, Yoga lays out the new tree and Fabric diffs it against the mounted tree, producing mount instructions. Those are executed on the main thread: on iOS my component view receives `updateProps:oldProps:` with typed C++ props; on Android the generated delegate calls my typed setter, such as `setValue(view, 3f)`. Layout metrics are applied in the same mount transaction, so the new value and the new frame appear in the same frame.

The key properties: props are typed in C++, layout happens before mount, and native sees only changed props.

### Q3. When should you use a command instead of a prop?

When the action has no natural state to describe. `scrollTo(offset)`, `focus()`, `play()` from a specific position, `reload()` or "flash to draw attention" are events in time, not states, so a prop would need awkward bookkeeping such as a counter that increments to trigger the action. Everything that describes what the view should look like, such as the selected value, the URL, the colour or whether a video is playing, belongs in props, because props stay consistent across re-renders, remounts and recycling.

Commands have costs: they bypass React's model, they are not batched with renders, they return nothing (results come back as events), and they require a ref, so they do not compose well. I keep them few and hide them behind a typed `useImperativeHandle` API.

### Q4. Direct versus bubbling events: what is the difference and which do you pick?

A direct event is delivered only to the component that emitted it, like a callback prop. A bubbling event goes through capture and bubble phases across ancestors, which since 0.88 follow the W3C event model by default, so a parent can observe or stop it. Touch and pointer events are bubbling because parents legitimately care about them.

For a custom component's semantic events (`onRatingChange`, `onLoad`, `onError`) I use direct events: they are the component's API, not something ancestors should intercept, and they avoid accidental handling by an ancestor with the same prop name. I would use bubbling only for input-like events that should behave like built-in touches.

### Q5. How do you wrap an existing SwiftUI view as a Fabric component?

There is no Swift-only path in a Codegen component: the component view must be an Objective-C++ subclass of `RCTViewComponentView`, because it handles C++ props. So I put a small Swift `UIView` subclass in between. It owns a `UIHostingController` whose root view observes a model object, exposes `@objc` setters for each prop and a closure for each event. The Objective-C++ view creates it, sets it as `contentView` (which keeps it sized to the component's frame), forwards prop diffs from `updateProps` to the setters, and turns closure calls into typed event emitter calls.

Details that matter: set the hosting view's background to clear, disable safe-area handling (`safeAreaRegions = []` on iOS 16.4 and later) because Yoga already positioned us, make the model's defaults equal the spec defaults, end its animations in `prepareForRecycle`, and consider proper view controller containment if the SwiftUI content presents sheets. The Expo Modules API and Nitro can host SwiftUI more directly; those are in the Expo Modules API and Nitro topic.

### Q6. And a Jetpack Compose view on Android?

Host a `ComposeView` inside a `FrameLayout`, let its content read Compose snapshot state, and let the view manager's generated setters write that state, which triggers recomposition. I add the `ComposeView` only once the `FrameLayout` is attached to a window, because React Native can measure a detached view and Compose crashes there. Events are dispatched as Fabric `Event` objects through `UIManagerHelper.getEventDispatcher`, with the event name mapped to the prop name in `getExportedCustomDirectEventTypeConstants`.

Compose needs a `ViewTreeLifecycleOwner` and a saved state registry owner; inside a `ReactActivity` (a `ComponentActivity`) the decor view provides them, but in a brownfield host with a custom container you must make sure the hosting activity or fragment provides them, or composition will fail to start. I also check the composition strategy, since views detached and reattached by navigation should not lose state unexpectedly.

### Q7. What is view recycling in Fabric and what does it break?

On iOS, when a native component unmounts, Fabric can put its component view instance into a pool and reuse it for another instance of the same component type, avoiding allocation. Before reuse it calls `prepareForRecycle`. Anything the view keeps that is not derived from current props, such as animations, timers, players, delegates, scroll offsets or cached images, leaks into the next usage unless reset there.

A subtler issue: `_props` survives recycling, so the next mount diffs new props against the previous component's props. If I reset the native view in `prepareForRecycle` but not `_props`, props that happen to match the old values are skipped. If I reset both, the base class no longer sees that the view still has the old background colour or transform. So I clear only local state there and leave props and view alone, or opt out with `shouldBeRecycled` returning `NO` for views that cannot be reset reliably, such as third-party SDK views. On Android, recycling is opt-in behind a feature flag; cleanup goes in `onDropViewInstance`.

### Q8. Why does my custom native view render with zero height?

Because Yoga, not the native view, decides the frame. The Codegen-generated shadow node is a Yoga leaf without a measure function, so it has no intrinsic size. With no height in its style and a parent that does not stretch it, its height resolves to zero.

Fixes in order of effort: give it an explicit size or flex in the wrapper; have native measure the content and emit an `onContentSizeChange` event that JavaScript turns into a height (one extra render); or for a reusable component, set `interfaceOnly: true` and write a custom C++ shadow node that is measurable and implements `measureContent`, possibly with C++ state carrying native-only facts like an image's natural size. That last option is how core components like `Text` measure synchronously.

### Q9. What is wrong with this iOS component?

```objectivec
- (void)updateProps:(const Props::Shared &)props oldProps:(const Props::Shared &)oldProps
{
  const auto &newViewProps = *std::static_pointer_cast<const MapViewProps>(props);
  [_mapView setRegion:RegionFromProps(newViewProps) animated:YES];
  [_mapView removeAnnotations:_mapView.annotations];
  [_mapView addAnnotations:AnnotationsFromProps(newViewProps)];
}
```

Three problems. It does not diff, so every prop update (including an unrelated style or accessibility change) resets the region with an animation and rebuilds every annotation, which causes jank and visual jumps. It never calls `[super updateProps:props oldProps:oldProps]`, so base view props such as background colour, opacity and accessibility are not applied and `_props` is never updated, which breaks future diffs. And converting a large annotation array on the main thread during mount is expensive.

Fix: compare old and new fields (`_props` against `props`), update the region only when it changed, diff annotations by identifier, do expensive conversion off the main thread if needed, and always call `super`.

### Q10. How do events get from native code to a JavaScript handler?

On iOS the component view calls a method on the typed C++ event emitter (`eventEmitter.onRatingChange({...})`). On Android the view dispatches an `Event` subclass to the event dispatcher for its React tag, and the name is mapped to a registration name. In both cases Fabric serialises the payload and schedules dispatch on the JS thread, where React finds the target's handler prop (and, for bubbling events, runs capture and bubble phases) and calls it with a synthetic event whose `nativeEvent` holds the payload.

Because delivery is asynchronous, native should never assume JavaScript has handled an event before the next frame, which is why controlled components do not update their own state when they emit.

### Q11. Should this component be controlled or uncontrolled? A text field, a map's camera, a toggle.

A toggle should be controlled: the state is tiny, the round trip is invisible, and the parent often needs to veto changes (for example a setting that requires confirmation). A text field is the hard case: fully controlled loses keystrokes and the caret position when the JS thread is busy, which is why React Native's `TextInput` keeps native-side text and uses an event counter to reconcile stale props. Most apps treat it as semi-controlled. A map's camera should usually be uncontrolled with commands: the user pans at 60 to 120 frames per second, and pushing every camera change through React would be wasteful and laggy. JavaScript gets `onRegionChangeComplete` events and uses commands like `animateToRegion` when it must move the camera.

The principle: control what the app's logic owns; leave high-frequency, user-driven state native and expose it through events.

### Q12. How does a Fabric component compare to a Flutter PlatformView?

Conceptually similar: both embed a platform view in a cross-platform UI, with a creation call, parameters and a channel for methods and events. The rendering cost is very different. Flutter draws its UI into its own surface, so a PlatformView must be composited with it, through hybrid composition or texture layers on Android and a mutated view hierarchy on iOS, which brings threading constraints, performance penalties and clipping or gesture issues. React Native's UI is already made of native views, so a Fabric component is just another view in the same hierarchy with no compositing overhead.

The API differs too: Flutter passes creation params once and then uses a `MethodChannel` for updates, which is closer to React Native commands; Fabric's main channel is typed declarative props diffed on every render, which is more like `updateRenderObject`.

### Q13. What does Codegen give you that the old `requireNativeComponent` did not?

One typed contract: the spec type-checks the JavaScript call sites, props are parsed into typed C++ structs, and the native side gets typed fields and setters instead of dictionaries. A generated Android interface and delegate replace reflection-based `@ReactProp` lookup. Commands are typed and validated through a generated handler. Fabric integration means synchronous layout, concurrent rendering support and access to features such as view recycling and the DOM-like node APIs on refs.

The cost is build complexity: Codegen must run on both platforms, generated code is tied to the React Native version, and the spec language is a restricted subset of TypeScript, so some prop shapes need flattening.

### Q14. What is `interfaceOnly` and when do you need it?

It is an option on `codegenNativeComponent` that tells Codegen to generate the props, event emitter and the platform interfaces but not the default shadow node and component descriptor, because you will write them yourself in C++. You need it when the default Yoga leaf is not enough: custom measurement (`measureContent` so the component has an intrinsic size), C++ state that native updates and layout reads, or special layout behaviour.

It is real C++ work and must be maintained across React Native upgrades, so I reserve it for library-grade components where intrinsic sizing matters, such as a text-like or image-like component used in many layouts, and keep app-specific components on explicit sizing.

### Q15. A team wants to wrap a third-party native SDK's view (an ads SDK) as a component. What risks do you raise?

Lifecycle and threading first: such SDK views often hold delegates, timers and network requests and cannot be reset, so I disable recycling on iOS and clean up in `onDropViewInstance` on Android. Many expect a hosting view controller or activity, so I find the nearest one on attach rather than storing a reference. Layout: ad views often size themselves, so I either fix sizes from the ad format or report the size through an event.

Then API shape: props for configuration (ad unit, targeting), events for lifecycle (`onLoad`, `onError`, `onImpression`), and as few commands as possible. Operationally: the SDK's own crashes appear as native crashes in our app, so I want crash reporting with symbolication and a remote kill switch, and I make sure the SDK version is pinned and its privacy manifest is in place on iOS.

### Q16. You maintain a design system with 30 native components. How do you keep them healthy across React Native upgrades?

Each component lives in a package with its spec, wrapper, iOS and Android code, an example screen and tests, and generated code is never committed. CI builds the example app for every supported React Native minor (the latest three are supported upstream), so a breaking change in generated interfaces shows up as a compile error before a product team hits it. I track upstream deprecations, such as the interop layer shrinking and APIs removed in bridgeless releases, and budget time each release.

I also keep most components free of custom C++ shadow nodes and avoid private APIs, because those are what break on upgrades. Where a component is mostly UI and the team prefers Swift and Kotlin, I evaluate whether Expo Modules views or Nitro views would reduce the Objective-C++ and C++ surface we maintain.

### Q17. Your component emits `onScroll` from native at 120 Hz and the app drops frames. Why, and what do you do?

Every event is serialised, queued and dispatched on the JS thread, and each one runs a React handler that probably sets state and re-renders. At 120 Hz that saturates the JS thread, so React renders fall behind, and if handlers trigger layout, the main thread suffers too.

Fixes: throttle on the native side (emit at most every 16 or 32 ms, or only on meaningful change), send coarser semantic events (`onScrollEndReached`) instead of raw positions, and move animation driven by scroll off the JS thread entirely, using Reanimated's scroll handlers or the native driver, which read values on the UI thread. The guiding rule is that continuous signals stay on the UI thread and only decisions cross to JavaScript.

## Problem solving

### Problem 1: Design the API for a native map component

Product wants a map that shows the driver's position and a route, lets the user pan freely, recentres on a button tap, and reports when the user has moved the map so the app can show a "Recentre" button. Design props, events and commands, and justify each.

#### Solution

```typescript
// specs/RideMapNativeComponent.ts
import type * as React from 'react';
import type {CodegenTypes, HostComponent, ViewProps} from 'react-native';
import {codegenNativeCommands, codegenNativeComponent} from 'react-native';

type LatLng = Readonly<{latitude: CodegenTypes.Double; longitude: CodegenTypes.Double}>;

type RegionChange = Readonly<{
  // Codegen event payloads need nested objects written inline, not a type alias.
  center: Readonly<{latitude: CodegenTypes.Double; longitude: CodegenTypes.Double}>;
  zoom: CodegenTypes.Float;
  isGesture: boolean;  // true when caused by the user, false when by a command
}>;

export interface NativeProps extends ViewProps {
  driverPosition?: LatLng;                  // state: where to draw the car
  route?: ReadonlyArray<LatLng>;            // state: polyline points
  followsDriver?: CodegenTypes.WithDefault<boolean, true>;
  onRegionChangeComplete?: CodegenTypes.DirectEventHandler<RegionChange> | null;
  onMapReady?: CodegenTypes.DirectEventHandler<Readonly<{}>> | null;
}

interface NativeCommands {
  recentre: (
    viewRef: React.ElementRef<HostComponent<NativeProps>>,
    animated: boolean,
  ) => void;
}

export const Commands: NativeCommands = codegenNativeCommands<NativeCommands>({
  supportedCommands: ['recentre'],
});

export default codegenNativeComponent<NativeProps>('RideMap') as HostComponent<NativeProps>;
```

Justification:

- **Camera is uncontrolled.** Panning is high-frequency and user-driven, so it stays native. JavaScript does not pass a `region` prop; it receives `onRegionChangeComplete` (not continuous `onRegionChange`) to decide whether to show "Recentre".
- **`followsDriver` is a prop** because "the map follows the car" is a state. When the user pans, JavaScript sets it to `false`; tapping "Recentre" sets it to `true` and calls `recentre(true)`, a command because "animate to the driver now" is an event in time.
- **Driver position and route are props**, so they survive remounts and recycling. Native diffs the route by length and last point to avoid rebuilding the polyline on every position update, and animates the car marker between positions on the main thread.
- **`isGesture` in the event** lets JavaScript ignore region changes caused by its own command, a common source of feedback loops.
- On iOS, return `NO` from `shouldBeRecycled`: map views are expensive and stateful, and correct reset is not worth it.

### Problem 2: Find the recycling bug

Users report that after rating one trip and opening the history screen, a different trip's rating sometimes shows in the default yellow instead of its tint colour, and occasionally a tap on a read-only rating emits an event. The component view looks like this. Explain and fix.

```objectivec
- (void)prepareForRecycle
{
  [_host resetToDefaults];
}

- (void)updateProps:(const Props::Shared &)props oldProps:(const Props::Shared &)oldProps
{
  const auto &oldViewProps = *std::static_pointer_cast<const RatingViewProps>(_props);
  const auto &newViewProps = *std::static_pointer_cast<const RatingViewProps>(props);
  if (oldViewProps.tintColor != newViewProps.tintColor) {
    [_host updateTint:RCTUIColorFromSharedColor(newViewProps.tintColor)];
  }
  if (oldViewProps.readOnly != newViewProps.readOnly) {
    [_host updateReadOnly:newViewProps.readOnly];
  }
  [super updateProps:props oldProps:oldProps];
}
```

#### Solution

`prepareForRecycle` resets the Swift host to defaults (tint yellow, `readOnly` false) but leaves `_props` holding the previous component's values. When the recycled view mounts as a history row with the same tint and `readOnly = true` as the old one, the diff sees no change and skips both setters, so the host keeps the defaults: wrong colour and an editable control that emits events. It also never calls `[super prepareForRecycle]`, which the base class requires (`NS_REQUIRES_SUPER`) to reset its own state.

```objectivec
- (void)prepareForRecycle
{
  [super prepareForRecycle];
  [_host cancelFlash];  // local state only: the host keeps what _props still describes
}
```

The general rule: after `prepareForRecycle`, the pair (native view state, `_props`) must describe the same thing. So leave both alone and only clear transient state such as animations and timers. Resetting both looks tidy but fails too: `_props` also holds the base view's style, so with `_props` back at the defaults the old background colour stays on the view and no diff removes it. If that is hard to guarantee, opt out with `+ (BOOL)shouldBeRecycled { return NO; }`.

### Problem 3: An auto-height native component

You are wrapping a native rich-text renderer whose height depends on its content and width. Product wants it to size itself like `Text`. Outline two designs and choose one.

#### Solution

**Design A: measure natively, report through an event.** The native view lays out its content at its current width and emits `onContentSizeChange({height})`. The wrapper keeps the height in state and applies it as a style. Pros: no C++, straightforward. Cons: the first frame has the wrong height (usually zero or a placeholder), every content change costs an extra render and a visible jump, and inside a virtualised list the late height change breaks scroll position and item size estimates.

**Design B: custom shadow node with `measureContent`.** Set `interfaceOnly: true`, write a C++ shadow node with the measurable Yoga traits, and implement `measureContent(layoutContext, layoutConstraints)` by calling into a platform text measurer with the content and the available width (on Android via the view manager's `measure` hook, on iOS via a C++ wrapper around the platform text layout). Content is a prop, so the measurement happens during layout, before mount, and the first frame has the right height. Pros: correct first frame, no extra render, works in lists. Cons: C++ to maintain across upgrades, careful thread safety (measurement runs off the main thread, so the measurer cannot touch views), and caching keyed by content and width.

**Choice:** for a component used in feeds and chat bubbles, Design B, because layout correctness inside virtualised lists is the requirement and the cost is paid once in a shared library. For a one-off screen, Design A with a sensible initial height is enough.

## Recap

- A Fabric Native Component is a typed spec (`...NativeComponent.ts`, `codegenNativeComponent`) plus a native view; Codegen generates C++ props, shadow node, descriptor and event emitter and platform interfaces.
- iOS: subclass `RCTViewComponentView`, return the descriptor, diff `_props` against new props in `updateProps`, call `super`, emit via the typed emitter, forward commands with the generated `HandleCommand` helper. Register with `codegenConfig.ios.components`.
- Android: a `View` plus a `SimpleViewManager` implementing the generated interface and returning the generated delegate; events are `Event` objects dispatched by React tag and mapped to prop names.
- Props for state, events for native-to-JS signals, commands only for actions with no state. Pick controlled or uncontrolled on purpose.
- Yoga sizes native components; without a style size they can collapse. Intrinsic size needs an event round trip or a custom C++ shadow node with `measureContent` (`interfaceOnly: true`).
- iOS recycles component views: clear only transient state in `prepareForRecycle` and leave `_props` and what came from it alone, or opt out with `shouldBeRecycled`. Android recycling is opt-in.
- Everything native runs on the main thread: keep setters cheap, throttle high-frequency events, and keep continuous signals on the UI thread.
- SwiftUI and Compose views are hosted inside the component view; mind containment and lifecycle owners.
- Versus Flutter: no PlatformView compositing cost, and props are diffed declaratively instead of pushed through a `MethodChannel`.
