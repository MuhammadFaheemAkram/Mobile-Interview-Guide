---
title: Components, JSX & Props
summary: What a React component really is, what JSX compiles to, how elements, components, fibers and native views relate, and how props, children and composition shape every React Native screen.
level: core
tags: [react, react-native, components, jsx, props, children, composition, purity]
checked: 2026-12-23
---

## Overview

A React Native screen is a tree of **components**. A component is a plain JavaScript function that takes an object of inputs (**props**) and returns a **description** of what should be on screen. That description is written in **JSX**, a syntax extension that looks like XML and compiles to ordinary function calls. React calls your components, compares the descriptions they return with the previous ones, and asks the renderer (Fabric, in React Native) to create or update real native views: a `UIView` on iOS, an `android.view.View` on Android.

Everything else in React builds on four ideas from this topic:

1. **A component returns a description, not views.** The object returned by JSX is cheap, immutable and thrown away after every render. Native views are created and kept by the renderer.
2. **Props flow down and are read-only.** A parent configures a child; the child never changes its own props.
3. **Rendering must be pure.** Same props and state in, same description out, no side effects while rendering.
4. **Composition over configuration.** Screens are built by nesting small components and passing other elements as `children` or as named props, not by inheritance.

Interviewers use this topic to check that you understand what JSX is (many candidates cannot say what `<Text>Hi</Text>` turns into), the difference between an element and a component, why components must be pure, how `children` works, and React Native specifics such as the text rule (every string must live inside `<Text>`) and why `{count && <Badge />}` is a bug when `count` is 0.

> [!NOTE]
> **Coming from Flutter or iOS:** a React element is the closest thing to a Flutter `Widget` or a SwiftUI `View` value: an immutable, cheap configuration that is rebuilt freely. A React component function plays the role of a `StatelessWidget.build` or a SwiftUI `body`. The long-lived objects that hold state and identity (Flutter's `Element`, SwiftUI's attribute graph storage) are React's **fibers**, which you never create yourself.

## How it works under the hood

### What a component is

A function component is a function whose name starts with a capital letter, that accepts one argument (the props object) and returns something React can render:

```tsx
import { Text } from 'react-native';

type GreetingProps = { name: string };

// A component: props in, description out.
export function Greeting({ name }: GreetingProps) {
  return <Text>Hello, {name}</Text>;
}
```

Three things make it a component rather than "a function that returns JSX":

- **React calls it, not you.** You write `<Greeting name="Faheem" />`, which creates an element. React decides when, and how many times, to call `Greeting`.
- **It gets its own place in the tree.** Each rendered `<Greeting />` gets a fiber, which is where its state, hooks and effects live.
- **It can use hooks**, because hooks attach to the fiber of the component that is currently rendering.

Class components (`class X extends React.Component`) still work in React 19 but are legacy. You need them for one thing only: error boundaries, covered in the component patterns and error boundaries topic.

### What JSX compiles to

JSX is not HTML and not a template language. Babel (through `@react-native/babel-preset`, which Metro uses) rewrites it into function calls. React 19 requires the **automatic JSX runtime**, which imports helper functions for you:

```tsx
// What you write
function Card({ title }: { title: string }) {
  return (
    <View style={styles.card}>
      <Text style={styles.title}>{title}</Text>
      <Text>Details</Text>
    </View>
  );
}
```

```javascript
// Roughly what Babel produces (automatic runtime)
import { jsx as _jsx, jsxs as _jsxs } from 'react/jsx-runtime';

function Card({ title }) {
  return _jsxs(View, {
    style: styles.card,
    children: [
      _jsx(Text, { style: styles.title, children: title }),
      _jsx(Text, { children: 'Details' }),
    ],
  });
}
```

Key facts that follow from the compiled form:

- **The tag is a value.** `<View>` passes the `View` variable as the first argument. That is why component names must be capitalised: a lowercase tag such as `<view>` compiles to the string `'view'`, which React treats as a host component name. On the web that is a DOM tag; React Native has no host component called `view`, so it fails.
- **Children become a prop.** Nested JSX is passed as `props.children`: a single value for one child, an array for several (`jsxs` marks a static array so React does not warn about missing keys).
- **Attributes become props**, with JavaScript values inside `{}`. `{title}` is an expression, not string interpolation.
- **`key` is extracted** and passed separately; it never reaches your component's props.
- **JSX is an expression.** You can store it in variables, return it from functions, put it in arrays and pass it as props.

The legacy transform called `React.createElement(type, props, ...children)` and required `import React from 'react'` in every file. React 19 warns about the outdated transform, and features such as `ref` as a prop depend on the new one.

### Elements, components, fibers and native views

These four words are the source of most confusion. Keep them apart:

| Concept | What it is | Lifetime | Who creates it |
| --- | --- | --- | --- |
| Component | Your function (`Card`) | The life of the app | You |
| Element | The plain object a JSX expression returns: `{ type: Card, key: null, props: {...} }` | One render, then garbage | `jsx()` calls in your code |
| Fiber | React's internal node for one rendered element at one position: holds state, hooks, effects, links to parent, child and sibling | As long as the element keeps its type and key at that position | React's reconciler |
| Host view | A Fabric shadow node (C++) and the native view it mounts (`UIView`, `android.view.View`) | Until React removes it | Fabric renderer |

An element is just data. In React 19 its `$$typeof` field is `Symbol.for('react.transitional.element')`, a marker that lets React refuse objects that merely look like elements (for example, JSON from a server).

```mermaid
flowchart LR
  A["JSX in a component"] --> B["jsx calls"]
  B --> C["Element tree, plain objects"]
  C --> D["Reconciler, fiber tree"]
  D --> E["Fabric shadow tree in C++"]
  E --> F["Native views on the UI thread"]
```

Only `View`, `Text`, `Image`, `TextInput`, `ScrollView` and similar are backed by **host components** that produce native views. Your own components (`Card`, `Greeting`) produce fibers but no native view of their own: they exist only to return other elements. That is why wrapping something in an extra custom component is free in native terms, while an extra `View` costs a native view (unless Fabric flattens it, covered in the Fabric renderer and Yoga topic).

> [!NOTE]
> **Coming from Flutter or iOS:** the mapping is close to Flutter's three trees. Element (React) is like Widget, Fiber is like Element, and the Fabric shadow node plus native view is like the RenderObject. Flutter's `Widget.canUpdate` checks `runtimeType` and `key`; React checks element `type` and `key`. In SwiftUI terms, a custom component is like a custom `View` struct that has no backing `UIView`, while `View` from React Native is like a primitive that maps to a real platform view.

### Props

Props are the single argument to a component: an object whose fields come from JSX attributes.

- **Read-only.** A component must never mutate its props. React freezes the props object in development, so `props.title = 'x'` throws in strict mode JavaScript (an Expo app) and is silently ignored without it (a bare React Native app).
- **Any value.** Strings, numbers, objects, arrays, functions (callbacks), other elements, even components.
- **Defaults** come from destructuring defaults. React 19 removed `defaultProps` for function components (class components keep it) and silently ignores `propTypes`; TypeScript types are the contract now.
- **`key` is not a prop.** It is read by React and stripped. If a child needs the id, pass it again under another name.
- **`ref` is a normal prop since React 19.** A function component can receive `ref` in its props and pass it on, without `forwardRef`. Details are in the refs and imperative APIs topic.

```tsx
type AvatarProps = {
  uri: string;
  size?: number;       // optional, with a default below
  onPress?: () => void; // callbacks are just function props
};

export function Avatar({ uri, size = 40, onPress }: AvatarProps) {
  return (
    <Pressable onPress={onPress} accessibilityRole="imagebutton">
      <Image source={{ uri }} style={{ width: size, height: size, borderRadius: size / 2 }} />
    </Pressable>
  );
}
```

Data flows one way: down through props. To send information up, the parent passes a callback prop and the child calls it. This is the same "data down, events up" pattern as a SwiftUI view taking a closure or a Flutter widget taking `onChanged`.

### Children and what React can render

`children` is the prop that holds whatever you nest between the opening and closing tags. Its TypeScript type is usually `React.ReactNode`, which covers everything React can render:

| Value | What React renders |
| --- | --- |
| Element (`<Text />`) | That element |
| String or number | Text. **In React Native it must be inside `<Text>`**, otherwise it is an error. An empty string renders nothing |
| `true`, `false`, `null`, `undefined` | Nothing |
| Array (or other iterable) | Each item, which should have a `key` |
| Promise (React 19, with `use` or a Suspense boundary) | Covered in the concurrent React topic |
| Plain object | An error: "Objects are not valid as a React child" |

The **React Native text rule** is a direct consequence of how native platforms work. There is no "text node floating in a view" on iOS or Android: text is drawn by a text view (`RCTParagraphComponentView`, `ReactTextView`). So any raw string or number must be a child of `<Text>`. Putting one inside a `<View>` gives the error "Text strings must be rendered within a `<Text>` component." What happens next depends on the version: current React Native logs it with `console.error` in development and draws nothing, also in release; older versions threw it, which crashed the screen, and tests with React Native Testing Library still throw.

### Composition

React has no inheritance between components. You build bigger things by putting elements inside other elements:

- **Containment with `children`**: a `Card` that draws a border around whatever you give it.
- **Slots with element props**: a `Screen` that takes `header`, `footer` and `children`, each a `ReactNode`.
- **Specialisation**: a `DangerButton` that renders `<Button tone="danger" {...props} />`.
- **Render functions**: a prop that is a function returning elements, used when the child must give data back to what is rendered (`renderItem` on `FlatList` is the most common example). Render props and compound components are covered in the component patterns and error boundaries topic.

Composition also has a performance benefit that appears in the state and render cycle topic: elements passed in as `children` were created by the parent, so when the wrapper re-renders on its own state, those children are the same objects and React can skip them.

### Purity

React expects a component to behave like a pure function of its props, state and context during render:

- **Same inputs, same output.** Calling it twice with the same inputs returns equivalent elements.
- **No side effects during render.** No network calls, no writing to variables outside the component, no `console.log` you rely on, no mutation of props, state or objects created in a previous render, no subscriptions.

Side effects belong in **event handlers** (things that happen because the user did something) or **effects** (synchronising with something outside React, covered in the useEffect topic).

React depends on purity because it may call your component more often than you think: twice in development under `<StrictMode>`, several times when a concurrent render is interrupted and restarted, or not at all when it can reuse a previous result. The React Compiler (covered in the memoisation and React Compiler topic) also assumes purity when it caches values.

Mutating a **local** variable created during the same render is fine: building an array with `push` inside the component and returning it is still pure, because nothing outside the call can observe it.

### Keys, briefly

When you render a list with `map`, each element needs a `key` that is stable and unique among its siblings:

```tsx
{messages.map((m) => (
  <MessageRow key={m.id} message={m} />
))}
```

The key tells React which item is which between renders, so state, focus and animations stay with the right row when items are inserted, removed or reordered. Why index keys break, and how keys reset state, are covered in depth in the reconciliation, keys and Fiber topic.

## Code examples

### A typed, composable card

```tsx
import type { ReactNode } from 'react';
import { StyleSheet, Text, View } from 'react-native';

type CardProps = {
  title: string;
  // Slots: any renderable content, provided by the parent.
  headerRight?: ReactNode;
  footer?: ReactNode;
  children: ReactNode;
};

export function Card({ title, headerRight, footer, children }: CardProps) {
  return (
    <View style={styles.card}>
      <View style={styles.header}>
        <Text style={styles.title} numberOfLines={1}>
          {title}
        </Text>
        {headerRight}
      </View>
      <View>{children}</View>
      {/* Render the footer area only when a footer was given. */}
      {footer != null ? <View style={styles.footer}>{footer}</View> : null}
    </View>
  );
}

const styles = StyleSheet.create({
  card: { borderRadius: 12, padding: 16, backgroundColor: 'white', gap: 8 },
  header: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  title: { fontSize: 17, fontWeight: '600', flexShrink: 1 },
  footer: { borderTopWidth: StyleSheet.hairlineWidth, paddingTop: 8 },
});

// Usage: composition, not configuration.
export function OrderCard({ orderId, total }: { orderId: string; total: string }) {
  return (
    <Card
      title={`Order ${orderId}`}
      headerRight={<StatusBadge status="paid" />}
      footer={<Text>Total {total}</Text>}
    >
      <Text>2 items, delivered today</Text>
    </Card>
  );
}

function StatusBadge({ status }: { status: 'paid' | 'pending' }) {
  return <Text style={{ color: status === 'paid' ? 'green' : 'orange' }}>{status}</Text>;
}
```

### Wrapping a core component and forwarding its props

A design-system button should accept everything `Pressable` accepts, add its own props, and still let callers pass a `ref` (a normal prop in React 19).

```tsx
import type { ReactNode, Ref } from 'react';
import { Pressable, StyleSheet, Text } from 'react-native';
import type { PressableInstance, PressableProps } from 'react-native';

type ButtonProps = Omit<PressableProps, 'children' | 'style' | 'ref'> & {
  label: string;
  tone?: 'primary' | 'danger';
  icon?: ReactNode;
  // React 19: ref is an ordinary prop, no forwardRef needed.
  ref?: Ref<PressableInstance>;
};

export function Button({ label, tone = 'primary', icon, disabled, ref, ...rest }: ButtonProps) {
  return (
    <Pressable
      // Spread the remaining props first so callers get onPress, testID, hitSlop, and so on.
      {...rest}
      ref={ref}
      disabled={disabled}
      accessibilityRole="button"
      accessibilityState={{ disabled: !!disabled }}
      // Pressable accepts a function style that receives the pressed state.
      style={({ pressed }) => [
        styles.base,
        tone === 'danger' ? styles.danger : styles.primary,
        pressed && styles.pressed,
        disabled && styles.disabled,
      ]}
    >
      {icon}
      <Text style={styles.label}>{label}</Text>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  base: { flexDirection: 'row', gap: 8, paddingVertical: 12, paddingHorizontal: 16, borderRadius: 10, alignItems: 'center' },
  primary: { backgroundColor: '#2563eb' },
  danger: { backgroundColor: '#dc2626' },
  pressed: { opacity: 0.8 },
  disabled: { opacity: 0.4 },
  label: { color: 'white', fontWeight: '600' },
});
```

Because `ref` is a plain prop in React 19, `Button` destructures it and passes it on: `<Button ref={buttonRef} label="Pay" />` attaches to the underlying `Pressable`. `PressableInstance` is the ref type from React Native's strict TypeScript API, the default since 0.87.

### Conditional rendering, safely

```tsx
type InboxHeaderProps = { unread: number; isOffline: boolean; error?: string };

export function InboxHeader({ unread, isOffline, error }: InboxHeaderProps) {
  return (
    <View style={{ flexDirection: 'row', gap: 8 }}>
      {/* Ternary: both branches are explicit. */}
      {isOffline ? <Text>Offline</Text> : <Text>Inbox</Text>}

      {/* Safe: the condition is a real boolean, never the number 0. */}
      {unread > 0 && <Text>{unread} unread</Text>}

      {/* `error &&` would work too, because React ignores an empty string. `!!` keeps the rule simple. */}
      {!!error && <Text style={{ color: 'red' }}>{error}</Text>}
    </View>
  );
}
```

### Early returns and extracted pieces

```tsx
type ProfileProps = { user: User | null; loading: boolean };

export function Profile({ user, loading }: ProfileProps) {
  // Early returns are normal and readable.
  if (loading) return <ActivityIndicator />;
  if (!user) return <Text>Signed out</Text>;

  // Building JSX in local variables is fine: it is just data.
  const badges = user.badges.map((b) => <Badge key={b.id} label={b.label} />);

  return (
    <View>
      <Text>{user.name}</Text>
      <View style={{ flexDirection: 'row' }}>{badges}</View>
    </View>
  );
}
```

### A pure render versus an impure one

```tsx
let renderCount = 0; // module-level variable

// Impure: writes to something outside the component during render.
function BadCounterLabel() {
  renderCount += 1; // runs twice per render in Strict Mode, unpredictably in concurrent renders
  return <Text>Rendered {renderCount} times</Text>;
}

// Pure: everything it computes comes from props and local variables.
function GoodTotal({ items }: { items: { priceCents: number; qty: number }[] }) {
  let total = 0;
  for (const item of items) total += item.priceCents * item.qty; // local mutation is fine
  return <Text>Total {(total / 100).toFixed(2)}</Text>;
}
```

## Pitfalls and interview traps

> [!TRAP]
> `{count && <Badge />}` when `count` is `0`. The expression evaluates to the number `0`, which React renders as text. On the web you see a stray "0"; in React Native it is a raw number inside a `View`, which is the "Text strings must be rendered within a `<Text>` component" error: logged in development in current versions, a crash in older ones. Use `count > 0 && ...`, `!!count && ...` or a ternary. `NaN` does the same; an empty string does not, because React skips it.

> [!TRAP]
> Defining a component inside another component. `function Row() {...}` declared inside `Screen` is a new function on every render of `Screen`, so its element type changes every time and React unmounts and remounts the whole subtree: state resets, `TextInput` loses focus and the keyboard closes on every keystroke. Declare components at module level and pass data as props.

> [!TRAP]
> Calling a component as a function: `{Header({ title })}` instead of `<Header title={title} />`. It "works" until `Header` uses a hook: its hooks then belong to the caller's fiber, so they break the rules of hooks if the call is conditional, and `Header` loses its own identity, state and memoisation boundary.

> [!TRAP]
> "Props changed, so the component re-rendered." Props never change by themselves. A child re-renders because its **parent re-rendered** (or its own state or a context it reads changed). The new props are the result of the parent's render, not the cause.

> [!WARNING]
> Mutating props or objects received through props (`props.items.push(x)`, `user.name = ...`). The parent's data changes behind React's back, nothing re-renders, and memoised children compare equal references and skip updates. Copy instead: `[...items, x]`, `{ ...user, name }`.

> [!TRAP]
> Expecting `key` inside the component. `props.key` is `undefined`; React strips it. If the row needs its id, pass `id={item.id}` as well. Spreading an object that contains `key` into JSX (`<Row {...item} />` where `item.key` exists) triggers a warning in React 19: pass `key` explicitly.

> [!WARNING]
> Side effects in render: starting a fetch, logging analytics, writing to a module variable or a ref. They run twice in development under Strict Mode and an unpredictable number of times in concurrent rendering. Move them to an event handler or an effect.

> [!TRAP]
> Thinking `defaultProps` still works on function components in React 19. It is ignored. Use default values in destructuring: `function Avatar({ size = 40 })`.

## Interview questions

### Q1. What is a React component?

A component is a function that React calls with a props object and that returns a description of UI, written in JSX. The important word is "description": the component does not create views, it returns plain objects called elements, and React's reconciler decides what native views to create, update or delete so the screen matches.

Components have three properties that a normal function returning JSX does not. React calls them, so React controls when and how often they run. Each rendered instance gets a fiber, which is where its state, hooks and effects live and which gives it an identity in the tree. And because of that fiber, a component can use hooks. In a React Native app my own components never produce a native view directly: only host components like `View`, `Text` and `Image` do. My components are composition and logic.

### Q2. What does JSX compile to?

JSX is syntax sugar for function calls. With the automatic runtime that React 19 requires, Babel turns `<Text style={s}>Hi</Text>` into `jsx(Text, { style: s, children: 'Hi' })`, importing `jsx` from `react/jsx-runtime`. Several children become an array under `children`, passed to `jsxs`. The `key` attribute is pulled out and passed as a separate argument, so it never reaches props.

The call returns an element: a plain object with `type`, `key` and `props`. Nothing is rendered at that point. That is why JSX can be stored in a variable, passed as a prop or returned from a helper. It also explains the capitalisation rule: `<Card>` passes the `Card` variable, `<card>` passes the string `'card'`, which React treats as a host component name, and React Native has no host component with that name.

### Q3. What is the difference between an element, a component and a fiber?

A component is my function, which lives for the whole app. An element is the plain object a JSX expression produces during one render: type, key, props. It is immutable and discarded after the render. A fiber is React's internal record for one element at one position in the tree. It stores the state and hooks for that position, pending updates, effect flags, and pointers to its parent, first child and next sibling.

When a component re-renders, it creates new elements, but React matches them to the existing fibers by position, type and key, so the fibers and the state in them survive. In React Native there is a fourth layer, the Fabric shadow node and the native view it mounts, which only host components have. The Flutter analogy is direct: element is like Widget, fiber is like Element, shadow node and native view are like the RenderObject.

### Q4. What are props, and why are they read-only?

Props are the inputs a parent passes to a child, as one object. They can hold any JavaScript value: data, callbacks, other elements, even components. They are read-only because the parent owns that data. If a child mutated it, the parent's state would change without React knowing, so nothing would re-render, and memoised components comparing references would see "no change" and show stale UI. React freezes props objects in development to catch this.

The pattern is one-way data flow: data goes down as props, events go up through callback props such as `onPress` or `onChange`. If a child needs to change something, it asks the owner through a callback, and the owner updates its state, which re-renders the child with new props.

### Q5. Why must every string in React Native be inside a `<Text>` component?

Because native platforms have no free-floating text node. On the web a string inside a `div` becomes a DOM text node; on iOS and Android text is drawn by a text view, and React Native's text layout (font, line breaking, nested spans) is owned by the `Text` component and its native counterpart. So a raw string or number whose parent is not a text component is an error: "Text strings must be rendered within a `<Text>` component." Older React Native versions threw it and crashed the screen. Current versions log it in development and draw nothing, so the text is silently missing in release.

In practice this bites in conditional rendering: `{items.length && <List />}` renders `0` when the list is empty, which is a raw number inside a `View`, and the error appears only for empty data. I write conditions as real booleans (`items.length > 0 && ...`) or use ternaries. Nested `<Text>` inside `<Text>` is fine and is how you style spans.

### Q6. What is wrong with this code?

```tsx
function Cart({ items }: { items: Item[] }) {
  return (
    <View>
      {items.length && <Text>{items.length} items</Text>}
    </View>
  );
}
```

When `items` is empty, `items.length && ...` evaluates to `0`. React renders numbers, so it tries to put `0` directly inside the `View`, and you get the text-outside-`Text` error. On the web this would show a stray "0"; in React Native current versions log the error in development, while older versions crashed the screen. Either way it happens only for the empty case, which is often the one nobody tested.

The fix is a boolean condition, `items.length > 0 && <Text>...</Text>`, or a ternary that also renders an empty state. I usually add a lint rule for this (for example `react/jsx-no-leaked-render`), because it is an easy bug to reintroduce.

### Q7. What does it mean that rendering must be pure, and why does React care?

It means a component, given the same props, state and context, returns the same elements and has no observable side effects while it runs: no network calls, no writes to module variables, refs or external stores, no mutation of props or previous state. Side effects belong in event handlers or effects.

React cares because it does not promise how many times it calls a component. In development under Strict Mode it calls each component twice to surface impurity. In concurrent rendering it can start a render, throw it away because something more urgent arrived, and start again. It can also skip calling a component entirely when it can reuse the previous result, and the React Compiler caches values on the assumption that render is pure. Impure code gives different results depending on those decisions, which shows up as double analytics events, counters that jump by two, or stale values. Local mutation of objects created in the same render is fine, because nobody else can see them.

### Q8. What is `children`, and what can it contain?

`children` is the prop that holds whatever is nested between a component's opening and closing tags. Its usual type is `ReactNode`: elements, strings and numbers (inside `Text` in React Native), `null`, `undefined` and booleans (which render nothing), arrays of those, and in React 19 promises consumed through Suspense. A plain object is an error.

`children` is what makes containment patterns possible: a `Card`, a `Screen` or a `KeyboardAwareContainer` that adds layout or behaviour around content it does not know about. When there are several distinct areas, I use named element props (slots) like `header` and `footer` instead of trying to pick apart `children`. The old `React.Children` and `cloneElement` APIs still exist but are considered legacy because they make components fragile: they depend on the exact structure of what the caller passed.

### Q9. Why do component names have to start with a capital letter?

Because of how JSX compiles. A capitalised tag compiles to a reference to a variable in scope, so `<ProfileCard />` becomes `jsx(ProfileCard, {})`. A lowercase tag compiles to a string, so `<profileCard />` becomes `jsx('profileCard', {})`, which React interprets as a host component name. On the web lowercase strings are DOM tags; in React Native there is no host component with that name, so it fails.

The same rule applies to dynamic components: if you pick a component at runtime, assign it to a capitalised variable first, for example `const Icon = icons[name]; return <Icon />;`.

### Q10. What happens if you define a component inside another component?

Every time the outer component renders, the inner function declaration creates a new function object. React compares element types by reference, so the inner component's type is different on each render. Different type at the same position means React unmounts the old subtree and mounts a new one: all state inside it is lost, effects re-run, native views are destroyed and recreated.

The classic symptom in React Native is a form field defined as an inner component: every keystroke updates the parent's state, the parent re-renders, the `TextInput` is recreated, it loses focus and the keyboard dismisses. The fix is to move the component to module level and pass what it needs as props. If it needs many values, that is a sign to pass an object or use context, not to nest the definition.

### Q11. What is the difference between `<Header />` and `{Header()}`?

`<Header />` creates an element; React later calls `Header` as a child component with its own fiber, its own hooks and its own position in the tree. `{Header()}` calls the function immediately during the parent's render and inlines whatever it returns.

With a direct call, any hooks inside `Header` run as part of the parent's hook list. If the call is conditional, the hook order changes between renders, which breaks the rules of hooks. `Header` also cannot be memoised independently, does not appear as a separate component in React DevTools, and cannot hold state separate from the parent. So I only call functions directly when they are plain helpers that return JSX and use no hooks, and I name them `renderHeader` so nobody mistakes them for components.

### Q12. How do you pass data from a child back to a parent?

Through callbacks. The parent owns the state and passes a function prop such as `onSelect(id)` or `onChangeText(text)`. The child calls it in an event handler; the parent updates its state; React re-renders the parent, which passes new props down. This is "lifting state up": the state lives in the closest common owner of all components that need it.

When many distant components need the same data, passing callbacks through every level (prop drilling) gets painful, and that is where context or a state library comes in, covered in the context topic and the state management section. But for a parent and its direct child, a callback is the right tool, and it keeps the data flow easy to trace.

### Q13. How do default props work in React 19?

For function components, with ES default parameters in the destructuring: `function Avatar({ size = 40 }: Props)`. React 19 removed support for `defaultProps` on function components, so the old `Avatar.defaultProps = { size: 40 }` is silently ignored, and it also removed `propTypes` checking. Class components keep `defaultProps`.

One subtlety: a destructuring default applies only when the value is `undefined`, not when it is `null`. If an API returns `null` for a missing value, `size = 40` does not kick in. With TypeScript in strict mode an optional prop is typed as `T | undefined`, so passing `null` is a compile error, which matches this behaviour.

### Q14. Why do lists need keys, and what makes a good key?

When React reconciles an array of children, it needs to know which new item corresponds to which old item. Without keys it matches by index, so inserting an item at the top makes every row look "changed" and, worse, moves state: the text typed into row 1 stays at position 1 even though a different item is now there. A key tells React the identity of each item.

A good key is stable across renders, unique among siblings, and derived from the data, usually a database id. Index keys are acceptable only for static lists that never reorder, insert or delete. Random keys such as `Math.random()` are the worst choice: every render gets new keys, so every row is unmounted and remounted. In `FlatList` the same role is played by `keyExtractor`. The full mechanism is in the reconciliation, keys and Fiber topic.

### Q15. Is wrapping UI in an extra custom component expensive in React Native?

In native terms, no. A custom component produces a fiber but no native view: React calls the function and uses the elements it returns. Only host components (`View`, `Text`, `Image` and so on) create shadow nodes and native views. So splitting a screen into twenty small components costs some JavaScript function calls and fibers, which are cheap, and often saves work, because smaller components give React and the React Compiler more places to skip re-rendering.

What does cost something is extra host views: a `View` used only for grouping creates a native view, unless Fabric's view flattening removes layout-only views. So I am generous with components and deliberate with wrapper `View`s. On long lists the cost of each row's component tree matters more, which is covered in the lists topic.

### Q16. How would you design the props API of a shared button for a design system used by several teams?

I start from the core component it wraps and extend its props instead of inventing a parallel API: `type ButtonProps = Omit<PressableProps, 'style' | 'children'> & { label: string; tone?: Tone; size?: Size; icon?: ReactNode }`. That way `onPress`, `testID`, accessibility props, `hitSlop` and `ref` all work without the design-system team adding each one.

Then I constrain where variation should be constrained. Visual variation goes through a small set of tokens (`tone`, `size`) rather than a raw `style` prop, so teams cannot drift from the design. Content goes through slots (`icon`, or `children` if layouts truly vary). Accessibility defaults are built in: `accessibilityRole="button"`, `accessibilityState` derived from `disabled` and `loading`. Callbacks have clear names and stable semantics, for example `onPress` is not called when `loading`.

At scale, the trade-off is flexibility against consistency. I usually provide an escape hatch, such as a `style` prop that only accepts layout properties (margin, alignment), because otherwise teams fork the component. And I version the library and document breaking prop changes, which is covered in the design systems topic.

### Q17. What is "composition over inheritance" in React, and what does it replace?

React components do not extend each other. Shared structure comes from nesting: a `Screen` component handles safe areas, scrolling and the keyboard, and takes the content as `children`; a `DangerButton` renders a `Button` with fixed props; a `List` takes a `renderItem` function. Shared behaviour comes from hooks: a `useAuthGuard()` or `useKeyboardHeight()` that any component can call.

In UIKit terms, this replaces base view controllers (`BaseViewController` with loading and error handling) and subclassed views. The benefit is that each piece is independent: a screen can use the keyboard behaviour without inheriting the loading behaviour. The cost is that you can end up with deep JSX nesting of providers and wrappers; the answer to that is to keep wrappers small and group app-level providers in one place.

### Q18. What happens, step by step, between writing `<Greeting name="A" />` and seeing text on screen?

Babel has already compiled the JSX to `jsx(Greeting, { name: 'A' })`, so at runtime the parent's render returns an element object. React's reconciler compares it with the previous element at that position. If it is new, React creates a fiber and calls `Greeting({ name: 'A' })`, which returns a `Text` element containing a string. React continues down: `Text` is a host component, so on completion the React Native renderer asks Fabric to create a shadow node for it in C++.

When the whole tree has rendered, React commits. Fabric's commit produces a new immutable shadow tree, Yoga calculates layout, and Fabric diffs the new tree with the one currently mounted. The resulting mount instructions (create view, set props, insert child) are executed on the UI thread, which creates a native text view and draws the string. The rendering pipeline is covered in detail in the architecture section; here the point is that my component only ever produced plain objects.

## Problem solving

### Problem 1: Fix the broken settings row

This screen has three bugs. Find and fix them.

```tsx
function SettingsScreen({ user }: { user: User }) {
  const [query, setQuery] = useState('');

  function SearchField() {
    return <TextInput value={query} onChangeText={setQuery} placeholder="Search" />;
  }

  const visible = user.settings.filter((s) => s.title.includes(query));

  return (
    <View>
      <SearchField />
      {visible.length && <Text>{visible.length} results</Text>}
      {visible.map((s, index) => (
        <SettingRow key={index} setting={s} />
      ))}
    </View>
  );
}
```

#### Solution

1. `SearchField` is declared inside `SettingsScreen`, so it is a new component type on every render. Each keystroke sets state, the screen re-renders, React remounts the `TextInput`, and the keyboard closes. Move it to module level and pass `value` and `onChangeText`.
2. `visible.length && ...` renders `0` as a raw number when nothing matches, which is the text-outside-`Text` error in React Native. Use `visible.length > 0`.
3. `key={index}` on a filtered list: when the filter changes, a `SettingRow` with local state (for example a toggle animation or an expanded state) keeps its state at the same index while a different setting now sits there. Use a stable id.

```tsx
type SearchFieldProps = { value: string; onChangeText: (text: string) => void };

function SearchField({ value, onChangeText }: SearchFieldProps) {
  return <TextInput value={value} onChangeText={onChangeText} placeholder="Search" />;
}

function SettingsScreen({ user }: { user: User }) {
  const [query, setQuery] = useState('');
  // Derived during render: no extra state needed.
  const visible = user.settings.filter((s) =>
    s.title.toLowerCase().includes(query.trim().toLowerCase()),
  );

  return (
    <View>
      <SearchField value={query} onChangeText={setQuery} />
      {visible.length > 0 ? (
        <Text>{visible.length} results</Text>
      ) : (
        <Text>No settings match</Text>
      )}
      {visible.map((s) => (
        <SettingRow key={s.id} setting={s} />
      ))}
    </View>
  );
}
```

### Problem 2: Build a `Screen` layout component with slots

Build a `Screen` component that every feature team can use. It must accept a required `title`, an optional `headerRight` element, optional `footer` content pinned to the bottom, and scrollable body content. The body should not scroll when `scrollable={false}`. Type it strictly.

#### Solution

```tsx
import type { ReactNode } from 'react';
import { ScrollView, StyleSheet, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

type ScreenProps = {
  title: string;
  headerRight?: ReactNode;
  footer?: ReactNode;
  scrollable?: boolean;
  children: ReactNode;
};

export function Screen({ title, headerRight, footer, scrollable = true, children }: ScreenProps) {
  // Choose the body container once; both branches render the same children.
  const body = scrollable ? (
    <ScrollView contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled">
      {children}
    </ScrollView>
  ) : (
    <View style={[styles.content, styles.fill]}>{children}</View>
  );

  return (
    <SafeAreaView style={styles.fill} edges={['top', 'bottom']}>
      <View style={styles.header}>
        <Text style={styles.title} accessibilityRole="header">
          {title}
        </Text>
        {headerRight}
      </View>
      <View style={styles.fill}>{body}</View>
      {footer != null && <View style={styles.footer}>{footer}</View>}
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  header: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', padding: 16 },
  title: { fontSize: 22, fontWeight: '700' },
  content: { padding: 16, gap: 12 },
  footer: { padding: 16, borderTopWidth: StyleSheet.hairlineWidth },
});
```

Points an interviewer looks for: slots typed as `ReactNode`, the `footer != null` check, which produces a real boolean so the condition itself never leaks a value into the tree (callers must still pass elements, because a raw string footer would sit directly inside a `View`), defaults in destructuring, accessibility role on the title, and no layout assumptions leaking into the children.

### Problem 3: What does this render, and how many times does "render" print?

```tsx
function Label({ text }: { text: string }) {
  console.log('render', text);
  return <Text>{text}</Text>;
}

function Parent() {
  const label = <Label text="A" />;
  return (
    <View>
      {label}
      {label}
      {Label({ text: 'B' })}
    </View>
  );
}
```

Assume no Strict Mode.

#### Solution

On mount it prints `render B` first, then `render A` twice.

Creating `const label = <Label text="A" />` does not call `Label`; it only builds an element object. `Label({ text: 'B' })` is a direct function call that runs immediately during `Parent`'s render, before `Parent` even returns, so `render B` prints first. Its result, a `Text` element, is inlined into `Parent`'s output: there is no `Label` fiber for B.

Then React processes `Parent`'s children: the same element object appears twice, but each position gets its own fiber, so React calls `Label` twice, printing `render A` twice. The screen shows "A", "A", "B". With Strict Mode in development every component render happens twice, so each line would appear twice (React DevTools may dim the second set of logs).

## Recap

- A component is a function React calls with props; it returns elements, which are plain immutable descriptions, not views.
- JSX compiles to `jsx(type, props, key)` calls from `react/jsx-runtime`; React 19 requires this automatic runtime. Capitalised tags are variables, lowercase tags are host component strings.
- Four layers: component (your function), element (one render's object), fiber (React's node that holds state and identity), host view (Fabric shadow node and native view, only for `View`, `Text` and other host components).
- Props are read-only and flow down; events flow up through callback props. `key` is not a prop; `ref` is a normal prop since React 19. `defaultProps` on function components is gone: use destructuring defaults.
- In React Native every string and number must be inside `<Text>`. `{count && <X />}` with `0` breaks that rule (an error in development, a crash in older versions); use real booleans or ternaries.
- Never define components inside components, and never call components as functions.
- Render must be pure: React may call components twice (Strict Mode), restart them (concurrent rendering) or skip them. Side effects go in event handlers or effects.
- Compose with `children`, slot props and small wrappers; share behaviour with hooks, not inheritance.
