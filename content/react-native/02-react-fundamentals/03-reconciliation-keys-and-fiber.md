---
title: Reconciliation, Keys & Fiber
summary: How React diffs element trees in linear time, how the Fiber architecture with double buffering, lanes and interruptible rendering works, how keys and position decide identity and state, and why index keys break lists in React Native.
level: advanced
tags: [react, react-native, reconciliation, fiber, keys, lanes, identity, concurrent-rendering]
checked: 2026-12-23
---

## Overview

The only comment on the pull request says: "I have to tap the field again after every letter." The author had tidied the form that morning and moved some repeated JSX into a small component.

```tsx
function AddressForm() {
  const [street, setStreet] = useState('');
  const Field = () => <TextInput value={street} onChangeText={setStreet} />;

  return <Field />;
}
```

Each letter renders `AddressForm`, which creates a new `Field` function. For React that is a different component type, so it removes the old field and mounts a new one. The native input that had the focus is gone, and the keyboard closes with it.

Comparing the new tree of elements with the previous one, to decide what to keep, update, create or delete, is called **reconciliation**. **Fiber** is how React has done it since version 16: a tree of mutable work nodes that can be processed incrementally, paused, prioritised and resumed.

One rule explains most "weird" React behaviour: **state belongs to a position in the tree, identified by the element's type and key**. Keep both and React keeps the component, its state, its native views and its effects. Change either and React mounts a new one.

Interviewers ask:

- Why does React need keys, and why are index keys a bug?
- How do you reset a component's state on purpose?
- What is Fiber, and what problem did it solve? What are lanes?
- How does React's reconciliation relate to Fabric's shadow tree diff in React Native?

> [!NOTE]
> **Coming from Flutter or iOS:** this is the same idea as Flutter's `Widget.canUpdate`, which keeps an `Element` and its `State` when `runtimeType` and `key` match, and SwiftUI's view identity, where structural and explicit identity (`.id()`, `ForEach` ids) decide whether `@State` survives. React's `key` is Flutter's `ValueKey` and SwiftUI's `.id()`. React has no `GlobalKey` equivalent: state never moves between parents.

## How it works under the hood

### Why heuristics: the diffing problem

The general problem of turning one tree into another with the fewest operations has a best-known cost around O(n³). For a thousand nodes that is a billion operations per update. React instead uses an O(n) heuristic built on two assumptions:

1. **Elements of different types produce different trees.** If the type at a position changes (`View` to `ScrollView`, `LoginForm` to `HomeScreen`), React does not try to compare their children: it unmounts the old subtree completely and mounts the new one.
2. **Keys mark stable identity among siblings.** The developer tells React which children in a list are the same item across renders.

Both assumptions are almost always true in real UIs, and when they are not, the cost is extra work, not wrong output. The exception is state: a wrong key or a changed type silently moves or loses state, which is why keys matter for correctness, not only performance.

### The rules at one position

When React compares the old fiber at a position with the new element at that position:

```mermaid
flowchart TD
  A["New element at this position"] --> B{"Same type and same key?"}
  B -- "Yes" --> C["Keep the fiber and its state"]
  C --> D["Update props, re-render, recurse into children"]
  B -- "No" --> E["Delete old fiber subtree: run cleanups, destroy native views"]
  E --> F["Create new fiber subtree: fresh state, mount effects"]
```

- **Same host type** (`View` to `View`): keep the native view, compute the changed props, and recurse into children. In React Native the changed props are applied to the shadow node and eventually to the native view.
- **Same component type** (`Card` to `Card`): keep the fiber and its hooks, call `Card` with the new props, reconcile what it returns.
- **Different type** or **different key**: unmount and remount, even if the new subtree looks identical.

"Type" means the exact reference: the same function or the same host component. A component function recreated on every render (declared inside another component) is a different type every time.

### Position is part of identity

React identifies a child by its index among its siblings in the JSX, plus its key if it has one. `null`, `false` and `undefined` still occupy a slot.

```tsx
// Same position, same type: the SAME Counter. Its state is kept when isAdmin flips.
{isAdmin ? <Counter label="admin" /> : <Counter label="user" />}

// Two different slots: these are DIFFERENT Counters. State resets when isAdmin flips.
{isAdmin && <Counter label="admin" />}
{!isAdmin && <Counter label="user" />}
```

In the first case there is one child slot whose element is always a `Counter`, so React only updates the `label` prop. In the second case there are two slots; flipping the condition empties one and fills the other, so one `Counter` unmounts and a new one mounts. Both behaviours are useful; you should be able to choose deliberately, and use `key` to force the reset when the structure alone does not.

### Keys

A key is a string or number you give to an element so React can match it across renders independently of its position. Keys are:

- **Local to siblings.** The same key can appear in different lists.
- **Not props.** React reads and strips them.
- **Usable on any element**, not only in lists. A key on a single child is the standard way to reset it.

```tsx
// When userId changes, the old EditProfile (and every piece of state in it) is discarded.
<EditProfile key={userId} userId={userId} />
```

### Reconciling a list of children

For an array of children, React runs a linear algorithm (simplified):

1. **First pass, in order.** Walk old fibers and new elements together while keys match. Matching children are updated in place. Stop at the first key mismatch.
2. **Shortcuts.** If the new list ran out, delete the remaining old fibers. If the old list ran out, create the remaining new elements.
3. **Map pass.** Put the remaining old fibers in a map by key (or index for unkeyed children). For each remaining new element, look up its key: reuse the fiber if found, otherwise create one. Old fibers left in the map are deleted.
4. **Moves.** React tracks `lastPlacedIndex`, the highest old index among reused children seen so far. A reused child whose old index is lower than `lastPlacedIndex` is marked as **moved**; others stay put.

The move heuristic is greedy, so moving the last item to the front marks every other item as moved, while moving the first item to the end marks only that item. It is still linear, and in React Native the actual reordering of native views is done once per commit by Fabric's mount instructions.

### Why index keys break

Using the array index as a key means "the item at position 2 is the same as the item that used to be at position 2". When the list is only appended to and never reordered, that is true. When you insert at the top, delete, sort or filter, it is false:

| Render | Data | Key 0 | Key 1 | Key 2 |
| --- | --- | --- | --- | --- |
| Before | `[Ana, Ben, Cy]` | Ana row, state "draft: hi" | Ben row | Cy row |
| After inserting Zoe at the top | `[Zoe, Ana, Ben, Cy]` | **Zoe** data, but the fiber that had Ana's state "draft: hi" | Ana data, Ben's fiber | Ben data, Cy's fiber; Cy gets a new fiber at key 3 |

React sees keys 0 to 2 unchanged and updates their props. Every row re-renders with a different item, and any state inside a row (text typed in a `TextInput`, an expanded flag, a checkbox, a running animation, a loaded image) stays at the index and is now attached to the wrong item. Only the last row is "new". The visible bugs: the wrong row looks selected, a draft reply appears under a different message, swipe-to-delete animates the wrong row.

Random keys (`Math.random()`, `crypto.randomUUID()` in render) are worse: every render has new keys, so every row is unmounted and remounted every time, losing all state and recreating all native views.

The right key is a stable id from the data. If the data has none, create ids when the data enters the app (for example when you parse an API response or create a local draft), not during render.

### Fiber: what problem it solved

Before React 16, the "stack reconciler" walked the tree recursively. Once a render started it had to finish, because the work lived on the JavaScript call stack. A big update could block the thread for tens of milliseconds, and urgent work like responding to a touch had to wait behind it.

Fiber replaced the recursion with an explicit linked tree of work units, so React controls the traversal itself:

- It can **stop** after any fiber, **yield** to let more urgent work run, and **resume** later.
- It can **prioritise**: an update from a press can interrupt a background update.
- It can **throw away** an in-progress render and start again with newer state, because nothing was committed.
- It can render a new version of a subtree in the background while the old one stays on screen (transitions, Suspense, `<Activity>`).

### The fiber node

A fiber is an object with (among others):

| Field | Meaning |
| --- | --- |
| `type`, `key` | The component function or host type, and the key: the identity used in reconciliation |
| `child`, `sibling`, `return` | First child, next sibling, parent: a singly linked tree you can walk without recursion |
| `stateNode` | For host fibers, the host instance (in React Native, the Fabric shadow node handle); for class components, the instance |
| `pendingProps`, `memoizedProps` | Props for this render and from the last committed render |
| `memoizedState` | For function components, the head of the hook linked list |
| `updateQueue` | Pending updates and, for function components, the effect list |
| `flags`, `subtreeFlags` | What the commit must do here or below: placement, update, deletion, ref, effects |
| `lanes`, `childLanes` | Priorities of pending work on this fiber and in its subtree |
| `alternate` | The other version of this fiber (see double buffering) |

```mermaid
flowchart TD
  App["App fiber"] -->|child| Nav["Navigator fiber"]
  Nav -->|child| Header["Header fiber"]
  Header -->|sibling| List["List fiber"]
  List -->|child| Row1["Row key a"]
  Row1 -->|sibling| Row2["Row key b"]
  Row2 -->|return| List
  List -->|return| Nav
```

### Double buffering

React keeps two fiber trees:

- **current**: what is committed and on screen.
- **work-in-progress**: the tree being built during render.

Each fiber's `alternate` points to its counterpart. During render React clones current fibers into work-in-progress fibers (reusing the alternate object when it exists, to avoid allocation), applies updates, and marks flags. At commit, the root's pointer swaps: work-in-progress becomes current. If a render is abandoned, current was never touched, so the UI stays consistent. This is the same "build the next frame off-screen, then swap" idea as double-buffered graphics, and as Fabric's immutable shadow trees.

### The work loop: begin and complete

Render processes fibers depth-first:

- **`beginWork(fiber)`** on the way down: compare with current, bail out if nothing changed in this subtree (`lanes` and `childLanes` empty, props identical), otherwise call the component or process the host props and reconcile its children. Returns the first child to work on next.
- **`completeWork(fiber)`** on the way up, when a fiber has no more children to process: for host components, create or update the host instance. In React Native this calls into Fabric's `UIManager` to create a new shadow node or clone the existing one with new props or children. It also bubbles `subtreeFlags` up.

In concurrent mode the loop checks `shouldYield()` between fibers. On the web React's scheduler yields roughly every 5 milliseconds. React Native's runtime scheduler yields only when another task is waiting, such as a touch event from the native side, handles it and then continues.

### Commit: synchronous and in phases

Commit is never interrupted, because a half-applied UI would be inconsistent. It runs in sub-phases:

1. **Before mutation**: read state that must be captured before changes (for example `getSnapshotBeforeUpdate` in class components).
2. **Mutation**: host changes, deletion cleanups, layout effect cleanups, ref detachment. In React Native the host changes are part of building the new shadow tree, which is handed to Fabric with `completeRoot`.
3. **Layout**: attach refs, run `useLayoutEffect` setups and class `componentDidMount`/`componentDidUpdate`.
4. **Passive effects**: `useEffect` cleanups and setups, scheduled after the commit (covered in the useEffect topic).

Fabric then takes the new shadow tree, computes layout with Yoga, and diffs it against the mounted tree; the UI thread applies the resulting mount instructions. So in React Native there are **two diffs**: React's reconciliation of elements against fibers, which decides what changed in your component tree, and Fabric's diff of shadow trees, which decides which native view operations to perform. The second is covered in the Fabric renderer and Yoga topic.

```mermaid
sequenceDiagram
  participant JS as JS thread
  participant R as Reconciler
  participant F as Fabric C++
  participant UI as UI thread
  JS->>R: setState schedules work in a lane
  R->>R: render phase, beginWork and completeWork, may yield
  R->>F: completeWork creates or clones shadow nodes
  R->>F: commit, completeRoot with new shadow tree
  F->>F: Yoga layout and tree diff
  F->>UI: mount instructions
  UI->>UI: update native views
```

### Lanes and priorities

A **lane** is a bit in a 31-bit mask that represents a priority. Each update gets a lane; fibers record pending lanes; React picks the highest-priority lanes to render next, and can batch several lanes into one render.

| Source of the update | Lane family | Behaviour |
| --- | --- | --- |
| Discrete events: press, key press, focus | Sync lane | Rendered synchronously, not interruptible |
| Continuous events on the web: scroll, drag, pointer move | Input continuous lane | High priority, can batch frequent updates |
| Updates outside events: timers, network callbacks; in React Native also `onScroll` | Default lane | Normal priority |
| `startTransition`, `useTransition`, `useDeferredValue` | Transition lanes | Interruptible, can be abandoned when urgent work arrives |
| Suspense retries | Retry lanes | Re-render after data arrives |
| `<Activity mode="hidden">` and offscreen work | Offscreen and idle lanes | Lowest priority |

In React Native, the event priority comes from the native event: Fabric tags each event when it dispatches it to JavaScript. A `Pressable` press is discrete and gets the sync lane; in React Native 0.89 `onScroll` and `onTouchMove` get the default lane, and on Android so does `onChangeText`. Transitions and concurrent features are covered in the concurrent React, Suspense and React 19 topic.

Lanes also explain **starvation protection**: a low-priority lane that keeps being interrupted is eventually marked expired and rendered synchronously, so transitions cannot be postponed forever.

### Bailouts in the tree

React does not re-render the whole app on every update. When a setter runs, React marks that fiber's lanes and the `childLanes` of all its ancestors. During render, for a fiber with no pending work in itself or its subtree and identical props (`oldProps === newProps`, a reference check), `beginWork` bails out and reuses the existing subtree without calling any components. That is why:

- An update deep in the tree only renders from the component that changed downward.
- Elements passed as `children` from a parent that did not render are the same objects, so the props are identical and React skips them.
- `memo` changes the check for a component from "same props object" to "shallowly equal props".

## Code examples

### Index keys in a list with local state

```tsx
import { useState } from 'react';
import { Button, FlatList, Text, TextInput, View } from 'react-native';

type Contact = { id: string; name: string };

function ContactRow({ contact }: { contact: Contact }) {
  // Local state: an unsent note for this contact.
  const [note, setNote] = useState('');
  return (
    <View style={{ padding: 12, gap: 4 }}>
      <Text>{contact.name}</Text>
      <TextInput value={note} onChangeText={setNote} placeholder="Note" />
    </View>
  );
}

export function Contacts({ initial }: { initial: Contact[] }) {
  const [contacts, setContacts] = useState(initial);

  const addAtTop = () =>
    setContacts((prev) => [{ id: String(Date.now()), name: 'New contact' }, ...prev]);

  return (
    <View style={{ flex: 1 }}>
      <Button title="Add at top" onPress={addAtTop} />
      <FlatList
        data={contacts}
        // Bug: index keys. After "Add at top", each note stays at its index
        // and appears under a different contact.
        // keyExtractor={(_, index) => String(index)}

        // Correct: identity comes from the data.
        keyExtractor={(item) => item.id}
        renderItem={({ item }) => <ContactRow contact={item} />}
      />
    </View>
  );
}
```

`FlatList` uses the key from `keyExtractor` (or `item.key`, or `item.id` by default) for exactly the same purpose. FlashList recycles row components for different items, which changes the rules for local state in rows; that is covered in the lists topic.

### Resetting state with a key

```tsx
type ChatScreenProps = { conversationId: string };

export function ChatScreen({ conversationId }: ChatScreenProps) {
  // When the conversation changes, the composer must not keep the previous draft,
  // scroll position, or reply-to selection. A key resets all of it at once.
  return (
    <View style={{ flex: 1 }}>
      <MessageList conversationId={conversationId} />
      <Composer key={conversationId} conversationId={conversationId} />
    </View>
  );
}
```

### Keeping state across a branch on purpose

```tsx
// The video player keeps its playback position when the layout switches between
// portrait and landscape, because it stays the same type at the same position.
function PlayerScreen({ isLandscape }: { isLandscape: boolean }) {
  return (
    <View style={{ flex: 1, flexDirection: isLandscape ? 'row' : 'column' }}>
      <VideoPlayer source={source} />
      {isLandscape ? null : <Comments />}
    </View>
  );
}

// This version remounts the player on rotation: the wrapper type changes from View to
// ScrollView, so React discards everything under it, including native player views.
function PlayerScreenBad({ isLandscape }: { isLandscape: boolean }) {
  return isLandscape ? (
    <View style={{ flex: 1 }}>
      <VideoPlayer source={source} />
    </View>
  ) : (
    <ScrollView>
      <VideoPlayer source={source} />
      <Comments />
    </ScrollView>
  );
}
```

### Keyed fragments

```tsx
import { Fragment } from 'react';

// Each item renders two siblings. The short <></> syntax cannot take a key,
// so use Fragment explicitly.
function Glossary({ terms }: { terms: { id: string; term: string; meaning: string }[] }) {
  return (
    <View>
      {terms.map((t) => (
        <Fragment key={t.id}>
          <Text style={{ fontWeight: '700' }}>{t.term}</Text>
          <Text>{t.meaning}</Text>
        </Fragment>
      ))}
    </View>
  );
}
```

### A component type that changes every render

```tsx
// Bug: `Field` is a new function on every render of `CheckoutForm`.
function CheckoutForm() {
  const [address, setAddress] = useState('');
  const Field = ({ label }: { label: string }) => (
    <TextInput placeholder={label} value={address} onChangeText={setAddress} />
  );
  // Each keystroke: new Field type, old TextInput unmounted, keyboard dismissed.
  return <Field label="Address" />;
}

// Fix: a stable type at module level.
function Field({ label, value, onChangeText }: { label: string; value: string; onChangeText: (t: string) => void }) {
  return <TextInput placeholder={label} value={value} onChangeText={onChangeText} />;
}
```

## Pitfalls and interview traps

> [!TRAP]
> "Keys are a performance optimisation." They are first a correctness tool: they decide which state belongs to which item. Wrong keys show the right data with the wrong state (focus, typed text, toggles, animations). The performance benefit is secondary.

> [!TRAP]
> Index keys in lists that can insert, delete, sort or filter. State stays at the index while the data moves. It looks fine in a demo where nobody types into rows and breaks in production.

> [!WARNING]
> Generating keys during render (`key={Math.random()}`, `key={uuid()}`). Every render remounts every row: all native views are recreated, images reload, inputs lose focus and lists stutter. Generate ids when the data is created.

> [!TRAP]
> "React re-renders the whole tree on every state change." It renders from the component whose state changed downward, and bails out of subtrees with no pending work and identical props. Everything above and beside is untouched.

> [!TRAP]
> Changing a wrapper type based on a condition (`isLoading ? <View>{content}</View> : <ScrollView>{content}</ScrollView>`) and expecting `content` to keep its state. A different parent type means the whole subtree remounts.

> [!WARNING]
> Duplicate keys among siblings. React warns, and behaviour is undefined: items can be duplicated or dropped during updates. This often comes from APIs that return the same item on two pages of pagination; dedupe by id when merging pages.

> [!TRAP]
> "Fiber makes React multi-threaded." Fiber is still single-threaded on the JavaScript thread. It makes rendering interruptible and prioritised, by yielding between units of work, not parallel.

> [!TRAP]
> "Concurrent rendering means commits can be interrupted." Only the render phase can be interrupted. Commit is always synchronous, so the UI never shows a half-applied update.

## Interview questions

### Q1. What is reconciliation?

Reconciliation is how React turns "here is the new element tree" into "here are the minimal changes to make". After a component renders, React compares each new element with the fiber at the same position from the previous render. If the type and key match, it keeps the fiber, with its state and host view, and updates props. If they differ, it unmounts the old subtree and mounts a new one. For lists it uses keys to match items regardless of position.

The comparison is a linear-time heuristic rather than an optimal tree diff, based on two assumptions: different types produce different trees, and keys identify stable items. In React Native the output of reconciliation is a new Fabric shadow tree, and Fabric performs its own diff to produce native view operations.

### Q2. Why do lists need keys, and why is the index a bad key?

Without keys React matches list children by position, and the index as a key is the same thing written explicitly. That is correct only if items never move. When you insert at the top, delete, sort or filter, the item at index 2 is a different item than before, but React keeps the fiber at key 2, so that fiber's state, such as typed text, a selection, an expanded flag or an animation, now belongs to a different item. The rows also all re-render with new props, so you lose the performance benefit as well.

A stable key from the data, usually an id, lets React know that the item with id `42` moved from position 2 to 3: it keeps its fiber and state, and React only marks a move. Index keys are acceptable only for static lists that never change order or length in the middle.

### Q3. What renders after the button is pressed, assuming the user typed "hello" in the first row's input?

```tsx
const [items, setItems] = useState(['A', 'B']);
// ...
<Button title="Add" onPress={() => setItems((prev) => ['Z', ...prev])} />
{items.map((label, index) => (
  <Row key={index} label={label} />
))}

function Row({ label }: { label: string }) {
  const [text, setText] = useState('');
  return (
    <View>
      <Text>{label}</Text>
      <TextInput value={text} onChangeText={setText} />
    </View>
  );
}
```

The rows show labels Z, A, B, and the input under **Z** contains "hello". The inputs under A and B are empty.

React matches by key, which is the index. Keys 0 and 1 exist before and after, so those fibers are kept and receive new labels: key 0 gets "Z", key 1 gets "A". The `text` state "hello" lives in the key 0 fiber, so it now appears under Z. Key 2 is new, so a fresh `Row` mounts with label B and empty text. With `key={label}` (or a real id), the "A" row would keep "hello" and a new empty row would appear at the top.

### Q4. How do you reset a component's state deliberately?

Change its key. A different key at the same position means a different component to React, so it unmounts the old one, which runs its effect cleanups and destroys its state, and mounts a new one from scratch. `<ProfileForm key={userId} userId={userId} />` guarantees that switching users never leaks a draft from the previous one.

This is better than resetting in an effect, which first renders with the old state and then again with the reset state, and better than adding an imperative `reset()` method. The cost is that the whole subtree is recreated, including native views, so I key the smallest component that holds the state that must reset, not the whole screen.

### Q5. Why does this `Counter` keep its count when `isAdmin` changes in one version and reset in the other?

```tsx
// Version A
{isAdmin ? <Counter title="Admin" /> : <Counter title="User" />}

// Version B
{isAdmin && <Counter title="Admin" />}
{!isAdmin && <Counter title="User" />}
```

In version A there is one child slot, and it always holds a `Counter`. Flipping `isAdmin` changes only the `title` prop, so React keeps the same fiber and the count survives. In version B there are two slots: the first holds a `Counter` or `false`, the second holds `false` or a `Counter`. Flipping the condition empties one slot, unmounting that `Counter`, and fills the other, mounting a new one with fresh state.

Identity is position plus type plus key, and `false` and `null` still occupy a position. If I wanted version A to reset, I would add different keys to the two branches. If I wanted version B to keep state, I would restructure it as version A.

### Q6. What is Fiber and what problem did it solve?

Fiber is React's reconciliation engine since React 16, and the name of its unit of work: one fiber per element instance, linked as a tree with child, sibling and parent pointers. The old reconciler walked the tree with recursion, so once rendering started it had to run to the end on the call stack and could block the thread for a long time.

With fibers React drives the traversal itself in a loop. It can stop after any fiber, yield to more urgent work, resume later, or throw a half-finished render away and restart with newer state. Each fiber also records pending work by priority, which enables lanes, transitions, Suspense and `<Activity>`. In React Native that matters because the JavaScript thread also handles touch events and animations driven from JavaScript; an interruptible render keeps those responsive during a large update.

### Q7. What does double buffering mean in React?

React keeps two versions of the fiber tree: `current`, which matches what is on screen, and `work-in-progress`, which is being built during a render. Each fiber links to its counterpart through `alternate`. During render React works only on the work-in-progress tree, reusing alternate objects to avoid allocations. At the end of a successful commit the root swaps its pointer, so work-in-progress becomes current.

The benefit is consistency: if a render is interrupted or abandoned, `current` was never modified, so the UI and the committed state are untouched. Fabric applies the same principle to shadow trees: it builds a new immutable tree and swaps it in atomically, which is what makes concurrent rendering safe on native.

### Q8. Which phase of React rendering can be interrupted, and why not the other?

Only the render phase. Render is pure: it computes a new tree without touching the host, so React can pause it, resume it, or discard it without anyone noticing. The commit phase mutates the host (in React Native, hands a new shadow tree to Fabric), attaches refs and runs layout effects. If it stopped halfway, the screen would show part of the update and refs or effects could see an inconsistent tree, so commit always runs synchronously to completion.

This is also why render must be pure and effects must go in the commit phase: code in render can run several times for one visible update, while effects run exactly once per commit.

### Q9. What are lanes?

Lanes are React's priority model: each pending update is tagged with a lane, a bit in a 31-bit mask. Discrete input like a press gets the sync lane, continuous input like dragging gets an input continuous lane on the web, normal updates, and scroll events in React Native, get the default lane, `startTransition` updates get transition lanes, and offscreen work gets the lowest lanes. Fibers record the lanes of their pending updates and the lanes in their subtree.

When React picks work, it chooses the highest-priority lanes, can render several lanes together, and can interrupt a lower-lane render when a higher-lane update arrives. Bitmasks make these operations (merge, check, remove) cheap. Lanes replaced the earlier expiration-time model because they can express batches of independent priorities, which transitions need. Starved lanes eventually expire and render synchronously, so low-priority work is not postponed forever.

### Q10. In React Native, how many diffs happen between a state change and a native view update?

Two. First, React's reconciliation compares new elements with fibers to decide which components render and which host components need creating, updating or deleting. During that work React calls Fabric to create or clone shadow nodes, so the result of the commit is a new immutable shadow tree in C++.

Second, Fabric computes layout with Yoga and diffs the new shadow tree against the previously mounted one, producing a list of mount instructions, such as create view, update props, insert, remove, which run on the UI thread. Fabric's diff works on host nodes only, after view flattening removes layout-only views. Understanding both explains why a re-render with identical output costs JavaScript time but no native work.

### Q11. What happens when you change a parent element's type but keep the same children?

React discards the entire subtree under the old parent. The rule "different types produce different trees" means React does not look inside: it unmounts every descendant, runs their effect cleanups, destroys their native views, and mounts new ones with fresh state, even if the children are identical elements.

In React Native this shows up when code switches a container between `View` and `ScrollView` or `KeyboardAvoidingView` based on a condition: inputs lose focus, videos restart, images reload. The fix is to keep the container type stable and change its props instead, for example `scrollEnabled`, or to move the stateful part outside the switching container.

### Q12. Why does React use heuristics instead of an optimal tree diff?

An optimal edit-distance algorithm for trees is far too expensive: around cubic time in the number of nodes, so a thousand-node screen would need on the order of a billion comparisons per update. React's heuristic is linear: compare level by level, treat a type change as a full replacement, and use keys to match siblings.

The heuristic is rarely wrong in ways that matter, because real UIs rarely move a subtree to a different parent or change an element's type while expecting its state to survive. When it is wrong, the result is extra work (a remount), not incorrect output. The developer stays in control through keys and stable types. The trade-off a senior engineer should mention is that the heuristic makes identity an explicit design decision: you have to think about keys and structure to get the state behaviour you want.

### Q13. What does this list reorder cost, and why?

```tsx
// Before: keys a, b, c, d, e (in order). After: e, a, b, c, d.
```

React's list algorithm walks the new list and tracks `lastPlacedIndex`, the highest old index among reused items so far. `e` is first, with old index 4, so `lastPlacedIndex` becomes 4. Then `a` (old index 0), `b` (1), `c` (2), `d` (3) all have old indexes lower than 4, so each is marked as moved. Four moves instead of one.

The reverse case, moving `a` to the end (`b, c, d, e, a`), marks only `a` as moved. The heuristic is greedy and linear rather than optimal. In practice this rarely matters for correctness, because keys keep state correct either way, and Fabric applies the resulting native view moves in one commit. It is worth knowing for very large keyed lists rendered outside a virtualised list, which is one more reason to use `FlatList` or FlashList for long lists.

### Q14. How do keys relate to `FlatList`'s `keyExtractor`?

They are the same concept. `FlatList` renders rows through a virtualised list, and each rendered row element gets a key from `keyExtractor(item, index)`, or from `item.key` or `item.id` if you do not provide one, falling back to the index. That key decides which row component instance, and therefore which state, belongs to which item as you scroll, insert or refresh.

Keys also matter for the list's internal bookkeeping, such as viewability tracking and cell measurement caches. FlashList is different: it recycles row components across items, so local state inside a row can leak to another item unless you reset it based on the item; that is covered in the lists topic.

### Q15. How does React avoid re-rendering the whole app when one component's state changes?

When a setter is called, React marks the lanes of that fiber and walks up to the root marking `childLanes` on each ancestor, so it knows which subtrees contain pending work. Rendering starts at the root, but for each fiber with no pending work of its own, no pending work below, and identical props (the same props object, because its parent did not render), `beginWork` bails out and reuses the existing child fibers without calling any component.

So in practice only the component that changed and its descendants render. Descendants that are elements created higher up, such as `children` passed into a wrapper, have identical props and also bail out. `memo` and the React Compiler extend the bail-out to components whose parent did render but whose props are shallowly equal.

### Q16. Your chat app shows a draft reply under the wrong conversation after the user switches chats. How do you debug and fix it?

The symptom is classic identity reuse: the composer component stays mounted at the same position with the same type while the `conversationId` prop changes, so its `useState` draft survives. I would confirm it in React DevTools by selecting the composer before and after switching: if it is the same instance with the same state, that is the cause.

The fix is to tie the composer's identity to the conversation: `<Composer key={conversationId} />`. Any state in it, the draft text, attachments, reply-to target, resets on switch. If product wants drafts preserved per conversation, the draft should not live in component state at all: I would move it to a store keyed by conversation id (Zustand or MMKV-backed persistence), and the keyed composer reads its draft from there on mount. The general lesson I would share with the team is that component state is per position and identity; data that belongs to a domain object should be keyed by that object, either with a React key or in a store.

### Q17. How do React's keys and identity compare with Flutter keys and SwiftUI view identity?

The models are very similar. Flutter's `Element` is kept when the new widget has the same `runtimeType` and `key`; React keeps a fiber when the new element has the same type and key. Flutter's `ValueKey(id)` and `ObjectKey` correspond to React's `key={id}`. SwiftUI's structural identity, a view's position in the `body` hierarchy including `if` branches, corresponds to React's position-based identity, and SwiftUI's explicit identity through `.id(x)` or `ForEach` ids corresponds to React keys. In all three, changing identity resets state, which is how you reset a view on purpose.

The differences: Flutter's `GlobalKey` can move an element and its state to a different parent; React has no equivalent, state never moves between parents. SwiftUI tracks fine-grained dependencies, so a state change re-evaluates only views that read it, while React re-renders from the changed component down unless memoised. And React Native adds the Fabric shadow tree as a third level, closer to Flutter's render objects.

### Q18. What changes when a team adopts concurrent features such as transitions? Which assumptions in existing code break?

Rendering becomes interruptible for those updates, so any code that assumed "render runs once per update" breaks. A component may render, be discarded, and render again with newer state, so side effects in render, such as logging, mutating module state or writing to refs, become visibly wrong. Strict Mode surfaces most of these in development, which is why I would enable it before adopting transitions.

The second assumption is that the screen always reflects the latest state immediately. With `startTransition`, the old UI stays on screen while the new one renders in the background, so the UI must handle "pending" states, and tests that assert immediately after an update may need to wait. Third, external mutable stores read during render can tear, showing different values in different components of the same render; that is why state libraries use `useSyncExternalStore`, which forces a synchronous re-render when it detects a mismatch. So my rollout plan would be: Strict Mode on, audit render purity, make sure state libraries use `useSyncExternalStore`, then use transitions for clearly non-urgent updates such as filtering a large list.

### Q19. Does a component's fiber persist when the screen navigates away?

It depends on the navigator, which is a good example of identity in practice. In a React Navigation stack, a screen you navigate away from by pushing another is still mounted: its fiber, state and native views stay alive under the new screen, and it receives blur and focus events. A screen popped off the stack is unmounted, so its fiber and state are destroyed. Tab navigators keep visited tabs mounted by default.

So "the user left the screen" does not mean "the component unmounted", which is why focus-based effects exist (`useFocusEffect`, covered in the React Navigation fundamentals topic). React 19.2's `<Activity mode="hidden">` gives the same "keep state but deprioritise and unmount effects" behaviour as a React primitive, and React Native supports it since 0.83.

## Problem solving

### Problem 1: Implement keyed list reconciliation

Given old and new arrays of keys, return which keys are inserted, deleted and moved, using React's `lastPlacedIndex` heuristic. For `old = ['a','b','c','d']` and `new = ['d','a','b','e']` the result should be `inserted: ['e']`, `deleted: ['c']`, `moved: ['a','b']`.

#### Solution

```typescript
type Diff = { inserted: string[]; deleted: string[]; moved: string[] };

export function reconcileKeys(oldKeys: string[], newKeys: string[]): Diff {
  // Map pass: old key -> old index, like React's existingChildren map.
  const oldIndex = new Map(oldKeys.map((key, index) => [key, index]));
  const inserted: string[] = [];
  const moved: string[] = [];
  let lastPlacedIndex = 0;

  for (const key of newKeys) {
    const previous = oldIndex.get(key);
    if (previous === undefined) {
      inserted.push(key); // no old fiber: create
      continue;
    }
    oldIndex.delete(key); // reused: remove from the map
    if (previous < lastPlacedIndex) {
      moved.push(key); // appears after something that was further right before
    } else {
      lastPlacedIndex = previous; // stays in place
    }
  }

  // Whatever is left in the map was not reused: delete.
  const deleted = [...oldIndex.keys()];
  return { inserted, deleted, moved };
}

// d has old index 3, so lastPlacedIndex = 3; a (0) and b (1) are below it: moved.
console.log(reconcileKeys(['a', 'b', 'c', 'd'], ['d', 'a', 'b', 'e']));
// { inserted: ['e'], deleted: ['c'], moved: ['a', 'b'] }
```

React's real implementation first walks both lists in order while keys match (a fast path for appends and in-place updates), then falls back to this map approach. It works on fibers rather than strings, and it marks flags (`Placement`, `ChildDeletion`) that the commit phase executes.

### Problem 2: Keep the player alive

A video screen remounts its player, restarting playback, whenever the user toggles "theatre mode". Explain why and fix it without changing the player component.

```tsx
function VideoScreen({ video }: { video: Video }) {
  const [theatre, setTheatre] = useState(false);
  if (theatre) {
    return (
      <View style={styles.theatre}>
        <Player source={video.url} />
      </View>
    );
  }
  return (
    <ScrollView>
      <Player source={video.url} />
      <Details video={video} />
      <Button title="Theatre mode" onPress={() => setTheatre(true)} />
    </ScrollView>
  );
}
```

#### Solution

The root element type changes between `View` and `ScrollView`, so React discards the whole subtree, including `Player` and its native video view, and mounts a new one. Keep a stable structure: the player at the same position under the same parent type, and change only styles and siblings.

```tsx
function VideoScreen({ video }: { video: Video }) {
  const [theatre, setTheatre] = useState(false);
  return (
    <View style={styles.fill}>
      {/* Same type, same position in both modes: the Player fiber and native view survive. */}
      <View style={theatre ? styles.theatre : styles.inline}>
        <Player source={video.url} />
      </View>
      {theatre ? (
        <Button title="Exit theatre" onPress={() => setTheatre(false)} />
      ) : (
        <ScrollView style={styles.fill}>
          <Details video={video} />
          <Button title="Theatre mode" onPress={() => setTheatre(true)} />
        </ScrollView>
      )}
    </View>
  );
}
```

The scrollable details now live in a sibling `ScrollView`, so the player no longer scrolls with them. If product requires the player inside the scroll content, keep the `ScrollView` in both modes and use `scrollEnabled={!theatre}` instead of swapping types.

### Problem 3: Dedupe paginated data before rendering

An infinite feed merges pages from an API with `setPosts((prev) => [...prev, ...page])`. Users report rows flickering and the wrong post showing as liked after scrolling. Logs show React's duplicate key warning. Fix it.

#### Solution

The API returns some posts on two consecutive pages (new posts shift the offset), so two rows share a key. With duplicate keys React's matching is undefined: rows can be reused for the wrong item or dropped. Merge by id so each key is unique, keeping the newest version of a post:

```typescript
type Post = { id: string; updatedAt: number; liked: boolean };

export function mergePages(existing: Post[], page: Post[]): Post[] {
  const byId = new Map(existing.map((p) => [p.id, p]));
  const appendedIds: string[] = [];
  for (const post of page) {
    const current = byId.get(post.id);
    if (!current) {
      appendedIds.push(post.id);
      byId.set(post.id, post);
    } else if (post.updatedAt > current.updatedAt) {
      byId.set(post.id, post); // newer data replaces in place, order unchanged
    }
  }
  // Keep the original order, then append new ids.
  return [...existing.map((p) => p.id), ...appendedIds].map((id) => byId.get(id)!);
}

// setPosts((prev) => mergePages(prev, page));
```

The lasting fix is cursor-based pagination on the server, so pages do not overlap, and a server-state library that normalises items by id (covered in the TanStack Query and networking topics).

## Recap

- Reconciliation compares new elements with existing fibers in linear time: different type means remount, same type means update, keys match siblings.
- State belongs to a position identified by type and key. Same type and key at the same position keeps state; changing either resets it. `null` and `false` still occupy positions.
- Keys are for correctness first: index keys move state to the wrong items when lists insert, delete, sort or filter; random keys remount everything. Use stable ids created with the data.
- Change a `key` to reset a component deliberately; keep container types stable to preserve state.
- Fiber is a linked tree of work units (`child`, `sibling`, `return`) with hooks, flags and lanes, double-buffered through `alternate`.
- Render is interruptible and yields between fibers when other work is waiting (on the web about every 5 ms); commit is synchronous in phases (before mutation, mutation, layout), then passive effects.
- Lanes are priority bits: discrete input is sync, continuous input on the web is high, scroll in React Native is default, transitions are interruptible, offscreen is lowest; starved lanes expire.
- Bailouts: pending-work flags plus identical props let React skip whole subtrees; `memo` and the React Compiler extend this.
- React Native has two diffs: React's reconciliation produces a new Fabric shadow tree, and Fabric diffs shadow trees to produce native mount instructions on the UI thread.
