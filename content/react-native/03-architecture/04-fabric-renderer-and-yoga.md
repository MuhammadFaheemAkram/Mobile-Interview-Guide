---
title: The Fabric Renderer and Yoga
summary: How Fabric turns React elements into immutable C++ shadow trees, lays them out with Yoga, diffs and flattens them, and mounts native views on the main thread; why immutability enables synchronous layout, concurrent rendering and multi-threaded commits; and how Yoga's Flexbox and the W3C event model work.
level: senior
tags: [react-native, fabric, yoga, rendering, shadow-tree, layout, view-flattening, events]
checked: 2026-12-23
---

## Overview

**Fabric** is React Native's renderer: the code that takes what React decides the UI should be and makes native views match it. It replaced the legacy renderer (informally called Paper) and has been the only renderer since React Native 0.82. Its core is written once in C++ and shared by iOS and Android; only the final step, creating and updating `UIView` or `android.view.View` objects, is platform specific.

**Yoga** is the layout engine inside Fabric: a C++ implementation of Flexbox that computes the position and size of every shadow node during the commit.

The ideas interviewers want you to explain:

- The **three trees**: React's element and fiber tree in JavaScript, the **shadow tree** in C++, and the **host view tree** on the platform.
- The **render, commit and mount** phases and which thread runs each.
- Why shadow trees are **immutable**, and what that buys: thread safety without locks, consistent snapshots, structural sharing, concurrent rendering and synchronous layout reads.
- **View flattening**: why a tree of 900 shadow nodes becomes about 200 native views.
- **Yoga** defaults and how text is measured.
- The **event pipeline**, which since 0.88 follows the W3C `EventTarget` model with capture and bubble phases.

> [!NOTE]
> **Coming from Flutter or iOS:** Flutter has Widgets (cheap immutable configuration), Elements (persistent identity and state) and RenderObjects (layout and paint). React Native's equivalents are React elements, fibers and Fabric shadow nodes. The two big differences: Fabric's shadow nodes are **immutable** and cloned on each update, whereas Flutter's RenderObjects are mutable and marked dirty; and Fabric ends by mounting platform views, whereas Flutter paints into a layer tree that its raster thread draws.

## How it works under the hood

### The pieces of Fabric

| Piece | Where | Role |
| --- | --- | --- |
| React's Fabric renderer | JavaScript | The React reconciler configured in **persistent mode**: builds new trees by cloning instead of mutating |
| `nativeFabricUIManager` | JSI host object | The JavaScript entry point into C++: `createNode`, `cloneNodeWithNewProps`, `appendChild`, `completeRoot`, measurement and node APIs |
| `UIManager` and `Scheduler` | C++ | Create shadow nodes through component descriptors, own the shadow trees, coordinate commits and mounting |
| `ComponentDescriptor` | C++, one per component type | Knows how to create, clone and parse props for that component's shadow nodes |
| `ShadowNode` | C++ | Immutable node: component type, props, children, optional C++ state, event emitter, layout metrics |
| `ShadowNodeFamily` | C++ | The identity shared by all clones of one node (its tag and event emitter), so different versions are "the same view" |
| `ShadowTree` | C++, one per surface | Holds the current committed root and its revision; `commit` installs a new root atomically |
| `MountingCoordinator` and the differ | C++ | Compute the mutations between the last mounted tree and the newest committed one, including view flattening |
| Platform mounting layer | Objective-C++ on iOS, Kotlin and Java on Android | Applies mutations to real views on the main thread |

Library authors also see **commit hooks**: C++ callbacks that can inspect or adjust a tree just before it is committed. Reanimated uses one to make sure that values it has applied on the UI thread are not overwritten by a React commit carrying stale props.

### The three trees

```mermaid
flowchart LR
  A["React element tree in JS"] --> B["Fibers in JS"]
  B --> C["Shadow tree in C++"]
  C --> D["Host view tree on the platform"]
```

- **React elements** are short-lived descriptions returned by components. **Fibers** are React's persistent records of each component instance, holding state and hooks. For host components, the fiber stores a pointer to its C++ shadow node, held through JSI.
- The **shadow tree** contains only host components. There is never a shadow node for your `ProfileCard` component, only for the `View`, `Text` and `Image` it eventually renders.
- The **host view tree** is the real `UIView` or `View` hierarchy, after view flattening has removed layout-only nodes.

| Concept | React Native | Flutter | SwiftUI and UIKit |
| --- | --- | --- | --- |
| Cheap description | React element | Widget | `View` struct value |
| Persistent identity and state | Fiber | Element | Attribute graph and storage |
| Layout | Shadow node with Yoga, immutable | RenderObject, mutable, dirty flags | Layout system and Auto Layout |
| What is drawn | Platform views, composited by the OS | Layer tree rasterised by Flutter's engine | `UIView` and `CALayer` |

### Render phase

React calls your components and works out the new host tree. For each host component it calls into Fabric through JSI:

- **First render**: `createNode` creates a shadow node with its props; `appendChild` links parents and children.
- **Updates**: React **clones** a shadow node only if its props, children or style changed, and also clones the ancestors on the path to the root, because a parent's children list changes when a child is replaced. Unchanged subtrees are **shared** between the old and new tree.

This is **structural sharing**, the same idea as persistent data structures. Consider a parent with two children where only the first changes colour:

1. Clone child 1 with the new `backgroundColor` to get child 1'.
2. Clone the parent to get parent' with children [child 1', child 2]. Child 2 is the same object in both trees.
3. Clone the root to get root' pointing to parent'.

The old tree is untouched and still valid. Creating shadow nodes is synchronous and thread-safe, and usually runs on the JS thread.

### Commit phase

When React finishes a render it calls `completeRoot`, and Fabric commits:

1. **Layout**: Yoga computes the layout of the new tree, using each node's styles and the root's size constraints. Text and text input nodes call back into the platform to measure their content. Layout can change the metrics of nodes that were shared, so those are cloned too; layout results live in the new tree only.
2. **Tree promotion**: the new tree atomically becomes the **next tree** to mount, and its revision number increases.

In the default setup the commit runs on the JS thread right after React's render; the render pipeline documentation describes layout as also able to run on a background thread. Either way, the commit produces a complete, laid-out, consistent snapshot that nothing will mutate.

### Mount phase

Mounting runs on the main thread, at the next frame. (One current detail: on Android the diff in step 1 is computed earlier, on the thread that committed, and only the resulting mutations are handed to the main thread.)

1. **Diff**: compute mutations between the previously mounted tree and the next tree. Mutation types are `Create`, `Delete`, `Insert`, `Remove` and `Update`. Because nodes are immutable, the differ can skip whole subtrees by comparing pointers: if a child is the same object in both trees, nothing below it changed.
2. **View flattening** happens inside the differ: nodes that only affect layout are left out of the host hierarchy, and their offsets are folded into their children's positions.
3. **Promotion**: the next tree becomes the **rendered tree**, the baseline for the next diff.
4. **Mounting**: the platform layer applies the mutations. On iOS, component views such as `RCTViewComponentView` are created or taken from a **recycling pool** (components implement `prepareForRecycle`), props are applied, and frames are set from the layout metrics. On Android the mutations are packed into mount items and executed on the UI thread in a Choreographer frame callback.

If several commits happen before the main thread mounts, Fabric can **skip intermediate trees** and diff straight from the rendered tree to the newest one.

```mermaid
sequenceDiagram
  participant R as React on JS thread
  participant F as Fabric C++
  participant Y as Yoga
  participant M as Main thread
  R->>F: clone changed nodes via JSI
  R->>F: completeRoot
  F->>Y: layout the new tree
  Y-->>F: layout metrics, clones where layout changed
  F->>F: promote as next tree, revision plus one
  F->>M: schedule mount
  M->>M: diff rendered tree and next tree
  M->>M: flatten, then apply Create Insert Update Remove Delete
  M->>M: next tree becomes rendered tree
```

### Immutability and thread safety

The React Native docs put it directly: thread safety is guaranteed by immutable data structures, enforced by C++ `const` correctness, so every update creates or clones objects rather than mutating them. The consequences:

- **No locks on reads**: the JS thread can build tree N+1 while the main thread mounts tree N, because neither tree changes.
- **Consistency**: a mount always sees a whole committed tree, never a half-updated one.
- **Cheap comparison**: pointer equality means "unchanged".
- **Synchronous layout reads**: any thread can read layout from the last committed tree without waiting.
- **Concurrent React**: React can prepare a tree for a transition and throw it away if an urgent update arrives; the abandoned clones are just freed.

### C++ state updates and racing commits

Some components hold **C++ state** that React does not own. `ScrollView`'s content offset is the classic example: the platform knows the offset, and Fabric stores it so that APIs like measurement relative to the scroll position are correct. A C++ state update:

- skips the render phase (React is not involved),
- can start on **any thread**, including the main thread,
- takes the latest committed version of the node, clones it with the new state, and tries to commit.

If another commit (for example a React render) landed first, the attempt fails and the renderer **retries** against the newer tree until it succeeds. That optimistic, compare-and-swap style commit is what keeps multiple sources of truth from overwriting each other.

```mermaid
sequenceDiagram
  participant M as Main thread
  participant T as ShadowTree
  participant J as JS thread
  M->>T: read revision 41, clone ScrollView with new offset
  J->>T: React commit lands as revision 42
  M->>T: try commit based on 41, rejected
  M->>T: read revision 42, clone again with offset
  M->>T: commit succeeds as revision 43
```

### Threading scenarios

The React Native threading model documentation describes the main cases:

| Scenario | Where the pipeline runs |
| --- | --- |
| Normal update from React | Render and commit on the JS thread, mount on the UI thread |
| High-priority (discrete) event on the UI thread | The renderer can run the whole pipeline synchronously on the UI thread |
| Low-priority event interrupting a render | Render continues on the JS thread |
| Discrete event interrupting a render | Render runs synchronously on the UI thread |
| C++ state update | Starts on the UI thread and skips the render phase |

These are capabilities of the renderer: an ordinary tap or scroll event is still queued to the JS thread and rendered there. You do not control these choices from application code, but knowing they exist explains why Fabric needed immutable trees: the same pipeline must be safe on several threads.

### Synchronous layout access

Because layout is stored in the committed shadow tree, JavaScript can read it synchronously. Since 0.82, refs to native components are DOM-like **element nodes**: `getBoundingClientRect()`, `parentNode`, `children`, `ownerDocument.getElementById()` and more, alongside the older `measure` methods. Inside `useLayoutEffect`, which runs after commit and before the result is shown, you can read layout and set state; that update is processed synchronously so the first visible frame is already correct. In the legacy architecture `onLayout` and `measure` were asynchronous and produced a visible jump. Since 0.74, `onLayout` events are also batched.

### View flattening

Declarative UI produces deep trees of wrappers that exist only for spacing and alignment. Fabric's **view flattening** removes such **layout-only** views from the host hierarchy during diffing, merging their layout offsets into their children. The docs give typical numbers: 600 to 1000 shadow nodes before flattening, around 200 after, and roughly ten times more on iPad or desktop. Fewer native views means less memory, faster mounting, cheaper drawing and simpler accessibility trees.

Whether a `View` can be flattened depends on its props. A view must stay a real view when it draws or behaves as something. Examples from the renderer's rules (not an exhaustive list):

- it draws: a meaningful `backgroundColor`, borders, shadows,
- it composites: `opacity` other than 1, a `transform`, a `zIndex` on a positioned view, `overflow: 'hidden'`,
- it is addressable or accessible: a `nativeID` or `testID`, `accessible`, other accessibility props,
- it receives events: listeners such as touch or pointer handlers,
- it is told not to: `collapsable={false}`.

A `View` with only `margin`, `padding`, `flex` and alignment styles is the typical candidate. `collapsable={false}` matters when native code needs the real view, for example to attach a native gesture recogniser or take a snapshot of a subtree. In the legacy architecture this optimisation existed only on Android, which is why older docs call `collapsable` Android-only; with Fabric flattening applies on both platforms.

### Yoga

Yoga implements the CSS Flexbox algorithm in C++. Every layoutable shadow node has a Yoga node; Yoga walks the tree, resolves styles, calls **measure functions** for leaf nodes whose size it cannot know (text, text inputs, some native components), and writes back a frame for every node. It caches results and only recomputes dirty subtrees, much like Flutter's relayout boundaries.

React Native's defaults differ from the web's:

| Property | React Native default | Web CSS default |
| --- | --- | --- |
| `flexDirection` | `column` | `row` |
| `alignContent` | `flex-start` | `normal` (behaves like `stretch`) |
| `flexShrink` | `0` | `1` |
| `position` | `relative` | `static` |
| Box sizing | `border-box` | `content-box` |
| `flex: 1` | grow 1, shrink 1, basis 0 | grow 1, shrink 1, basis 0% |
| Units | Density-independent points, unitless numbers | Pixels and many units |

Yoga versions matter for edge cases. React Native 0.74 moved to Yoga 3.0, which made layout more spec-compliant but kept known React Native quirks behind **errata** flags so existing apps did not shift. React Native 0.77 (Yoga 3.2) added `display: 'contents'` (the node disappears from layout and its children are lifted into its parent) and `boxSizing`. 0.89 removed a quadratic cost in wrapping flex containers with many lines and other per-child overhead. Styling and Flexbox usage are covered in the styling and Flexbox layout topic; here the point is where and when layout runs.

**Text measurement** is the main call out of C++: a paragraph's measure function asks the platform text system for the size of the attributed string under the given width. Large or numerous text nodes make commits more expensive, and anything that changes text metrics (font loading, accessibility text size) invalidates layout.

### Events

Native events start on the main thread. Each shadow node family has an **event emitter**; the platform view calls it with the event payload, and Fabric dispatches it to the JS thread with a priority: discrete events (taps, key presses) are urgent, continuous ones (scroll, move) can be coalesced.

Since **0.88**, events are dispatched through the W3C `EventTarget` model by default: they travel a capture path from the root to the target and bubble back up through nodes that are real event targets, so `stopPropagation()` and `preventDefault()` follow web semantics. Event props keep their names and synthetic event objects, direct events like `onLayout` still fire only on the target, and the touch responder system is unchanged. Canary builds expose `addEventListener`, `removeEventListener` and `dispatchEvent` on native refs. In 0.89 Android builds touch event payloads in native code and scroll payloads in a single JNI call, making each event cheaper on the main thread.

## Code examples

### Structural sharing you can reason about

```tsx
import { memo, useState } from 'react';
import { Pressable, Text, View } from 'react-native';

// Memoised so React does not even re-render it when its props are unchanged.
const StaticFooter = memo(function StaticFooter() {
  return (
    <View style={{ padding: 12 }}>
      <Text>Terms and conditions</Text>
    </View>
  );
});

export function ColourCard() {
  const [selected, setSelected] = useState(false);
  return (
    <View style={{ padding: 16 }}>
      <Pressable onPress={() => setSelected(s => !s)}>
        {/* Only this View's props change: Fabric clones it and its ancestors. */}
        <View style={{ height: 40, backgroundColor: selected ? 'gold' : 'tomato' }} />
      </Pressable>
      {/* React skips rendering this subtree, and its shadow nodes are the same
          objects in the old and new tree, so the differ skips them by pointer. */}
      <StaticFooter />
    </View>
  );
}
```

Pressing produces one `Update` mutation for the coloured view's background. Everything else is shared.

### Layout-only views and `collapsable`

```tsx
import { Text, View } from 'react-native';

export function Row({ title, subtitle }: { title: string; subtitle: string }) {
  return (
    // Draws a background: must be a real native view.
    <View style={{ backgroundColor: 'white', padding: 12 }}>
      {/* Layout only (margin, flexDirection): flattened away. */}
      <View style={{ flexDirection: 'row', marginBottom: 4 }}>
        {/* Layout only: flattened away; its offset is added to the Text's frame. */}
        <View style={{ flex: 1 }}>
          <Text>{title}</Text>
        </View>
      </View>
      {/* collapsable={false} keeps this wrapper as a real view, for example
          because native code snapshots it or attaches a gesture recogniser. */}
      <View collapsable={false} style={{ marginTop: 4 }}>
        <Text>{subtitle}</Text>
      </View>
    </View>
  );
}
```

Host views after flattening: the white container, the title text view, the non-collapsable wrapper and the subtitle text view. Two of the four `View`s never become native views. Xcode's view debugger or Android's Layout Inspector confirm it.

### Yoga defaults in action

```tsx
import { Text, View } from 'react-native';

export function YogaDefaults() {
  return (
    // flexDirection defaults to 'column': children stack vertically.
    <View style={{ flex: 1, padding: 16, gap: 8 }}>
      {/* flexShrink defaults to 0: these wide boxes overflow instead of shrinking. */}
      <View style={{ flexDirection: 'row' }}>
        <View style={{ width: 300, height: 40, backgroundColor: 'teal' }} />
        <View style={{ width: 300, height: 40, backgroundColor: 'coral' }} />
      </View>

      {/* Opt in to shrinking explicitly, as the web does by default. */}
      <View style={{ flexDirection: 'row' }}>
        <View style={{ width: 300, flexShrink: 1, height: 40, backgroundColor: 'teal' }} />
        <View style={{ width: 300, flexShrink: 1, height: 40, backgroundColor: 'coral' }} />
      </View>

      {/* display: 'contents' (React Native 0.77+): the wrapper takes no space,
          its children participate in the parent's layout directly. */}
      <View style={{ flexDirection: 'row', gap: 8 }}>
        <View style={{ display: 'contents' }}>
          <Text>One</Text>
          <Text>Two</Text>
        </View>
        <Text>Three</Text>
      </View>
    </View>
  );
}
```

### Capture and bubble with W3C dispatching

```tsx
import { Text, View } from 'react-native';
import type { GestureResponderEvent } from 'react-native';

export function CaptureDemo() {
  const log = (label: string) => (e: GestureResponderEvent) => {
    console.log(label);
    if (label === 'outer capture' && shouldBlock()) {
      // Since 0.88 propagation follows the W3C model: stopping in the capture
      // phase prevents the target and bubble handlers from running.
      e.stopPropagation();
    }
  };

  return (
    <View onTouchStartCapture={log('outer capture')} onTouchStart={log('outer bubble')}>
      <View onTouchStartCapture={log('inner capture')} onTouchStart={log('inner bubble')}>
        <Text>Touch me</Text>
      </View>
    </View>
  );
}

function shouldBlock(): boolean {
  return false;
}
```

Touching the text logs `outer capture`, `inner capture`, `inner bubble`, `outer bubble`: down the capture path, then back up.

### Inside a commit (simplified C++ sketch)

This is a simplified sketch of how renderer code commits a C++ state change, to show the immutable, retrying commit. It is not something application code writes; custom native components do it through Fabric's state APIs, covered in the Fabric native components topic.

```cpp
// Simplified: clone a node with new state and commit a new root.
// ShadowTree::commit takes a transaction that receives the latest committed
// root and returns a new root, or nullptr to cancel. If another commit lands
// in between, the transaction runs again against the newer root.
shadowTree.commit(
    [&](const RootShadowNode& oldRoot) -> std::shared_ptr<RootShadowNode> {
      // Find the target node's current version in this root and clone the
      // path from it up to the root, replacing only the target.
      auto newRoot = oldRoot.cloneTree(
          targetFamily,
          [&](const ShadowNode& oldNode) {
            return oldNode.clone({
                .state = newState,  // everything else is shared
            });
          });
      return std::static_pointer_cast<RootShadowNode>(newRoot);
    },
    {/* commit options */});
```

The old root is never modified. If the transaction loses a race, it runs again with the newer root, which is the retry behaviour described above.

## Pitfalls and interview traps

> [!TRAP]
> "The shadow tree is a virtual DOM that React diffs." React's reconciliation happens on fibers in JavaScript. Fabric's shadow tree is a separate C++ tree of host components only, and Fabric does its own diff between committed trees at mount time to produce view mutations. Two different diffs at two different levels.

> [!TRAP]
> "Immutable trees must be slow because everything is copied." Only the changed nodes and their ancestors are cloned; everything else is shared by pointer. A typical update clones a handful of nodes. Immutability also makes diffing faster because unchanged subtrees are detected by pointer comparison.

> [!TRAP]
> "Every `View` becomes a `UIView`." View flattening removes layout-only views. If native code or a test relies on a particular wrapper existing as a native view, mark it `collapsable={false}` or give it a `nativeID`.

> [!WARNING]
> Measuring in `useEffect` and then setting state causes a visible jump, because the first result may already be on screen. Use `useLayoutEffect` for measure-then-render, and prefer layout that does not need measurement at all.

> [!TRAP]
> "Yoga is CSS Flexbox, so web defaults apply." Columns are the default direction, `flexShrink` is 0, `position` is relative and sizes are border-box. Layouts copied from the web often overflow because of `flexShrink`.

> [!WARNING]
> Huge flat screens (thousands of nodes, typical on iPad dashboards) make commits and mounts expensive: Yoga, text measurement and the diff all scale with node count. Virtualise long content, avoid rendering offscreen content, and keep rarely changing parts memoised so React does not clone them.

> [!TRAP]
> "`setNativeProps` is the fast path in Fabric." In Fabric it clones the node with the new props and commits the shadow tree again, layout included, so it only saves React's render. React does not know about the value, and Fabric keeps applying it over later commits until React sends a new value for that same prop. Prefer state, or animation libraries that integrate with the renderer (the shared animation backend, Reanimated).

> [!TRAP]
> "Events bubble the way React web does, so it was always like this." Before 0.88 React Native emulated propagation with a plugin system. Since 0.88 the W3C `EventTarget` path is the default. The props and event objects look the same, but code that reached into the old plugin internals can break.

## Interview questions

### Q1. What is Fabric?

Fabric is React Native's renderer since the New Architecture, and the only one since 0.82. It takes the host component tree that React produces and makes the platform's native views match it. Its core is in C++, shared across iOS and Android: it keeps an immutable shadow tree per surface, runs Yoga layout, diffs committed trees, flattens layout-only views and produces a list of view mutations. A thin platform layer applies those mutations to `UIView`s or Android `View`s on the main thread.

The reasons it exists: a consistent, thread-safe model (immutable trees) that enables synchronous layout reads, React's concurrent features, multi-threaded commits for things like scroll state, and one implementation instead of two.

### Q2. Describe the three trees in React Native and map them to Flutter.

The **React element tree** is what components return: short-lived descriptions, like Flutter's widgets. React keeps **fibers** for component instances with their state and hooks, like Flutter's elements. For each host component the fiber points to a **shadow node** in C++, which holds props, layout and state and is laid out by Yoga; that is the counterpart of Flutter's RenderObject. Finally there is the **host view tree** of real platform views.

The differences matter: Flutter's RenderObjects are mutable and marked dirty, whereas Fabric's shadow nodes are immutable and cloned on change. And Flutter has no host view tree; it paints into layers that its raster thread draws with Impeller. Fabric hands the final step to UIKit and Android's view system.

### Q3. Walk through render, commit and mount, with threads.

**Render** runs on the JS thread: React calls components, and for host components it creates or clones shadow nodes through JSI, sharing every unchanged subtree. **Commit** follows `completeRoot`: Yoga computes layout for the new tree, cloning nodes whose layout changed, and the tree is promoted as the next tree with a new revision. By default this also happens on the JS thread, though the renderer allows commits from other threads. **Mount** runs on the main thread at the next frame: the differ compares the rendered tree with the next tree, applies view flattening, emits `Create`, `Insert`, `Update`, `Remove` and `Delete` mutations, promotes the next tree to rendered, and the platform layer applies the mutations to real views.

Two exceptions are worth naming: C++ state updates, like a scroll offset, start on the UI thread and skip render; and the renderer is able to run the whole pipeline synchronously on the UI thread for an urgent event, although ordinary taps still go through the JS thread.

### Q4. Why are shadow trees immutable? What does it buy?

Because several threads need to work with trees at the same time. The JS thread builds the next tree while the main thread mounts the previous one, and C++ state updates commit from the main thread. With mutable trees every access would need locks, and readers could see half-updated structures.

Immutability gives lock-free reads, consistent snapshots (a mount always sees a complete commit), cheap change detection by pointer comparison, structural sharing so updates clone only a few nodes, synchronous layout reads from any thread, and the ability for React to prepare and discard trees for concurrent rendering. The docs describe this as thread safety enforced by C++ `const` correctness.

### Q5. What is structural sharing in Fabric? Walk through an example.

When a node changes, Fabric clones it with the new props and clones each ancestor up to the root, because each ancestor's children list now points to a different child. Everything else is reused: the new tree points to the same node objects as the old one wherever nothing changed.

If a parent has children A and B and only A's colour changes, the new tree has A' (the clone), parent' with children [A', B], and root' pointing at parent'. B is shared. The old tree is unchanged and can still be mounted or read. The differ later walks both trees and stops at B immediately because it is the same pointer, so the only mutation is an `Update` on A's view.

### Q6. What is view flattening and which views get flattened?

It is an optimisation in the differ that leaves layout-only views out of the native hierarchy. A `View` that only contributes spacing, alignment or sizing does not need to exist as a `UIView`: its effect is already captured in its children's computed frames, so the differ folds its offset into the children and skips it. The docs cite trees of 600 to 1000 shadow nodes becoming around 200 host views.

A view is kept when it draws (background colour, borders, shadows), composites (opacity other than 1, transforms, clipping, positioned z-index), is addressable or accessible (`nativeID`, `testID`, accessibility props), listens for events, or has `collapsable={false}`. Flattening applies on both platforms in Fabric; in the legacy architecture only Android did it.

### Q7. When would you set `collapsable={false}`?

When something outside React needs that specific view to exist natively. Common cases: native code that looks up a view and attaches a gesture recogniser or takes a snapshot of its subtree; a native component that expects its React children to be wrapped in a container view; screen recording or analytics SDKs that track a particular view; and UI tests that query a native view by identifier (a `testID` already prevents flattening, so for tests that is usually enough).

I would not sprinkle it everywhere: each unflattened view costs memory and mount time, which is exactly what flattening saves.

### Q8. How does Fabric make synchronous layout reads possible, and how do you use them?

Layout is computed during the commit and stored in the immutable committed tree, so reading a node's layout is just reading data that no one is mutating. JSI makes the call from JavaScript synchronous. Since 0.82 refs are DOM-like element nodes, so `ref.current.getBoundingClientRect()` returns the frame immediately, and `measure` still works.

The right place to use it is `useLayoutEffect`: it runs after the commit but before the result is shown, and a state update there is applied synchronously, so the user only ever sees the corrected layout. Tooltips, anchored popovers and auto-sizing headers stop flickering. In the legacy architecture the same code needed asynchronous `onLayout` or `measure` callbacks and rendered twice visibly.

### Q9. How does Fabric support React's concurrent features?

Concurrent React prepares new trees without committing them, can pause or abandon that work for something more urgent, and commits only complete trees. Fabric matches that model: React uses persistent mode and builds the next tree by cloning, which has no visible effect until `completeRoot`. If a transition render is interrupted, the cloned nodes are dropped and the committed tree is untouched. Several committed revisions can exist, and the mount can skip intermediate ones.

So `startTransition`, `useDeferredValue` and Suspense boundaries work on native as on the web, which the legacy renderer could not offer because it applied mutations as React produced them. One limitation: components running through the legacy interop layer do not take part in concurrent features.

### Q10. What is a C++ state update and why does it retry?

Some components have state that lives in C++ and the platform rather than in React, such as `ScrollView`'s content offset. When it changes, Fabric clones the node from the latest committed tree with the new state and commits, skipping React's render phase entirely, and it can do that from any thread, typically the main thread.

Because a React commit may land at the same moment, the commit is optimistic: it is based on a specific revision, and if the tree moved on, the commit is rejected and retried against the newer tree. That avoids either source of truth overwriting the other, which is the classic race when two systems update the same UI.

### Q11. What is Yoga and where does it run?

Yoga is a C++ implementation of Flexbox used by Fabric to lay out the shadow tree. It runs during the commit, so on the JS thread in the default configuration: for each layoutable shadow node there is a Yoga node; Yoga resolves styles against the parent's constraints, calls measure functions for leaves it cannot size itself (text and text inputs measured by the platform's text engine, some native components), and writes a frame for each node. It caches results and recomputes only dirty parts of the tree.

Running layout in C++ gives identical layout on both platforms, keeps it off the main thread, and makes the results available synchronously to JavaScript. The native views simply receive frames; Auto Layout and Android's measure pass are not involved for React Native content.

### Q12. Which Yoga defaults differ from web CSS, and which one causes most bugs?

`flexDirection` defaults to `column` instead of `row`; `flexShrink` defaults to 0 instead of 1; `alignContent` to `flex-start`; `position` to `relative`; and sizing is border-box. Units are unitless density-independent points.

The one that bites most is `flexShrink: 0`: in a row with a long text and an icon, the text takes the row's full width and pushes the icon off the edge, because nothing is allowed to shrink unless you say so. The fix is `flexShrink: 1` (or `flex: 1`) on the child that should give up space, plus `numberOfLines` on text if it should truncate.

### Q13. What renders here, and why?

```tsx
<View style={{ flexDirection: 'row', width: 200 }}>
  <Text>A very long product name that keeps going</Text>
  <View style={{ width: 24, height: 24, backgroundColor: 'red' }} />
</View>
```

Yoga measures the text with the container's 200 points as the maximum, so it wraps and takes the full 200 points. Because `flexShrink` defaults to 0, it does not give any of that back for its sibling: the red square is placed at x = 200, completely outside the container, where it is drawn past the edge or clipped. Adding `flexShrink: 1` to the `Text` lets Yoga shrink it to the remaining 176 points, so it wraps there and the square stays inside; adding `numberOfLines={1}` as well truncates it instead of wrapping.

### Q14. How are touch events delivered in Fabric, and what changed in 0.88?

The touch arrives on the main thread, the native view hierarchy is hit-tested, and the target's event emitter (attached to its shadow node family) dispatches the event to the JS thread with a priority: discrete events like taps are urgent and handled promptly; continuous events like moves and scrolls can be coalesced.

Since 0.88 dispatch uses the W3C `EventTarget` model by default: a real capture path from the root to the target, then bubbling back up, with `stopPropagation()` and `preventDefault()` following web semantics. Event props, synthetic event objects and their order are unchanged for apps, direct events like `onLayout` still go only to the target, and the responder system is unchanged. Canary builds add `addEventListener` and friends on native refs. The practical effect for seniors: libraries can reason about events with one model shared with the web, and code that reached into the old plugin registry needs testing.

### Q15. Why might a list of 2,000 items be slow even though React only re-renders one row?

If the list is a `ScrollView` mapping all 2,000 items, the shadow tree holds every row: initial render creates thousands of nodes, Yoga lays them all out, text measurement runs for every label, and the first mount creates thousands of native views on the main thread. Later updates are cheap thanks to structural sharing, but the memory and the initial commit and mount are not.

Virtualisation fixes the structure: `FlatList` or FlashList render only rows near the viewport, so the shadow tree and view tree stay small regardless of data size. Beyond that: stable keys so rows are not recreated, memoised row components, fixed or estimated item sizes to avoid measurement, and fewer nested wrappers per row (which flattening helps with but does not eliminate in Yoga). Lists are covered in depth in the lists topic.

### Q16. What does `setNativeProps` do in Fabric, and why is it discouraged?

It changes a view's props without going through React's render. In the legacy renderer it wrote to the native view directly and was the documented fast path. In Fabric it clones the shadow node with the new props and makes a normal commit, with layout, so measurements do see it, but the saving is smaller. It also creates two sources of truth: React does not know the value, and Fabric keeps merging it over later commits until React itself sends a different value for that prop. A view can therefore stay stuck on a value that no component renders.

For frequent visual updates use Animated with the native driver or Reanimated, both of which integrate with the renderer (since 0.85 through the shared animation backend, on by default in 0.89, which can even animate layout props natively). For ordinary updates use state; with structural sharing, a state change that touches one view is cheap.

### Q17. How does mounting differ between iOS and Android?

Both receive the same C++ mutation list. On iOS, the mounting manager applies mutations on the main thread to component views (`RCTViewComponentView`, `RCTParagraphComponentView`, and so on), obtained from a registry that **recycles** views: when a view is deleted it is reset with `prepareForRecycle` and reused for the next view of that type, which saves allocation during scrolling. On Android, mutations are packed into batched mount items and executed on the UI thread in a Choreographer frame callback, creating or updating `View` and `ViewGroup` instances through view managers.

For component authors the iOS recycling is the important difference: a component view must clear its own state (animations, timers, loaded content) in `prepareForRecycle`, or old content can appear in a reused view. What came from props stays untouched, because the next update is compared with the old props. That is covered in the Fabric native components topic.

### Q18. A screen on iPad with a complex dashboard takes 80 ms to commit. How do you investigate and what can you change?

First confirm where the time goes with a trace: React DevTools' profiler for render time, the Performance panel for the JS thread split between React render and the commit (layout), and native traces (Instruments or Perfetto, which shows C++ trace sections since 0.89) for Yoga and text measurement. The docs warn that iPad and desktop trees can be about ten times larger than phone trees, so node count is the first suspect.

Levers: reduce node count (fewer wrappers, `display: 'contents'` for wrapper components that should not affect layout, virtualise long sections, render offscreen panels lazily or keep them hidden with `<Activity>`), reduce text measurement (fewer separate `Text` nodes, fixed sizes where possible), isolate frequently updating widgets so their updates clone small subtrees, and move high-frequency visuals (live charts) to Skia or native components that draw without many nodes. Then put a performance budget on that screen so it does not regress.

### Q19. Compare Fabric's rendering model with Flutter's from a lead engineer's perspective.

Both use a declarative description, a persistent identity layer and a layout layer. Flutter owns everything from layout to pixels: mutable RenderObjects with dirty flags, relayout boundaries, and its own rasteriser. That gives total control, consistent visuals across platforms and predictable performance, but it reimplements text input, accessibility semantics and platform behaviours.

Fabric owns description and layout, then delegates drawing to platform views. That gives native fidelity and integration (text, inputs, system behaviours, accessibility) for free, but performance depends on two systems and on keeping the native view tree small, which is why flattening and virtualisation matter so much. Fabric's immutable trees are a deliberate choice for multi-threaded commits that Flutter does not need because its layout and paint run on one UI isolate. As a lead I frame it as control versus fidelity, and pick based on product needs and team skills rather than raw benchmarks.

### Q20. What is wrong with this component, and how would you fix it?

```tsx
function Header({ title }: { title: string }) {
  const ref = useRef<ViewInstance>(null);
  const [lines, setLines] = useState(1);

  useEffect(() => {
    ref.current?.measure((_x, _y, _w, height) => {
      setLines(height > 30 ? 2 : 1);
    });
  });

  return (
    <View ref={ref}>
      <Text numberOfLines={lines}>{title}</Text>
    </View>
  );
}
```

Three problems. The effect has no dependency array, so it measures after every render, and since it sets state, it can loop (render, measure, set state, render) until the value stabilises. Measuring in `useEffect` means the first layout may already be visible, so the header jumps. And the logic is circular: the measured height depends on `numberOfLines`, which depends on the measured height.

Fixes: if the goal is "at most two lines", just use `numberOfLines={2}` and let text layout decide; no measurement needed. If measurement is truly needed, do it in `useLayoutEffect` with the right dependencies (`[title]`), use `getBoundingClientRect()` for a synchronous read, and compute from a stable input (the text's natural height measured once, or `onTextLayout`, which reports the laid-out lines) rather than from the output you are changing.

### Q21. As a library author, why would you write a custom C++ shadow node?

When your component's size or layout depends on information only native code has, and it must be correct during the commit rather than corrected afterwards. Examples: a component that measures rich native content (a custom text renderer, a native chart with labels), a component whose children are positioned by custom logic, or one that needs C++ state shared between the shadow node and the native view.

A custom shadow node with a measure function plugs into Yoga, so layout is right in the first commit and works with synchronous reads. The cost is C++ code per component and care with immutability and threading. This is also why the interop layer cannot support legacy components with custom shadow views: there is no automatic translation from the old mutable shadow view to Fabric's immutable model.

## Problem solving

### Problem 1: Count the native views

How many host views does this component mount, after view flattening? List them.

```tsx
<View style={{ flex: 1 }}>{/* 1 */}
  <View style={{ padding: 16 }}>{/* 2 */}
    <View style={{ backgroundColor: '#eee', borderRadius: 8 }}>{/* 3 */}
      <View style={{ flexDirection: 'row' }}>{/* 4 */}
        <Image source={avatar} style={{ width: 40, height: 40 }} />
        <View style={{ marginLeft: 8 }}>{/* 5 */}
          <Text>Name</Text>
          <Text>Role</Text>
        </View>
      </View>
    </View>
  </View>
  <View testID="footer" style={{ height: 50 }} />{/* 6 */}
</View>
```

#### Solution

Views 1, 2, 4 and 5 only affect layout (`flex`, `padding`, `flexDirection`, `marginLeft`), so they are flattened. View 3 draws a background and rounded corners, so it stays. View 6 has a `testID`, so it stays even though it draws nothing.

Host views: the root surface view (the container React Native mounts into, not counted in your tree), view 3, the image view, two text views (`Name`, `Role`), and view 6. That is **five** host views from your tree (view 3, image, two texts, view 6), compared with nine host components (plus raw text nodes for the strings) in the shadow tree. If you also wrap view 1 with `collapsable={false}`, it becomes six.

### Problem 2: Predict the layout

What are the widths of the three children, in points?

```tsx
<View style={{ flexDirection: 'row', width: 300 }}>
  <View style={{ width: 100 }} />
  <View style={{ flex: 1 }} />
  <View style={{ flex: 2 }} />
</View>
```

And what changes if the first child becomes `width: 400`?

#### Solution

The fixed child takes 100 points, leaving 200. In React Native `flex: 1` means grow 1, shrink 1, basis 0, and `flex: 2` means grow 2, so the remaining 200 points split 1:2: about 66.7 and 133.3 points. Widths: 100, 66.7, 133.3.

With `width: 400`, the fixed child alone exceeds the container. The flexible children have basis 0 and nothing to grow into, so they get 0 width. The first child has the default `flexShrink: 0`, so it keeps 400 points and overflows the 300-point container by 100 points. On the web, the default `flex-shrink: 1` would have shrunk it to fit; in React Native you must add `flexShrink: 1` for that.

### Problem 3: Design an anchored popover without flicker

Design a `Popover` component that appears below an anchor element, flips above it when there is not enough space below the screen edge, and never shows a frame in the wrong position. Explain which Fabric features you rely on.

#### Solution

```tsx
import { useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from 'react';
import { useWindowDimensions, View, type ViewInstance } from 'react-native';

type Placement = { top: number; left: number; visible: boolean };

export function Popover({
  anchorRef,
  children,
}: {
  anchorRef: RefObject<ViewInstance | null>;
  children: ReactNode;
}) {
  const popoverRef = useRef<ViewInstance>(null);
  const { height: screenHeight } = useWindowDimensions();
  // Start hidden: the first commit lays the popover out but does not show it.
  const [placement, setPlacement] = useState<Placement>({ top: 0, left: 0, visible: false });

  useLayoutEffect(() => {
    // Both reads are synchronous from the committed shadow tree (React Native 0.82+).
    const anchor = anchorRef.current?.getBoundingClientRect();
    const popover = popoverRef.current?.getBoundingClientRect();
    if (!anchor || !popover) return;

    const below = anchor.bottom + 8;
    const fitsBelow = below + popover.height <= screenHeight;
    setPlacement({
      top: fitsBelow ? below : anchor.top - 8 - popover.height,
      left: anchor.left,
      visible: true,
    });
    // This update is processed synchronously, before the first frame is shown.
  }, [anchorRef, screenHeight]);

  return (
    <View
      ref={popoverRef}
      style={{
        position: 'absolute',
        top: placement.top,
        left: placement.left,
        opacity: placement.visible ? 1 : 0,
      }}
    >
      {children}
    </View>
  );
}
```

Fabric features relied on: layout is computed in the commit and readable synchronously through DOM-like nodes; `useLayoutEffect` runs after commit and before the result is shown; and state updates inside it are flushed synchronously, so the user sees only the final position. In a real app the popover would render in a portal or a full-screen overlay so its coordinates are relative to the window (which `getBoundingClientRect` reports), and it would re-measure on rotation and keyboard changes.

## Recap

- **Fabric** is the C++ renderer shared by iOS and Android: React builds trees by cloning (persistent mode) through the `nativeFabricUIManager` JSI host object.
- **Three trees**: React elements and fibers in JS, the immutable **shadow tree** in C++ (host components only), and the **host view tree**. Map them to Flutter's Widget, Element and RenderObject, minus the painting.
- **Render** creates or clones shadow nodes; **commit** runs Yoga and promotes the tree; **mount** diffs, flattens and applies `Create`, `Insert`, `Update`, `Remove`, `Delete` on the main thread, skipping intermediate trees when needed.
- **Immutability** gives lock-free reads, consistent snapshots, structural sharing, synchronous layout reads, multi-threaded commits and concurrent React. C++ state updates commit optimistically and retry.
- **View flattening** removes layout-only views (typically 600 to 1000 nodes down to about 200); drawing, compositing, accessibility, events, `testID`/`nativeID` or `collapsable={false}` keep a view.
- **Yoga** computes Flexbox in C++ with React Native defaults: `column`, `flexShrink: 0`, border-box. Text is measured by the platform. Yoga 3.2 (0.77) added `display: 'contents'` and `boxSizing`.
- Since **0.88**, events follow the W3C `EventTarget` capture and bubble model; app-facing props are unchanged.
- Read layout in **`useLayoutEffect`** with `getBoundingClientRect()` to avoid flicker; avoid `setNativeProps` in Fabric.
