---
title: State & the Render Cycle
summary: How useState stores values on a fiber, what trigger, render and commit mean in React Native, why state is a snapshot, how batching and updater functions work, and exactly when React re-renders and when it does not.
level: core
tags: [react, react-native, state, usestate, rendering, batching, immutability, strict-mode]
checked: 2026-12-23
---

## Overview

Someone changes the app language from English to Urdu, and every screen switches at once. The next day the same account opens on a tablet in English. They choose Turkish on the phone, and now the tablet shows Urdu. The server is always one choice behind.

```tsx
function chooseLanguage(code: string) {
  setLanguage(code);
  api.saveSettings({ language });
}
```

The setter did its job, and the phone shows the right language. But `language` on the next line is still the constant from the render that created this function, so the old value went to the server. Sending `code` fixes it.

**State** is data a component remembers between renders and that, when changed, makes React render the component again. The `useState` hook returns the current value and a **setter**. Calling the setter asks React to schedule a new render in which the hook returns the new value.

- **Render is a function call.** React calls your component again; the new elements describe the new UI.
- **State is a snapshot.** Inside one render, every state value is a constant.
- **Updates are queued and batched.** Several setter calls in the same event become one render. Since React 18 this is also true inside timers, promises and native callbacks.
- **React re-renders a component when** its state changes, its parent re-renders, or a context it reads changes. Changing a ref, mutating an object in place or setting the same value does not count.

Expect "what does this print?", "why didn't my screen update?" and "why does my component render twice?" (Strict Mode). A senior answer also explains render versus commit, where the commit ends with Fabric mounting native views on the UI thread.

> [!NOTE]
> **Coming from Flutter or iOS:** the closest things are `setState` in a Flutter `StatefulWidget` and `@State` in SwiftUI. Unlike Flutter, you do not mutate fields: you pass a **new value**, and React compares it with the old one by reference. Unlike SwiftUI's Observation, React does not track what your render read; a state change re-renders the whole component and, by default, its children.

## How it works under the hood

### Where state lives

A function component is called from scratch on every render, so its local variables disappear between calls. State survives because it is stored on the component's **fiber** (React's internal node for that component at that position in the tree). Each fiber has a linked list of hooks, in call order. On the first render `useState(initial)` creates a hook entry holding the value and an update queue. On later renders React walks the same list in the same order and returns the stored value for each hook.

This is why hooks must be called in the same order on every render, never inside conditions or loops: the only way React knows which state belongs to which `useState` call is its position in that list. The rules of hooks are covered in the custom hooks topic.

It also explains why state is tied to **position in the tree**: if the component unmounts, or React decides it is a different component at that position (different type or key), the fiber and its state are discarded. That is covered in the reconciliation, keys and Fiber topic.

### Trigger, render, commit

Every update in React goes through the same three steps. In React Native there is a fourth one, mounting, done by Fabric.

```mermaid
flowchart LR
  A["Trigger: setState, initial mount, context change"] --> B["Render: call components, build new fiber tree"]
  B --> C["Commit: apply changes, run layout effects"]
  C --> D["Mount: Fabric applies changes to native views on the UI thread"]
  D --> E["Passive effects run, useEffect"]
```

1. **Trigger.** Something schedules work: the initial `AppRegistry` render, a state setter, a `useSyncExternalStore` subscription, or a context value change. The setter adds an update object to that hook's queue, gives it a priority (a **lane**, covered in the reconciliation topic), and marks the fiber and its ancestors as having pending work. Nothing renders yet.
2. **Render.** React walks the tree from the root, skipping subtrees with no pending work, and calls each component that needs to render. For each `useState`, it processes the queued updates to compute the new value. The output is a new tree of fibers marked with what changed. This phase is **pure** and **interruptible** for non-urgent updates: React can pause it, throw it away and start again. Nothing is visible yet.
3. **Commit.** React applies the changes in one synchronous pass. In React Native, the host changes become a new immutable **shadow tree** in Fabric's C++ layer, which Yoga lays out. Refs are attached and layout effects (`useLayoutEffect`) run here.
4. **Mount.** Fabric diffs the new shadow tree against the previously mounted one (on iOS on the main thread, on Android currently on the thread that committed), and the **UI thread** applies the minimal set of view operations to the native views. Then the user sees the change. Passive effects (`useEffect`) usually run after that, without blocking the frame; for an update caused by a discrete event such as a press, React may run them right at the end of the commit.

Two consequences matter in interviews: "render" does not mean "touched native views" (a render that produces the same output changes nothing on screen), and calling a component is cheap compared with creating native views, which is why React is comfortable re-rendering often.

### State is a snapshot

Each render is a function call with its own constant props and state. Event handlers and effects created during that render close over those constants.

```tsx
function Counter() {
  const [count, setCount] = useState(0);

  function onPress() {
    setCount(count + 1);
    // Still the value from this render's snapshot.
    console.log(count); // 0 on the first press
    setTimeout(() => {
      // The timeout closure belongs to the same render: still 0.
      console.log('later', count);
    }, 1000);
  }

  return <Pressable onPress={onPress}><Text>{count}</Text></Pressable>;
}
```

The setter changes what `useState` returns **next time React calls `Counter`**. It never reassigns the `count` constant in the current call. This is the root of "stale closure" bugs, which the scope and closures topic introduces and the useEffect topic handles in effects.

### The update queue and updater functions

A setter accepts either a **value** or an **updater function** `(prev) => next`. When React renders, it processes the queue in order:

- A value **replaces** the current result.
- An updater function is **called with the current result** and its return value becomes the result.

```tsx
// Inside one event handler, with count === 0:
setCount(count + 1); // queue: "replace with 1"
setCount(count + 1); // queue: "replace with 1" (count is still 0 in this snapshot)
setCount(count + 1); // queue: "replace with 1"
// Next render: 1

setCount((c) => c + 1); // queue: "c => c + 1"
setCount((c) => c + 1);
setCount((c) => c + 1);
// Next render: 0 -> 1 -> 2 -> 3

setCount(count + 5);    // "replace with 5"
setCount((c) => c + 1); // 5 -> 6
// Next render: 6

setCount((c) => c + 1); // 0 -> 1
setCount(42);           // replace with 42
// Next render: 42
```

Use the updater form whenever the next value depends on the previous one and several updates might be queued, or when the setter is called from a closure that might be stale (a timer, a subscription, an effect that does not list the state as a dependency). Updater functions must be pure: in Strict Mode React calls them twice in development.

Both forms in one press, and a timer that holds an old value:

```play
react-state-batch
```

### Batching

React does not render after each setter call. It collects all updates scheduled in the same task and renders once, which is called **batching**.

- **Before React 18** (legacy root), batching happened only inside React's own event handlers. Updates in `setTimeout`, promise callbacks or native event listeners rendered once per setter call, and React Native code used `unstable_batchedUpdates` to work around it.
- **Since React 18 with the concurrent root**, batching is **automatic** everywhere: event handlers, timeouts, promises, native module callbacks. React Native's New Architecture always uses the concurrent root, and since 0.82 the New Architecture is the only one, so every React Native app today has automatic batching. Since React Native 0.86, `unstable_batchedUpdates` is a no-op kept for compatibility.

```tsx
async function onRefresh() {
  setRefreshing(true);           // batched with nothing else yet: one render
  const data = await api.load(); // a new task resumes after the await
  setItems(data);                // these two are batched
  setRefreshing(false);          // together: one render
}
```

An `await` that waits for real work, such as a network call, ends the current batch, so the code above renders twice: once for `setRefreshing(true)` and once for the two updates after the await.

### Bailing out: when a setter does not re-render

When you call a setter with a value that is identical to the current state, compared with `Object.is`, React skips re-rendering that component's children and does not commit. React may still call the component function once before it can be sure ("eager" bailout works only when the fiber has no other pending work), so do not use render counts to test this. The rule you can rely on: an identical value causes no commit and no child re-renders.

`Object.is` is reference equality for objects. That is why **mutating state in place does nothing**:

```tsx
const [todos, setTodos] = useState<Todo[]>([]);

function addTodoWrong(todo: Todo) {
  todos.push(todo);  // mutates the current array
  setTodos(todos);   // same reference: Object.is says "unchanged", nothing renders
}

function addTodoRight(todo: Todo) {
  setTodos((prev) => [...prev, todo]); // new array, new reference: re-render
}
```

### Immutability patterns

Treat state as read-only and produce new objects for changes. The common shapes:

| Change | Immutable form |
| --- | --- |
| Add to array | `[...prev, item]` or `[item, ...prev]` |
| Remove from array | `prev.filter((x) => x.id !== id)` |
| Update an item | `prev.map((x) => (x.id === id ? { ...x, done: !x.done } : x))` |
| Sort or reverse | `[...prev].sort(compare)`, or the ES2023 copying methods `prev.toSorted(compare)` and `prev.toReversed()` |
| Update a field | `{ ...prev, name }` |
| Update a nested field | `{ ...prev, address: { ...prev.address, city } }` |

Unlike class components' `this.setState`, the `useState` setter **does not merge** objects. `setForm({ email })` replaces the whole object and drops the other fields: write `setForm((f) => ({ ...f, email }))`. For deep structures, Immer (used inside Redux Toolkit, and usable directly through `use-immer`) lets you write mutating code against a draft and produces a new object for you.

Immutability is not a style preference: it is how React, `memo`, `useMemo` dependencies, the React Compiler and every selector-based state library detect change cheaply, by comparing references.

### When React re-renders, and when it does not

A component renders when:

1. **Its own state changed** (a setter with a different value).
2. **Its parent rendered.** By default React renders all children of a component that rendered, whether or not their props changed. `memo` (or the React Compiler) lets a child skip when its props are shallowly equal, covered in the memoisation and React Compiler topic.
3. **A context it reads changed**, covered in the context topic.
4. **An external store it subscribes to** (through `useSyncExternalStore`, which Redux, Zustand and others use) reports a change to the selected value.

It does **not** render when:

- A **ref** changes (`ref.current = x`).
- You **mutate** an object or array held in state and set the same reference.
- You call a setter with an **identical** value.
- A **module-level variable** or a plain object outside React changes.
- Its **parent's sibling** renders. Updates flow down from the component whose state changed, never up or sideways.

There is one useful corollary: elements passed in from above are **not** re-created when a wrapper re-renders on its own state.

```tsx
function Collapsible({ children }: { children: ReactNode }) {
  const [open, setOpen] = useState(true);
  return (
    <View>
      <Pressable onPress={() => setOpen((o) => !o)}>
        <Text>{open ? 'Hide' : 'Show'}</Text>
      </Pressable>
      {open && children}
    </View>
  );
}

// ExpensiveChart was created by Screen's render, so when only Collapsible's state
// changes, React sees the same element object and does not render ExpensiveChart again.
function Screen() {
  return (
    <Collapsible>
      <ExpensiveChart />
    </Collapsible>
  );
}
```

### Initial state and lazy initialisation

The argument to `useState` is used only on the first render; later renders ignore it. If computing it is expensive, pass a function, and React calls it only once:

```tsx
// Runs parseLargeJson on every render, then throws the result away after the first.
const [config, setConfig] = useState(parseLargeJson(raw));

// Runs once.
const [config, setConfig] = useState(() => parseLargeJson(raw));
```

The same fact is behind a classic bug: copying a prop into state (`useState(props.user.name)`) captures only the first value. When the prop changes, the state does not follow. Either use the prop directly, derive from it during render, or reset the component with a `key` (covered in the reconciliation topic).

### Strict Mode double rendering

When the app is wrapped in `<StrictMode>`, React in development:

- Calls each component function **twice** per render and uses one result, to expose impure render logic.
- Calls `useState`, `useMemo` and `useReducer` initialisers and updater functions twice.
- Runs every effect's setup, cleanup and setup again on mount (covered in the useEffect topic).

In React 19, the second render reuses the `useMemo` and `useCallback` results of the first, so their identity stays the same. The work is still done twice: in Strict Mode `useMemo` calls its calculation two times and keeps one result. None of this happens in production builds. If a counter jumps by two in development, the code is impure: typically a mutation inside an updater (`setCart((c) => { c.items.push(x); return { ...c }; })`) that runs twice on the same array.

## Code examples

### Forms with object state

```tsx
import { useState } from 'react';
import { Button, Text, TextInput, View } from 'react-native';

type SignUpForm = { name: string; email: string; acceptsMarketing: boolean };

const initialForm: SignUpForm = { name: '', email: '', acceptsMarketing: false };

export function SignUpScreen({ onSubmit }: { onSubmit: (form: SignUpForm) => void }) {
  const [form, setForm] = useState<SignUpForm>(initialForm);

  // A typed helper: updates one field, keeps the rest (no automatic merge in useState).
  function update<K extends keyof SignUpForm>(key: K, value: SignUpForm[K]) {
    setForm((prev) => ({ ...prev, [key]: value }));
  }

  // Derived values are computed during render, not stored in state.
  const isValid = form.name.trim().length > 1 && /\S+@\S+\.\S+/.test(form.email);

  return (
    <View style={{ gap: 12, padding: 16 }}>
      <TextInput value={form.name} onChangeText={(t) => update('name', t)} placeholder="Name" />
      <TextInput
        value={form.email}
        onChangeText={(t) => update('email', t)}
        placeholder="Email"
        keyboardType="email-address"
        autoCapitalize="none"
      />
      <Text onPress={() => update('acceptsMarketing', !form.acceptsMarketing)}>
        {form.acceptsMarketing ? 'Subscribed' : 'Not subscribed'}
      </Text>
      <Button title="Create account" disabled={!isValid} onPress={() => onSubmit(form)} />
    </View>
  );
}
```

Larger forms usually move to `react-hook-form`, which keeps field values outside React state to avoid a render per keystroke; that is covered in the forms topic.

### A list with immutable updates

```tsx
type Todo = { id: string; title: string; done: boolean };

export function useTodos(initial: Todo[] = []) {
  const [todos, setTodos] = useState(initial);

  return {
    todos,
    add: (title: string) =>
      setTodos((prev) => [...prev, { id: crypto.randomUUID(), title, done: false }]),
    toggle: (id: string) =>
      setTodos((prev) => prev.map((t) => (t.id === id ? { ...t, done: !t.done } : t))),
    remove: (id: string) => setTodos((prev) => prev.filter((t) => t.id !== id)),
    clearDone: () => setTodos((prev) => prev.filter((t) => !t.done)),
  };
}
```

`crypto.randomUUID` is not available in every React Native setup; in practice an id comes from the server or a package such as `expo-crypto` or `react-native-get-random-values` with `uuid`. The point here is the immutable update shapes.

### Choosing the state shape

```tsx
// Avoid: three pieces of state that can contradict each other.
const [isLoading, setIsLoading] = useState(false);
const [error, setError] = useState<Error | null>(null);
const [data, setData] = useState<User | null>(null);

// Prefer: one discriminated union, impossible states cannot be represented.
type LoadState =
  | { status: 'idle' }
  | { status: 'loading' }
  | { status: 'error'; error: Error }
  | { status: 'success'; data: User };

const [state, setState] = useState<LoadState>({ status: 'idle' });

// Avoid: storing something you can compute.
const [fullName, setFullName] = useState(`${first} ${last}`); // goes stale

// Prefer: derive it during render.
const fullName = `${first} ${last}`;

// Avoid: storing a copy of a selected object (goes stale when the list updates).
const [selected, setSelected] = useState<Product | null>(null);

// Prefer: store the id, look up the object during render.
const [selectedId, setSelectedId] = useState<string | null>(null);
const selected = products.find((p) => p.id === selectedId) ?? null;
```

When transitions between states follow rules ("only go to success from loading"), `useReducer` makes them explicit; that is covered in the context and useReducer at scale topic.

### Seeing renders

```tsx
// A quick development-only helper to see when and why a component renders.
function useRenderLog(name: string, props: Record<string, unknown>) {
  const previous = useRef(props);
  useEffect(() => {
    const changed = Object.keys(props).filter((k) => !Object.is(props[k], previous.current[k]));
    console.log(`${name} committed`, changed.length ? `changed: ${changed.join(', ')}` : 'no prop changes');
    previous.current = props;
  });
}
```

In practice React DevTools does this better: enable "Highlight updates when components render" and use the Profiler's "Why did this render?" option, covered in the rendering performance topic.

## Pitfalls and interview traps

> [!TRAP]
> "`setCount` updates `count`." It does not. It schedules a render in which `useState` returns the new value. In the current function call `count` is a `const` and stays the old value, including inside timeouts and promises created by this render.

> [!TRAP]
> Calling `setCount(count + 1)` three times and expecting `+3`. All three read the same snapshot and queue "replace with 1". Use `setCount((c) => c + 1)` when the next value depends on the previous one.

> [!TRAP]
> Mutating state and setting the same reference: `list.push(x); setList(list)`. `Object.is(list, list)` is true, so React bails out and nothing updates. Even if something else causes a render, memoised children and effects comparing the array see "no change". Always produce a new array or object.

> [!WARNING]
> Assuming `useState` merges objects like class `setState`. `setForm({ email })` drops every other field. Spread the previous value in an updater.

> [!TRAP]
> Copying props into state: `const [name, setName] = useState(props.name)`. The initial value is read once, so later prop changes are ignored. Use the prop directly, derive what you need during render, or reset the component with `key`.

> [!WARNING]
> Calling a setter unconditionally during render (`setCount(count + 1)` in the component body) causes "Too many re-renders" because each render schedules another. Setting state during render is allowed only under a condition that stops it, for example the "adjust state when a prop changes" pattern, and even that is usually better replaced by deriving or by a `key`.

> [!TRAP]
> "My component renders twice, React is broken." That is Strict Mode in development calling the component twice to catch impurity. It does not happen in production. Fix the impurity it reveals instead of removing Strict Mode.

> [!TRAP]
> "A child re-renders only when its props change." By default, every child of a rendering component renders, whether props changed or not. Props comparison happens only with `memo` or the React Compiler.

## Interview questions

### Q1. What happens when you call a state setter?

The setter does not change any variable. It creates an update object (a value or an updater function), appends it to that hook's queue on the fiber, assigns it a priority lane based on where it was called (a press handler gets a high, discrete priority; a transition gets a lower one), and marks the fiber and its ancestors as having pending work. Then React schedules a render of the root.

Later, during the render, React calls the component again. When it reaches that `useState`, it processes the queue in order against the current value to compute the new state, and returns it. If the result is identical to the old value by `Object.is` and there is no other work, React bails out and commits nothing. Otherwise it continues rendering the children, commits, and in React Native Fabric mounts the native changes on the UI thread.

### Q2. What does this print when the button is pressed once?

```tsx
function Counter() {
  const [count, setCount] = useState(0);
  return (
    <Pressable
      onPress={() => {
        setCount(count + 1);
        setCount(count + 1);
        console.log('pressed', count);
      }}
    >
      <Text>{count}</Text>
    </Pressable>
  );
}
```

It prints `pressed 0`, and the screen then shows `1`, not `2`.

Both calls read `count` from the snapshot of the render that created this handler, where it is `0`. Each queues "replace with 1". The `console.log` runs synchronously in the same handler, still with the snapshot value `0`, because the setter never reassigns the local constant. After the handler, React renders once (batching) and the queue resolves to `1`. With `setCount((c) => c + 1)` twice, the screen would show `2`, but the log would still print `0`.

### Q3. What are render and commit, and what does each mean in React Native?

Render is React calling your components to compute the new tree. It is pure, can run more than once and, for non-urgent updates, can be paused and discarded. It produces a work-in-progress fiber tree with flags for what changed. Nothing on screen changes during render.

Commit is React applying those changes in one synchronous pass: running cleanups, updating host nodes, attaching refs, running layout effects. In React Native, the host updates go to Fabric, which builds a new immutable shadow tree in C++, runs Yoga layout and diffs it against the mounted tree; the UI thread then applies the view mutations, so native views are created, updated or removed. Then the user sees it, and passive effects run afterwards.

So a component can render without anything changing on screen, if it returns the same output. That is why "it re-rendered" is not automatically a performance problem: the cost is JavaScript work, not native view work, unless the subtree is large or the render is expensive.

### Q4. What is batching, and how did React 18 change it for React Native?

Batching means React groups several state updates made in the same task into one render and one commit. Without it, three setters would cause three renders and possibly three intermediate native updates.

Before React 18 with the legacy root, React only batched updates inside its own synthetic event handlers. Updates in `setTimeout`, promise callbacks or native module callbacks each caused a separate render, so React Native code wrapped them in `unstable_batchedUpdates`. React 18's concurrent root batches automatically in every context. React Native's New Architecture always uses the concurrent root, and since 0.82 it is the only architecture, so every current app batches everywhere. Since 0.86 `unstable_batchedUpdates` is a no-op.

One detail: an `await` on real asynchronous work ends a batch, because React renders before the code after it resumes. So `setA(1); await fetchX(); setB(2); setC(3)` gives two renders. (An already resolved promise resumes in a microtask, which can be early enough to share the same render.)

### Q5. When should you use an updater function instead of a value?

When the next state depends on the previous state, use `setX((prev) => next)`. It is required when several updates for the same state can be queued before the next render (several calls in one handler, or rapid events), and when the code that calls the setter may hold a stale snapshot: a timer, a subscription, a native event listener, or an effect that deliberately does not depend on the state.

For example, a `setInterval` that does `setSeconds(seconds + 1)` inside an effect with `[]` dependencies keeps setting `1`, because its closure sees `seconds` from the first render. `setSeconds((s) => s + 1)` always works. Updater functions must be pure and quick: React may call them twice in Strict Mode, and they run during render.

### Q6. Why doesn't the screen update in this code?

```tsx
const [cart, setCart] = useState<CartItem[]>([]);

function addItem(item: CartItem) {
  cart.push(item);
  setCart(cart);
}
```

`cart.push` mutates the existing array, and `setCart(cart)` passes the same reference. React compares old and new state with `Object.is`; same reference means "unchanged", so it bails out and does not re-render. The data did change, silently, so the next unrelated render will suddenly show the item, which makes the bug look intermittent.

The fix is to create a new array: `setCart((prev) => [...prev, item])`. The same rule applies to objects (`{ ...prev, qty }`) and nested data. Immutability is what lets React, `memo`, effect dependencies and state libraries detect changes with a reference comparison instead of a deep compare.

### Q7. When does a React component re-render?

Four triggers: its own state changes to a different value; its parent renders; a context it reads with `useContext` or `use` changes value; or an external store it subscribes to through `useSyncExternalStore` reports a change to the selected snapshot.

The parent case surprises people: by default React renders every child of a component that rendered, regardless of whether their props changed. Props do not cause renders; parent renders do, and the props are just the new arguments. A child skips only if it is wrapped in `memo` (or compiled by the React Compiler) and its props are shallowly equal, or if it is an element passed in from above that is the same object as last time.

What never causes a render: mutating a ref, mutating state in place, setting an identical value, or changing a variable outside React.

### Q8. Why does my component render twice in development?

Almost certainly Strict Mode. In development React calls each component body, and state initialisers and updaters, twice and discards one result, so impure code produces visibly wrong results early. It also mounts, unmounts and remounts effects once on mount. In React 19, the second render reuses `useMemo` and `useCallback` results from the first. Production builds do none of this.

The right reaction is to treat it as a test. If the double call causes a bug, such as a counter incremented twice or a list item added twice, the code is mutating something during render or in an updater. Removing `<StrictMode>` hides the bug; concurrent rendering can still trigger it in production.

### Q9. What does "state is a snapshot" mean?

Each render is a separate call of the component function, with its own constant props and state. Everything created during that render, such as event handlers, effects and callbacks passed to children, closes over those constants. Setting state does not change the values in an existing render; it produces a new render with new values.

So `setText('a'); console.log(text)` logs the old text, and a `setTimeout` scheduled in a handler sees the state of the render that created it, even if the state changed many times before it fires. This makes renders consistent and easy to reason about, but it means long-lived callbacks (timers, subscriptions, native listeners) can read stale values. The tools for that are updater functions, refs holding the latest value, and `useEffectEvent`, covered in the effects and refs topics.

### Q10. What is the difference between `useState(compute())` and `useState(() => compute())`?

The argument to `useState` is only used for the first render, but JavaScript evaluates arguments before calling the function. With `useState(compute())`, `compute()` runs on every render and its result is ignored after the first. With `useState(() => compute())`, React receives a function and calls it only once, on mount (twice in Strict Mode development).

It matters when the initial value is expensive: parsing a large JSON blob, reading synchronously from MMKV, building a big data structure. Passing `compute` itself (`useState(compute)`) also works, as long as it takes no arguments.

### Q11. Should you store derived data in state?

No, as a default. If a value can be computed from props or other state, compute it during render: `const total = items.reduce(...)`, `const isValid = email.includes('@')`. Storing it in state creates two sources of truth that can disagree, and keeping them in sync usually leads to an effect that sets state, which causes an extra render with a stale intermediate value.

If the computation is expensive and the inputs change rarely, memoise it with `useMemo` (or let the React Compiler do it), which is still derived, not stored. The same principle applies to selections: store the selected id, not a copy of the selected object, and look the object up during render so it stays fresh when the list updates.

### Q12. How do you reset a component's state when a prop changes, for example a profile screen when `userId` changes?

The cleanest way is to give the component a `key` from the prop: `<ProfileScreen key={userId} userId={userId} />`. When the key changes, React treats it as a different component at that position, discards the old fiber and its state, and mounts a fresh one. All state resets, effects re-run from scratch, and no stale data from the previous user can leak through.

The alternatives are worse. An effect that resets state when `userId` changes renders once with the old state, then again with the reset, which can flash the previous user's data. Adjusting state during render with a stored previous value works but is subtle. If only part of the state should reset, I either key a sub-component or derive that part instead of storing it.

### Q13. What does this print?

```tsx
function Demo() {
  const [n, setN] = useState(0);
  console.log('render', n);

  return (
    <Pressable
      onPress={() => {
        setN((x) => x + 1);
        setN(10);
        setN((x) => x * 2);
      }}
    >
      <Text>{n}</Text>
    </Pressable>
  );
}
```

On mount: `render 0`. After one press: `render 20`.

The three updates are batched into one render. React processes the queue against the current value 0: the updater gives 1, the value replaces it with 10, the next updater doubles it to 20. The component renders once with `n === 20`. In Strict Mode development the render log would appear twice each time, and the updater functions would also be called twice, which is harmless because they are pure.

### Q14. Does setting state to the same value re-render the component?

React compares the new value with the current one using `Object.is`. If they are identical, React skips rendering the component's children and does not commit. There is a nuance: React may still call the component function itself once before it can confirm the bail-out, because the cheap "eager" check only works when the fiber has no other pending updates. So you may see one extra render log, but no children render and nothing reaches the native side.

For objects, identical means the same reference, so `setUser({ ...user })` always re-renders even if every field is the same, and `setUser(user)` after mutating never does. Primitives compare by value, with `Object.is` quirks such as `NaN` equal to `NaN` and `+0` not equal to `-0`.

### Q15. A child component renders every time its parent renders, even though its props did not change. Why, and what are your options?

That is React's default: rendering a component renders all its children. Props equality is only checked when the child is wrapped in `memo`, or when the React Compiler has compiled the parent and child, which memoises elements and values automatically.

Options, in the order I reach for them. First, check whether it matters: a cheap child rendering is fine. Second, restructure: move the state that changes down into a smaller component, or pass the expensive part as `children` from above so it is a stable element. Third, use the React Compiler, which removes most manual memoisation work. Fourth, `memo` plus stable props (memoised callbacks and objects) for specific hot components, such as list rows. The details and trade-offs are in the memoisation and React Compiler topic.

### Q16. How does React know which `useState` call returns which value?

By call order. The fiber stores a linked list of hook records. On every render React walks that list in parallel with the hook calls in your component: the first `useState` call gets the first record, the second gets the second, and so on. There are no names or ids.

That is the reason for the rules of hooks: call hooks unconditionally, at the top level, in the same order every render. If a hook is skipped because of an `if`, every later hook reads the wrong record. React detects some of these cases and throws "Rendered fewer hooks than expected", and the ESLint plugin catches most of them statically. The custom hooks topic covers this in depth.

### Q17. Your team's screen stores loading, error and data in three separate `useState` calls, and you see bugs where a spinner and an error show together. How would you restructure it, and how far would you go?

The bug comes from representing one thing, the status of a request, with three independent pieces of state that can disagree. I would replace them with one discriminated union: `idle`, `loading`, `error` with an error, `success` with data. Impossible combinations cannot be expressed, TypeScript narrows correctly in the render, and each transition is one atomic setter call.

If transitions follow rules, for example "retry only from error", I would use `useReducer` so they are explicit and testable. But for server data I would usually go one step further and stop hand-writing this state at all: a server-state library such as TanStack Query already models loading, error, success, refetching and stale data, handles races and caching, and removes a category of bugs across the team. The trade-off is a dependency and a new mental model, which I think pays off as soon as more than a couple of screens fetch data. That is covered in the TanStack Query topic.

### Q18. How would you explain the render cycle to a Flutter engineer joining a React Native team, and where does the analogy break?

I would say: a React component is like a `build` method that React calls whenever the component is dirty, `useState` plus its setter is like a `State` field plus `setState`, and elements are like widgets, immutable configurations that are cheap to recreate. Fibers are React's elements: they hold state and identity. Both frameworks mark work dirty and rebuild on the next scheduling opportunity rather than immediately.

The analogy breaks in four places. First, React state is updated by passing new values and compared by reference, so mutation does not work; in Flutter you mutate fields and call `setState`. Second, React re-renders children by default, while Flutter can reuse a `const` widget or an identical widget instance and skip it; React's equivalents are passing elements from above, `memo`, or the React Compiler. Third, state is a snapshot captured by closures, which creates stale-closure bugs Flutter developers do not expect. Fourth, the render runs on the JavaScript thread and the result is mounted by Fabric on the UI thread, so a heavy render does not freeze native scrolling directly but delays every update and JavaScript-driven interaction.

## Problem solving

### Problem 1: Implement the state queue

React processes a hook's update queue by applying each item to the running result: a value replaces it, a function is called with it. Implement `getFinalState(base, queue)` and use it to predict the result of `[n + 5, (x) => x * 2, 3, (x) => x + 1]` with `n = 1`.

#### Solution

```typescript
type Update<S> = S | ((prev: S) => S);

function isUpdater<S>(update: Update<S>): update is (prev: S) => S {
  return typeof update === 'function';
}

export function getFinalState<S>(base: S, queue: Update<S>[]): S {
  let result = base;
  for (const update of queue) {
    // A function receives the running result; a value replaces it.
    result = isUpdater(update) ? update(result) : update;
  }
  return result;
}

// n = 1: queue is [6, x => x * 2, 3, x => x + 1]
// 1 -> 6 -> 12 -> 3 -> 4
console.log(getFinalState(1, [1 + 5, (x: number) => x * 2, 3, (x: number) => x + 1])); // 4
```

This is also why storing a function in state needs care: `setCallback(fn)` is treated as an updater and React calls `fn`. Store it as `setCallback(() => fn)`.

### Problem 2: Predict the renders and the final value

```tsx
function Loader() {
  const [items, setItems] = useState<string[]>([]);
  const [loading, setLoading] = useState(false);
  console.log('render', loading, items.length);

  async function load() {
    setLoading(true);
    setItems([]);
    const result = await fetchItems(); // resolves with ['a', 'b']
    setItems(result);
    setLoading(false);
  }

  return (
    <Pressable onPress={load}>
      <Text>{loading ? 'Loading' : `${items.length} items`}</Text>
    </Pressable>
  );
}
```

What is logged on mount and after one press (no Strict Mode)?

#### Solution

```text
render false 0      (mount)
render true 0       (first batch: setLoading(true) and setItems([]))
render false 2      (second batch after the await)
```

The first two setters are batched into one render. `setItems([])` creates a new empty array, a different reference from the current one, so it does not bail out, but it is part of the same render anyway. After the `await`, the two setters run in a later task and are batched together, giving one more render. In the old legacy-root React Native without automatic batching, the second batch would have rendered twice, once with `loading` still true and 2 items.

### Problem 3: Fix the "select all" list

The "Select all" button selects everything, but tapping a single row afterwards does nothing visible until something else re-renders the screen. Find the bug and fix it.

```tsx
function PhotoPicker({ photos }: { photos: Photo[] }) {
  const [selected, setSelected] = useState<Set<string>>(new Set());

  const toggle = (id: string) => {
    if (selected.has(id)) selected.delete(id);
    else selected.add(id);
    setSelected(selected);
  };

  const selectAll = () => setSelected(new Set(photos.map((p) => p.id)));

  return (
    <View>
      <Button title="Select all" onPress={selectAll} />
      {photos.map((p) => (
        <PhotoRow key={p.id} photo={p} selected={selected.has(p.id)} onPress={() => toggle(p.id)} />
      ))}
    </View>
  );
}
```

#### Solution

`toggle` mutates the existing `Set` and passes the same reference to the setter, so React bails out. `selectAll` creates a new `Set`, which is why that button works. A later toggle that happens to coincide with another render shows the accumulated mutations, which looks random.

Create a new `Set` in an updater:

```tsx
const toggle = (id: string) => {
  setSelected((prev) => {
    const next = new Set(prev); // copy, never mutate state
    if (next.has(id)) next.delete(id);
    else next.add(id);
    return next;
  });
};
```

Using the updater also makes rapid taps safe: each toggle applies to the latest set, not the snapshot of the render that created the handler.

## Recap

- `useState` stores values on the component's fiber in a hook list ordered by call position; the setter queues an update and schedules a render.
- Every update goes trigger, render (pure, interruptible), commit (synchronous, layout effects); in React Native Fabric then mounts native changes on the UI thread, and `useEffect` runs after.
- State is a snapshot: the current render's values never change, including inside timers and promises it created.
- The queue applies values (replace) and updater functions (compute from previous) in order. Use updaters when the next value depends on the previous one.
- Automatic batching works everywhere in React Native on the New Architecture; updates after an `await` on real async work form a new batch; `unstable_batchedUpdates` is a no-op since 0.86.
- `Object.is` decides whether state changed: never mutate, always create new arrays and objects. `useState` does not merge objects.
- Re-render triggers: own state, parent render, context change, external store change. Not refs, not mutation, not identical values.
- Derive what you can compute; store ids, not copies; use discriminated unions; reset with `key`.
- Strict Mode double-calls render, initialisers and updaters in development only. It exposes impurity; do not remove it to hide bugs.
